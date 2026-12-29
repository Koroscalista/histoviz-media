# -*- coding: utf-8 -*-
"""Prépare les images des vidéos qui attendent la relecture extérieure.

Runner A relit chaque vidéo avant de la programmer, mais sa session cloud n'accède pas forcément aux
Releases. Ce script, lancé par render-host, découpe les vidéos en attente dans un dossier ; le
workflow le pousse sur la branche `relecture`, remplacée à chaque fois (un seul commit, jamais
d'historique d'images, rien sur `main`).

    python3 images_a_relire.py --file-dir <file> --moteur <stathisto> --sortie <dossier>
"""
import argparse
import json
import subprocess
import sys
from pathlib import Path

ATTENTE = ("produit", "prêt à publier")


def a_relire(file_dir, force=""):
    for p in sorted(Path(file_dir).glob("*.json")):
        it = json.loads(p.read_text(encoding="utf-8"))
        url = (it.get("media") or {}).get("mp4_url")
        if url and force and it["slug"] == force:
            yield it["slug"], url
        elif (it.get("statut") in ATTENTE and url and not it.get("abandonne")
                and not it.get("bloque") and (it.get("relecture") or {}).get("verdict") != "ok"):
            yield it["slug"], url


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--file-dir", required=True)
    ap.add_argument("--moteur", required=True)
    ap.add_argument("--sortie", required=True)
    ap.add_argument("--slug", default="", help="ajouter ce slug, quel que soit son statut")
    a = ap.parse_args()
    outil = Path(a.moteur) / "tools" / "images_relecture.py"
    faits = 0
    for slug, url in a_relire(a.file_dir, a.slug):
        r = subprocess.run([sys.executable, str(outil), url, str(Path(a.sortie) / slug)])
        if r.returncode:
            print(f"{slug} : images impossibles, vidéo ignorée", file=sys.stderr)
            continue
        faits += 1
    print(f"{faits} vidéo(s) à relire")


if __name__ == "__main__":
    main()
