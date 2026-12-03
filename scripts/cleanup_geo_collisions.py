#!/usr/bin/env python3
"""Repair the four geolocation collisions measured on 2026-11-30.

WHAT WAS WRONG
--------------
1. ascii_fold() stripped diacritics before the lookup, so the common
   Vietnamese word "chue" (chairman) matched the city Chu — 22,526
   articles — and Spanish "chillan" (they scream) matched Chillan.
2. The prefix path dropped the token's last character and took the first
   key starting with what remained, so "Chile" reached Chillan (9,747 of
   Chillan's 15,906 articles mention Chile and never Chillan).
3. wiki_geo resolved keywords through entity_locations first and
   _source_fallback recorded that as a text-derived placement, so Nvidia
   articles landed on Santa Clara and then counted as evidence that the
   source reports from Santa Clara.
4. geocode_one() accepted a publication's own name as a place, and
   find_location_by_coords() — LIMIT 1, no ORDER BY — handed that row to
   EVERY article at those coordinates. One junk row at a city centre
   hijacks the whole city: "Silicon Republic, IE" sits on Dublin and
   holds 17,586 articles, "WXYZ Detroit (Channel 7), US" sits on
   Washington DC and holds 17,460.

The code fixes stop NEW pollution. This script clears what is already
there, in three passes:

  A. repoint articles off junk LABEL rows onto a verified row at the
     same coordinates (coordinates never move — only the label);
  B. re-decide the TEXT-derived articles sitting on a collision city,
     with the fixed matcher — decided first, overwritten only when a
     decision exists, so no article can lose its placement;
  C. recompute news_source_geography for every source whose profile is
     poisoned, which is what stops the fallback stream following the old
     wrong city;
  D. re-decide the PROFILE-derived articles on a collision city — the
     bulk of what the reader actually sees, and it must follow C or it
     simply writes the poisoned answer back.

Order is load-bearing: B before C (the false text matches are what
poison the profiles), C before D (the fallback reads the profile).
Every pass defaults to a dry run; watch A and B in --dry-run first.

USAGE
-----
    python3 scripts/cleanup_geo_collisions.py --dry-run
    python3 scripts/cleanup_geo_collisions.py --apply
    python3 scripts/cleanup_geo_collisions.py --apply --pass A
    python3 scripts/cleanup_geo_collisions.py --apply --pass B --limit 5000
"""
from __future__ import annotations

import argparse
import logging
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from worker.db import connect
from worker.geocode import _is_not_a_place

log = logging.getLogger("cleanup_geo_collisions")

# Cities whose name was reached by a fold or a prefix collision. The
# counts are the measured pile size on 2026-11-30.
COLLISION_PLACES = [
    # Outlet/address labels — pass C reads this list, and a source whose
    # profile names one of these was not being recomputed at all.
    "Silicon Republic, IE",
    "36Kr Global, CN",
    "WXYZ Detroit (Channel 7), US",
    "Arab Times Kuwait, KW",
    "Chũ, VN",
    "Chillán, CL",
    "Schöneberg, DE",
    "Lahti, FI",
    "Kentron, AM",
    "Karaj, IR",
    "Ebina, JP",
    "Salé, MA",
    "Sharjah, AE",
    "Cardiff, GB",
    "Bari, IT",
    "Santarém, BR",
]


def junk_rows(conn):
    with conn.cursor() as cur:
        cur.execute(
            "SELECT id, place_name, lat, lng FROM news_locations ORDER BY id")
        rows = cur.fetchall()
    return [r for r in rows if _is_not_a_place(r["place_name"] or "")]


def _is_verified_place(conn, name: str, lat: float, lng: float) -> bool:
    """True only when the label names something we can point at.

    The outlet word-list test alone is not enough to choose a TARGET: the
    dry run repointed articles from "Associated Press" onto "Prometheus"
    and from "Republic of Congo" onto "Naked Attraction", because those
    labels happen not to contain an outlet word. A target must be a
    country in the ISO table or a city in world_cities, or it is no
    better than the row we are leaving.
    """
    from worker.geocode import _is_country_name
    if not name:
        return False
    base = name.split(",")[0].strip()
    if _is_country_name(base):
        return True
    with conn.cursor() as cur:
        cur.execute(
            """SELECT lat, lng FROM world_cities
               WHERE lower(name) = lower(%s) OR lower(ascii_name) = lower(%s)
               ORDER BY population DESC NULLS LAST
               LIMIT 1""",
            (base, base))
        row = cur.fetchone()
    if row is None:
        return False
    # The NAME must agree with the coordinates too. Two rows share
    # Chongqing's centre and one of them is labelled Leshan, 300 km away:
    # accepting it would trade an obvious junk label for a plausible
    # wrong one, which is worse. Same for a Tacloban address whose
    # neighbour calls itself Greater Mexico City.
    dlat = abs(float(row["lat"]) - lat) * 111.0
    dlng = abs(float(row["lng"]) - lng) * 111.0
    return (dlat * dlat + dlng * dlng) ** 0.5 <= 60.0


