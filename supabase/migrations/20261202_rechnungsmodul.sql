-- Rechnungsmodul: eigene Rechnungen statt lexoffice (zunaechst nur Arturs Account,
-- Freigabe steuert api/rechnungen.js). Siehe docs/rechnungsmodul.md.
-- Additiv: aendert keine bestehenden Daten.

-- ---------------------------------------------------------------- Kunden
create table if not exists public.kunden (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id),
  kundennummer integer,
  anrede text,
  vorname text,
  nachname text,
  firma text,
  zusatz text,
  strasse text,
  plz text,
  ort text,
  land text not null default 'DE',
  email text,
  lexoffice_contact_id text,
  notiz text,
  archiviert boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, kundennummer),
  unique (user_id, lexoffice_contact_id)
);
alter table public.kunden enable row level security;
drop policy if exists kunden_owner on public.kunden;
create policy kunden_owner on public.kunden for all
  using (user_id = auth.uid()) with check (user_id = auth.uid());

alter table public.spieler
  add column if not exists kunde_id uuid references public.kunden(id) on delete set null;

-- ---------------------------------------------------------------- Zaehler
-- kreis 'RE' = echte Rechnungen, 'TEST' = Testlaeufe. Startwert der echten
-- Nummer wird bei der Umstellung einmalig im Studio gesetzt.
create table if not exists public.rechnung_zaehler (
  user_id uuid not null references auth.users(id),
  kreis text not null check (kreis in ('RE', 'TEST')),
  letzte_nummer integer not null,
  primary key (user_id, kreis)
);
alter table public.rechnung_zaehler enable row level security;
drop policy if exists zaehler_lesen on public.rechnung_zaehler;
create policy zaehler_lesen on public.rechnung_zaehler for select
  using (user_id = auth.uid());
-- Keine Schreib-Policy: hochgezaehlt wird nur in rechnung_anlegen().

-- ---------------------------------------------------------------- Rechnungen
create table if not exists public.rechnungen (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id),
  kreis text not null check (kreis in ('RE', 'TEST')),
  laufnummer integer not null,
  nummer text not null,
  art text not null default 'rechnung' check (art in ('rechnung', 'storno')),
  storno_von uuid references public.rechnungen(id),
  kunde_id uuid references public.kunden(id),
  spieler_id uuid references public.spieler(id),
  empfaenger jsonb not null,
  rechnungsdatum date not null,
  leistung_von date,
  leistung_bis date,
  faellig_am date,
  einleitung text,
  positionen jsonb not null,
  ust_satz numeric(5,2) not null,
  netto numeric(12,2) not null,
  ust numeric(12,2) not null,
  brutto numeric(12,2) not null,
  dateiname text,
  training_ids uuid[] not null default '{}',
  pdf_pfad text,
  pdf_sha256 text,
  status text not null default 'offen' check (status in ('offen', 'bezahlt', 'storniert')),
  bezahlt_am date,
  versendet_am timestamptz,
  versendet_an text,
  versand_log jsonb not null default '[]'::jsonb,
  laptop_gesichert_am timestamptz,
  created_at timestamptz not null default now(),
  unique (user_id, nummer),
  unique (user_id, kreis, laufnummer),
  check (brutto = netto + ust)
);
create index if not exists rechnungen_user_datum on public.rechnungen (user_id, rechnungsdatum desc);
alter table public.rechnungen enable row level security;
drop policy if exists rechnungen_lesen on public.rechnungen;
create policy rechnungen_lesen on public.rechnungen for select
  using (user_id = auth.uid());
drop policy if exists rechnungen_aendern on public.rechnungen;
create policy rechnungen_aendern on public.rechnungen for update
  using (user_id = auth.uid()) with check (user_id = auth.uid());
-- Kein Insert (nur ueber rechnung_anlegen) und kein Delete.

