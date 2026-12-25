# Rechnungsmodul (eigene Rechnungen statt lexoffice)

Stand 02.12.2026. Gilt nur für Arturs Account. Zlatan schreibt seine
Rechnungen weiter über die lexoffice-API (`api/lexoffice.js`), daran ändert sich nichts.

## Ziel

Rechnungen für Einzelkunden entstehen in trainer-planner, sehen aus wie die bisherigen
lexoffice-Rechnungen, gehen per Mail an den Kunden und liegen als PDF in
`Steuer\2 Einzelunternehmen\<Jahr>\Ausgangsrechnungen\` auf dem Laptop. lexoffice läuft danach
im kleinsten Tarif nur noch für Bankumsätze und Eingangsbelege.

## Buchhalterische Regeln

- Einzelunternehmen, EÜR, **Istversteuerung**: USt und Einnahme entstehen bei Zahlungseingang.
  Zahlungen werden in lexoffice als „Einnahmen 19 %“ gebucht, Rechnungsnummer in der Notiz.
  Ausgangsrechnungen werden nicht als Beleg in lexoffice hochgeladen.
- **Nummernkreis** lückenlos und eindeutig: `RE-JJJJMM-NNNN`, NNNN läuft über alle Monate weiter,
  nahtlos ab der letzten lexoffice-Nummer. Vergabe nur über die Datenbankfunktion
  `naechste_rechnungsnummer()` (atomar). Platzmiete-Rechnungen ziehen ihre Nummer aus demselben
  Zähler.
- **Unveränderbar**: Eine erzeugte Rechnung wird nicht mehr geändert oder gelöscht. Änderbar
  sind nur Status, Bezahlt-Datum und Versandvermerke. Korrektur nur per Stornorechnung (eigene
  Nummer, negative Beträge, Verweis auf die Ursprungsrechnung) und neuer Rechnung.
- **Aufbewahrung**: PDF im privaten Storage-Bucket `rechnungen` plus Kopie auf dem Laptop. Die
  SHA-256-Prüfsumme jedes PDFs steht in der Tabelle.
- Pflichtangaben wie bisher: Name und Anschrift beider Seiten, Steuernummer, Rechnungsdatum,
  Rechnungsnummer, Leistungszeitraum, Menge und Art der Leistung, Entgelt, Steuersatz und
  Steuerbetrag (bisher als Fußnote „Im Gesamtbetrag … sind USt 19 % … enthalten“).

## Teile

1. **Datenbank** (SQL im Supabase-Studio):
   - `kunden`: Rechnungsempfänger (aus lexoffice übernommen, inkl. Kundennummer).
   - `spieler.kunde_id`: Verknüpfung Spieler → Kunde (ersetzt `lexoffice_contact_id` für Artur).
   - `rechnungen`: Kopf, Empfänger-Snapshot, Positionen, Summen, Status, PDF-Pfad, Prüfsumme.
   - `rechnung_zaehler` + Funktion `naechste_rechnungsnummer()`.
   - Trigger gegen Änderung/Löschung erzeugter Rechnungen.
2. **API** `api/rechnungen.js` (Vercel):
   - `erstellen`: Nummer ziehen, PDF bauen (pdf-lib, Liberation Sans als Arial-Ersatz,
     Logo, GiroCode), speichern, optional per Gmail-SMTP senden.
   - `erneut-senden` (Zahlungserinnerung), `stornieren`, `bezahlt`.
   - `sync` (mit Token) für das Laptop-Skript.
   - `kontakte-import`: einmalig alle lexoffice-Kontakte nach `kunden` (solange XL läuft).
3. **Oberfläche**: Rechnungsdialog für Artur mit Kundenauswahl aus `kunden`, Einleitungstext,
   Stundenauswahl wie bisher, Schalter „per Mail senden“ oder „nur PDF“ (WhatsApp-Fälle).
   Rechnungsliste mit Status, PDF, erneut senden, stornieren.
4. **Laptop-Ablage**: Skript holt neue PDFs über `sync` und legt sie in
   `Steuer\2 Einzelunternehmen\<Jahr>\Ausgangsrechnungen\RE-JJJJMM-NNNN Nachname.pdf`
   (Aufgabenplanung, stündlich und bei Anmeldung).
5. **Platzmiete**: lokales Skript, gleiche PDF-Erzeugung und gleicher Zähler, kein Mailversand.

## Sonderfälle

Kundenbezogene Sonderfälle (ohne Namen auf der Rechnung, nur PDF statt Mail, keine Rechnung)
stehen nur in der lokalen Memory, nicht in diesem öffentlichen Repo. Technisch nötig sind:
Schalter „nur PDF, nicht mailen“ und „Spielername weglassen“ pro Rechnung. Geschwister mit
gemeinsamem Kunden bekommen je eine eigene Rechnung.

**Dieses Repo ist öffentlich.** Keine Kundennamen, Adressen, Bankdaten oder Steuernummern ins
Repo schreiben. Firmendaten für den Rechnungskopf liegen in der Tabelle `rechnung_einstellungen`.

## Test

Testrechnungen laufen mit eigenem Präfix `TEST-` und eigenem Zähler und gehen nur an Arturs
Adresse. Der echte Zähler wird erst bei der Umstellung auf die letzte lexoffice-Nummer gesetzt.

## Umstellung (erledigt 02.12.2026)

Kontakte übernommen, echter Zähler auf die letzte lexoffice-Nummer gesetzt, lexoffice-Knopf für Artur
entfernt, lexoffice auf den kleinsten Tarif gestuft. Laptop-Ablage mit Unterordnern Offen, Bezahlt,
Storniert (`tools/rechnungen_sync.py`, Aufgabenplanung stündlich). Rechnungsdesign: feine Linien,
Zahlungskasten mit GiroCode (`api/_lib/rechnung-pdf.js`), per API mit
`ohne_code: true` auch ohne, mit `ohne_frist: true` ohne Zahlungsziel.

## E-Rechnung

Für Rechnungen an Firmen ist ab 2028 eine E-Rechnung Pflicht (ZUGFeRD/XRechnung). Das wird vor
2028 nachgerüstet (PDF/A-3 mit eingebettetem XML); 2027 reicht das PDF.
