#!/usr/bin/env python3
"""Build the frozen ranking evaluation set (T1.3) and its baseline.

WHY THIS EXISTS

The ranking model cannot be trusted until something can measure it, and
nn_model_registry records the disease directly: article_understanding
carries metrics = {} - an empty object, never a validation number. A
falling training loss is not a quality metric; the permutation control
(T1.3a) already proved that, by scoring a SHUFFLED-label model within
0.0003 of the real one.

WHAT THE LABELS ARE

139 reader interactions carry an article_id - 93 source_click (the reader
went through to the publisher) and 46 pin_view. These exist because T4.2
repaired the forward id-join; before it, pin_click linked 0 of 269 rows.
Three diagnostic rows written by that repair were deleted on 2026-12-06
(ids 61400-61402, metadata "T4.2 ..."), which is what took 142 to 139.

125 of the 139 sit in a session that also ran a search, which is what
makes a (query, candidate, relevance) triple possible at all - T1.3b
proved the task is not learnable without one.

WHAT IS FROZEN

eval/ranking.jsonl and eval/baseline.json. Re-running this script
rebuilds them; baseline.json records the sha256 of the jsonl so silent
drift between the two fails the gate test.

THE FROZEN REFERENCE TIME IS LOAD-BEARING.

The incumbent ranking contains a freshness term
(GREATEST(0, 100 - hours_since_fetched)), so computed against NOW() the
same query returns a different order every minute and the baseline is not
reproducible. --frozen-at (default: the newest label) fixes it, and the
value is recorded in the baseline file.
"""

import argparse
import hashlib
import json
import os
import sys
import time
from datetime import datetime, timedelta, timezone

from worker.db import connect
from worker.ranking_metrics import score_groups

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
EVAL_DIR = os.path.join(REPO, "eval")

# Candidate pool depth. The reader rarely scrolls past a screenful, and a
# pool of 50 keeps one query from dominating the file while leaving room
# for a model to rank differently from the baseline.
POOL = 50
K = 10

# The composite the incumbent orders by - api/src/routes/pins.ts, strict
# (ts_rank_cd) branch. Only columns that live ON news_articles are used;
# is_top_story and source_count arrive via LATERAL joins in the API and
# are deliberately not reproduced here, because a baseline that silently
# differs from the thing it claims to be is worse than one that is
# honestly narrower. The expression is recorded in baseline.json.
SCORE_SQL = """
    COALESCE(ts_rank_cd(to_tsvector('english', a.title),
                        plainto_tsquery('english', %(q)s)), 0) * 10000
    + (CASE WHEN a.source_kind = 'web_discovered'
                AND a.discovery_query ILIKE %(like)s THEN 2000 ELSE 0 END)
    + (CASE
         WHEN a.auto_categorize_method IN ('nn_word_freq','ai_study')
              AND a.auto_categorize_confidence = 'high' THEN 2000
         WHEN a.auto_categorize_method IN ('nn_word_freq','ai_study')
              AND a.auto_categorize_confidence = 'medium' THEN 1500
         WHEN a.auto_categorize_method IN ('nn_word_freq','ai_study')
              AND a.auto_categorize_confidence = 'low' THEN 800
         WHEN a.auto_categorize_method IN ('nn_word_freq','ai_study') THEN 1000
         WHEN a.auto_categorize_confidence = 'high' THEN 300
         ELSE 0
       END)
    + GREATEST(0, 100 - EXTRACT(EPOCH FROM
                (%(now)s - COALESCE(a.fetched_at, %(now)s))) / 3600)
"""


def _rows(cur, sql, params):
    """Execute and return list[dict].

    worker.db sets row_factory=dict_row, so fetchall() already yields
    dicts - the natural-looking dict(zip(cols, row)) would instead zip the
    column names against the row's KEYS and silently produce wrong data
    rather than raising.
    """
    cur.execute(sql, params)
    return list(cur.fetchall())


# ATTRIBUTION IS THE WHOLE GAME, AND THE NAIVE VERSION IS WRONG.
#
# Pairing each click with "whenever the last search happened in this
# session" produced 119 pairs - and then measured that only 15 of them
# textually match the query at all (substring OR stemming; the tsquery leg
# adds nothing), because a session id persists in localStorage for weeks,
# so a click on 2026-12-01 gets paired with a search from 2026-11-02.
# Scoring THAT gives the baseline NDCG 0.046, which is not a statement
# about ranking quality - it is a statement about a bad join. A metric
# that measures its own bug is worse than no metric.
#
# Two conditions make a pair defensible:
#   * TEMPORAL: the click happens within CLICK_WINDOW of the search, so
#     the search is plausibly what surfaced the article;
#   * LEXICAL: the article actually matches the query, so a text ranking
#     had a chance of retrieving it at all. Without this the metric is
#     dominated by retrieval failure rather than ordering.
#
# Applying both leaves 13 pairs across 7 distinct queries. That is thin,
# and the gate test says so out loud rather than padding the set with
# pairs that do not mean what their name claims.
CLICK_WINDOW = "5 minutes"