-- Erzeugte Rechnungen sind unveraenderbar. Erlaubt: Status, Bezahlt-Datum,
-- Versandvermerke, Laptop-Sicherung und PDF-Pfad/Pruefsumme genau einmal.
create or replace function public.rechnungen_schutz() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Rechnungen koennen nicht geloescht werden (Storno verwenden).';
  end if;
  if (new.user_id, new.kreis, new.laufnummer, new.nummer, new.art, new.storno_von,
      new.kunde_id, new.spieler_id, new.empfaenger, new.rechnungsdatum, new.leistung_von,
      new.leistung_bis, new.faellig_am, new.einleitung, new.positionen, new.ust_satz,
      new.netto, new.ust, new.brutto, new.dateiname, new.training_ids, new.created_at)
     is distinct from
     (old.user_id, old.kreis, old.laufnummer, old.nummer, old.art, old.storno_von,
      old.kunde_id, old.spieler_id, old.empfaenger, old.rechnungsdatum, old.leistung_von,
      old.leistung_bis, old.faellig_am, old.einleitung, old.positionen, old.ust_satz,
      old.netto, old.ust, old.brutto, old.dateiname, old.training_ids, old.created_at) then
    raise exception 'Rechnung % ist festgeschrieben und kann nicht geaendert werden.', old.nummer;
  end if;
  if old.pdf_pfad is not null and new.pdf_pfad is distinct from old.pdf_pfad then
    raise exception 'PDF von Rechnung % ist festgeschrieben.', old.nummer;
  end if;
  if old.pdf_sha256 is not null and new.pdf_sha256 is distinct from old.pdf_sha256 then
    raise exception 'PDF von Rechnung % ist festgeschrieben.', old.nummer;
  end if;
  return new;
end $$;
drop trigger if exists rechnungen_schutz_upd on public.rechnungen;
create trigger rechnungen_schutz_upd before update on public.rechnungen
  for each row execute function public.rechnungen_schutz();
drop trigger if exists rechnungen_schutz_del on public.rechnungen;
create trigger rechnungen_schutz_del before delete on public.rechnungen
  for each row execute function public.rechnungen_schutz();

-- Nummer ziehen und Rechnung in einem Schritt anlegen: keine Luecken, keine Doppelten.
create or replace function public.rechnung_anlegen(p jsonb) returns public.rechnungen
language plpgsql security definer set search_path = public as $$
declare
  uid uuid := auth.uid();
  k text := coalesce(p->>'kreis', 'TEST');
  n integer;
  r public.rechnungen;
begin
  if uid is null then raise exception 'Nicht eingeloggt.'; end if;
  update public.rechnung_zaehler set letzte_nummer = letzte_nummer + 1
    where user_id = uid and kreis = k
    returning letzte_nummer into n;
  if n is null then
    raise exception 'Kein Rechnungszaehler fuer Kreis % angelegt.', k;
  end if;
  insert into public.rechnungen (
    user_id, kreis, laufnummer, nummer, art, storno_von, kunde_id, spieler_id, empfaenger,
    rechnungsdatum, leistung_von, leistung_bis, faellig_am, einleitung, positionen,
    ust_satz, netto, ust, brutto, dateiname, training_ids)
  values (
    uid, k, n,
    k || '-' || to_char((p->>'rechnungsdatum')::date, 'YYYYMM') || '-' || lpad(n::text, 4, '0'),
    coalesce(p->>'art', 'rechnung'),
    nullif(p->>'storno_von', '')::uuid,
    nullif(p->>'kunde_id', '')::uuid,
    nullif(p->>'spieler_id', '')::uuid,
    p->'empfaenger',
    (p->>'rechnungsdatum')::date,
    nullif(p->>'leistung_von', '')::date,
    nullif(p->>'leistung_bis', '')::date,
    nullif(p->>'faellig_am', '')::date,
    p->>'einleitung',
    p->'positionen',
    (p->>'ust_satz')::numeric,
    (p->>'netto')::numeric,
    (p->>'ust')::numeric,
    (p->>'brutto')::numeric,
    p->>'dateiname',
    coalesce(array(select jsonb_array_elements_text(p->'training_ids'))::uuid[], '{}'))
  returning * into r;
  return r;
end $$;
revoke all on function public.rechnung_anlegen(jsonb) from public, anon;
grant execute on function public.rechnung_anlegen(jsonb) to authenticated;

-- ---------------------------------------------------------------- Storage
insert into storage.buckets (id, name, public)
  values ('rechnungen', 'rechnungen', false)
  on conflict (id) do nothing;
drop policy if exists rechnungen_pdf_lesen on storage.objects;
create policy rechnungen_pdf_lesen on storage.objects for select to authenticated
  using (bucket_id = 'rechnungen' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists rechnungen_pdf_anlegen on storage.objects;
create policy rechnungen_pdf_anlegen on storage.objects for insert to authenticated
  with check (bucket_id = 'rechnungen' and (storage.foldername(name))[1] = auth.uid()::text);
-- Kein Update/Delete auf PDFs.

-- Testzaehler fuer Artur (echter Zaehler 'RE' erst bei der Umstellung).
insert into public.rechnung_zaehler (user_id, kreis, letzte_nummer)
select id, 'TEST', 0 from auth.users where email = 'arturiva03@gmail.com'
on conflict do nothing;
