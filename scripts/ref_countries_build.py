#!/usr/bin/env python3
"""Load Natural Earth 50m country polygons into `ref_countries`.

WHY
---
`GET /api/pins?country=PK` (and ``region=``) need two things from one
place: the ISO-2 code a reader's word resolves to, and the polygon that
code's geography is. Keeping both in ONE table means the codes the API
resolves and the geometry the SQL tests can never disagree — a second,
hand-maintained country list is exactly the kind of copy that drifts.

The source is already in the repo: `maps/ne_50m_admin_0_countries.zip`
(Natural Earth, public domain). Nothing is downloaded.

USAGE
-----
    python3 scripts/ref_countries_build.py            # load / refresh
    python3 scripts/ref_countries_build.py --dry-run  # report only

The table is a REFERENCE table: the test suite's TRUNCATE does not touch
it, so a test database keeps it between runs. Re-running is idempotent —
the swap is one transaction, so a failure leaves the old rows in place.

Requires `ogr2ogr` (GDAL), which the Köppen and river builders already
depend on.
"""

from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
import zipfile

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, REPO)

ZIP_PATH = os.path.join(REPO, "maps", "ne_50m_admin_0_countries.zip")
LAYER = "ne_50m_admin_0_countries"
STAGE = "ref_countries_stage"

DDL = """
CREATE TABLE IF NOT EXISTS ref_countries (
    iso_a2     text PRIMARY KEY,
    iso_a3     text,
    name       text NOT NULL,
    name_long  text,
    formal_en  text,
    name_alt   text,
    continent  text,
    region_un  text,
    subregion  text,
    geom       geometry(MultiPolygon, 4326) NOT NULL
);
CREATE INDEX IF NOT EXISTS ref_countries_geom_gix ON ref_countries USING GIST (geom);
CREATE INDEX IF NOT EXISTS ref_countries_name_idx ON ref_countries (lower(name));
CREATE INDEX IF NOT EXISTS ref_countries_region_idx ON ref_countries (region_un, subregion);
"""

# The swap. Natural Earth marks dependencies with no assigned code as
# '-99' — those rows are dropped rather than published under a fake
# code, because a country filter that matches a placeholder is a filter
# that matches nothing anybody asked for.
# THE '-99' RULE, AND WHY THERE ARE TWO COLUMNS.
#
# Natural Earth leaves ISO_A2 as '-99' for France, Norway and Kosovo (and
# a handful of disputed territories), putting the real code in ISO_A2_EH.
# Taking ISO_A2 alone drops those countries from the filter entirely —
# "country=France" would answer "unknown country", which is a filter that
# silently fails on three well-known countries.
#
# But ISO_A2_EH ALSO carries codes for territories that are NOT separate
# countries (Indian Ocean Territories -> AU, Ashmore and Cartier -> AU),
# so the EH value can collide with a real row. The ORDER BY puts rows
# with a genuine ISO_A2 first and ON CONFLICT keeps the first one: the
# sovereign country wins its own code, the dependency is dropped. A
# dependency's polygon is not what a reader means by "France".
#
# Rows with no code at all (Somaliland, Northern Cyprus, Siachen) are
# excluded rather than published under a placeholder: a country filter
# that matches a placeholder matches nothing anybody asked for.
SWAP = """
BEGIN;
DELETE FROM ref_countries;
INSERT INTO ref_countries (iso_a2, iso_a3, name, name_long, formal_en, name_alt,
                           continent, region_un, subregion, geom)
SELECT code,
       code3,
       name,
       NULLIF(name_long, ''),
       NULLIF(formal_en, ''),
       NULLIF(name_alt, ''),
       NULLIF(continent, ''),
       NULLIF(region_un, ''),
       NULLIF(subregion, ''),
       ST_Multi(geom::geometry)
FROM (
    -- THE SHAPE TEST IS A REGEX, NOT A LENGTH CHECK.
    -- ISO_A2 is '-99' for France/Norway/Kosovo AND it is 'CN-TW' for
    -- Taiwan — both wrong, both in the SAME column — so a length-2 rule
    -- fixes the first while silently dropping the second. Taiwan was
    -- missing for exactly that reason. Accept only a value that IS an
    -- ISO-3166-1 alpha-2, otherwise fall through to ISO_A2_EH.
    SELECT CASE WHEN trim(iso_a2)    ~ '^[A-Z]{2}$' THEN trim(iso_a2)
                WHEN trim(iso_a2_eh) ~ '^[A-Z]{2}$' THEN trim(iso_a2_eh)
                ELSE NULL END AS code,
           CASE WHEN trim(iso_a3)    ~ '^[A-Z]{3}$' THEN trim(iso_a3)
                WHEN trim(iso_a3_eh) ~ '^[A-Z]{3}$' THEN trim(iso_a3_eh)
                ELSE NULL END AS code3,
           name, name_long, formal_en, name_alt, continent, region_un, subregion,
           geom,
           (trim(iso_a2) ~ '^[A-Z]{2}$') AS real_code
    FROM ref_countries_stage
) src
WHERE code IS NOT NULL
ORDER BY real_code DESC, name
ON CONFLICT (iso_a2) DO NOTHING;
COMMIT;
"""

