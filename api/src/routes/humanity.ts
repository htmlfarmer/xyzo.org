// T5.2 — THE TWO HUMANITY METRICS THAT ARE ALREADY COMPUTABLE.
//
// docs/XYZO_PLAN_2026-12-02.md T5.2, drawn from hivv Plan E (ten metrics in
// a new schema). Plan E names four tables that do not exist here (articles,
// sources, geonames_countries, data_export_policies) and wants a
// materialized-view farm; two of its ten metrics, however, are already
// answered by tables this site already maintains:
//
//   * news_coverage_gaps       (api/schema-learning.sql:48) — per-country
//                              population, source_count, articles_24h,
//                              gap_score. Plan E metrics 1 and 3.
//   * source_poll_observations (api/migrations/2026-09-07-…sql:18) — every
//                              poll with its outcome and its tier.
//                              Plan E metric 8.
//
// So this ships TWO metrics rather than TEN, computed on demand from what
// exists, rather than ten MVs over four tables that do not. Both carry a
// 30-day series so they are trends and not snapshots — a single number
// cannot be judged, which is Plan E's own rule ("median + n, never mean
// alone").
//
// THE THIRD NUMBER IS REPORTED BUT NOT CLAIMED. Plan E's metric 8 is
// "politeness preservation", defined as the share of polls that respected
// robots.txt. In the last 30 days source_poll_observations contains ZERO
// robots_block rows — so the honest value is 1.000, which is a true
// statement (we were never refused) and a useless metric (it cannot
// distinguish a polite crawler from one that never asked). It is reported
// as robots_block_rate with that caveat rather than dressed up as a score.

import { Hono } from "hono";
import { getDb } from "../db.js";

export const humanityRoute = new Hono();

const WINDOW_DAYS = 30;

function pct(part: number, whole: number): number {
  if (!whole) return 0;
  return Math.round((part / whole) * 10000) / 100;
}

// POSTGRES.JS RETURNS BigInt FOR count and sum, AND JSON.stringify
// CANNOT SERIALISE IT: the first call of this route died with a
// serialization error after 16 s of queries. Every number that reaches
// the response goes through here.
function toNums<T extends Record<string, unknown>>(rows: T[]): T[] {
  return rows.map((row) => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(row)) {
      out[k] = typeof v === "bigint" ? Number(v) : v;
    }
    return out as T;
  });
}

/**
 * GET /api/humanity/metrics
 *
 * Two numbers the site can actually stand behind, plus the counter that
 * would make the third one meaningful once it moves off zero.
 */
