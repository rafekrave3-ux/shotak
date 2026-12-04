-- Shotak — initial tables (2026-12-05). Idempotent: safe to run twice.
create table if not exists photographers (
  id bigint generated always as identity primary key,
  email text not null unique,
  password_hash text not null,
  name text not null,
  logo_key text,
  created_at timestamptz not null default now()
);

create table if not exists galleries (
  id bigint generated always as identity primary key,
  photographer_id bigint not null references photographers(id) on delete cascade,
  code text not null unique,
  title text not null,
  password_hash text not null,
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create table if not exists gallery_files (
  id bigint generated always as identity primary key,
  gallery_id bigint not null references galleries(id) on delete cascade,
  r2_key text not null,
  filename text not null,
  size_bytes integer not null,
  created_at timestamptz not null default now()
);

create index if not exists galleries_photographer_id_idx on galleries(photographer_id);
create index if not exists gallery_files_gallery_id_idx on gallery_files(gallery_id);