def canonical_for(conn, lat, lng, exclude_id):
    """The best VERIFIED real-place row near these coordinates, or None."""
    with conn.cursor() as cur:
        cur.execute(
            """SELECT id, place_name FROM news_locations
               WHERE id != %s
                 AND ST_DWithin(geom::geography,
                     ST_SetSRID(ST_MakePoint(%s, %s), 4326)::geography, 500)
               ORDER BY id""",
            (exclude_id, lng, lat))
        rows = cur.fetchall()
    good = [r for r in rows
            if not _is_not_a_place(r["place_name"] or "")
            and _is_verified_place(conn, r["place_name"], lat, lng)]
    if not good:
        return None
    with conn.cursor() as cur:
        cur.execute(
            """SELECT location_id, count(*) n FROM news_articles
               WHERE location_id = ANY(%s) GROUP BY location_id""",
            ([r["id"] for r in good],))
        counts = {r["location_id"]: r["n"] for r in cur.fetchall()}
    good.sort(key=lambda r: (-counts.get(r["id"], 0), r["id"]))
    return good[0]


def _exec_retry(conn, sql: str, params: tuple, tries: int = 8) -> int:
    """Run one UPDATE, retrying on timeout/lock loss.

    Measured: the statement itself costs ~7.7 s, so a 5 min timeout means
    it was WAITING, not working. The live workers write this table
    continuously, so a single unlucky batch must not abort a 77k-row
    cleanup -- each try gets its own 60 s budget and a short backoff.
    """
    import time
    delay = 2.0
    for attempt in range(tries):
        try:
            with conn.cursor() as cur:
                cur.execute("SET LOCAL statement_timeout = '60s'")
                cur.execute(sql, params)
                n = cur.rowcount
            conn.commit()
            return n
        except Exception as e:
            conn.rollback()
            if attempt == tries - 1:
                raise
            log.warning("    batch retry %d/%d after %s", attempt + 1, tries,
                        type(e).__name__)
            time.sleep(delay)
            delay = min(delay * 1.7, 30.0)
    return 0


def pass_a_repoint(conn, apply: bool, limit: int | None) -> tuple[int, int]:
    """Move articles off junk label rows onto the canonical row."""
    rows = junk_rows(conn)
    moved = stuck = 0
    for r in rows:
        if limit and moved >= limit:
            break
        target = canonical_for(conn, r["lat"], r["lng"], r["id"])
        if not target:
            log.info("  no canonical row within 500 m of %r (id %s) — left alone",
                     r["place_name"], r["id"])
            stuck += 1
            continue
        with conn.cursor() as cur:
            cur.execute(
                "SELECT count(*) n FROM news_articles WHERE location_id = %s",
                (r["id"],))
            n = cur.fetchone()["n"]
        if n == 0:
            # Deliberately NOT deleted. news_events.primary_location_id
            # references this table with ON DELETE SET NULL, so deleting a
            # row cascades an UPDATE across news_events and blew the 5 min
            # statement_timeout on the very first attempt. An EMPTY junk
            # row is inert: find_location_by_coords() now filters junk
            # labels out before it chooses, so it can only ever be picked
            # when it is the sole row at that point.
            log.info("  (empty) %-46r left in place — inert", r["place_name"])
            continue
        log.info("  %6d articles  %-46r -> %r", n, r["place_name"],
                 target["place_name"])
        if apply:
            # Chunked AND retried: a single UPDATE over 17k rows of a
            # table the live workers are writing to waits on row locks and
            # blew the 5 min statement_timeout (Silicon Republic ->
            # Dublin). Measured on an idle moment the same statement takes
            # 7.7 s, so the failures are transient contention, not cost --
            # batches of 500 commit as they go, each under a 60 s budget,
            # and a timeout is retried rather than aborting the run. A
            # later failure therefore keeps the earlier work.
            done = 0
            while True:
                batch = _exec_retry(
                    conn,
                    """UPDATE news_articles SET location_id = %s
                       WHERE id IN (
                         SELECT id FROM news_articles
                         WHERE location_id = %s LIMIT 500)""",
                    (target["id"], r["id"]))
                done += batch
                if batch == 0:
                    break
            with conn.cursor() as cur:
                cur.execute("SELECT count(*) n FROM news_articles "
                            "WHERE location_id = %s", (r["id"],))
                remaining = cur.fetchone()["n"]
            if remaining:
                log.warning("    %r still holds %d articles — row kept",
                            r["place_name"], remaining)
            else:
                # Best effort only: the ON DELETE SET NULL cascade into
                # news_events is the expensive part, and a row with no
                # articles left is inert anyway. A timeout here must not
                # abort the remaining rows.
                try:
                    with conn.cursor() as cur:
                        cur.execute("SET LOCAL statement_timeout = '120s'")
                        cur.execute("DELETE FROM news_locations WHERE id = %s",
                                    (r["id"],))
                    conn.commit()
                except Exception as e:
                    conn.rollback()
                    log.info("    delete skipped for %r (%s) — left empty",
                             r["place_name"], type(e).__name__)
            n = done
        moved += n
    return moved, stuck


