// Essais contre un faux Buffer local : rien ne sort de l'ordinateur.
import http from 'node:http';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const RACINE = dirname(dirname(fileURLToPath(import.meta.url)));
const T = mkdtempSync(join(tmpdir(), 'buffer-'));
for (const p of ['src', 'config.json']) cpSync(join(RACINE, p), join(T, p), { recursive: true });
for (const d of ['file', 'diffusion']) mkdirSync(join(T, d));
const cfg = JSON.parse(readFileSync(join(T, 'config.json'), 'utf8'));
const reseaux = (...noms) => writeFileSync(join(T, 'config.json'), JSON.stringify(
  Object.fromEntries(Object.entries(cfg).filter(([k]) => !['tiktok', 'youtube'].includes(k) || noms.includes(k)))));

let posts = []; let retires = []; let envois = 0; let mode = ''; let statut = 'scheduled';
const srv = http.createServer(async (req, res) => {
  const bouts = []; for await (const b of req) bouts.push(b);
  const corps = Buffer.concat(bouts);
  const rendre = (o, code = 200) => { res.writeHead(code); res.end(JSON.stringify(o)); };
  if (req.url === '/v.mp4') { res.writeHead(200); return res.end(Buffer.alloc(5000)); }
  assert.equal(req.headers.authorization, 'Bearer cle-essai');
  if (req.url === '/uploads') {
    assert.equal(Number(req.headers['upload-length']), corps.length);
    envois += 1; return rendre({ id: 'a1', status: 'processing' });
  }
  const { query: q, variables: v } = JSON.parse(corps);
  let d;
  if (q.includes('organizations')) d = { account: { organizations: [{ id: 'o1', name: 'x' }] } };
  else if (q.includes('channels(')) d = { channels: [{ id: 'c1', name: mode === 'autre' ? 'jeu' : 'histoviz', service: 'tiktok', isDisconnected: false, isLocked: false },
    { id: 'y1', name: 'HistoViz', service: 'youtube', isDisconnected: false, isLocked: false }] };
  else if (q.includes('assets(')) d = { assets: { edges: [{ node: { id: 'a1', status: 'ready' } }] } };
  else if (q.includes('createPost')) {
    if (mode === 'refus') d = { createPost: { message: 'limite' } };
    else if (mode === 'suspendu') d = { createPost: { message: 'Automatic publishing to YouTube is not available on the Free plan right now.' } };
    else { posts.push(v.i); if (mode === 'coupure') return req.socket.destroy(); d = { createPost: { post: { id: `p${posts.length}` } } }; }
  } else if (q.includes('deletePost')) { retires.push(v.i.id); d = { deletePost: { __typename: 'DeletePostSuccess' } }; }
  else d = { post: { status: statut, externalLink: statut === 'sent' ? 'https://lien' : null, error: statut === 'error' ? { message: 'non' } : null } };
  return rendre({ data: d });
});
await new Promise((r) => { srv.listen(0, '127.0.0.1', r); });
const base = `http://127.0.0.1:${srv.address().port}`;

const dans = (h) => new Date(Date.now() + h * 3600e3).toISOString();
const item = (slug, plus = {}) => writeFileSync(join(T, 'file', `${slug}.json`), JSON.stringify({
  slug, statut: 'programmé', post_at: dans(24), media: { mp4_url: `${base}/v.mp4` },
  caption: 'Titre 🇫🇷\n\nLong texte.\n\n#a #b #c #d #e #f', ...plus,
}));
const etat = (n = 'tiktok') => JSON.parse(readFileSync(join(T, 'diffusion', `${n}.json`), 'utf8'));
const neuf = () => {
  rmSync(join(T, 'file'), { recursive: true }); mkdirSync(join(T, 'file'));
  writeFileSync(join(T, 'diffusion', 'tiktok.json'), '{}');
  rmSync(join(T, 'diffusion', 'youtube.json'), { force: true }); reseaux('tiktok');
  posts = []; retires = []; envois = 0; mode = ''; statut = 'scheduled';
};
const lance = (...a) => new Promise((ok) => {
  const p = spawn(process.execPath, [join(T, 'src', 'buffer.mjs'), ...a], {
    env: { ...process.env, BUFFER_API_KEY: 'cle-essai', BUFFER_API: `${base}/`, BUFFER_ENVOI: `${base}/uploads`, BUFFER_PAUSE: '1' },
  });
  let s = ''; p.stdout.on('data', (b) => { s += b; }); p.stderr.on('data', (b) => { s += b; });
  p.on('close', (code) => ok({ code, s }));
});
const essai = async (nom, f) => { neuf(); await f(); console.log(`ok   ${nom}`); };

