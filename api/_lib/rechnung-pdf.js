// Erzeugt Rechnungs-PDFs im Layout der bisherigen lexoffice-Rechnungen
// (vermessen an RE-202611-1569 und RE-202611-1572). Reine Funktion:
// Daten rein, PDF-Bytes raus. Schrift Helvetica (Standard-PDF-Schrift,
// metrisch gleich Arial), daher keine Schriftdatei noetig.
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import QRCode from 'qrcode'

const W = 595.92
const H = 841.92
const LEFT = 71.1
const RIGHT = 539.0
const LIMIT = 685 // unterste Kante fuer Tabellenzeilen und Textbloecke (wie lexoffice)
const CONT_TOP_TABLE = 28.5
const CONT_TOP_TEXT = 43.8
const ASC = 0.905 // Arial/Helvetica-Ascender: Baseline = Oberkante + ASC * Groesse

// Tabellenspalten (x der senkrechten Linien)
const COL = [71.1, 103.6, 328.3, 374.8, 421.9, 468.4, 538.5]
const PAD = 5.1
const LINE = 0.5
const GRAY_FILL = rgb(0.9333, 0.9333, 0.9333)
const GRAY_BOX = rgb(0.8, 0.8, 0.8)
const GRAY_MARK = rgb(0.502, 0.502, 0.502)
const BLACK = rgb(0, 0, 0)
const NBSP = ' '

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

