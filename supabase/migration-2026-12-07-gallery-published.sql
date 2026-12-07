-- Galleries: publish state — the photographer's publish/unpublish
-- toggle on the gallery detail page (Pixells-style status pill).
-- Unpublished galleries return 404 on every public route but are NOT
-- deleted; publishing again brings them back. Nullable-safe: rows
-- created before this migration read as published (published !== false).
alter table galleries add column if not exists published boolean not null default true;
