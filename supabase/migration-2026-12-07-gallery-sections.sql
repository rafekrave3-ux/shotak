-- Gallery sections (Pixells-style): the photographer groups a gallery's
-- photos under named sections (e.g. "التحضيرات", "الحفل"). A section is
-- only a label — deleting one NEVER deletes photos: its photos move
-- back to uncategorized (section_id NULL) via the ON DELETE SET NULL
-- foreign key below (and the API nulls them explicitly first).
create table if not exists gallery_sections (
  id bigint generated always as identity primary key,
  gallery_id bigint not null references galleries(id) on delete cascade,
  title text not null,
  sort_order integer not null default 0,
  created_at timestamptz not null default now()
);

alter table gallery_files add column if not exists section_id bigint references gallery_sections(id) on delete set null;

create index if not exists gallery_sections_gallery_id_idx on gallery_sections(gallery_id);
create index if not exists gallery_files_section_id_idx on gallery_files(section_id);
