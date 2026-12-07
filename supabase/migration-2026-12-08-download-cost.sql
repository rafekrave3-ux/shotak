-- Download cost at download time (follow-up to the download-limit race
-- fix): store how many downloads a ZIP consumed in the gallery_events
-- row itself, so the allowance no longer has to be recomputed from the
-- gallery's CURRENT photo count (which changes when photos are added
-- or deleted after the download). The cost-storage logic is NOT in
-- this migration — it is a follow-up server change.
alter table gallery_events add column if not exists download_count integer;
