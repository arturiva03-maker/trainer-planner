// Eigene Rechnungen (statt lexoffice), nur fuer freigeschaltete Accounts.
// Server: api/rechnungen.js, Plan: docs/rechnungsmodul.md.
import { useEffect, useMemo, useState } from 'react'
import { supabase } from './supabaseClient'

// Muss zu RECHNUNG_EMAILS in api/rechnungen.js passen.
const RECHNUNG_EMAILS: readonly string[] = ['arturiva03@gmail.com']
export const isRechnungModulAllowed = (email?: string | null) =>
  !!email && RECHNUNG_EMAILS.includes(email.toLowerCase())

export interface Kunde {
  id: string
  kundennummer: number | null
  anrede: string | null
  vorname: string | null
  nachname: string | null
  firma: string | null
  strasse: string | null
  plz: string | null
  ort: string | null
  email: string | null
  archiviert: boolean
}

export interface Rechnung {
  id: string
  kreis: 'RE' | 'TEST'
  nummer: string
  art: 'rechnung' | 'storno'
  storno_von: string | null
  kunde_id: string | null
  spieler_id: string | null
  empfaenger: { zeilen: string[]; kundennummer: number | null; email: string | null }
  rechnungsdatum: string
  leistung_von: string | null
  leistung_bis: string | null
  faellig_am: string | null
  brutto: number
  status: 'offen' | 'bezahlt' | 'storniert'
  bezahlt_am: string | null
  versendet_am: string | null
  versendet_an: string | null
  versand_log: { am: string; an: string; betreff: string }[]
  laptop_gesichert_am: string | null
  created_at: string
}

// Gleiche Form wie die Vorschau im lexoffice-Dialog (App.tsx).
export interface RechnungVorschauPosition {
  id: string
  trainingIds: string[]
  lineItem: { name: string; amount: number; quantity?: number; description?: string } | null
  displayName: string
  displayAmount: number | null
  displayQuantity: number
  displayUnitAmount: number | null
  status: 'offen' | 'ausstehend' | 'bezahlt' | 'bar' | 'enthalten'
  statusLabel: string
}

async function rechnungApi<T = Record<string, unknown>>(action: string, body: Record<string, unknown> = {}): Promise<{ ok: boolean; error?: string } & T> {
  const { data: { session } } = await supabase.auth.getSession()
  const res = await fetch('/api/rechnungen', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {})
    },
    body: JSON.stringify({ action, ...body })
  })
  try {
    return await res.json()
  } catch {
    return { ok: false, error: `Server antwortete mit ${res.status}.` } as { ok: boolean; error?: string } & T
  }
}

const euro = (n: number) => Number(n).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const datumDE = (iso?: string | null) => (iso ? iso.slice(0, 10).split('-').reverse().join('.') : '')
const MONATE = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember']

export const kundeName = (k: Pick<Kunde, 'firma' | 'vorname' | 'nachname'>) =>
  k.firma || [k.vorname, k.nachname].filter(Boolean).join(' ') || '(ohne Name)'

async function pdfOeffnen(id: string) {
  const r = await rechnungApi<{ name: string; base64: string }>('pdf', { id })
  if (!r.ok) { alert(r.error || 'PDF konnte nicht geladen werden.'); return }
  const bytes = Uint8Array.from(atob(r.base64), (c) => c.charCodeAt(0))
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }))
  const a = document.createElement('a')
  a.href = url
  a.download = r.name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10000)
}

// Gibt es schon den echten Zaehler? Sonst laeuft alles im Testmodus.
function useKreis(): 'RE' | 'TEST' | null {
  const [kreis, setKreis] = useState<'RE' | 'TEST' | null>(null)
  useEffect(() => {
    supabase.from('rechnung_zaehler').select('kreis').then(({ data }) => {
      setKreis((data || []).some((z) => z.kreis === 'RE') ? 'RE' : 'TEST')
    })
  }, [])
  return kreis
}