def pass_b_clear(conn, apply: bool, limit: int | None) -> list[int]:
    """Collect the content-placed articles sitting on a collision city.

    Only fast_path / nn_word_freq rows: a source_fallback row did not
    come from the text, so its placement follows the profile, which pass
    C recomputes.

    IT COLLECTS AND DOES NOT UN-BIND. The obvious first step is to clear
    the wrong placement and re-decide afterwards, and it is wrong: an
    article the fixed code cannot place would lose its location and drop
    off the map, and the queue that would recover it
    (extract._fetch_pending / auto_categorize._fetch_pending, both
    ORDER BY fetched_at DESC) puts these OLD rows at the BACK of a
    45,754-article backlog reaching to 2026-09-06. So the rows are
    decided FIRST and overwritten only when a decision exists — no
    article can end up worse off than it started.
    """
    marks = ",".join(["%s"] * len(COLLISION_PLACES))
    sql = f"""
        SELECT a.id FROM news_articles a
        JOIN news_locations l ON l.id = a.location_id
        WHERE a.status = 'extracted'
          AND a.auto_categorize_method IN ('fast_path', 'nn_word_freq')
          AND l.place_name IN ({marks})
        ORDER BY a.id"""
    if limit:
        sql += f" LIMIT {int(limit)}"
    with conn.cursor() as cur:
        cur.execute(sql, tuple(COLLISION_PLACES))
        ids = [r["id"] for r in cur.fetchall()]
    log.info("  %d content-placed articles on a collision city", len(ids))
    # NOTHING IS UNBOUND HERE — see the docstring.
    return ids


def _record_with_retry(conn, article_id: int, decision: dict) -> None:
    """_record_apply, retried on lock/timeout — same reasoning as
    _exec_retry: the live workers write this table continuously and one
    unlucky row must not abort a 37k-row re-decision."""
    import time
    from worker.auto_categorize import _record_apply
    delay = 1.0
    for attempt in range(6):
        try:
            _record_apply(article_id, decision, conn=conn)
            conn.commit()
            return
        except Exception:
            conn.rollback()
            if attempt == 5:
                raise
            time.sleep(delay)
            delay = min(delay * 1.7, 20.0)


def pass_b_redecide(ids: list[int], apply: bool) -> dict:
    """Re-run the shipped decision on the cleared rows, in place.

    Uses worker.auto_categorize's own _decide / _source_fallback rather
    than a copy of their logic: a second implementation is a second
    source of truth, and this run's whole purpose is to move rows onto
    what the FIXED code says.
    """
    if not apply or not ids:
        return {"redecided": 0, "relocated": 0, "kept": 0, "failed": 0}
    from worker.auto_categorize import _decide, _source_fallback
    from worker.db import connect as _connect

    redecided = relocated = failed = kept = 0
    with _connect() as conn, conn.cursor() as cur:
        for i in range(0, len(ids), 500):
            chunk = ids[i:i + 500]
            cur.execute(
                """SELECT id, title, body, source_id, detected_lang, word_freq
                   FROM news_articles WHERE id = ANY(%s)""", (chunk,))
            rows = cur.fetchall()
            for art in rows:
                try:
                    d = _decide(dict(art))
                    if not d or d.get("status") in (None, "no_match"):
                        d = _source_fallback(dict(art))
                    if not d or not d.get("city"):
                        # No place found with the fixed code — leave the
                        # article exactly where it already is.
                        kept += 1
                        continue
                    d["raw_title"] = art.get("title") or ""
                    _record_with_retry(conn, art["id"], d)
                    redecided += 1
                    if d.get("city") and d["city"].get("lat") is not None:
                        relocated += 1
                except Exception as e:
                    failed += 1
                    log.debug("redecide %s failed: %s", art["id"], e)
            conn.commit()
            log.info("    %d/%d attempted — %d re-placed, %d kept as-is, "
                     "%d failed", min(i + 500, len(ids)), len(ids),
                     redecided, kept, failed)
    return {"redecided": redecided, "relocated": relocated,
            "kept": kept, "failed": failed}


