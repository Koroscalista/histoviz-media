// TikTok via Buffer. Lit la même file que publish.mjs et confie à Buffer les vidéos des prochaines
// 48 h ; c'est Buffer qui publie à l'heure exacte (post_at). Aucun lien avec l'état Instagram.
// Même montage que Koroscalista/overseer-videos (publier.py), en Node et sans ordinateur allumé.
//
//   node src/buffer.mjs comptes          comptes reliés à Buffer
//   node src/buffer.mjs synchro --dry-run  ce qui partirait, sans réseau
//   node src/buffer.mjs synchro          programme, déplace, retire, puis relève les liens
//
// L'état vit dans diffusion/tiktok.json, hors de file/ : publish.mjs réécrit les items en parallèle.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, loadConfig, loadFile, sleep } from './lib.mjs';

const API = process.env.BUFFER_API || 'https://api.buffer.com';
const ENVOI = process.env.BUFFER_ENVOI || 'https://uploads.buffer.com/uploads';
const ETAT = join(ROOT, 'diffusion', 'tiktok.json');
const PAUSE = Number(process.env.BUFFER_PAUSE || 5000);
const MARGE_MS = 15 * 60 * 1000; // en dessous, la vidéo n'a plus le temps d'être transmise
const HASHTAGS_MAX = 5;

function cle() {
  const c = (process.env.BUFFER_API_KEY || '').trim();
  if (!c) throw new Error('BUFFER_API_KEY manquant (secret GitHub Actions).');
  return c;
}
const masquer = (s) => {
  const c = (process.env.BUFFER_API_KEY || '').trim();
  return c ? String(s).split(c).join('<clé>') : String(s);
};
const log = (s) => console.log(masquer(s));

const lireEtat = () => JSON.parse(readFileSync(ETAT, 'utf8'));
const ecrireEtat = (e) => writeFileSync(ETAT, JSON.stringify(e, null, 2) + '\n');