try {
  await essai('programme à la bonne date, texte court, sans doublon au run suivant', async () => {
    const d = dans(24); item('a', { post_at: d });
    const r = await lance('synchro'); assert.equal(r.code, 0, r.s);
    assert.equal(posts[0].dueAt, d); assert.equal(posts[0].text, 'Titre 🇫🇷\n\n#a #b #c #d #e');
    assert.equal(posts[0].schedulingType, 'automatic'); assert.equal(etat().a.etat, 'programmee');
    await lance('synchro'); assert.equal(posts.length, 1);
  });
  await essai('ignore passé, trop loin, bloqué, abandonné, pas programmé', async () => {
    item('a', { post_at: dans(-1) }); item('b', { post_at: dans(60) }); item('c', { bloque: 'x' });
    item('d', { abandonne: true }); item('e', { statut: 'prêt' });
    const r = await lance('synchro'); assert.equal(r.code, 0, r.s); assert.equal(posts.length, 0);
  });
  await essai('essai à blanc : aucun envoi', async () => {
    item('a'); const r = await lance('synchro', '--dry-run');
    assert.match(r.s, /PARTIRAIT a/); assert.equal(envois + posts.length, 0);
  });
  await essai('caption_tiktok prime', async () => {
    item('a', { caption_tiktok: 'Court #x' }); await lance('synchro'); assert.equal(posts[0].text, 'Court #x');
  });
  await essai('date déplacée : retiré puis reprogrammé', async () => {
    item('a'); await lance('synchro'); const d = dans(30); item('a', { post_at: d });
    await lance('synchro'); assert.deepEqual(retires, ['p1']); assert.equal(posts[1].dueAt, d);
  });
  await essai('item bloqué : retiré, pas reprogrammé', async () => {
    item('a'); await lance('synchro'); item('a', { bloque: 'x' });
    await lance('synchro'); assert.deepEqual(retires, ['p1']); assert.equal(posts.length, 1);
  });
  await essai('publié : lien noté, jamais republié même si la date bouge', async () => {
    item('a'); await lance('synchro'); statut = 'sent'; item('a', { post_at: dans(30) });
    await lance('synchro'); await lance('synchro');
    assert.equal(etat().a.lien, 'https://lien'); assert.equal(posts.length, 1); assert.equal(retires.length, 0);
  });
  await essai('erreur TikTok : run rouge, pas de nouvel envoi', async () => {
    item('a'); await lance('synchro'); statut = 'error';
    const r = await lance('synchro'); assert.equal(r.code, 1); assert.equal(etat().a.erreur, 'non'); assert.equal(posts.length, 1);
  });
  await essai('coupure pendant l\'envoi : incertain, pas de doublon', async () => {
    item('a'); mode = 'coupure'; await lance('synchro'); assert.equal(etat().a.etat, 'incertain');
    mode = ''; const n = posts.length; const r = await lance('synchro'); assert.equal(r.code, 1); assert.equal(posts.length, n);
  });
  await essai('refus de Buffer : retenté au run suivant', async () => {
    item('a'); mode = 'refus'; const r = await lance('synchro'); assert.equal(r.code, 1); assert.deepEqual(etat(), {});
    mode = ''; await lance('synchro'); assert.equal(posts.length, 1);
  });
  await essai('autre compte TikTok : refusé', async () => {
    item('a'); mode = 'autre'; const r = await lance('synchro'); assert.equal(r.code, 1); assert.equal(envois + posts.length, 0);
  });
  await essai('YouTube : titre, description entière, Short public, état à part', async () => {
    reseaux('youtube'); item('a', { caption: 'Titre <b> 🇫🇷\n\nLong texte.\n\n#a #b' });
    const r = await lance('synchro'); assert.equal(r.code, 0, r.s);
    assert.equal(posts[0].channelId, 'y1'); assert.equal(posts[0].text, 'Titre b 🇫🇷\n\nLong texte.\n\n#a #b');
    assert.deepEqual(posts[0].metadata.youtube, { title: 'Titre b 🇫🇷', categoryId: '27', type: 'short', privacy: 'public', madeForKids: false });
    assert.equal(etat('youtube').a.etat, 'programmee'); assert.deepEqual(etat(), {});
  });
  await essai('YouTube : titre trop long coupé à 100 signes', async () => {
    reseaux('youtube'); item('a', { caption: 'mot '.repeat(40) }); await lance('synchro');
    assert.ok(posts[0].metadata.youtube.title.length <= 100); assert.match(posts[0].metadata.youtube.title, /mot…$/);
  });
  await essai('YouTube suspendu par Buffer : un seul essai, run vert, repart tout seul', async () => {
    reseaux('youtube'); item('a'); item('b'); mode = 'suspendu';
    const r = await lance('synchro'); assert.equal(r.code, 0, r.s); assert.match(r.s, /suspendue/);
    assert.equal(envois, 1); assert.deepEqual(etat('youtube'), {});
    mode = ''; await lance('synchro'); assert.equal(posts.length, 2);
  });
  await essai('les deux réseaux : un envoi chacun, TikTok sans metadata', async () => {
    reseaux('tiktok', 'youtube'); item('a'); const r = await lance('synchro'); assert.equal(r.code, 0, r.s);
    assert.deepEqual(posts.map((p) => p.channelId), ['c1', 'y1']); assert.equal(posts[0].metadata, undefined);
    await lance('synchro'); assert.equal(posts.length, 2);
  });
  await essai('TikTok en panne : YouTube part quand même, run rouge', async () => {
    reseaux('tiktok', 'youtube'); item('a'); mode = 'autre'; const r = await lance('synchro');
    assert.equal(r.code, 1); assert.deepEqual(posts.map((p) => p.channelId), ['y1']);
  });
  console.log('Tous les essais passent.');
} finally { srv.close(); rmSync(T, { recursive: true }); }
