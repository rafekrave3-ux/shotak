-- Shotak — Supabase Postgres schema.
--
-- Run this in the Supabase dashboard: SQL Editor -> New query -> paste -> Run.
-- Free tier is enough (500 MB database).
--
-- RLS is intentionally OFF: the API uses the anon key and enforces
-- auth + business rules in app.js, exactly like Coders. Do not expose
-- these tables to a second client.
--
-- Storage is Cloudflare R2 (same bucket as Mirsal, keys under shotak/);
-- the database only stores the R2 key (r2_key), never the bytes.

create table if not exists photographers (
  id bigint generated always as identity primary key,
  email text not null unique,
  password_hash text,
  auth_provider text,
  name text not null,
  logo_key text,
  instagram text,
  facebook text,
  tiktok text,
  whatsapp text,
  website text,
  created_at timestamptz not null default now()
);

create table if not exists galleries (
  id bigint generated always as identity primary key,
  photographer_id bigint not null references photographers(id) on delete cascade,
  code text not null unique,
  title text not null,
  password_hash text not null,
  expires_at timestamptz not null,
  cover_file_id bigint references gallery_files(id) on delete set null,
  bride_name text,
  groom_name text,
  cover_font text default 'Playfair Display',
  album_pick_limit integer check (album_pick_limit is null or (album_pick_limit between 1 and 500)),
  event_date date,
  published boolean not null default true,
  slug text,
  -- Sharing & privacy (rail panels).
  show_event_date boolean not null default true,
  guest_password_hash text,
  show_snippets boolean not null default false,
  -- Downloads.
  allow_downloads boolean not null default true,
  allow_zip boolean not null default true,
  allow_single boolean not null default true,
  download_quality text not null default 'original',
  download_pin_enabled boolean not null default false,
  download_pin text,
  pin_for_zip boolean not null default true,
  pin_for_single boolean not null default true,
  pin_for_client boolean not null default false,
  download_limit_enabled boolean not null default false,
  download_limit integer,
  -- AI search (owner-scanned face index; descriptors stay server-side).
  ai_search_enabled boolean not null default true,
  face_login_enabled boolean not null default false,
  ai_index jsonb,
  -- Design: cover style, focal point, theme, grid style.
  cover_style text not null default 'classic',
  cover_focal text,
  theme text not null default 'cream',
  grid_style jsonb,
  created_at timestamptz not null default now()
);

create table if not exists gallery_files (
  id bigint generated always as identity primary key,
  gallery_id bigint not null references galleries(id) on delete cascade,
  r2_key text not null,
  filename text not null,
  size_bytes integer not null,
  section_id bigint references gallery_sections(id) on delete set null,
  snippet boolean not null default false,
  created_at timestamptz not null default now()
);

-- Gallery sections (Pixells-style "إضافة قسم"): named groups inside
-- one gallery ("التحضيرات", "الحفل", ...). Deleting a section NEVER
-- deletes photos — its photos move back to uncategorized (section_id
-- NULL) via the ON DELETE SET NULL above.
create table if not exists gallery_sections (
  id bigint generated always as identity primary key,
  gallery_id bigint not null references galleries(id) on delete cascade,
  title text not null,
  sort_order integer not null default 0,
  created_at timestamptz not null default now()
);

-- Client favorites: an anonymous client (client_ref, random per browser)
-- hearts photos in a gallery. One row per (gallery, photo, client).
create table if not exists gallery_favorites (
  id bigint generated always as identity primary key,
  gallery_id bigint not null references galleries(id) on delete cascade,
  file_id bigint not null references gallery_files(id) on delete cascade,
  client_ref text not null,
  created_at timestamptz not null default now(),
  unique (gallery_id, file_id, client_ref)
);

-- Album picks: the client marks the photos they want in their wedding
-- album — DIFFERENT from favorites (heart). One row per (gallery, photo,
-- client). The per-client limit lives on galleries.album_pick_limit
-- (NULL = unlimited, 1-500 = max picks per client).
create table if not exists gallery_album_picks (
  id bigint generated always as identity primary key,
  gallery_id bigint not null references galleries(id) on delete cascade,
  file_id bigint not null references gallery_files(id) on delete cascade,
  client_ref text not null,
  created_at timestamptz not null default now(),
  unique (gallery_id, file_id, client_ref)
);

-- Activity events for the photographer's in-app notifications:
-- 'open' (gallery unlocked), 'download' (single photo), 'zip' (ZIP-all),
-- 'share' (visitor shared the gallery link).
create table if not exists gallery_events (
  id bigint generated always as identity primary key,
  gallery_id bigint not null references galleries(id) on delete cascade,
  type text not null check (type in ('open', 'download', 'zip', 'share')),
  file_id bigint references gallery_files(id) on delete cascade,
  client_ref text,
  created_at timestamptz not null default now()
);

-- Client opinions / testimonials: one per (gallery, client) — a re-submit
-- updates the same row (upsert).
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

create index if not exists galleries_photographer_id_idx on galleries(photographer_id);
create unique index if not exists galleries_slug_key on galleries(slug);
create index if not exists gallery_files_gallery_id_idx on gallery_files(gallery_id);
create index if not exists gallery_sections_gallery_id_idx on gallery_sections(gallery_id);
create index if not exists gallery_files_section_id_idx on gallery_files(section_id);
create index if not exists gallery_favorites_gallery_id_idx on gallery_favorites(gallery_id);
create index if not exists gallery_album_picks_gallery_id_idx on gallery_album_picks(gallery_id);
create index if not exists gallery_events_gallery_id_idx on gallery_events(gallery_id);
create index if not exists gallery_events_created_at_idx on gallery_events(created_at desc);
create index if not exists gallery_testimonials_gallery_id_idx on gallery_testimonials(gallery_id);

-- Contact form messages from the homepage (#/contact). Stored in the
-- database only — there is no admin UI for them in this round.
create table if not exists contact_messages (
  id bigint generated always as identity primary key,
  name text not null,
  email text not null,
  message text not null,
  created_at timestamptz not null default now()
);

create index if not exists contact_messages_created_at_idx on contact_messages(created_at desc);
