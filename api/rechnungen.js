// Eigene Rechnungen (statt lexoffice) – siehe docs/rechnungsmodul.md.
// Alle Datenbank- und Speicherzugriffe laufen mit dem Login des Nutzers, also
// unter RLS. Nur die Laptop-Ablage (action=sync) nutzt den Service-Key und ist
// mit einem eigenen Token geschuetzt.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import nodemailer from 'nodemailer'
import { rechnungPdf, summen, euro, datumDE } from './_lib/rechnung-pdf.js'

const SUPABASE_URL = 'https://eeeuushhiubuqesevlzt.supabase.co'
const SUPABASE_KEY = 'sb_publishable_zuOjODCzbtfeymLDEJ7Mzw_bbR0eKTR'
const LEXOFFICE_BASE = 'https://api.lexware.io/v1'
const BUCKET = 'rechnungen'

// Wer das Rechnungsmodul nutzt. Zlatan bleibt bei lexoffice (api/lexoffice.js).
const RECHNUNG_EMAILS = ['arturiva03@gmail.com']

const MONATE = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember']

let logoCache = null
function logo() {
  if (!logoCache) logoCache = readFileSync(new URL('./_lib/logo.jpg', import.meta.url))
  return logoCache
}

function fehler(status, msg) {
  const e = new Error(msg); e.statusCode = status; return e
}

function heuteBerlin() {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' }).format(new Date())
}

function plusTage(iso, tage) {
  const d = new Date(`${iso}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + tage)
  return d.toISOString().slice(0, 10)
}

function monatText(iso) {
  if (!iso) return ''
  const [y, m] = iso.split('-').map(Number)
  return `${MONATE[m - 1]} ${y}`
}

// ---------------------------------------------------------------- Supabase
function db(token) {
  const headers = { apikey: SUPABASE_KEY, Authorization: `Bearer ${token}` }
  const rest = async (path, { method = 'GET', body, prefer } = {}) => {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
      method,
      headers: {
        ...headers,
        'Content-Type': 'application/json',
        Prefer: prefer || 'return=representation'
      },
      body: body !== undefined ? JSON.stringify(body) : undefined
    })
    const text = await r.text()
    const data = text ? JSON.parse(text) : null
    if (!r.ok) throw fehler(400, `Datenbank: ${data?.message || r.status}`)
    return data
  }
  const upload = async (path, bytes, contentType) => {
    const r = await fetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${path}`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': contentType, 'x-upsert': 'false' },
      body: Buffer.from(bytes)
    })
    if (!r.ok) throw fehler(400, `Speichern fehlgeschlagen: ${await r.text()}`)
  }
  const download = async (path) => {
    const r = await fetch(`${SUPABASE_URL}/storage/v1/object/authenticated/${BUCKET}/${path}`, { headers })
    if (!r.ok) throw fehler(400, `PDF nicht gefunden: ${path}`)
    return Buffer.from(await r.arrayBuffer())
  }
  return { rest, upload, download }
}

