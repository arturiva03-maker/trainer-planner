"""Legt neue Rechnungs-PDFs aus trainer-planner im lokalen Steuerordner ab.

Einrichtung (einmalig):
    py tools/rechnungen_sync.py --einrichten "<Basisordner>"
      erzeugt einen Zufalls-Token, speichert ihn mit dem Basisordner in
      %APPDATA%\\trainer-planner\\rechnungen-sync.json und legt ihn in die
      Zwischenablage. Den Token in Vercel als RECHNUNG_SYNC_SECRET eintragen.

Laufen lassen (z. B. per Aufgabenplanung):
    py tools/rechnungen_sync.py

Ablage: <Basisordner>\\<Jahr>\\Ausgangsrechnungen\\<Offen|Bezahlt|Storniert>\\<Nummer> <Name>.pdf
Aendert sich der Status in trainer-planner, wird die Datei beim naechsten Lauf
in den passenden Ordner verschoben.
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


STATUS_ORDNER = ('Offen', 'Bezahlt', 'Storniert')


def sha(pfad: Path) -> str:
    return hashlib.sha256(pfad.read_bytes()).hexdigest()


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
    token = konf['token']

    liste = anfrage(API, token).get('rechnungen', [])
    fehlend = []
    neu_gesichert = []
    for r in liste:
        wurzel = basis / r['jahr'] / 'Ausgangsrechnungen'
        ziel = wurzel / r['ordner'] / r['datei']
        if ziel.exists():
            if sha(ziel) == r['sha256'] and not r['gesichert']:
                neu_gesichert.append(r['id'])
            continue
        # Liegt die Datei schon in einem anderen Statusordner? Dann verschieben.
        vorhanden = [wurzel / o / r['datei'] for o in STATUS_ORDNER if o != r['ordner']] + [wurzel / r['datei']]
        treffer = next((v for v in vorhanden if v.exists() and sha(v) == r['sha256']), None)
        if treffer:
            ziel.parent.mkdir(parents=True, exist_ok=True)
            treffer.replace(ziel)
            log(f'Verschoben nach {r["ordner"]}: {r["datei"]}')
            if not r['gesichert']:
                neu_gesichert.append(r['id'])
            continue
        fehlend.append(r)

    if fehlend:
        links = anfrage(API, token, {'links': [r['id'] for r in fehlend]}).get('links', {})
        for r in fehlend:
            url = links.get(r['id'])
            if not url:
                log(f'Kein Download-Link für {r["datei"]}')
                continue
            with urllib.request.urlopen(url, timeout=60) as f:
                inhalt = f.read()
            if hashlib.sha256(inhalt).hexdigest() != r['sha256']:
                log(f'Prüfsumme stimmt nicht, übersprungen: {r["datei"]}')
                continue
            ziel = basis / r['jahr'] / 'Ausgangsrechnungen' / r['ordner'] / r['datei']
            ziel.parent.mkdir(parents=True, exist_ok=True)
            if ziel.exists():
                log(f'Andere Datei gleichen Namens vorhanden, nicht überschrieben: {ziel}')
                continue
            ziel.write_bytes(inhalt)
            log(f'Abgelegt: {ziel}')
            neu_gesichert.append(r['id'])

    if neu_gesichert:
        best = anfrage(API, token, {'ids': neu_gesichert})
        log(f'{best.get("bestaetigt", 0)} Rechnung(en) als gesichert gemeldet.')
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except Exception as e:  # Aufgabenplanung: Fehler ins Log, nicht still verschlucken
        log(f'Fehler: {e}')
        sys.exit(1)
