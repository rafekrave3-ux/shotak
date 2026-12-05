-- Shotak — social login (2026-12-05). Idempotent: safe to run twice.
-- OAuth-only photographers have no password: password_hash becomes
-- nullable, and auth_provider records which provider created the
-- account ('google' / 'facebook'; null for email+password accounts).
alter table photographers alter column password_hash drop not null;
alter table photographers add column if not exists auth_provider text;