// ============================================================ Kundenauswahl
function KundenAuswahl({ kunden, value, onChange }: {
  kunden: Kunde[]
  value: string | null
  onChange: (k: Kunde | null) => void
}) {
  const [q, setQ] = useState('')
  const gewaehlt = kunden.find((k) => k.id === value) || null
  const treffer = useMemo(() => {
    const s = q.trim().toLowerCase()
    if (!s) return []
    return kunden
      .filter((k) => !k.archiviert)
      .filter((k) => `${kundeName(k)} ${k.email || ''} ${k.kundennummer ?? ''}`.toLowerCase().includes(s))
      .slice(0, 12)
  }, [q, kunden])

  if (gewaehlt) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
        <span style={{ padding: '6px 10px', background: 'var(--gray-100)', borderRadius: 6 }}>
          {kundeName(gewaehlt)}
          {gewaehlt.kundennummer != null && <span style={{ color: 'var(--gray-600)' }}> · Kd. {gewaehlt.kundennummer}</span>}
          <span style={{ display: 'block', fontSize: 12, color: 'var(--gray-600)' }}>
            {[gewaehlt.strasse, [gewaehlt.plz, gewaehlt.ort].filter(Boolean).join(' ')].filter(Boolean).join(', ') || 'keine Adresse'}
            {' · '}{gewaehlt.email || 'keine E-Mail'}
          </span>
        </span>
        <button type="button" className="btn btn-secondary" onClick={() => onChange(null)}>ändern</button>
      </div>
    )
  }
  return (
    <div style={{ marginTop: 6 }}>
      <input
        type="text"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Name, E-Mail oder Kundennummer…"
        style={{ width: '100%', padding: 8, borderRadius: 6, border: '1px solid var(--gray-300)', boxSizing: 'border-box' }}
      />
      {q && treffer.length === 0 && (
        <div style={{ fontSize: 13, color: 'var(--gray-600)', marginTop: 6 }}>Kein Kunde gefunden.</div>
      )}
      {treffer.length > 0 && (
        <div style={{ marginTop: 8, display: 'grid', gap: 6, maxHeight: 220, overflowY: 'auto' }}>
          {treffer.map((k) => (
            <button key={k.id} type="button" className="btn btn-secondary" onClick={() => { onChange(k); setQ('') }}
              style={{ justifyContent: 'flex-start', textAlign: 'left' }}>
              <span>
                <strong>{kundeName(k)}</strong>
                <span style={{ display: 'block', fontSize: 12, color: 'var(--gray-600)' }}>
                  {[k.strasse, [k.plz, k.ort].filter(Boolean).join(' ')].filter(Boolean).join(', ') || 'keine Adresse'}
                  {k.email ? ` · ${k.email}` : ''}
                </span>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

// ============================================================ Rechnung anlegen
export function EigeneRechnungModal({
  spieler,
  previewItems,
  monthStr,
  shippingStart,
  shippingEnd,
  onClose,
  onSaved,
  onInvoiced
}: {
  spieler: { id: string; name: string }
  previewItems: RechnungVorschauPosition[]
  monthStr: string
  shippingStart: string
  shippingEnd: string
  onClose: () => void
  onSaved: () => void
  onInvoiced: (trainingIds: string[]) => void | Promise<void>
}) {
  const kreis = useKreis()
  const [kunden, setKunden] = useState<Kunde[]>([])
  const [kundeId, setKundeId] = useState<string | null>(null)
  const [senden, setSenden] = useState(true)
  const [anonym, setAnonym] = useState(false)
  const [bestaetigt, setBestaetigt] = useState(false)
  const [arbeitet, setArbeitet] = useState(false)
  const [fehler, setFehler] = useState<string | null>(null)
  const [fertig, setFertig] = useState<Rechnung | null>(null)

  const selectableIds = useMemo(
    () => previewItems.filter((i) => i.lineItem && i.status === 'offen').map((i) => i.id),
    [previewItems]
  )
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set(selectableIds))
  const selectedItems = previewItems.filter((i) => selectedIds.has(i.id) && i.lineItem)
  const total = selectedItems.reduce((s, i) => s + (i.lineItem!.amount * (i.lineItem!.quantity ?? 1)), 0)
  const allSelected = selectableIds.length > 0 && selectableIds.every((id) => selectedIds.has(id))

  const monthLabel = (() => {
    const [y, m] = monthStr.split('-').map(Number)
    return MONATE[m - 1] ? `${MONATE[m - 1]} ${y}` : monthStr
  })()
  const introMitName = `Für das Tennistraining von ${spieler.name} im ${monthLabel} stelle ich Ihnen vereinbarungsgemäß folgende Leistungen in Rechnung:`
  const introOhneName = `Für das Tennistraining im ${monthLabel} stelle ich Ihnen vereinbarungsgemäß folgende Leistungen in Rechnung:`
  const [intro, setIntro] = useState(introMitName)

  useEffect(() => {
    ;(async () => {
      const [{ data: k }, { data: s }] = await Promise.all([
        supabase.from('kunden').select('*').order('nachname'),
        supabase.from('spieler').select('kunde_id').eq('id', spieler.id).maybeSingle()
      ])
      setKunden((k || []) as Kunde[])
      if (s?.kunde_id) setKundeId(s.kunde_id)
    })()
  }, [spieler.id])

  const kunde = kunden.find((k) => k.id === kundeId) || null

  const kundeWaehlen = async (k: Kunde | null) => {
    setKundeId(k?.id ?? null)
    setBestaetigt(false)
    if (k) {
      const { error } = await supabase.from('spieler').update({ kunde_id: k.id }).eq('id', spieler.id)
      if (error) setFehler('Verknüpfung nicht gespeichert: ' + error.message)
      else onSaved()
    }
  }

  const anonymSetzen = (v: boolean) => {
    setAnonym(v)
    setIntro(v ? introOhneName : introMitName)
  }

  const anlegen = async () => {
    if (!kunde || selectedItems.length === 0 || !kreis) return
    if (kreis === 'RE' && !bestaetigt) { setBestaetigt(true); return }
    setArbeitet(true); setFehler(null)
    const r = await rechnungApi<{ rechnung: Rechnung }>('erstellen', {
      kreis,
      kunde_id: kunde.id,
      spieler_id: spieler.id,
      spieler_name: spieler.name,
      anonym,
      leistung_von: shippingStart,
      leistung_bis: shippingEnd,
      einleitung: intro,
      positionen: selectedItems.map((i) => ({
        name: i.lineItem!.name,
        beschreibung: i.lineItem!.description,
        menge: i.lineItem!.quantity ?? 1,
        preis: i.lineItem!.amount
      })),
      training_ids: Array.from(new Set(selectedItems.flatMap((i) => i.trainingIds))),
      senden: senden && (kreis === 'TEST' || !!kunde.email)
    })
    setArbeitet(false)
    if (!r.ok) { setFehler(r.error || 'Fehler beim Anlegen.'); setBestaetigt(false); return }
    setFertig(r.rechnung)
    if (kreis === 'RE') {
      try { await onInvoiced(Array.from(new Set(selectedItems.flatMap((i) => i.trainingIds)))) } catch { /* nicht blockierend */ }
    }
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal lexoffice-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3>Rechnung – {spieler.name}</h3>
          <button className="modal-close" onClick={onClose}>×</button>
        </div>
        <div className="modal-body">
          {kreis === 'TEST' && (
            <div style={{ padding: 10, borderRadius: 6, background: '#fff4e0', fontSize: 13, marginBottom: 14 }}>
              Testmodus: Die Rechnung bekommt eine TEST-Nummer, die Mail geht nur an dich, nichts wird als ausstehend markiert.
            </div>
          )}

          {fertig ? (
            <div>
              <p>
                Rechnung <strong>{fertig.nummer}</strong> über <strong>{euro(fertig.brutto)} €</strong> angelegt.
                {fertig.versendet_am ? ` Per Mail an ${fertig.versendet_an} verschickt.` : ' Nicht verschickt.'}
              </p>
              <button className="btn btn-secondary" onClick={() => pdfOeffnen(fertig.id)}>PDF herunterladen</button>
            </div>
          ) : (
            <>
              <div style={{ marginBottom: 16 }}>
                <label style={{ fontWeight: 600, fontSize: 14 }}>Rechnungsempfänger</label>
                <KundenAuswahl kunden={kunden} value={kundeId} onChange={kundeWaehlen} />
              </div>

              <div style={{ marginBottom: 16 }}>
                <label style={{ fontWeight: 600, fontSize: 14 }}>Einleitungstext</label>
                <textarea value={intro} onChange={(e) => setIntro(e.target.value)} rows={2}
                  style={{ width: '100%', marginTop: 6, padding: 8, borderRadius: 6, border: '1px solid var(--gray-300)', fontSize: 13, boxSizing: 'border-box' }} />
              </div>

              <section className="lexoffice-preview">
                <div className="lexoffice-preview-header">
                  <div>
                    <h4>Stunden auswählen</h4>
                    <p>Nur ausgewählte offene Stunden kommen in die Rechnung.</p>
                  </div>
                  {selectableIds.length > 0 && (
                    <button type="button" className="btn btn-secondary lexoffice-select-all"
                      onClick={() => setSelectedIds(allSelected ? new Set() : new Set(selectableIds))}>
                      {allSelected ? 'Alle abwählen' : 'Alle auswählen'}
                    </button>
                  )}
                </div>
                {previewItems.length === 0 ? (
                  <div className="lexoffice-preview-empty">Keine Trainings in diesem Monat.</div>
                ) : (
                  <div className="lexoffice-preview-list">
                    {previewItems.map((item) => {
                      const selectable = !!item.lineItem && item.status === 'offen'
                      const checked = selectable && selectedIds.has(item.id)
                      return (
                        <label key={item.id}
                          className={`lexoffice-preview-item${checked ? ' selected' : ''}${!selectable ? ' disabled' : ''}`}>
                          <input type="checkbox" checked={checked} disabled={!selectable || arbeitet}
                            onChange={() => setSelectedIds((prev) => {
                              const next = new Set(prev)
                              if (next.has(item.id)) next.delete(item.id); else next.add(item.id)
                              return next
                            })} />
                          <span className="lexoffice-preview-copy">
                            <span className="lexoffice-preview-name">{item.displayName}</span>
                            {item.displayUnitAmount !== null && (
                              <span className="lexoffice-preview-calculation">
                                {item.displayQuantity} × {item.displayUnitAmount.toFixed(2)} €
                              </span>
                            )}
                          </span>
                          <span className={`status-badge ${item.status === 'bar' ? 'bar' : item.status}`}>{item.statusLabel}</span>
                          <strong className="lexoffice-preview-amount">
                            {item.displayAmount !== null ? `${item.displayAmount.toFixed(2)} €` : '—'}
                          </strong>
                        </label>
                      )
                    })}
                  </div>
                )}
                <div className="lexoffice-preview-total">
                  <span>{selectedItems.length} von {selectableIds.length} offenen Positionen</span>
                  <span>Gesamt (brutto) <strong>{euro(total)} €</strong></span>
                </div>
              </section>

              <div style={{ display: 'grid', gap: 8, marginTop: 12, fontSize: 14 }}>
                <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <input type="checkbox" checked={senden} onChange={(e) => setSenden(e.target.checked)} />
                  {kreis === 'TEST'
                    ? 'Testmail an mich senden'
                    : kunde?.email ? `Per E-Mail an ${kunde.email} senden` : 'Per E-Mail senden (keine Adresse hinterlegt)'}
                </label>
                <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <input type="checkbox" checked={anonym} onChange={(e) => anonymSetzen(e.target.checked)} />
                  Spielername weglassen (Einleitung und Dateiname)
                </label>
              </div>

              {bestaetigt && kreis === 'RE' && (
                <div style={{ marginTop: 14, padding: 10, borderRadius: 6, background: '#fff4e0', fontSize: 13 }}>
                  Die Rechnung wird mit fortlaufender Nummer angelegt und kann danach nicht mehr geändert werden,
                  nur storniert. {senden && kunde?.email ? `Sie geht sofort an ${kunde.email}.` : 'Sie wird nicht verschickt.'}
                  {' '}Nochmal klicken zum Bestätigen.
                </div>
              )}
            </>
          )}

          {fehler && (
            <div style={{ marginTop: 14, padding: 10, borderRadius: 6, background: '#fde8e8' }}>Fehler: {fehler}</div>
          )}
        </div>
        <div className="modal-footer">
          {!fertig && (
            <button className="btn btn-primary" disabled={!kunde || selectedItems.length === 0 || arbeitet || !kreis} onClick={anlegen}>
              {arbeitet ? 'Wird angelegt…' : bestaetigt ? 'Ja, Rechnung anlegen' : kreis === 'TEST' ? 'Testrechnung anlegen' : 'Rechnung anlegen'}
            </button>
          )}
          <button className="btn btn-secondary" onClick={onClose}>Schließen</button>
        </div>
      </div>
    </div>
  )
}

// ============================================================ Mail-Dialog (Versand / Erinnerung)
function MailDialog({ rechnung, art, onClose, onDone }: {
  rechnung: Rechnung
  art: 'rechnung' | 'erinnerung'
  onClose: () => void
  onDone: () => void
}) {
  const [an, setAn] = useState('')
  const [betreff, setBetreff] = useState('')
  const [text, setText] = useState('')
  const [laden, setLaden] = useState(true)
  const [arbeitet, setArbeitet] = useState(false)
  const [fehler, setFehler] = useState<string | null>(null)

  useEffect(() => {
    rechnungApi<{ an: string; betreff: string; text: string }>('mail-vorschlag', { id: rechnung.id, art }).then((r) => {
      setLaden(false)
      if (!r.ok) { setFehler(r.error || 'Vorschlag nicht geladen.'); return }
      setAn(r.an); setBetreff(r.betreff); setText(r.text)
    })
  }, [rechnung.id, art])

  const los = async () => {
    setArbeitet(true); setFehler(null)
    const r = await rechnungApi('senden', { id: rechnung.id, betreff, text })
    setArbeitet(false)
    if (!r.ok) { setFehler(r.error || 'Versand fehlgeschlagen.'); return }
    onDone()
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" style={{ maxWidth: 560 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3>{art === 'erinnerung' ? 'Erinnerung' : 'Rechnung senden'} – {rechnung.nummer}</h3>
          <button className="modal-close" onClick={onClose}>×</button>
        </div>
        <div className="modal-body">
          {laden ? <p>Lädt…</p> : (
            <div style={{ display: 'grid', gap: 10 }}>
              <div style={{ fontSize: 14 }}>An: <strong>{an}</strong> (Rechnung und Infoblatt hängen an)</div>
              <input value={betreff} onChange={(e) => setBetreff(e.target.value)}
                style={{ padding: 8, borderRadius: 6, border: '1px solid var(--gray-300)' }} />
              <textarea value={text} onChange={(e) => setText(e.target.value)} rows={12}
                style={{ padding: 8, borderRadius: 6, border: '1px solid var(--gray-300)', fontSize: 13, fontFamily: 'inherit' }} />
            </div>
          )}
          {fehler && <div style={{ marginTop: 10, padding: 10, borderRadius: 6, background: '#fde8e8' }}>Fehler: {fehler}</div>}
        </div>
        <div className="modal-footer">
          <button className="btn btn-primary" disabled={laden || arbeitet || !an} onClick={los}>
            {arbeitet ? 'Wird gesendet…' : 'Senden'}
          </button>
          <button className="btn btn-secondary" onClick={onClose}>Abbrechen</button>
        </div>
      </div>
    </div>
  )
}

// ============================================================ Rechnungsliste
export function RechnungenView({ onChanged }: { onChanged?: () => void } = {}) {
  const [rechnungen, setRechnungen] = useState<Rechnung[]>([])
  const [laden, setLaden] = useState(true)
  const [testZeigen, setTestZeigen] = useState(false)
  const [filter, setFilter] = useState<'alle' | 'offen' | 'bezahlt' | 'storniert'>('alle')
  const [mail, setMail] = useState<{ r: Rechnung; art: 'rechnung' | 'erinnerung' } | null>(null)
  const [meldung, setMeldung] = useState<string | null>(null)
  const [kundenAnzahl, setKundenAnzahl] = useState<number | null>(null)

  const neuLaden = async () => {
    setLaden(true)
    const [{ data }, { count }] = await Promise.all([
      supabase.from('rechnungen').select('*').order('laufnummer', { ascending: false }).limit(500),
      supabase.from('kunden').select('id', { count: 'exact', head: true })
    ])
    setRechnungen((data || []) as Rechnung[])
    setKundenAnzahl(count ?? 0)
    setLaden(false)
  }
  useEffect(() => { neuLaden() }, [])

  const sichtbar = rechnungen
    .filter((r) => testZeigen ? r.kreis === 'TEST' : r.kreis === 'RE')
    .filter((r) => filter === 'alle' || r.status === filter)
  const offenSumme = sichtbar.filter((r) => r.status === 'offen' && r.art === 'rechnung').reduce((s, r) => s + Number(r.brutto), 0)

  const aktion = async (action: string, body: Record<string, unknown>, ok: string) => {
    setMeldung(null)
    const r = await rechnungApi<{ stunden?: number }>(action, body)
    if (!r.ok) { setMeldung(`Fehler: ${r.error}`); return }
    setMeldung(r.stunden ? `${ok} ${r.stunden} Stunde(n) in der Abrechnung angepasst.` : ok)
    neuLaden()
    onChanged?.()
  }

  const kontakteImport = async () => {
    if (!confirm('Alle Kunden aus lexoffice übernehmen und Spieler verknüpfen?')) return
    setMeldung('Kontakte werden übernommen…')
    const r = await rechnungApi<{ kontakte: number; uebernommen: number; spielerVerknuepft: number }>('kontakte-import')
    setMeldung(r.ok ? `${r.uebernommen} Kunden übernommen, ${r.spielerVerknuepft} Spieler verknüpft.` : `Fehler: ${r.error}`)
    neuLaden()
  }

  return (
    <div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 12 }}>
        <select value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)}
          style={{ padding: 6, borderRadius: 6, border: '1px solid var(--gray-300)' }}>
          <option value="alle">Alle</option>
          <option value="offen">Offen</option>
          <option value="bezahlt">Bezahlt</option>
          <option value="storniert">Storniert</option>
        </select>
        <label style={{ fontSize: 13, display: 'flex', gap: 6, alignItems: 'center' }}>
          <input type="checkbox" checked={testZeigen} onChange={(e) => setTestZeigen(e.target.checked)} />
          Testrechnungen
        </label>
        <span style={{ marginLeft: 'auto', fontSize: 14 }}>Offen: <strong>{euro(offenSumme)} €</strong></span>
      </div>

      {kundenAnzahl === 0 && (
        <div style={{ padding: 10, borderRadius: 6, background: 'var(--gray-100)', marginBottom: 12, fontSize: 14 }}>
          Noch keine Kunden übernommen.{' '}
          <button className="btn btn-sm btn-secondary" onClick={kontakteImport}>Kunden aus lexoffice übernehmen</button>
        </div>
      )}
      {meldung && <div style={{ padding: 10, borderRadius: 6, background: 'var(--gray-100)', marginBottom: 12, fontSize: 14 }}>{meldung}</div>}

      {laden ? <p>Lädt…</p> : sichtbar.length === 0 ? (
        <p style={{ color: 'var(--gray-600)' }}>Keine Rechnungen.</p>
      ) : (
        <div style={{ display: 'grid', gap: 8 }}>
          {sichtbar.map((r) => (
            <div key={r.id} className="card" style={{ padding: 12, display: 'grid', gap: 6 }}>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'baseline' }}>
                <strong>{r.nummer}</strong>
                {r.art === 'storno' && <span className="status-badge">Storno</span>}
                <span style={{ color: 'var(--gray-600)', fontSize: 13 }}>{datumDE(r.rechnungsdatum)}</span>
                <span style={{ flex: 1 }}>{r.empfaenger?.zeilen?.[0]}</span>
                <strong>{euro(r.brutto)} €</strong>
                <span className={`status-badge ${r.status === 'bezahlt' ? 'bezahlt' : r.status === 'offen' ? 'offen' : ''}`}>
                  {r.status === 'bezahlt' ? `bezahlt ${datumDE(r.bezahlt_am)}` : r.status}
                </span>
              </div>
              <div style={{ fontSize: 12, color: 'var(--gray-600)' }}>
                {r.versendet_am ? `versendet ${datumDE(r.versendet_am)} an ${r.versendet_an}` : 'nicht versendet'}
                {r.versand_log?.length > 1 ? ` · ${r.versand_log.length - 1} Erinnerung(en)` : ''}
                {r.kreis === 'RE' ? (r.laptop_gesichert_am ? ' · auf dem Laptop' : ' · noch nicht auf dem Laptop') : ''}
                {r.art === 'rechnung' && r.faellig_am && r.status === 'offen' ? ` · fällig ${datumDE(r.faellig_am)}` : ''}
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button className="btn btn-sm btn-secondary" onClick={() => pdfOeffnen(r.id)}>PDF</button>
                {r.art === 'rechnung' && r.status !== 'storniert' && (
                  <button className="btn btn-sm btn-secondary" onClick={() => setMail({ r, art: r.versendet_am ? 'erinnerung' : 'rechnung' })}>
                    {r.versendet_am ? 'Erinnerung' : 'Senden'}
                  </button>
                )}
                {r.art === 'rechnung' && r.status !== 'storniert' && (
                  <button className="btn btn-sm btn-secondary"
                    onClick={() => aktion('bezahlt', { id: r.id, bezahlt: r.status !== 'bezahlt' }, r.status === 'bezahlt' ? `${r.nummer} wieder offen.` : `${r.nummer} als bezahlt markiert.`)}>
                    {r.status === 'bezahlt' ? 'Doch offen' : 'Bezahlt'}
                  </button>
                )}
                {r.art === 'rechnung' && r.status !== 'storniert' && (
                  <button className="btn btn-sm btn-secondary" onClick={() => {
                    const grund = prompt(`Rechnung ${r.nummer} stornieren? Es wird eine Stornorechnung mit eigener Nummer angelegt.\n\nGrund (optional):`)
                    if (grund === null) return
                    aktion('stornieren', { id: r.id, grund }, `${r.nummer} storniert.`)
                  }}>Stornieren</button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {mail && (
        <MailDialog rechnung={mail.r} art={mail.art} onClose={() => setMail(null)}
          onDone={() => { setMail(null); setMeldung('Mail verschickt.'); neuLaden() }} />
      )}
    </div>
  )
}
