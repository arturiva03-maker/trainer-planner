"""Legt neue Rechnungs-PDFs aus trainer-planner im lokalen Steuerordner ab.

Einrichtung (einmalig):
    py tools/rechnungen_sync.py --einrichten "<Basisordner>"
      erzeugt einen Zufalls-Token, speichert ihn mit dem Basisordner in
      %APPDATA%\\trainer-planner\\rechnungen-sync.json und legt ihn in die
      Zwischenablage. Den Token in Vercel als RECHNUNG_SYNC_SECRET eintragen.

Laufen lassen (z. B. per Aufgabenplanung):
    py tools/rechnungen_sync.py

Ablage: <Basisordner>\\<Jahr>\\Ausgangsrechnungen\\<Nummer> <Name>.pdf
Jede Datei wird gegen die SHA-256-Pruefsumme aus der Datenbank geprueft,
erst danach wird sie als gesichert gemeldet. Vorhandene Dateien werden nie
ueberschrieben.
"""
import hashlib
import json
import os
import secrets
import subprocess
import sys
import urllib.request
from datetime import datetime
from pathlib import Path

API = 'https://trainer-planner.vercel.app/api/rechnungen?action=sync'
KONFIG = Path(os.environ.get('APPDATA', str(Path.home()))) / 'trainer-planner' / 'rechnungen-sync.json'


def log(text: str) -> None:
    zeile = f'{datetime.now():%Y-%m-%d %H:%M:%S} {text}'
    print(zeile)
    try:
        with open(KONFIG.parent / 'rechnungen-sync.log', 'a', encoding='utf-8') as f:
            f.write(zeile + '\n')
    except OSError:
        pass


def einrichten(basis: str) -> None:
    KONFIG.parent.mkdir(parents=True, exist_ok=True)
    token = secrets.token_urlsafe(32)
    KONFIG.write_text(json.dumps({'token': token, 'basis': basis}, indent=2), encoding='utf-8')
    subprocess.run(['clip'], input=token.encode('ascii'), check=False)
    print(f'Konfiguration gespeichert: {KONFIG}')
    print('Der Token liegt in der Zwischenablage. In Vercel als RECHNUNG_SYNC_SECRET eintragen.')


def anfrage(url: str, token: str, daten: dict | None = None) -> dict:
    req = urllib.request.Request(
        url,
        data=json.dumps(daten).encode() if daten is not None else None,
        method='POST' if daten is not None else 'GET',
        headers={'x-sync-token': token, 'Content-Type': 'application/json'},
    )
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read().decode('utf-8'))


def main() -> int:
    if len(sys.argv) >= 3 and sys.argv[1] == '--einrichten':
        einrichten(sys.argv[2])
        return 0
    if not KONFIG.exists():
        print('Noch nicht eingerichtet, siehe --einrichten.')
        return 1
    konf = json.loads(KONFIG.read_text(encoding='utf-8'))
    basis = Path(konf['basis'])
    if not basis.exists():
        log(f'Basisordner fehlt: {basis}')
        return 1

    antwort = anfrage(API, konf['token'])
    gesichert = []
    for r in antwort.get('rechnungen', []):
        ziel_ordner = basis / r['jahr'] / 'Ausgangsrechnungen'
        ziel_ordner.mkdir(parents=True, exist_ok=True)
        ziel = ziel_ordner / r['datei']
        with urllib.request.urlopen(r['url'], timeout=60) as f:
            inhalt = f.read()
        if hashlib.sha256(inhalt).hexdigest() != r['sha256']:
            log(f'Prüfsumme stimmt nicht, übersprungen: {r["datei"]}')
            continue
        if ziel.exists():
            if hashlib.sha256(ziel.read_bytes()).hexdigest() == r['sha256']:
                gesichert.append(r['id'])
                continue
            log(f'Andere Datei gleichen Namens vorhanden, nicht überschrieben: {ziel}')
            continue
        ziel.write_bytes(inhalt)
        log(f'Abgelegt: {ziel}')
        gesichert.append(r['id'])

    if gesichert:
        best = anfrage(API, konf['token'], {'ids': gesichert})
        log(f'{best.get("bestaetigt", 0)} Rechnung(en) als gesichert gemeldet.')
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except Exception as e:  # Aufgabenplanung: Fehler ins Log, nicht still verschlucken
        log(f'Fehler: {e}')
        sys.exit(1)