humanityRoute.get("/humanity/metrics", async (c) => {
  const sql = getDb();

  // ── 1. INFORMATION REACH ────────────────────────────────────────────────
  // The share of the world's population living in a country that had at
  // least one story in the window — how much of the planet can find news
  // about itself, which is the site's own reason to exist.
  //
  // population is in MILLIONS (India reads 1430), and the table holds
  // several cycles per country, so only the newest cycle counts: summing
  // every row would count India three times.
  const reach = await sql<any[]>`
    WITH latest AS (
      SELECT cycle_id FROM news_coverage_gaps ORDER BY created_at DESC LIMIT 1
    ),
    per_country AS (
      SELECT country_code,
             max(population) AS population_m,
             max(articles_24h) AS articles_24h,
             max(source_count) AS source_count
      FROM news_coverage_gaps
      WHERE cycle_id = (SELECT cycle_id FROM latest)
        AND population > 0
      GROUP BY country_code
    )
    SELECT count(*) AS countries,
           count(*) FILTER (WHERE articles_24h > 0) AS countries_reached,
           sum(population_m) AS population_m,
           sum(population_m) FILTER (WHERE articles_24h > 0) AS reached_population_m,
           sum(population_m) FILTER (WHERE articles_24h = 0 AND source_count = 0)
             AS no_source_population_m
    FROM per_country
  `;
  const r = toNums(reach)[0] ?? {};
  const totalPop = Number(r.population_m ?? 0);
  const reachedPop = Number(r.reached_population_m ?? 0);

  // ── 2. SOURCE RESPONSIVENESS ────────────────────────────────────────────
  // The share of polls the publisher actually answered (ok, or the honest
  // not_modified of a conditional GET) against those that errored — the
  // health of the source network. A rising error share means we keep asking
  // sources that have gone away, which is wasteful and, at volume, impolite.
  const polls = await sql<any[]>`
    SELECT count(*) AS total,
           count(*) FILTER (WHERE outcome IN ('ok', 'not_modified')) AS answered,
           count(*) FILTER (WHERE outcome = 'error') AS errored,
           count(*) FILTER (WHERE outcome = 'robots_block') AS robots_block,
           count(DISTINCT source_id) AS sources_polled
    FROM source_poll_observations
    WHERE polled_at > now() - make_interval(days => ${WINDOW_DAYS})
  `;
  const p = toNums(polls)[0] ?? {};
  const pollTotal = Number(p.total ?? 0);

  // ── 30-DAY SERIES ────────────────────────────────────────────────────────
  const reachSeries = await sql<any[]>`
    SELECT to_char(created_at, 'YYYY-MM-DD') AS day,
           count(DISTINCT country_code) AS countries,
           count(DISTINCT country_code) FILTER (WHERE articles_24h > 0) AS reached,
           sum(population) FILTER (WHERE articles_24h > 0)::float8 AS reached_population_m
    FROM news_coverage_gaps
    WHERE created_at > now() - make_interval(days => ${WINDOW_DAYS})
      AND population > 0
    GROUP BY 1
    ORDER BY 1
  `;

  const pollSeries = await sql<any[]>`
    SELECT to_char(polled_at, 'YYYY-MM-DD') AS day,
           count(*) AS total,
           count(*) FILTER (WHERE outcome IN ('ok', 'not_modified')) AS answered,
           count(*) FILTER (WHERE outcome = 'error') AS errored,
           count(*) FILTER (WHERE outcome = 'robots_block') AS robots_block
    FROM source_poll_observations
    WHERE polled_at > now() - make_interval(days => ${WINDOW_DAYS})
    GROUP BY 1
    ORDER BY 1
  `;

  return c.json({
    window_days: WINDOW_DAYS,
    metrics: [
      {
        id: "information_reach",
        label: "Information reach",
        unit: "percent",
        value: pct(reachedPop, totalPop),
        n: Number(r.countries ?? 0),
        n_reached: Number(r.countries_reached ?? 0),
        population_m: totalPop,
        population_reached_m: reachedPop,
        population_without_a_source_m: Number(r.no_source_population_m ?? 0),
        note: "Share of world population living in a country with at least one story in the window. Population is in millions, taken from the newest news_coverage_gaps cycle so a country is counted once.",
      },
      {
        id: "source_responsiveness",
        label: "Source responsiveness",
        unit: "percent",
        value: pct(Number(p.answered ?? 0), pollTotal),
        n: pollTotal,
        answered: Number(p.answered ?? 0),
        errored: Number(p.errored ?? 0),
        sources_polled: Number(p.sources_polled ?? 0),
        note: "Share of polls the publisher answered (ok or not_modified) against those that errored, over the window.",
      },
      {
        id: "robots_block_rate",
        label: "Robots.txt refusals",
        unit: "percent",
        value: pct(Number(p.robots_block ?? 0), pollTotal),
        n: pollTotal,
        blocked: Number(p.robots_block ?? 0),
        note: "Share of polls refused by robots.txt. Zero means we were never refused — it does NOT by itself prove the crawler is polite, because a crawler that never asks is never refused. Reported as a counter, not a score.",
      },
    ],
    series: {
      reach: toNums(reachSeries),
      polls: toNums(pollSeries),
    },
  });
});