async function nutzer(req) {
  const header = req.headers.authorization || ''
  const token = header.startsWith('Bearer ') ? header.slice(7) : null
  if (!token) throw fehler(401, 'Nicht eingeloggt.')
  const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${token}` }
  })
  if (!r.ok) throw fehler(401, 'Login ungültig.')
  const user = await r.json()
  if (!RECHNUNG_EMAILS.includes((user.email || '').toLowerCase())) {
    throw fehler(403, 'Dieser Account nutzt das Rechnungsmodul nicht.')
  }
  return { user, token }
}

// ---------------------------------------------------------------- Texte
function empfaengerZeilen(k) {
  const person = [k.anrede, k.vorname, k.nachname].filter(Boolean).join(' ')
  const zeilen = []
  if (k.firma) zeilen.push(k.firma)
  if (person && !k.firma) zeilen.push(person)
  if (k.zusatz) zeilen.push(k.zusatz)
  if (k.strasse) zeilen.push(k.strasse)
  if (k.plz || k.ort) zeilen.push([k.plz, k.ort].filter(Boolean).join(' '))
  if (k.land && k.land !== 'DE') zeilen.push(k.land)
  return zeilen
}

function anredeZeile(k) {
  if (!k.firma && k.nachname && k.anrede === 'Frau') return `Sehr geehrte Frau ${k.nachname},`
  if (!k.firma && k.nachname && k.anrede === 'Herr') return `Sehr geehrter Herr ${k.nachname},`
  return 'Sehr geehrte Damen und Herren,'
}

function fuellen(vorlage, werte) {
  return vorlage.replace(/\{(\w+)\}/g, (m, k) => (k in werte ? werte[k] : m))
}

function pdfDaten(r, einst) {
  return {
    titel: r.art === 'storno' ? 'Stornorechnung' : 'Rechnung',
    nummer: r.nummer,
    kundennummer: r.empfaenger?.kundennummer ?? null,
    rechnungsdatum: r.rechnungsdatum,
    leistungVon: r.leistung_von,
    leistungBis: r.leistung_bis,
    faelligAm: r.faellig_am,
    empfaengerZeilen: r.empfaenger?.zeilen || [],
    einleitung: r.einleitung,
    positionen: r.positionen,
    ustSatz: Number(r.ust_satz),
    brutto: Number(r.brutto),
    netto: Number(r.netto),
    ust: Number(r.ust),
    zahlungsaufforderung: r.art !== 'storno',
    schlusstext: r.art === 'storno' ? 'Der Betrag wird mit der ursprünglichen Rechnung verrechnet bzw. erstattet.' : undefined
  }
}

function firmaAus(einst) {
  return {
    name: einst.firma_name,
    inhaber: einst.inhaber,
    strasse: einst.strasse,
    plzOrt: einst.plz_ort,
    tel: einst.tel,
    email: einst.email,
    steuernummer: einst.steuernummer,
    bank: einst.bank,
    iban: einst.iban
  }
}

export function dateiName(r) {
  return `${r.nummer}${r.dateiname ? ` ${r.dateiname}` : ''}.pdf`
}

// PDF erzeugen, speichern, Pfad und Pruefsumme festschreiben (nur einmal moeglich).
async function pdfAblegen(api, user, r, einst, { ohneCode = false } = {}) {
  if (r.pdf_pfad) return r
  const bytes = await rechnungPdf({ ...pdfDaten(r, einst), ohneCode }, firmaAus(einst), logo())
  const sha = createHash('sha256').update(Buffer.from(bytes)).digest('hex')
  const pfad = `${user.id}/${r.rechnungsdatum.slice(0, 4)}/${r.nummer}.pdf`
  await api.upload(pfad, bytes, 'application/pdf')
  const [neu] = await api.rest(`rechnungen?id=eq.${r.id}`, {
    method: 'PATCH', body: { pdf_pfad: pfad, pdf_sha256: sha }
  })
  return neu
}

// ---------------------------------------------------------------- Mail
function transport() {
  const user = process.env.GMAIL_USER
  const pass = process.env.GMAIL_APP_PASSWORD
  if (!user || !pass) throw fehler(500, 'Mailversand ist noch nicht eingerichtet (GMAIL_USER / GMAIL_APP_PASSWORD fehlen in Vercel).')
  return nodemailer.createTransport({ service: 'gmail', auth: { user, pass: pass.replace(/\s+/g, '') } })
}

async function mailSenden(api, r, einst, { an, betreff, text }) {
  const anhaenge = [{ filename: `Rechnung_${r.nummer}_${datumDE(r.rechnungsdatum)}.pdf`, content: await api.download(r.pdf_pfad), contentType: 'application/pdf' }]
  if (einst.anhang_pfad && r.art !== 'storno') {
    anhaenge.push({ filename: einst.anhang_name || 'Anhang.pdf', content: await api.download(einst.anhang_pfad), contentType: 'application/pdf' })
  }
  const info = await transport().sendMail({
    from: { name: einst.mail_absender_name, address: process.env.GMAIL_USER },
    replyTo: einst.email,
    to: an,
    subject: betreff,
    text: `${text}\n\n--\n${einst.signatur}`,
    attachments: anhaenge
  })
  const eintrag = { am: new Date().toISOString(), an, betreff, id: info.messageId }
  const [neu] = await api.rest(`rechnungen?id=eq.${r.id}`, {
    method: 'PATCH',
    body: {
      versendet_am: r.versendet_am || eintrag.am,
      versendet_an: r.versendet_an || an,
      versand_log: [...(r.versand_log || []), eintrag]
    }
  })
  return neu
}

function empfaengerAdresse(r, einst, kunde) {
  // Testrechnungen gehen nie an Kunden
  if (r.kreis === 'TEST') return einst.email
  const an = kunde?.email || r.empfaenger?.email
  if (!an) throw fehler(400, 'Für diesen Kunden ist keine E-Mail-Adresse hinterlegt.')
  return an
}

// ---------------------------------------------------------------- Aktionen
async function einstellungen(api) {
  const [e] = await api.rest('rechnung_einstellungen?select=*')
  if (!e) throw fehler(400, 'Rechnungseinstellungen fehlen.')
  return e
}

async function erstellen(api, user, b) {
  const einst = await einstellungen(api)
  const kreis = b.kreis === 'RE' ? 'RE' : 'TEST'
  if (!b.kunde_id) throw fehler(400, 'Kein Rechnungsempfänger gewählt.')
  const [kunde] = await api.rest(`kunden?id=eq.${b.kunde_id}&select=*`)
  if (!kunde) throw fehler(400, 'Kunde nicht gefunden.')
  if (!Array.isArray(b.positionen) || b.positionen.length === 0) throw fehler(400, 'Keine Positionen.')

  const positionen = b.positionen.map((p) => {
    const menge = Number(p.menge ?? 1)
    const preis = Number(p.preis)
    if (!p.name || !Number.isFinite(menge) || !Number.isFinite(preis)) throw fehler(400, 'Position unvollständig.')
    return {
      name: String(p.name),
      beschreibung: p.beschreibung ? String(p.beschreibung) : undefined,
      menge,
      einheit: p.einheit || (menge === 1 ? 'Stunde' : 'Stunden'),
      preis,
      gesamt: Math.round(menge * preis * 100) / 100
    }
  })
  const ustSatz = Number(einst.ust_satz)
  const s = summen(positionen, ustSatz)
  const datum = heuteBerlin()

  const r = await api.rest('rpc/rechnung_anlegen', {
    method: 'POST',
    body: {
      p: {
        kreis,
        kunde_id: kunde.id,
        spieler_id: b.spieler_id || '',
        empfaenger: { zeilen: empfaengerZeilen(kunde), kundennummer: kunde.kundennummer, email: kunde.email },
        rechnungsdatum: datum,
        leistung_von: b.leistung_von || '',
        leistung_bis: b.leistung_bis || '',
        faellig_am: b.ohne_frist ? '' : plusTage(datum, einst.zahlungsziel_tage),
        einleitung: b.einleitung || '',
        positionen,
        ust_satz: ustSatz,
        netto: s.netto,
        ust: s.ust,
        brutto: s.brutto,
        dateiname: b.anonym ? '' : (kunde.nachname || kunde.firma || ''),
        training_ids: b.training_ids || []
      }
    }
  })
  // ohne_code: Zahlungskasten ohne GiroCode, gilt nur fuer diese eine PDF
  let rechnung = await pdfAblegen(api, user, r, einst, { ohneCode: !!b.ohne_code })

  if (b.senden) {
    const werte = {
      anrede: anredeZeile(kunde),
      vorname: kunde.vorname || '',
      nummer: rechnung.nummer,
      datum: datumDE(rechnung.rechnungsdatum),
      faellig: datumDE(rechnung.faellig_am),
      betrag: euro(rechnung.brutto),
      monat: monatText(rechnung.leistung_von || rechnung.rechnungsdatum),
      von_spieler: b.anonym || !b.spieler_name ? '' : ` von ${b.spieler_name}`
    }
    rechnung = await mailSenden(api, rechnung, einst, {
      an: empfaengerAdresse(rechnung, einst, kunde),
      betreff: fuellen(einst.mail_betreff, werte),
      text: fuellen(einst.mail_text, werte)
    })
  }
  return rechnung
}

async function holen(api, id) {
  const [r] = await api.rest(`rechnungen?id=eq.${id}&select=*`)
  if (!r) throw fehler(404, 'Rechnung nicht gefunden.')
  return r
}

async function mailVorschlag(api, id, art) {
  const einst = await einstellungen(api)
  const r = await holen(api, id)
  const [kunde] = r.kunde_id ? await api.rest(`kunden?id=eq.${r.kunde_id}&select=*`) : [null]
  // Spielername nur, wenn die Rechnung nicht anonym ist (dann ist dateiname leer)
  const [sp] = r.spieler_id && r.dateiname ? await api.rest(`spieler?id=eq.${r.spieler_id}&select=name`) : [null]
  const werte = {
    anrede: kunde ? anredeZeile(kunde) : 'Sehr geehrte Damen und Herren,',
    vorname: kunde?.vorname || '',
    nummer: r.nummer,
    datum: datumDE(r.rechnungsdatum),
    faellig: datumDE(r.faellig_am),
    betrag: euro(r.brutto),
    monat: monatText(r.leistung_von || r.rechnungsdatum),
    von_spieler: sp?.name ? ` von ${sp.name}` : ''
  }
  const erinnerung = art === 'erinnerung'
  return {
    an: empfaengerAdresse(r, einst, kunde),
    betreff: fuellen(erinnerung ? einst.erinnerung_betreff : einst.mail_betreff, werte),
    text: fuellen(erinnerung ? einst.erinnerung_text : einst.mail_text, werte).replace('Hallo ,', 'Hallo,')
  }
}

async function senden(api, user, b) {
  const einst = await einstellungen(api)
  let r = await holen(api, b.id)
  r = await pdfAblegen(api, user, r, einst)
  if (!b.betreff || !b.text) throw fehler(400, 'Betreff oder Text fehlt.')
  const [kunde] = r.kunde_id ? await api.rest(`kunden?id=eq.${r.kunde_id}&select=*`) : [null]
  return mailSenden(api, r, einst, { an: empfaengerAdresse(r, einst, kunde), betreff: b.betreff, text: b.text })
}

async function stornieren(api, user, b) {
  const einst = await einstellungen(api)
  const r = await holen(api, b.id)
  if (r.art === 'storno') throw fehler(400, 'Eine Stornorechnung kann nicht storniert werden.')
  if (r.status === 'storniert') throw fehler(400, 'Rechnung ist bereits storniert.')
  const positionen = r.positionen.map((p) => ({ ...p, preis: -Number(p.preis), gesamt: -Number(p.gesamt) }))
  const storno = await api.rest('rpc/rechnung_anlegen', {
    method: 'POST',
    body: {
      p: {
        kreis: r.kreis,
        art: 'storno',
        storno_von: r.id,
        kunde_id: r.kunde_id || '',
        spieler_id: r.spieler_id || '',
        empfaenger: r.empfaenger,
        rechnungsdatum: heuteBerlin(),
        leistung_von: r.leistung_von || '',
        leistung_bis: r.leistung_bis || '',
        faellig_am: '',
        einleitung: `Hiermit storniere ich die Rechnung ${r.nummer} vom ${datumDE(r.rechnungsdatum)} vollständig.${b.grund ? ` Grund: ${b.grund}` : ''}`,
        positionen,
        ust_satz: Number(r.ust_satz),
        netto: -Number(r.netto),
        ust: -Number(r.ust),
        brutto: -Number(r.brutto),
        dateiname: r.dateiname || '',
        training_ids: r.training_ids || []
      }
    }
  })
  await api.rest(`rechnungen?id=eq.${r.id}`, { method: 'PATCH', body: { status: 'storniert' } })
  await trainingsNachziehen(api, user, r, 'offen')
  return pdfAblegen(api, user, storno, einst)
}

// Trainings einer Rechnung im Bezahlstatus nachziehen (nur echte Rechnungen).
// ziel: 'bezahlt' | 'ausstehend' | 'offen'. Bar bezahlte Stunden bleiben immer unberuehrt;
// bei 'offen' (Storno) bleiben auch per Ueberweisung bezahlte Stunden unberuehrt.
export async function trainingsNachziehen(api, user, r, ziel) {
  if (r.kreis !== 'RE' || !r.spieler_id || !r.training_ids?.length) return 0
  const vorhanden = await api.rest(
    `spieler_training_payments?spieler_id=eq.${r.spieler_id}&training_id=in.(${r.training_ids.join(',')})&select=training_id,bezahlt,bar_bezahlt,ausstehend`
  )
  const stand = new Map(vorhanden.map((x) => [x.training_id, x]))
  const werte = {
    bezahlt: { bezahlt: true, bar_bezahlt: false, ausstehend: false },
    ausstehend: { bezahlt: false, bar_bezahlt: false, ausstehend: true },
    offen: { bezahlt: false, bar_bezahlt: false, ausstehend: false }
  }[ziel]
  const zeilen = r.training_ids
    .filter((tid) => {
      const x = stand.get(tid)
      if (x?.bar_bezahlt) return false
      if (ziel === 'offen' && x?.bezahlt) return false
      return true
    })
    .map((tid) => ({ user_id: user.id, training_id: tid, spieler_id: r.spieler_id, ...werte }))
  if (!zeilen.length) return 0
  await api.rest('spieler_training_payments?on_conflict=training_id,spieler_id', {
    method: 'POST', body: zeilen, prefer: 'resolution=merge-duplicates,return=minimal'
  })
  return zeilen.length
}

async function bezahlt(api, user, b) {
  const body = b.bezahlt
    ? { status: 'bezahlt', bezahlt_am: b.bezahlt_am || heuteBerlin() }
    : { status: 'offen', bezahlt_am: null }
  const [r] = await api.rest(`rechnungen?id=eq.${b.id}&status=neq.storniert&art=eq.rechnung`, { method: 'PATCH', body })
  if (!r) throw fehler(400, 'Status nicht geändert (storniert oder nicht gefunden).')
  const stunden = await trainingsNachziehen(api, user, r, b.bezahlt ? 'bezahlt' : 'ausstehend')
  return { rechnung: r, stunden }
}

async function pdfLink(api, user, id) {
  const einst = await einstellungen(api)
  let r = await holen(api, id)
  r = await pdfAblegen(api, user, r, einst)
  const bytes = await api.download(r.pdf_pfad)
  return { name: dateiName(r), base64: bytes.toString('base64') }
}

// Einmalig: lexoffice-Kontakte (Kunden) nach `kunden` uebernehmen und die
// bestehenden Spieler-Verknuepfungen umhaengen. Braucht den lexoffice-Key
// (geht nur, solange der Tarif die API hat).
async function kontakteImport(api) {
  const key = process.env.LEXOFFICE_API_KEY
  if (!key) throw fehler(500, 'LEXOFFICE_API_KEY fehlt.')
  const alle = []
  for (let page = 0; page < 50; page++) {
    const r = await fetch(`${LEXOFFICE_BASE}/contacts?customer=true&page=${page}&size=100`, {
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' }
    })
    if (!r.ok) throw fehler(400, `lexoffice antwortete mit ${r.status}`)
    const d = await r.json()
    alle.push(...(d.content || []))
    if (d.last || !d.content?.length) break
    await new Promise((res) => setTimeout(res, 600))
  }
  const zeilen = alle.filter((c) => !c.archived).map((c) => {
    const b = c.addresses?.billing?.[0] || {}
    const m = c.emailAddresses || {}
    const sal = c.person?.salutation || c.company?.contactPersons?.[0]?.salutation || ''
    return {
      lexoffice_contact_id: c.id,
      kundennummer: c.roles?.customer?.number ?? null,
      anrede: /frau/i.test(sal) ? 'Frau' : /herr/i.test(sal) ? 'Herr' : null,
      vorname: c.person?.firstName || null,
      nachname: c.person?.lastName || null,
      firma: c.company?.name || null,
      zusatz: b.supplement || null,
      strasse: b.street || null,
      plz: b.zip || null,
      ort: b.city || null,
      land: b.countryCode || 'DE',
      email: m.business?.[0] || m.private?.[0] || m.office?.[0] || m.other?.[0] || null,
      notiz: c.note || null,
      updated_at: new Date().toISOString()
    }
  })
  const gespeichert = zeilen.length
    ? await api.rest('kunden?on_conflict=user_id,lexoffice_contact_id', {
      method: 'POST', body: zeilen, prefer: 'resolution=merge-duplicates,return=representation'
    })
    : []
  const map = new Map(gespeichert.map((k) => [k.lexoffice_contact_id, k.id]))
  const spieler = await api.rest('spieler?select=id,lexoffice_contact_id,kunde_id&lexoffice_contact_id=not.is.null')
  let verknuepft = 0
  for (const s of spieler) {
    const kid = map.get(s.lexoffice_contact_id)
    if (kid && s.kunde_id !== kid) {
      await api.rest(`spieler?id=eq.${s.id}`, { method: 'PATCH', body: { kunde_id: kid }, prefer: 'return=minimal' })
      verknuepft++
    }
  }
  return { kontakte: alle.length, uebernommen: gespeichert.length, spielerVerknuepft: verknuepft }
}

// ---------------------------------------------------------------- Laptop-Ablage
// GET: alle echten Rechnungen mit Zielordner (Offen/Bezahlt/Storniert).
// POST {links:[ids]}: kurzlebige Download-Links. POST {ids:[ids]}: als gesichert melden.
function statusOrdner(x) {
  if (x.art === 'storno' || x.status === 'storniert') return 'Storniert'
  if (x.status === 'bezahlt') return 'Bezahlt'
  return 'Offen'
}

async function sync(req) {
  const secret = process.env.RECHNUNG_SYNC_SECRET
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!secret || !service) throw fehler(500, 'Sync ist nicht eingerichtet.')
  if ((req.headers['x-sync-token'] || '') !== secret) throw fehler(401, 'Falscher Sync-Token.')
  const h = { apikey: service, Authorization: `Bearer ${service}`, 'Content-Type': 'application/json' }
  const gueltig = (liste) => (liste || []).filter((x) => /^[0-9a-f-]{36}$/.test(x))

  if (req.method === 'POST' && Array.isArray(req.body?.links)) {
    const ids = gueltig(req.body.links)
    if (!ids.length) return { ok: true, links: {} }
    const r = await fetch(`${SUPABASE_URL}/rest/v1/rechnungen?id=in.(${ids.join(',')})&kreis=eq.RE&select=id,pdf_pfad`, { headers: h })
    if (!r.ok) throw fehler(400, await r.text())
    const links = {}
    for (const x of await r.json()) {
      if (!x.pdf_pfad) continue
      const s = await fetch(`${SUPABASE_URL}/storage/v1/object/sign/${BUCKET}/${x.pdf_pfad}`, {
        method: 'POST', headers: h, body: JSON.stringify({ expiresIn: 600 })
      })
      const sd = await s.json()
      links[x.id] = `${SUPABASE_URL}/storage/v1${sd.signedURL}`
    }
    return { ok: true, links }
  }

  if (req.method === 'POST') {
    const ids = gueltig(req.body?.ids)
    if (!ids.length) return { ok: true, bestaetigt: 0 }
    const r = await fetch(`${SUPABASE_URL}/rest/v1/rechnungen?id=in.(${ids.join(',')})&laptop_gesichert_am=is.null`, {
      method: 'PATCH', headers: { ...h, Prefer: 'return=representation' },
      body: JSON.stringify({ laptop_gesichert_am: new Date().toISOString() })
    })
    if (!r.ok) throw fehler(400, await r.text())
    return { ok: true, bestaetigt: (await r.json()).length }
  }

  const r = await fetch(`${SUPABASE_URL}/rest/v1/rechnungen?kreis=eq.RE&pdf_pfad=not.is.null&select=id,nummer,dateiname,rechnungsdatum,pdf_sha256,status,art,laptop_gesichert_am&order=laufnummer`, { headers: h })
  if (!r.ok) throw fehler(400, await r.text())
  return {
    ok: true,
    rechnungen: (await r.json()).map((x) => ({
      id: x.id,
      jahr: x.rechnungsdatum.slice(0, 4),
      datei: dateiName(x),
      ordner: statusOrdner(x),
      sha256: x.pdf_sha256,
      gesichert: !!x.laptop_gesichert_am
    }))
  }
}

// ---------------------------------------------------------------- Handler
export default async function handler(req, res) {
  try {
    const action = req.query?.action || req.body?.action
    if (action === 'sync') return res.status(200).json(await sync(req))
    if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Nur POST.' })

    const { user, token } = await nutzer(req)
    const api = db(token)
    const b = req.body || {}
    let ergebnis
    switch (action) {
      case 'erstellen': ergebnis = { rechnung: await erstellen(api, user, b) }; break
      case 'mail-vorschlag': ergebnis = await mailVorschlag(api, b.id, b.art); break
      case 'senden': ergebnis = { rechnung: await senden(api, user, b) }; break
      case 'stornieren': ergebnis = { rechnung: await stornieren(api, user, b) }; break
      case 'bezahlt': ergebnis = await bezahlt(api, user, b); break
      case 'pdf': ergebnis = await pdfLink(api, user, b.id); break
      case 'kontakte-import': ergebnis = await kontakteImport(api); break
      default: return res.status(400).json({ ok: false, error: `Unbekannte Aktion: ${action}` })
    }
    return res.status(200).json({ ok: true, ...ergebnis })
  } catch (e) {
    return res.status(e.statusCode || 500).json({ ok: false, error: e.message || String(e) })
  }
}
