-- Couple names + cover font for the gallery cover hero (2026-12-05).
-- Idempotent — safe to run more than once.
alter table galleries add column if not exists bride_name text;
alter table galleries add column if not exists groom_name text;
alter table galleries add column if not exists cover_font text;
