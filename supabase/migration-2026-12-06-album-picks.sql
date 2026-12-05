-- Shotak — album picks (اختيار صور الألبوم) (2026-12-06).
-- Idempotent: safe to run more than once (CREATE TABLE IF NOT EXISTS,
-- ALTER TABLE ... ADD COLUMN IF NOT EXISTS, CREATE INDEX IF NOT EXISTS).
-- Run in the Supabase SQL Editor (project coders).
-- RLS stays OFF by design: the API enforces auth + business rules itself.
--
-- Album picks are DIFFERENT from favorites (heart): the client marks the
-- photos they want in their wedding album. One row per (gallery, photo,
-- client). The photographer sets a per-client limit on the gallery
-- (galleries.album_pick_limit): NULL = unlimited, 1-500 = max picks per
-- client. Lowering the limit never removes existing picks.

create table if not exists gallery_album_picks (
  id bigint generated always as identity primary key,
  gallery_id bigint not null references galleries(id) on delete cascade,
  file_id bigint not null references gallery_files(id) on delete cascade,
  client_ref text not null,
  created_at timestamptz not null default now(),
  unique (gallery_id, file_id, client_ref)
);

alter table galleries add column if not exists album_pick_limit integer check (album_pick_limit is null or (album_pick_limit between 1 and 500));

create index if not exists gallery_album_picks_gallery_id_idx on gallery_album_picks(gallery_id);
