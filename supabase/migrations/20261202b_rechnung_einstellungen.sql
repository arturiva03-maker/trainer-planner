-- Firmendaten und Mailtexte fuer das Rechnungsmodul. Die Werte stehen nur in
-- der Datenbank (das Repo ist oeffentlich). Platzhalter in den Texten:
-- {anrede} {vorname} {nummer} {datum} {faellig} {betrag} {monat} {von_spieler}
create table if not exists public.rechnung_einstellungen (
  user_id uuid primary key default auth.uid() references auth.users(id),
  firma_name text not null,
  inhaber text not null,
  strasse text not null,
  plz_ort text not null,
  tel text,
  email text not null,
  steuernummer text not null,
  bank text not null,
  iban text not null,
  zahlungsziel_tage integer not null default 10,
  ust_satz numeric(5,2) not null default 19,
  mail_absender_name text not null,
  mail_betreff text not null,
  mail_text text not null,
  erinnerung_betreff text not null,
  erinnerung_text text not null,
  signatur text not null,
  anhang_pfad text,
  anhang_name text,
  updated_at timestamptz not null default now()
);
alter table public.rechnung_einstellungen enable row level security;
drop policy if exists rechnung_einstellungen_owner on public.rechnung_einstellungen;
create policy rechnung_einstellungen_owner on public.rechnung_einstellungen for all
  using (user_id = auth.uid()) with check (user_id = auth.uid());
