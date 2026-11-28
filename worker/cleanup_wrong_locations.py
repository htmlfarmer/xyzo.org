"""Clear wrong location bindings left by the pre-fix geocoder.

WHY THIS EXISTS
---------------
Nominatim answers any string, and ``geocode_one()`` accepted the first hit at
``confidence: 1.0``. Measured 2026-11-28:

    "AI"    -> Anguilla   (AI is its ISO country code)
    "CNN"   -> Cunene Province, Angola
    "must"  -> Uganda
    "why"   -> Virginia, ZA
    "your"  -> Japan
    "who"   -> Argentina

so thousands of articles are pinned somewhere they have nothing to do with.
The three code fixes (the ``jinja`` watchlist entry, ``IGNORE_LOCATION_WORDS``
and the geocode query gate) stop NEW ones; this clears the EXISTING ones.

WHAT IT DOES — AND WHAT IT DELIBERATELY DOES NOT DO
----------------------------------------------------
It clears the binding (``location_id``, ``extracted_lat/lng``,
``location_confidence``) and the junk ``location_text``, then returns the
article to ``pending`` so the fixed pipeline re-decides it. Three deliberate
choices:

* **``pending``, not ``unlocated``.** ``unlocated`` is terminal — nothing
  resets it (FIX_NOTES 1.5 parked 76k geocodable articles that way). Some of
  these ARE recoverable: "Why midterm vote-counting is taking so long in
  America's largest state" carries ``location_text = "Why"`` but is genuinely
  about a US state. Requeuing lets the AI find the real place, or correctly
  give up.
* **Both queues order ``fetched_at DESC``**, so these OLDER articles land at
  the BACK of the queue. New work is never starved, and extract's
  ``MAX_PER_CYCLE=60`` bounds the rate.
* **Publication names are NOT touched** (``Silicon Republic, IE`` and kin,
  ~15,338 articles). That is a design question about ``_source_fallback``
  using the source's own name as a place label — not a geocoder bug, and it
  was left undecided on purpose.

Only rows in ``status = 'extracted'`` are touched: a row already claimed as
``processing`` is in flight, and clearing it mid-claim races the worker.

THE TWO THINGS THIS SCRIPT GOT WRONG ON ITS FIRST RUN (both fixed, both
worth keeping): the WHERE fragments were written with an ``a.`` table alias
but executed inside ``SELECT a2.id FROM news_articles a2``, so they correlated
to the OUTER update row instead of filtering the subquery — **zero rows were
updated while the log reported 55**. And the function returned the number it
had ASKED to touch rather than the statement's ``rowcount``. Fragments are
now alias-free, and every reported count comes from ``rowcount``.

Usage::

    python3 -m worker.cleanup_wrong_locations                # dry run
    python3 -m worker.cleanup_wrong_locations --class jinja
    python3 -m worker.cleanup_wrong_locations --class all --limit 500 --apply
"""
from __future__ import annotations

import argparse
import logging
import sys

from .db import connect
from .geocode import NON_PLACE_WORDS

log = logging.getLogger("newsium.cleanup_wrong_locations")

# Agency names and photo-credit strings the extractor emitted as places.
AGENCY_WORDS = [
    "AFP", "AP", "CNN", "Getty", "Getty Images", "Reuters", "BBC", "NOS",
    "NNA", "BND", "CDU", "QNB", "Re", "ANI", "IANS", "PTI", "EFE", "DPA",
]

# The reported bug: the Jinja, UG row. Keep every article that actually
# mentions the place — a real Jinja story must survive this cleanup.
#
# FRAGMENTS ARE DELIBERATELY TABLE-ALIAS-FREE. They are executed from two
# different shapes of statement (a plain COUNT, and an id-subquery inside an
# UPDATE), so binding them to one alias silently correlates them to the wrong
# row — which is exactly how the first version of this script updated nothing
# while reporting success.
JINJA_SQL = """
    location_id = 702
    AND NOT (
        position('uganda' in lower(body)) > 0
        OR position('jinja, ug' in lower(body)) > 0
        OR position('jinja' in lower(title)) > 0
        OR position('nyege' in lower(body)) > 0
        OR position('nile' in lower(title)) > 0
    )
"""

