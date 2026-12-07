-- Galleries: event date (the wedding / session date) — shown under the
-- gallery photo on the galleries page ("DEC 09, 2026") and used by the
-- "event date" filter there. Nullable: galleries created before this
-- migration simply have no event date and show no date line.
alter table galleries add column if not exists event_date date;
