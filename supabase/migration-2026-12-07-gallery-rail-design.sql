-- Gallery rail panels + design (Pixells-style sub-pages): sharing &
-- privacy, downloads, AI search, cover styles, fonts, themes, grid
-- styles, analytics. All columns are nullable-safe with defaults so
-- existing galleries keep working unchanged; the app treats a missing
-- column (pre-migration) as the default via the PGRST204 fallback.
alter table galleries add column if not exists show_event_date boolean not null default true;
alter table galleries add column if not exists guest_password_hash text;
alter table galleries add column if not exists show_snippets boolean not null default false;
alter table galleries add column if not exists allow_downloads boolean not null default true;
alter table galleries add column if not exists allow_zip boolean not null default true;
alter table galleries add column if not exists allow_single boolean not null default true;
alter table galleries add column if not exists download_quality text not null default 'original';
alter table galleries add column if not exists download_pin_enabled boolean not null default false;
alter table galleries add column if not exists download_pin text;
alter table galleries add column if not exists pin_for_zip boolean not null default true;
alter table galleries add column if not exists pin_for_single boolean not null default true;
alter table galleries add column if not exists pin_for_client boolean not null default false;
alter table galleries add column if not exists download_limit_enabled boolean not null default false;
alter table galleries add column if not exists download_limit integer;
alter table galleries add column if not exists ai_search_enabled boolean not null default true;
alter table galleries add column if not exists face_login_enabled boolean not null default false;
alter table galleries add column if not exists ai_index jsonb;
alter table galleries add column if not exists cover_style text not null default 'classic';
alter table galleries add column if not exists cover_focal text;
alter table galleries add column if not exists theme text not null default 'cream';
alter table galleries add column if not exists grid_style jsonb;
-- Snippet photos: shown before the password when show_snippets is on.
alter table gallery_files add column if not exists snippet boolean not null default false;
-- 'share' events: a visitor sharing the gallery (analytics "instant shares").
alter table gallery_events drop constraint if exists gallery_events_type_check;
alter table gallery_events add constraint gallery_events_type_check check (type in ('open', 'download', 'zip', 'share'));
