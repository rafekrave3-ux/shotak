-- Contact-message read state: the admin inbox can mark messages read
-- and the overview counts only unread ones. Pre-migration rows read
-- as unread (the column is absent, so the server treats it as false).
alter table contact_messages add column if not exists read boolean not null default false;