// Bricht Text auf eine Breite um (Woerter, notfalls hart).
function wrap(text, font, size, maxWidth) {
  const out = []
  for (const para of String(text ?? '').split('\n')) {
    const words = para.split(' ')
    let line = ''
    for (const w of words) {
      const test = line ? `${line} ${w}` : w
      if (font.widthOfTextAtSize(test, size) <= maxWidth) { line = test; continue }
      if (line) out.push(line)
      // Einzelnes Wort laenger als die Zeile: hart trennen
      let rest = w
      while (font.widthOfTextAtSize(rest, size) > maxWidth) {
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

// Rechnungsbetraege aus Brutto-Positionen wie lexoffice: Netto aus der
// Bruttosumme zurueckgerechnet, USt = Differenz.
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

/**
 * @param {object} r
 *  titel, nummer, kundennummer, rechnungsdatum, leistungVon, leistungBis, faelligAm,
 *  empfaengerZeilen[], einleitung, positionen[{name, beschreibung?, menge, einheit, preis, gesamt}],
 *  ustSatz, brutto, netto, ust, zahlungsaufforderung (bool), schlusstext?
 * @param {object} firma name, inhaber, strasse, plzOrt, tel, email, steuernummer, bank, iban
 * @param {Uint8Array} logoJpg
 */
export async function rechnungPdf(r, firma, logoJpg) {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const bold = await doc.embedFont(StandardFonts.HelveticaBold)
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
  const newPage = () => { page = doc.addPage([W, H]); pages.push(page); return page }

  // Zeichnen mit Oberkanten-Koordinaten (wie vermessen)
  const text = (s, x, top, { f = font, size = 10, color = BLACK } = {}) =>
    page.drawText(s, { x, y: H - (top + ASC * size), size, font: f, color })
  const textR = (s, xRight, top, opts = {}) => {
    const f = opts.f || font; const size = opts.size || 10
    text(s, xRight - f.widthOfTextAtSize(s, size), top, opts)
  }
  const textC = (s, xCenter, top, opts = {}) => {
    const f = opts.f || font; const size = opts.size || 10
    text(s, xCenter - f.widthOfTextAtSize(s, size) / 2, top, opts)
  }
  const fillRect = (x0, top, x1, bottom, color = BLACK) =>
    page.drawRectangle({ x: x0, y: H - bottom, width: x1 - x0, height: bottom - top, color })
  const hLine = (x0, x1, y) => fillRect(x0, y, x1, y + LINE)
  const vLine = (x, top, bottom) => fillRect(x, top, x + LINE, bottom)

  // ---------------------------------------------------------------- Seite 1: Kopf
  newPage()
  if (logo) page.drawImage(logo, { x: 71.1, y: H - 110.6, width: 123.1, height: 82.1 })
  textR(r.titel, RIGHT, 28.2, { size: 14.2 })

  const meta = [
    ['Rechnungsnr.:', r.nummer],
    ['Kundennr.:', r.kundennummer != null ? String(r.kundennummer) : ''],
    ['Datum:', datumDE(r.rechnungsdatum)]
  ]
  if (r.leistungVon) {
    meta.push(['Leistungszeitraum:', datumDE(r.leistungVon)])
  }
  let my = 51.5
  for (const [label, value] of meta) {
    if (!value && label === 'Kundennr.:') continue
    // Wert rechtsbuendig; Label endet bei 463,3 oder knapp vor einem langen Wert
    const valueStart = RIGHT - font.widthOfTextAtSize(value, 10)
    textR(label, Math.min(463.3, valueStart - 0.6), my)
    textR(value, RIGHT, my)
    my += 14
  }
  if (r.leistungVon && r.leistungBis && r.leistungBis !== r.leistungVon) {
    textR(`bis ${datumDE(r.leistungBis)}`, RIGHT, my)
  }

  const absender = [firma.name, firma.strasse, firma.plzOrt, `Tel.: ${firma.tel}`, firma.email]
  absender.forEach((s, i) => textR(s, RIGHT, 135.6 + i * 14))

  // Ruecksendeangabe, Linie, Empfaenger
  const ruecksende = wrap(`${firma.name}, ${firma.strasse}, ${firma.plzOrt}`, font, 7.84, 241)
  ruecksende.forEach((s, i) => text(s, 70.6, 141.5 + i * 8.5, { size: 7.84 }))
  fillRect(70.6, 158.6, 311.8, 159.1)
  r.empfaengerZeilen.filter(Boolean).forEach((s, i) => text(s, 70.6, 170.6 + i * 12))

  // Falzmarken
  fillRect(13.0, 297.8, 23.0, 298.3, GRAY_MARK)
  fillRect(13.0, 596.0, 23.0, 596.5, GRAY_MARK)

  // Einleitung
  const intro = wrap(r.einleitung || '', font, 10, RIGHT - LEFT)
  intro.forEach((s, i) => text(s, LEFT, 278.2 + i * 14))
  let y = 278.2 + Math.max(intro.length - 1, 0) * 14 + 27.6

  // ---------------------------------------------------------------- Tabelle
  const kopfzeile = () => {
    const top = y, bottom = y + 25
    hLine(COL[0], COL[6] + LINE, top)
    hLine(COL[0], COL[6] + LINE, bottom - LINE)
    COL.forEach((x) => vLine(x, top, bottom))
    const t = top + 6.9
    text('Pos.', 77.1, t, { f: bold })
    text('Bezeichnung', 109.3, t, { f: bold })
    textR('Menge', COL[3] - PAD, t, { f: bold })
    textR('Einheit', COL[4] - PAD, t, { f: bold })
    textR(`Preis${NBSP}€`, COL[5] - PAD, t, { f: bold })
    textR(`Gesamt${NBSP}€`, COL[6] - PAD, t, { f: bold })
    y = bottom
  }
  const summenzeile = (label, betrag, { hoehe = 24.6, grau = false, oben = 7 } = {}) => {
    const top = y, bottom = y + hoehe
    if (grau) fillRect(COL[0] + LINE, top, COL[6], bottom, GRAY_FILL)
    hLine(COL[0], COL[6] + LINE, top)
    hLine(COL[0], COL[6] + LINE, bottom - LINE)
    vLine(COL[0], top, bottom); vLine(COL[5], top, bottom); vLine(COL[6], top, bottom)
    text(label, 76.6, top + oben, { f: bold })
    textR(euro(betrag), COL[6] - PAD, top + oben, { f: bold })
    y = bottom
  }
  const zeilenHoehe = (lines) => 10.4 + lines * 14.05

  kopfzeile()
  let laufsumme = 0
  r.positionen.forEach((p, idx) => {
    const nameLines = wrap(p.name, bold, 10, COL[2] - PAD - 109.3)
    const descLines = p.beschreibung ? wrap(p.beschreibung, font, 10, COL[2] - PAD - 109.3) : []
    const h = zeilenHoehe(nameLines.length + descLines.length)
    if (y + h + 24.6 > LIMIT) {
      summenzeile('Zwischensumme', laufsumme)
      newPage(); y = CONT_TOP_TABLE
      kopfzeile()
      summenzeile('Übertrag', laufsumme)
    }
    const top = y, bottom = y + h
    hLine(COL[0], COL[6] + LINE, bottom - LINE)
    COL.forEach((x) => vLine(x, top, bottom))
    const t = top + 6.4
    textC(String(idx + 1), (COL[0] + LINE + COL[1]) / 2, t)
    nameLines.forEach((s, i) => text(s, 109.3, t + i * 14.05, { f: bold }))
    descLines.forEach((s, i) => text(s, 109.3, t + (nameLines.length + i) * 14.05))
    textR(mengeDE(p.menge), COL[3] - PAD, t)
    textR(p.einheit || '', COL[4] - PAD, t)
    textR(euro(p.preis), COL[5] - PAD, t)
    textR(euro(p.gesamt), COL[6] - PAD, t)
    laufsumme = Math.round((laufsumme + Number(p.gesamt)) * 100) / 100
    y = bottom
  })
  if (y + 29.5 > LIMIT) {
    summenzeile('Zwischensumme', laufsumme)
    newPage(); y = CONT_TOP_TABLE
    kopfzeile()
    summenzeile('Übertrag', laufsumme)
  }
  summenzeile('Gesamtbetrag*', r.brutto, { hoehe: 29.5, grau: true, oben: 9 })

  // ---------------------------------------------------------------- Schlussblock
  const block = []
  block.push([0, `* Im Gesamtbetrag von ${euro(r.brutto)}${NBSP}€ (Netto: ${euro(r.netto)}${NBSP}€) sind USt ${mengeDE(r.ustSatz)}${NBSP}% (${euro(r.ust)}${NBSP}€) enthalten.`])
  if (r.zahlungsaufforderung) {
    block.push([24, `Bitte überweisen Sie den Betrag auf das unten angegebene Konto bis zum ${datumDE(r.faelligAm)}`])
    block.push([19, 'Mit sportlichen Grüßen'])
  } else {
    block.push([24, r.schlusstext || 'Mit sportlichen Grüßen'])
  }
  block.push([28, firma.inhaber])
  // Textzeilen ggf. umbrechen und Hoehe bestimmen
  const zeilen = []
  let off = 0
  block.forEach(([abstand, s], i) => {
    off += i === 0 ? 0 : abstand
    const parts = wrap(s, font, 10, RIGHT - LEFT)
    parts.forEach((p, j) => zeilen.push([off + j * 14, p]))
    off += (parts.length - 1) * 14
  })
  let blockTop = y + 11.5
  if (blockTop + off + 11.2 > LIMIT) { newPage(); blockTop = CONT_TOP_TEXT }
  zeilen.forEach(([o, s]) => text(s, LEFT, blockTop + o))
  let after = blockTop + off + 11.2

  // Ueberweisen per Code
  if (r.zahlungsaufforderung && firma.iban && r.brutto > 0) {
    let boxTop = after + 16.7
    if (boxTop + 58 > LIMIT) { newPage(); boxTop = CONT_TOP_TEXT }
    const bw = 226.2, bh = 58, rad = 4
    page.drawSvgPath(
      `M ${rad} 0 H ${bw - rad} Q ${bw} 0 ${bw} ${rad} V ${bh - rad} Q ${bw} ${bh} ${bw - rad} ${bh} ` +
      `H ${rad} Q 0 ${bh} 0 ${bh - rad} V ${rad} Q 0 0 ${rad} 0 Z`,
      { x: 71.3, y: H - boxTop, borderColor: GRAY_BOX, borderWidth: 0.5 }
    )
    text('Überweisen per Code', 79.1, boxTop + 9.2, { f: bold })
    text('Ganz bequem Code mit der', 79.1, boxTop + 23.2)
    text('Banking-App scannen.', 79.1, boxTop + 37.2)
    const qr = QRCode.create(giroCode({
      name: firma.inhaber, iban: firma.iban, betrag: r.brutto, verwendung: r.nummer
    }), { errorCorrectionLevel: 'M' })
    const n = qr.modules.size
    const size = 42.5
    const cell = size / n
    const qx = 247.2, qTop = boxTop + 7.7
    for (let row = 0; row < n; row++) {
      for (let col = 0; col < n; col++) {
        if (qr.modules.get(row, col)) {
          page.drawRectangle({ x: qx + col * cell, y: H - (qTop + (row + 1) * cell), width: cell + 0.02, height: cell + 0.02, color: BLACK })
        }
      }
    }
  }

  // ---------------------------------------------------------------- Fusszeile auf jeder Seite
  pages.forEach((p, i) => {
    page = p
    fillRect(71.1, 778.2, RIGHT, 778.7)
    text(`Steuernummer: ${firma.steuernummer}`, 71.1, 783.6, { size: 7.84 })
    ;[firma.inhaber, firma.bank, `IBAN: ${firma.iban}`].forEach((s, j) => text(s, 312.5, 783.6 + j * 8.5, { size: 7.84 }))
    textC(`Seite ${i + 1}/${pages.length}`, 305, 814.1, { size: 7.84 })
  })

  return doc.save()
}
