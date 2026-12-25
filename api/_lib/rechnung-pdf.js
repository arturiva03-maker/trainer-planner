// Erzeugt Rechnungs-PDFs (Design „A“, gewaehlt am 02.12.2026): feine Linien,
// Datum/Uhrzeit grau unter jeder Position, Summenblock, Zahlungskasten mit
// GiroCode, Fusszeile in drei Spalten. Reine Funktion: Daten rein, PDF raus.
// Schrift Helvetica (Standard-PDF-Schrift), daher keine Schriftdatei noetig.
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import QRCode from 'qrcode'

const W = 595.28
const H = 841.89
const L = 56
const R = W - 56
const BOTTOM = 770 // unterste Kante fuer Inhalt, darunter die Fusszeile
const NAVY = rgb(0.05, 0.14, 0.27)
const GRAY = rgb(0.42, 0.45, 0.5)
const LIGHT = rgb(0.9, 0.91, 0.93)
const PALE = rgb(0.965, 0.97, 0.975)
const BLACK = rgb(0.1, 0.1, 0.12)
const NBSP = ' '
const WOCHENTAG = { Montag: 'Mo', Dienstag: 'Di', Mittwoch: 'Mi', Donnerstag: 'Do', Freitag: 'Fr', Samstag: 'Sa', Sonntag: 'So' }

// Spalten der Positionstabelle (rechte Kanten fuer Zahlen)
const C_POS = L
const C_TEXT = L + 24
const C_MENGE = 400
const C_PREIS = 480
const C_BETRAG = R

