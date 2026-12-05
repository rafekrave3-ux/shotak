-- Shotak — Pixells-inspired gallery (2026-12-05).
-- Idempotent: safe to run more than once (ADD COLUMN IF NOT EXISTS,
-- CREATE TABLE IF NOT EXISTS). Run in the Supabase SQL Editor (project coders).
-- RLS stays OFF by design: the API enforces auth + business rules itself.
--
-- 1. Gallery cover hero: photographers pick one photo as the cover
--    (galleries.cover_file_id, null = first photo). Deleting the cover
--    photo clears it (ON DELETE SET NULL).
-- 2. Photographer social links shown under the album.
-- 3. Contact form messages from the homepage (#/contact).

alter table galleries
  add column if not exists cover_file_id bigint
  references gallery_files(id) on delete set null;

alter table photographers add column if not exists instagram text;
alter table photographers add column if not exists facebook text;
alter table photographers add column if not exists tiktok text;
alter table photographers add column if not exists whatsapp text;
alter table photographers add column if not exists website text;

create table if not exists contact_messages (
  id bigint generated always as identity primary key,
  name text not null,
  email text not null,
  message text not null,
  created_at timestamptz not null default now()
);

create index if not exists contact_messages_created_at_idx on contact_messages(created_at desc);