def load_labels(cur):
    """Genuine reader labels, attributed to a query defensibly."""
    return _rows(cur, """
        SELECT i.article_id, i.session_id, i.interaction_type,
               i.created_at,
               s.metadata ->> 'query' AS search_query
        FROM news_interactions i
        JOIN news_articles a ON a.id = i.article_id
        LEFT JOIN LATERAL (
          SELECT metadata, created_at FROM news_interactions s
          WHERE s.session_id = i.session_id
            AND s.interaction_type = 'search'
            AND s.created_at <= i.created_at
            AND i.created_at - s.created_at < %(window)s
          ORDER BY s.created_at DESC
          LIMIT 1
        ) s ON TRUE
        WHERE i.article_id IS NOT NULL
          AND i.metadata::text NOT LIKE '%%T4.2%%'
          AND s.metadata ->> 'query' IS NOT NULL
          AND (
                a.title ILIKE '%%' || lower(s.metadata ->> 'query') || '%%'
             OR COALESCE(a.summary, '') ILIKE '%%' || lower(s.metadata ->> 'query') || '%%'
             OR to_tsvector('english', a.title)
                  @@ plainto_tsquery('english', lower(s.metadata ->> 'query'))
          )
        ORDER BY i.created_at
    """, {"window": CLICK_WINDOW})


# Candidate pre-narrowing. The trigram GIN indexes serve ILIKE, but there
# is NO index on to_tsvector(title), so scoring every all-time match is
# unbounded: "ai" matches 788 075 rows (bare-substring noise - said,
# rain, detail) and the first version of this query was cancelled by the
# 5-minute statement_timeout. Scoring a 180-day window capped at 3 000
# rows costs 0.198 s for that same worst case. The window is defensible:
# the labels are from 2026-11-01 onward, and a reader searching news is
# searching recent news. Any labelled article the window misses is unioned
# into the pool afterwards, so no relevance can be silently dropped.
WINDOW_DAYS = 180
INNER_LIMIT = 3000


def candidates_for(cur, q, frozen_at):
    """The incumbent top-POOL for this query, at the frozen reference time."""
    like = "%" + q + "%"
    since = frozen_at - timedelta(days=WINDOW_DAYS)
    return _rows(cur, """
        SELECT a.id, """ + SCORE_SQL + """ AS score
        FROM (
            -- summary is in the WHERE only, never in SCORE_SQL: selecting
            -- it here dragged a TOAST column off disk for every one of the
            -- 788 075 rows "ai" matches and blew the statement timeout.
            SELECT id, title, source_kind, discovery_query,
                   auto_categorize_method, auto_categorize_confidence,
                   fetched_at
            FROM news_articles
            WHERE status = 'extracted'
              AND fetched_at >= %(since)s
              AND (title ILIKE %(like)s
                   OR COALESCE(summary,'') ILIKE %(like)s)
            ORDER BY fetched_at DESC
            LIMIT %(inner)s
        ) a
        ORDER BY score DESC
        LIMIT %(pool)s
    """, {"q": q, "like": like, "since": since, "now": frozen_at,
          "inner": INNER_LIMIT, "pool": POOL})


