-- Couple-name slugs for public gallery links (e.g. /#/g/sara-ahmed).
-- The random code stays the fallback address and keeps working; the slug
-- is generated from the bride/groom names when they are set, is unique,
-- and never changes once set. Photos stay protected by the gallery
-- password either way. NULLs are allowed (galleries without names) and a
-- Postgres unique index permits multiple NULLs.
alter table galleries add column if not exists slug text;
create unique index if not exists galleries_slug_key on galleries (slug);
