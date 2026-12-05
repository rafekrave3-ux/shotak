-- Shotak — favorites + activity events + testimonials (2026-12-05).
-- Idempotent: safe to run more than once (CREATE TABLE IF NOT EXISTS,
-- CREATE INDEX IF NOT EXISTS). Run in the Supabase SQL Editor (project coders).
-- RLS stays OFF by design: the API enforces auth + business rules itself.

create table if not exists gallery_favorites (
  id bigint generated always as identity primary key,
  gallery_id bigint not null references galleries(id) on delete cascade,
  file_id bigint not null references gallery_files(id) on delete cascade,
  client_ref text not null,
  created_at timestamptz not null default now(),
  unique (gallery_id, file_id, client_ref)
);

create table if not exists gallery_events (
  id bigint generated always as identity primary key,
  gallery_id bigint not null references galleries(id) on delete cascade,
  type text not null check (type in ('open', 'download', 'zip')),
  file_id bigint references gallery_files(id) on delete cascade,
  client_ref text,
  created_at timestamptz not null default now()
);

create table if not exists gallery_testimonials (
  id bigint generated always as identity primary key,
  gallery_id bigint not null references galleries(id) on delete cascade,
  client_name text,
  rating integer check (rating is null or (rating between 1 and 5)),
  text text not null,
  client_ref text not null,
  created_at timestamptz not null default now(),
  unique (gallery_id, client_ref)
);

create index if not exists gallery_favorites_gallery_id_idx on gallery_favorites(gallery_id);
create index if not exists gallery_events_gallery_id_idx on gallery_events(gallery_id);
create index if not exists gallery_events_created_at_idx on gallery_events(created_at desc);
create index if not exists gallery_testimonials_gallery_id_idx on gallery_testimonials(gallery_id);