// Texte TikTok : `caption_tiktok` s'il existe, sinon la première ligne de la caption Instagram et
// ses premiers hashtags. Rien n'est rédigé ici.
function texteTikTok(item) {
  if (item.caption_tiktok?.trim()) return item.caption_tiktok.trim();
  const lignes = (item.caption || '').split('\n').map((l) => l.trim()).filter(Boolean);
  const titre = lignes.find((l) => !l.startsWith('#')) || '';
  const tags = ((item.caption || '').match(/#[\p{L}\p{N}_]+/gu) || []).slice(0, HASHTAGS_MAX);
  return [titre, tags.join(' ')].filter(Boolean).join('\n\n');
}

const actif = (i) => Boolean(i) && ['programmé', 'publié'].includes(i.statut) && !i.bloque && !i.abandonne;

// Items à confier à Buffer : actifs, pas encore transmis, dus entre maintenant + marge et l'horizon.
function aProgrammer(entries, etat, now, horizonH) {
  return entries
    .filter(({ slug, item }) => {
      const t = new Date(item.post_at).getTime() - now.getTime();
      return actif(item) && !etat[slug] && t >= MARGE_MS && t <= horizonH * 3600e3;
    })
    .sort((a, b) => new Date(a.item.post_at) - new Date(b.item.post_at));
}

async function appel(url, body, headers) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${cle()}`, ...headers },
    body,
    signal: AbortSignal.timeout(300e3),
  });
  const txt = await res.text();
  if (!res.ok) throw new Error(`Buffer répond ${res.status} : ${txt.slice(0, 300)}`);
  return JSON.parse(txt);
}

async function graphql(query, variables = {}) {
  const r = await appel(API, JSON.stringify({ query, variables }), { 'Content-Type': 'application/json' });
  if (r.errors?.length) throw new Error(`Buffer : ${r.errors.map((e) => e.message).join('; ')}`);
  return r.data;
}

async function canaux() {
  const { account } = await graphql('query { account { organizations { id name } } }');
  const tous = [];
  for (const o of account.organizations) {
    const d = await graphql(
      'query($o: OrganizationId!) { channels(input: {organizationId: $o}) { id name service isDisconnected isLocked } }',
      { o: o.id },
    );
    tous.push(...d.channels.map((c) => ({ ...c, organisation: o.id })));
  }
  return tous;
}

async function envoyerVideo(slug, url, organisation) {
  const src = await fetch(url, { signal: AbortSignal.timeout(300e3) });
  if (!src.ok) throw new Error(`vidéo injoignable (${src.status}) : ${url}`);
  const octets = Buffer.from(await src.arrayBuffer());
  if (octets.length > 100_000_000) throw new Error('plus de 100 Mo : envoi en une fois impossible');
  const b64 = (t) => Buffer.from(t).toString('base64');
  let a = await appel(ENVOI, octets, {
    'Tus-Resumable': '1.0.0',
    'Content-Type': 'application/offset+octet-stream',
    'Upload-Length': String(octets.length),
    'Upload-Metadata': `filename ${b64(`${slug}.mp4`)},organizationId ${b64(organisation)}`,
  });
  for (let n = 0; a.status === 'processing' && n < 60; n += 1) {
    await sleep(PAUSE);
    const d = await graphql(
      'query($o: OrganizationId!, $i: [AssetId!]) { assets(input: {organizationId: $o, ids: $i}) { edges { node { id status } } } }',
      { o: organisation, i: [a.id] },
    );
    a = d.assets.edges[0]?.node || a;
  }
  if (a.status !== 'ready') throw new Error(`Buffer n'a pas pu lire la vidéo (${a.status})`);
  return a.id;
}

async function programmer({ slug, item }, canal, etat) {
  const video = await envoyerVideo(slug, item.media?.mp4_url, canal.organisation);
  const input = {
    channelId: canal.id,
    text: texteTikTok(item),
    schedulingType: 'automatic',
    mode: 'customScheduled',
    dueAt: new Date(item.post_at).toISOString(),
    assets: [{ video: { id: video } }],
  };
  // Noté AVANT l'appel : si la connexion coupe, on ne republie pas en double.
  etat[slug] = { etat: 'incertain', post_at: item.post_at };
  ecrireEtat(etat);
  const r = (await graphql(`mutation($i: CreatePostInput!) { createPost(input: $i) {
    ... on PostActionSuccess { post { id } } ... on MutationError { message } } }`, { i: input })).createPost;
  if (!r.post) {
    delete etat[slug];
    ecrireEtat(etat);
    throw new Error(`refusé : ${r.message}`);
  }
  etat[slug] = { etat: 'programmee', post_at: item.post_at, buffer_id: r.post.id };
  ecrireEtat(etat);
}

// Relève l'état d'un post transmis ; s'il attend encore alors que la file a changé (date déplacée,
// item bloqué ou retiré), on l'enlève de Buffer. Il sera reprogrammé à sa nouvelle date.
async function relever(slug, item, etat) {
  const e = etat[slug];
  const { post } = await graphql(
    'query($i: PostId!) { post(input: {id: $i}) { status externalLink error { message } } }',
    { i: e.buffer_id },
  );
  if (post.status === 'sent') {
    etat[slug] = { ...e, etat: 'publiee', lien: post.externalLink || null };
    log(`✓ ${slug} publié sur TikTok ${post.externalLink || ''}`);
  } else if (post.status === 'error') {
    etat[slug] = { ...e, etat: 'erreur', erreur: post.error?.message || 'inconnue' };
    ecrireEtat(etat);
    throw new Error(`TikTok a refusé la vidéo : ${etat[slug].erreur}`);
  } else if (post.status === 'scheduled'
    && (!actif(item) || new Date(item.post_at).getTime() !== new Date(e.post_at).getTime())) {
    const r = (await graphql(
      'mutation($i: DeletePostInput!) { deletePost(input: $i) { __typename ... on VoidMutationError { message } } }',
      { i: { id: e.buffer_id } },
    )).deletePost;
    if (r.__typename !== 'DeletePostSuccess') throw new Error(`retrait refusé : ${r.message}`);
    delete etat[slug];
    log(`↺ ${slug} retiré de Buffer (date ou statut changé dans la file)`);
  }
  ecrireEtat(etat);
}

async function synchro(dry) {
  const cfg = loadConfig().tiktok;
  const entries = loadFile();
  const etat = lireEtat();
  const now = new Date();
  if (dry) {
    const l = aProgrammer(entries, etat, now, cfg.horizon_heures);
    for (const e of l) log(`PARTIRAIT ${e.slug} @ ${e.item.post_at}\n${texteTikTok(e.item)}\n`);
    log(`${l.length} vidéo(s) dans les ${cfg.horizon_heures} h. Rien n'a été envoyé.`);
    return;
  }
  let echecs = 0;
  const essayer = async (slug, f) => {
    try { await f(); } catch (e) { echecs += 1; console.error(masquer(`ÉCHEC ${slug} : ${e.message}`)); }
  };
  const parSlug = new Map(entries.map((e) => [e.slug, e.item]));
  for (const slug of Object.keys(etat)) {
    if (etat[slug].etat === 'incertain') {
      await essayer(slug, () => {
        throw new Error('connexion coupée pendant l\'envoi. Vérifier dans Buffer, puis effacer son entrée de diffusion/tiktok.json si le post n\'y est pas.');
      });
    } else if (etat[slug].etat === 'programmee') {
      await essayer(slug, () => relever(slug, parSlug.get(slug), etat));
    }
  }
  const liste = aProgrammer(entries, etat, now, cfg.horizon_heures);
  if (liste.length) {
    const canal = (await canaux()).find((c) => c.service === 'tiktok' && c.name === cfg.compte);
    if (!canal) throw new Error(`compte TikTok « ${cfg.compte} » non relié à Buffer (voir « comptes »).`);
    if (canal.isDisconnected || canal.isLocked) throw new Error('compte TikTok à reconnecter dans Buffer.');
    for (const e of liste) {
      await essayer(e.slug, async () => {
        await programmer(e, canal, etat);
        log(`→ ${e.slug} programmé sur TikTok @ ${e.item.post_at}`);
      });
    }
  }
  log(`${liste.length} vidéo(s) à transmettre, ${echecs} échec(s).`);
  if (echecs) process.exitCode = 1;
}

async function main([cmd, opt]) {
  if (cmd === 'comptes') {
    for (const c of await canaux()) log(`${c.service} : ${c.name}${c.isDisconnected || c.isLocked ? ' (DÉCONNECTÉ)' : ''}`);
  } else if (cmd === 'synchro' && (!opt || opt === '--dry-run')) await synchro(Boolean(opt));
  else { console.error('Usage : buffer.mjs comptes | synchro [--dry-run]'); process.exitCode = 1; }
}

main(process.argv.slice(2)).catch((e) => {
  console.error(masquer(`ÉCHEC : ${e.message}`));
  process.exitCode = 1;
});