def build(frozen_at):
    with connect() as conn, conn.cursor() as cur:
        # FORCE A CUSTOM PLAN. The candidate query is executed once per
        # distinct term with the SAME SQL and different parameters, so after
        # five executions Postgres swaps to a GENERIC plan - which cannot
        # know the parameter is a selective trigram pattern and re-picks a
        # sequential scan. Measured here: 0.3 s for "india" early in the run
        # against 56 s for "ryng" and a statement timeout on the term after,
        # with the same query text. This is the trap AGENTS.md records for
        # the API's own search (718 ms custom vs 37 679 ms generic); the fix
        # is the same one.
        cur.execute("SET plan_cache_mode = force_custom_plan")
        # This is a batch job nobody is waiting on, not a reader request -
        # a generous ceiling keeps one pathological term from killing the
        # whole run, while still failing rather than hanging forever.
        cur.execute("SET statement_timeout = '120s'")

        labels = load_labels(cur)
        if not labels:
            raise SystemExit("no labels with article_id - run T4.2 first")

        # Group by (query, session): the reader chose these articles while
        # looking at THIS query in THIS session.
        groups = {}
        for row in labels:
            q = (row["search_query"] or "").strip().lower()
            if not q or not row["session_id"]:
                continue
            groups.setdefault((q, row["session_id"]), set()).add(row["article_id"])

        if not groups:
            raise SystemExit("no label sits in a session with a search")

        cache = {}
        records = []
        rank_groups = {}
        skipped_no_negatives = 0
        # Progress is printed per DISTINCT QUERY (the cache makes repeats
        # free) so a pathological term is identifiable from the log rather
        # than inferred from a bare "statement timeout" with no context.
        seen_queries = set()
        for (q, session), positives in sorted(groups.items()):
            if q not in cache:
                t0 = time.time()
                cache[q] = [r["id"] for r in candidates_for(cur, q, frozen_at)]
                if q not in seen_queries:
                    seen_queries.add(q)
                    print(f"  [{len(seen_queries):>3}] query {q!r}: "
                          f"{len(cache[q])} candidates in {time.time()-t0:.1f}s",
                          flush=True)
            pool = list(cache[q])
            # A relevant document must be in the pool or the metric can
            # never see it - union rather than intersect, so a reader who
            # clicked something the baseline ranked low still counts.
            for pid in sorted(positives):
                if pid not in pool:
                    pool.append(pid)

            rel_by_id = {pid: 1 for pid in positives}
            # A group with NO negatives is not evaluable: the positive is
            # unioned in alone, the only ordering possible puts it first,
            # and both the baseline and any model score a perfect 1.0. That
            # inflates the baseline with queries that cannot discriminate,
            # which is worse than not having them - the number would look
            # strong for a reason that has nothing to do with ranking.
            if not any(cid not in rel_by_id for cid in pool):
                skipped_no_negatives += 1
                continue

            ranked = []
            for cid in pool:
                records.append({"query": q, "session": session,
                                "candidate_id": cid,
                                "label": rel_by_id.get(cid, 0)})
                ranked.append(rel_by_id.get(cid, 0))
            rank_groups[q + "|" + session] = ranked

    return (records, rank_groups, len(labels), len(groups),
            skipped_no_negatives)


def main():
    ap = argparse.ArgumentParser(
        description=__doc__,
        formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--frozen-at", default=None,
                    help="reference time for the freshness term (ISO-8601)")
    ap.add_argument("--out", default=EVAL_DIR)
    args = ap.parse_args()

    if args.frozen_at:
        frozen_at = datetime.fromisoformat(args.frozen_at)
        if frozen_at.tzinfo is None:
            frozen_at = frozen_at.replace(tzinfo=timezone.utc)
    else:
        with connect() as conn, conn.cursor() as cur:
            # psycopg here is configured for dict rows (worker.db), so this
            # reads by NAME - fetchone()[0] raises KeyError: 0.
            cur.execute("SELECT MAX(created_at) AS newest"
                        " FROM news_interactions"
                        " WHERE article_id IS NOT NULL")
            frozen_at = cur.fetchone()["newest"]
        if frozen_at is None:
            raise SystemExit("no labels at all")

    (records, groups, n_labels, n_groups,
     skipped_no_negatives) = build(frozen_at)

    os.makedirs(args.out, exist_ok=True)
    jsonl = os.path.join(args.out, "ranking.jsonl")
    with open(jsonl, "w") as fh:
        for rec in records:
            fh.write(json.dumps(rec, sort_keys=True) + "\n")

    digest = hashlib.sha256(open(jsonl, "rb").read()).hexdigest()
    baseline = score_groups(groups, k=K)

    out = {
        "frozen_at": frozen_at.astimezone(timezone.utc).isoformat(),
        "pool": POOL,
        "k": K,
        "labels_used": n_labels,
        "queries": n_groups,
        "rows": len(records),
        "positives": sum(r["label"] for r in records),
        "queries_skipped_no_negatives": skipped_no_negatives,
        "ranking_jsonl_sha256": digest,
        "baseline": {
            "ndcg_at_k": baseline["ndcg"],
            "mrr_at_k": baseline["mrr"],
            "queries_scored": baseline["queries"],
            "queries_skipped": baseline["skipped"],
        },
        "ranking_expression": SCORE_SQL.strip(),
        "note": "ts_rank_cd + trigram composite from api/src/routes/pins.ts"
                " (strict branch), restricted to columns on news_articles.",
    }
    with open(os.path.join(args.out, "baseline.json"), "w") as fh:
        json.dump(out, fh, indent=2, sort_keys=True)
        fh.write("\n")

    print(json.dumps({k: out[k] for k in
                      ("frozen_at", "labels_used", "queries", "rows",
                       "positives", "baseline")}, indent=2))
    print("wrote", jsonl)


if __name__ == "__main__":
    sys.exit(main())