def pass_d_targets(conn, limit: int | None) -> list[int]:
    """The source_fallback rows sitting on a collision city.

    Pass B handles the text-derived placements; these are the ones the
    poisoned PROFILE put there, and they are the bulk of what the reader
    sees — Chũ held ~19,000 of them against ~3,500 from the matcher.
    Re-deciding them now is safe precisely because pass C has already
    recomputed the profiles they are read from.
    """
    marks = ",".join(["%s"] * len(COLLISION_PLACES))
    sql = f"""
        SELECT a.id FROM news_articles a
        JOIN news_locations l ON l.id = a.location_id
        WHERE a.status = 'extracted'
          AND a.auto_categorize_method = 'source_fallback'
          AND l.place_name IN ({marks})
        ORDER BY a.id"""
    if limit:
        sql += f" LIMIT {int(limit)}"
    with conn.cursor() as cur:
        cur.execute(sql, tuple(COLLISION_PLACES))
        return [r["id"] for r in cur.fetchall()]


def pass_c_reprofile(conn, apply: bool) -> int:
    """Recompute news_source_geography for every poisoned source."""
    like = tuple(f"%{p}%" for p in COLLISION_PLACES)
    cond = " OR ".join(["top_cities::text LIKE %s"] * len(COLLISION_PLACES))
    with conn.cursor() as cur:
        cur.execute(
            f"""SELECT DISTINCT source_id FROM news_source_geography
                WHERE top_cities IS NOT NULL AND ({cond})""",
            like)
        ids = [r["source_id"] for r in cur.fetchall()]
    log.info("  %d sources with a poisoned top_cities profile", len(ids))
    if not apply:
        return len(ids)
    from worker.source_profiles import compute_all_profiles
    done = 0
    for sid in ids:
        try:
            compute_all_profiles(int(sid))
            done += 1
        except Exception as e:
            log.warning("  source %s failed: %s", sid, e)
    log.info("  recomputed %d/%d", done, len(ids))
    return done


def main() -> int:
    ap = argparse.ArgumentParser(
        description=__doc__,
        formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--apply", action="store_true",
                    help="write changes (default is a dry run)")
    ap.add_argument("--dry-run", dest="apply", action="store_false",
                    help="report what would change and change nothing "
                         "(the default; spelled out for readability)")
    ap.add_argument("--pass", dest="passes", action="append",
                    choices=["A", "B", "C", "D"],
                    help="run only these passes (default A,B,C,D)")
    ap.add_argument("--limit", type=int, default=None,
                    help="cap rows per pass (safety)")
    ap.add_argument("-v", "--verbose", action="store_true")
    args = ap.parse_args()

    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format="%(message)s")

    mode = "APPLY" if args.apply else "DRY RUN (no changes)"
    passes = args.passes or ["A", "B", "C", "D"]
    log.info("=== geolocation collision cleanup — %s ===", mode)

    # The long passes open their OWN connections (pass_b_redecide holds
    # one for over an hour), so the short work is scoped tightly here: an
    # outer connection left idle-in-transaction through a two-hour
    # re-decision is killed by idle_in_transaction_session_timeout, which
    # is exactly the traceback this run produced on its first attempt.
    cleared: list[int] = []
    with connect() as conn:
        if "A" in passes:
            log.info("[A] repoint articles off junk label rows")
            moved, stuck = pass_a_repoint(conn, args.apply, args.limit)
            log.info("    %d articles moved, %d rows left (no canonical nearby)",
                     moved, stuck)
        # B must run BEFORE C: the false fast_path placements are what
        # poison the profiles, so collecting them first is what lets the
        # recompute see a clean corpus.
        if "B" in passes:
            log.info("[B] collect the text-derived articles on a collision city")
            cleared = pass_b_clear(conn, args.apply, args.limit)
        if "C" in passes:
            log.info("[C] recompute poisoned source profiles")
            pass_c_reprofile(conn, args.apply)

    if "B" in passes and cleared:
        log.info("[B] re-decide the text-derived articles with the fixed code")
        stats = pass_b_redecide(cleared, args.apply)
        log.info("    %(redecided)d re-placed, %(kept)d kept as-is, "
                 "%(failed)d failed", stats)

    # D MUST FOLLOW C: these rows are placed by the profile, so
    # re-deciding them before the profile is recomputed would simply
    # write the poisoned answer back.
    if "D" in passes:
        log.info("[D] re-decide the profile-placed articles")
        with connect() as conn:
            ids = pass_d_targets(conn, args.limit)
        log.info("  %d source_fallback articles on a collision city", len(ids))
        stats = pass_b_redecide(ids, args.apply)
        log.info("    %(redecided)d re-placed, %(kept)d kept as-is, "
                 "%(failed)d failed", stats)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
