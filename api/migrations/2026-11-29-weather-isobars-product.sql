-- Which GRIB product each source's lines were cut from (2026-11-29).
--
-- Owner report (2026-11-29): *"it looks like our pressure lines or
-- isometric pressure lines are not connecting correctly do you see how
-- the green lines look all messed up in this area?"*
--
-- The published GFS set had been cut from the **1°** product, because
-- NOMADS' filter server 404'd on the 0.25° file for that cycle and
-- `fetch_grib_field()` fell back as designed. NOTHING recorded which
-- product won, and two things went wrong because of it:
--
--   * **The no-op guard could not upgrade.** It compares `run_time`
--     and `interval_hpa` — the two things the previous migration
--     added — and neither says anything about the product. So once the
--     1° set was published for a cycle, every later tick correctly
--     reported "already published" and skipped, and would not redo the
--     work when 0.25° appeared later that hour. The coarse set stuck
--     for the whole cycle; the map had to be repaired by hand with
--     `--run`.
--   * **The reader was told the wrong resolution.** The API's
--     `source_label` is the static string "NOAA GFS 0.25°", so a 1°
--     chart was attributed as 0.25°.
--
-- The build table is where build parameters live — its own migration
-- says *"Any future parameter ... belongs here too"* — and which
-- product you cut with is exactly that.
--
-- **Backfill is truthful, not a guess:** the GFS rows published at
-- this moment were cut from 0p25 (verified 2026-11-29: 20,239 rows,
-- 4.7 % of endpoints on the integer lattice — against 54,837 of
-- 59,945, i.e. 91.5 %, for the 1° set, whose every endpoint carries
-- an integer coordinate because a 1° crossing lands on a grid line).
--
-- NULL means *unknown*. The reader of this column must treat NULL as
-- "do not rebuild" — see `needs_rebuild()` — so a row written before
-- this migration can never start a rebuild loop.
--
-- Applied 2026-11-29.

ALTER TABLE weather_isobars_build
    ADD COLUMN IF NOT EXISTS product TEXT;

UPDATE weather_isobars_build
   SET product = CASE source WHEN 'gfs' THEN '0p25' ELSE '0p1' END
 WHERE product IS NULL;

COMMENT ON COLUMN weather_isobars_build.product IS
  'GRIB product the lines were cut from (GFS: 0p25 | 1p00; ECMWF: 0p1). NULL = unknown, never a reason to rebuild.';