# Each entry: (WHERE fragment, how to build its parameters).
CLASSES: dict[str, tuple[str, str]] = {
    "jinja":  (JINJA_SQL, "none"),
    "gate":   ("lower(btrim(location_text)) = ANY(%s)", "gate"),
    "ai":     ("lower(btrim(location_text)) = 'ai'", "none"),
    "agency": ("btrim(location_text) = ANY(%s)", "agency"),
}

# Already in flight — never touch these.
EXTRACTED_ONLY = " AND status = 'extracted'"

CLEAR_SQL = """
        UPDATE news_articles
        SET location_id = NULL,
            extracted_lat = NULL,
            extracted_lng = NULL,
            location_confidence = NULL,
            location_text = NULL,
            extracted_location = NULL,
            geocoded_at = NULL,
            auto_categorized_at = NULL,
            auto_categorize_status = NULL,
            auto_categorize_confidence = NULL,
            auto_categorize_city_id = NULL,
            auto_categorize_city_label = NULL,
            auto_categorize_method = NULL,
            status = 'pending'
        WHERE id IN (
            SELECT id FROM news_articles
            WHERE {where}
            ORDER BY id
            LIMIT %s
        )
"""


def _params(kind: str) -> list:
    if kind == "gate":
        return [sorted(NON_PLACE_WORDS)]
    if kind == "agency":
        return [AGENCY_WORDS]
    return []


def _where(cls: str) -> tuple[str, list]:
    frag, kind = CLASSES[cls]
    return frag + EXTRACTED_ONLY, _params(kind)


def count_wrong(conn, cls: str) -> int:
    """Rows that WOULD be requeued — extracted only, the actionable set."""
    where, params = _where(cls)
    sql = "SELECT count(*) AS n FROM news_articles WHERE " + where
    return conn.execute(sql, params).fetchone()["n"]


def clear_wrong(conn, cls: str, limit: int | None) -> int:
    """Clear the binding and requeue up to `limit` rows (None = all).

    Returns the statement's own ``rowcount`` — never the number that was
    requested. A limit that cannot be met must read as fewer rows, or the
    log claims work that did not happen (it did, once).
    """
    where, params = _where(cls)
    n = conn.execute(
        "SELECT count(*) AS n FROM news_articles WHERE " + where, params,
    ).fetchone()["n"]
    if n == 0:
        return 0
    cap = n if limit is None else min(n, limit)
    cur = conn.execute(CLEAR_SQL.format(where=where), params + [cap])
    touched = cur.rowcount
    if touched != cap:
        log.warning("%s: asked to clear %d rows, statement touched %d",
                    cls, cap, touched)
    return touched


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description="Clear wrong location bindings")
    p.add_argument("--class", dest="cls", default="all",
                   choices=sorted(CLASSES) + ["all"])
    p.add_argument("--apply", action="store_true",
                   help="actually write (default is a dry run)")
    p.add_argument("--limit", type=int, default=None,
                   help="cap rows per class, for a cautious first pass")
    args = p.parse_args(argv)

    classes = sorted(CLASSES) if args.cls == "all" else [args.cls]
    total = 0
    with connect() as conn:
        for cls in classes:
            if args.apply:
                n = clear_wrong(conn, cls, args.limit)
                conn.commit()
                verb = "requeued"
            else:
                n = count_wrong(conn, cls)
                verb = "would requeue"
            total += n
            log.info("%-8s %s %d articles", cls, verb, n)

    mode = "APPLIED" if args.apply else "DRY RUN (nothing written)"
    log.info("total: %d articles — %s", total, mode)
    if not args.apply:
        print("\nDry run. Re-run with --apply to write.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