VERIFY = """
SELECT count(*) AS rows,
       count(DISTINCT iso_a2) AS codes,
       count(*) FILTER (WHERE region_un IS NOT NULL) AS with_region
FROM ref_countries
"""


def _load_stage(workdir: str) -> None:
    """ogr2ogr the shapefile into ref_countries_stage (fresh each run)."""
    with zipfile.ZipFile(ZIP_PATH) as z:
        z.extractall(workdir)
    shp = os.path.join(workdir, f"{LAYER}.shp")

    db, user = _dsn()
    subprocess.run(["ogr2ogr", "-f", "PostgreSQL",
                    f"PG:dbname={db} user={user}",
                    shp, "-nln", STAGE, "-overwrite",
                    "-nlt", "PROMOTE_TO_MULTI",
                    "-lco", "GEOMETRY_NAME=geom",
                    "-dialect", "SQLITE",
                    # ISO_A2 is '-99' for FRANCE, NORWAY and KOSOVO in this
                    # dataset — the real code lives in ISO_A2_EH ("EH" =
                    # "including Holy See"). Selecting ISO_A2 alone dropped
                    # three countries from the filter entirely, which surfaces
                    # as "unknown country: France" on a perfectly good query.
                    "-sql", ("SELECT ISO_A2, ISO_A2_EH, ISO_A3, ISO_A3_EH, "
                             "NAME, NAME_LONG, FORMAL_EN, "
                             "NAME_ALT, CONTINENT, REGION_UN, SUBREGION, geometry "
                             f"FROM {LAYER}")],
                   check=True, capture_output=True, text=True)


def _dsn() -> tuple[str, str]:
    """(database, user) from XYZO_DB_URL / XYZO_DB_DSN, or ('xyzo', 'xyzo_app').

    ogr2ogr opens its OWN libpq connection, so it must be handed the user
    explicitly: without it GDAL falls back to the OS username, creates the
    stage table AS THAT ROLE, and our psycopg connection then fails with
    "permission denied for table ref_countries_stage" — which is exactly
    how this first ran.
    """
    import re
    for var in ("XYZO_DB_URL", "XYZO_DB_DSN"):
        url = os.environ.get(var, "")
        if not url:
            continue
        db = re.search(r"/([^/?]+)(?:\?|$)", url)
        user = re.search(r"://([^:/@]+)(?::[^@]*)?@", url)
        if db:
            return db.group(1), (user.group(1) if user else "xyzo_app")
    return "xyzo", "xyzo_app"


def main() -> int:
    ap = argparse.ArgumentParser(description="Load ref_countries from Natural Earth 50m")
    ap.add_argument("--dry-run", action="store_true", help="Report only, do not write")
    args = ap.parse_args()

    if not os.path.exists(ZIP_PATH):
        print(f"ERROR: source shapefile missing: {ZIP_PATH}", file=sys.stderr)
        return 1
    if not shutil.which("ogr2ogr"):
        print("ERROR: ogr2ogr (GDAL) not found on PATH", file=sys.stderr)
        return 1

    from worker.db import connect

    if args.dry_run:
        print(f"[dry-run] would load ref_countries from {ZIP_PATH}")
        db, user = _dsn()
        print(f"[dry-run] target database: {db} as {user}")
        return 0

    with connect() as conn, conn.cursor() as cur:
        cur.execute(DDL)
        conn.commit()

    # ogr2ogr talks to PostgreSQL directly (it needs its own libpq
    # connection, not our psycopg cursor); we then do the filtered swap
    # ourselves so the '-99' rule lives in ONE place — here — rather than
    # inside an SQL dialect expression nobody can read.
    import tempfile
    with tempfile.TemporaryDirectory() as workdir:
        try:
            _load_stage(workdir)
        except subprocess.CalledProcessError as e:
            print("ERROR: ogr2ogr failed:\n" + (e.stderr or ""), file=sys.stderr)
            return 1

        with connect() as conn, conn.cursor() as cur:
            cur.execute(SWAP)
            cur.execute(f"DROP TABLE IF EXISTS {STAGE}")
            cur.execute(VERIFY)
            # worker.db connects with row_factory=dict_row, so fetchone()
            # returns a DICT. Unpacking it as a tuple yields the COLUMN
            # NAMES — the three strings — which is why this printed
            # "rows rows, codes distinct…" instead of the counts.
            # Index it instead of unpacking it.
            stats = cur.fetchone()
            rows = stats["rows"]
            codes = stats["codes"]
            with_region = stats["with_region"]
            conn.commit()

    if not rows:
        print("ERROR: ref_countries loaded 0 rows", file=sys.stderr)
        return 1
    print(f"ref_countries: {rows} rows, {codes} distinct ISO-2 codes, "
          f"{with_region} with a UN region")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