export function euro(n) {
  return Number(n).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

export function datumDE(iso) {
  if (!iso) return ''
  const [y, m, d] = String(iso).slice(0, 10).split('-')
  return `${d}.${m}.${y}`
}

function mengeDE(n) {
  return Number(n).toLocaleString('de-DE', { maximumFractionDigits: 2 })
}

function einheitKurz(e) {
  return /^stunden?$/i.test(e || '') ? 'Std.' : (e || '')
}

// Rechnungsbetraege aus Brutto-Positionen: Netto aus der Bruttosumme
// zurueckgerechnet, USt = Differenz (wie bisher in lexoffice).
export function summen(positionen, ustSatz) {
  const cents = positionen.reduce((s, p) => s + Math.round(Number(p.gesamt) * 100), 0)
  const brutto = cents / 100
  const netto = Math.round(cents / (1 + ustSatz / 100)) / 100
  const ust = Math.round((brutto - netto) * 100) / 100
  return { brutto, netto, ust }
}

export function giroCode({ name, iban, betrag, verwendung }) {
  return ['BCD', '002', '1', 'SCT', '', name, iban.replace(/\s+/g, ''),
    `EUR${Number(betrag).toFixed(2)}`, '', '', verwendung].join('\n')
}

// "Gruppe 3er Winter 26/27 – Sonntag, 01.11.2026, 12:00–13:00"
//   -> Titel "Gruppe 3er Winter 26/27", Zusatz "So 01.11.2026, 12:00–13:00"
export function positionAufteilen(name) {
  const m = String(name).match(/^(.*) – (Montag|Dienstag|Mittwoch|Donnerstag|Freitag|Samstag|Sonntag), (\d{2}\.\d{2}\.\d{4})(?:, (.*))?$/)
  if (!m) return { titel: String(name), zusatz: '' }
  return { titel: m[1], zusatz: `${WOCHENTAG[m[2]]} ${m[3]}${m[4] ? `, ${m[4]}` : ''}` }
}

function wrap(text, font, size, maxWidth) {
  const out = []
  for (const para of String(text ?? '').split('\n')) {
    let line = ''
    for (const w of para.split(' ')) {
      const test = line ? `${line} ${w}` : w
      if (font.widthOfTextAtSize(test, size) <= maxWidth) { line = test; continue }
      if (line) out.push(line)
      let rest = w
      while (font.widthOfTextAtSize(rest, size) > maxWidth && rest.length > 1) {
        let i = rest.length
        while (i > 1 && font.widthOfTextAtSize(rest.slice(0, i), size) > maxWidth) i--
        out.push(rest.slice(0, i))
        rest = rest.slice(i)
      }
      line = rest
    }
    out.push(line)
  }
  return out
}

/**
 * @param {object} r titel, nummer, kundennummer, rechnungsdatum, leistungVon, leistungBis,
 *   faelligAm, empfaengerZeilen[], einleitung, positionen[{name, beschreibung?, menge, einheit,
 *   preis, gesamt}], ustSatz, brutto, netto, ust, zahlungsaufforderung (bool),
 *   ohneCode? (bool, Zahlungskasten ohne GiroCode), schlusstext?; ohne faelligAm keine Frist
 * @param {object} firma name, inhaber, strasse, plzOrt, tel, email, steuernummer, bank, iban
 * @param {Uint8Array} logoJpg
 */
export async function rechnungPdf(r, firma, logoJpg) {
  const doc = await PDFDocument.create()
  const f = await doc.embedFont(StandardFonts.Helvetica)
  const b = await doc.embedFont(StandardFonts.HelveticaBold)
  const logo = logoJpg ? await doc.embedJpg(logoJpg) : null

  doc.setTitle(`${r.titel} ${r.nummer}`)
  doc.setSubject('')
  doc.setKeywords(['Beleg', r.titel, r.nummer])
  doc.setAuthor(firma.name)
  doc.setCreator(firma.name)
  doc.setProducer(firma.name)
  const created = new Date(`${r.rechnungsdatum}T12:00:00`)
  doc.setCreationDate(created)
  doc.setModificationDate(created)

  const pages = []
  let page
  const t = (s, x, top, { font = f, size = 9.5, color = BLACK } = {}) =>
    page.drawText(String(s), { x, y: H - top - size * 0.9, size, font, color })
  const tr = (s, xr, top, o = {}) => t(s, xr - (o.font || f).widthOfTextAtSize(String(s), o.size || 9.5), top, o)
  const rect = (x, top, w, h, color) => page.drawRectangle({ x, y: H - top - h, width: w, height: h, color })
  const line = (x0, x1, top, color = LIGHT, th = 0.6) =>
    page.drawLine({ start: { x: x0, y: H - top }, end: { x: x1, y: H - top }, thickness: th, color })

  const tabellenKopf = (y) => {
    const o = { size: 7.5, color: GRAY, font: b }
    t('POS.', C_POS, y, o)
    t('LEISTUNG', C_TEXT, y, o)
    tr('MENGE', C_MENGE, y, o)
    tr('PREIS', C_PREIS, y, o)
    tr('BETRAG', C_BETRAG, y, o)
    line(L, R, y + 14, NAVY, 0.8)
    return y + 22
  }

  // Folgeseite: kleine Kopfzeile, Inhalt beginnt oben
  const neueSeite = () => {
    page = doc.addPage([W, H]); pages.push(page)
    t(`${r.titel} ${r.nummer}`, L, 40, { size: 8.5, color: GRAY })
    tr(firma.name, R, 40, { size: 8.5, color: GRAY })
    line(L, R, 56, LIGHT, 0.6)
    return 74
  }

  // ---------------------------------------------------------------- Seite 1: Kopf
  page = doc.addPage([W, H]); pages.push(page)
  if (logo) page.drawImage(logo, { x: L, y: H - 40 - 52, width: 78, height: 52 })
  tr(firma.name, R, 44, { font: b, size: 11, color: NAVY })
  tr(`${firma.strasse}, ${firma.plzOrt}`, R, 62, { size: 8.5, color: GRAY })
  tr(`Tel. ${firma.tel} · ${firma.email}`, R, 74, { size: 8.5, color: GRAY })
  line(L, R, 108, NAVY, 1)

  t(`${firma.name} · ${firma.strasse} · ${firma.plzOrt}`, L, 140, { size: 7, color: GRAY })
  r.empfaengerZeilen.filter(Boolean).forEach((s, i) => t(s, L, 156 + i * 13, { size: 10 }))

  const zeitraum = r.leistungVon
    ? (r.leistungBis && r.leistungBis !== r.leistungVon
      ? `${datumDE(r.leistungVon)} – ${datumDE(r.leistungBis)}`
      : datumDE(r.leistungVon))
    : ''
  const meta = [
    [r.titel === 'Rechnung' ? 'Rechnungsnummer' : 'Nummer', r.nummer],
    [r.titel === 'Rechnung' ? 'Rechnungsdatum' : 'Datum', datumDE(r.rechnungsdatum)],
    ...(zeitraum ? [['Zeitraum', zeitraum]] : []),
    ...(r.kundennummer != null && r.kundennummer !== '' ? [['Kundennummer', String(r.kundennummer)]] : [])
  ]
  meta.forEach(([k, v], i) => {
    t(k, 360, 140 + i * 14, { size: 8.5, color: GRAY })
    tr(v, R, 140 + i * 14, { size: 9.5 })
  })

  t(r.titel, L, 222, { font: b, size: 20, color: NAVY })
  const intro = wrap(r.einleitung || '', f, 9.5, R - L)
  intro.forEach((s, i) => t(s, L, 252 + i * 13, { size: 9.5 }))
  let y = 252 + intro.length * 13 + 14

  // ---------------------------------------------------------------- Positionen
  y = tabellenKopf(y)
  const textBreite = C_MENGE - 60 - C_TEXT
  r.positionen.forEach((p, idx) => {
    const { titel, zusatz } = positionAufteilen(p.name)
    const titelZeilen = wrap(titel, f, 9.5, textBreite)
    const zusatzZeilen = [
      ...(zusatz ? [zusatz] : []),
      ...(p.beschreibung ? wrap(p.beschreibung, f, 8.5, textBreite) : [])
    ]
    const hoehe = titelZeilen.length * 12 + zusatzZeilen.length * 12 + 4
    if (y + hoehe > BOTTOM) {
      y = tabellenKopf(neueSeite())
    }
    t(String(idx + 1), C_POS, y, { color: GRAY })
    titelZeilen.forEach((s, i) => t(s, C_TEXT, y + i * 12))
    zusatzZeilen.forEach((s, i) => t(s, C_TEXT, y + (titelZeilen.length + i) * 12, { size: 8.5, color: GRAY }))
    tr(`${mengeDE(p.menge)} ${einheitKurz(p.einheit)}`.trim(), C_MENGE, y)
    tr(euro(p.preis), C_PREIS, y)
    tr(euro(p.gesamt), C_BETRAG, y)
    y += hoehe
    line(L, R, y - 5)
  })

  // ---------------------------------------------------------------- Summen
  if (y + 60 > BOTTOM) y = neueSeite()
  y += 6
  t('Nettobetrag', 360, y, { size: 9, color: GRAY }); tr(`${euro(r.netto)}${NBSP}€`, R, y, { size: 9 }); y += 14
  t(`${r.brutto < 0 ? '' : 'zzgl. '}USt ${mengeDE(r.ustSatz)}${NBSP}%`, 360, y, { size: 9, color: GRAY })
  tr(`${euro(r.ust)}${NBSP}€`, R, y, { size: 9 }); y += 14
  line(360, R, y + 1, NAVY, 0.8); y += 8
  t('Gesamtbetrag', 360, y, { font: b, size: 11, color: NAVY })
  tr(`${euro(r.brutto)}${NBSP}€`, R, y, { font: b, size: 11, color: NAVY })
  y += 28

  // ---------------------------------------------------------------- Zahlungskasten
  if (r.zahlungsaufforderung && firma.iban && r.brutto > 0) {
    const kasten = r.ohneCode ? 60 : 70
    if (y + kasten > BOTTOM) y = neueSeite()
    rect(L, y, R - L, kasten, PALE)
    const bitte = r.faelligAm
      ? `Bitte überweisen Sie den Betrag bis zum ${datumDE(r.faelligAm)}.`
      : 'Bitte überweisen Sie den Betrag auf folgendes Konto:'
    t(bitte, L + 14, y + 12, { font: b })
    t(`IBAN ${firma.iban} · ${firma.inhaber}`, L + 14, y + 28, { size: 9 })
    t(`Verwendungszweck: ${r.nummer}`, L + 14, y + 41, { size: 9 })
    if (!r.ohneCode) {
      t('Oder einfach den Code mit der Banking-App scannen.', L + 14, y + 54, { size: 8.5, color: GRAY })
      const qr = QRCode.create(giroCode({ name: firma.inhaber, iban: firma.iban, betrag: r.brutto, verwendung: r.nummer }), { errorCorrectionLevel: 'M' })
      const n = qr.modules.size
      const size = 50
      const c = size / n
      const qx = R - 14 - size
      const qTop = y + 10
      for (let row = 0; row < n; row++) {
        for (let col = 0; col < n; col++) {
          if (qr.modules.get(row, col)) rect(qx + col * c, qTop + row * c, c + 0.02, c + 0.02, BLACK)
        }
      }
    }
    y += kasten + 14
  } else if (r.schlusstext) {
    const zeilen = wrap(r.schlusstext, f, 9.5, R - L)
    if (y + zeilen.length * 13 > BOTTOM) y = neueSeite()
    zeilen.forEach((s, i) => t(s, L, y + i * 13))
    y += zeilen.length * 13 + 18
  }

  // ---------------------------------------------------------------- Gruss
  if (y + 36 > BOTTOM) y = neueSeite()
  t('Mit sportlichen Grüßen', L, y)
  t(firma.inhaber, L, y + 26)

  // ---------------------------------------------------------------- Fusszeile auf jeder Seite
  pages.forEach((p, i) => {
    page = p
    line(L, R, 780, LIGHT, 0.6)
    const spalten = [
      [firma.name, firma.strasse, firma.plzOrt],
      [`Tel. und WhatsApp ${firma.tel}`, firma.email],
      [`IBAN ${firma.iban}`, firma.bank, `Steuernummer ${firma.steuernummer}`]
    ]
    const xs = [L, L + 150, L + 290]
    spalten.forEach((col, ci) => col.forEach((s, j) => t(s, xs[ci], 788 + j * 10, { size: 7.5, color: GRAY })))
    if (pages.length > 1) tr(`Seite ${i + 1}/${pages.length}`, R, 818, { size: 7.5, color: GRAY })
  })

  return doc.save()
}
