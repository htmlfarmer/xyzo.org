/**
 * /api/pins?q= — STRICT FIRST, OR AS A FALLBACK (and never AND an expansion).
 *
 * Reported 2026-11-27: searching **"tech jinja uganda"** said *"74 stories"*
 * and drew an EMPTY map. Four causes were measured; this pins the two that
 * live in this file.
 *
 * 1. THE EXPANSION TERMS WERE AND'd WITH THE QUERY WORDS.
 *    `searchTerms = [...queryWords, ...understood.expansion_terms]` made
 *    "tech jinja uganda" require
 *    `tech AND jinja AND uganda AND innovation AND startup AND
 *    semiconductor AND chip` in ONE article. Measured against the live
 *    corpus: `jinja AND uganda` matches 5 articles, adding `tech` takes it
 *    to 0 — and the expansions made sure nothing could ever rescue it. An
 *    expansion BROADENS a search; requiring it NARROWED it to nothing.
 *
 * 2. THERE WAS NO FALLBACK AT ALL. When the strict pass found nothing the
 *    reader got an empty map with no explanation. The query now re-runs
 *    with the reader's OWN words OR'd, and the payload says `match_mode:
 *    "any"` so the status line can tell them these are partial matches.
 *
 * The ordering between the two passes is the whole point, so it is pinned
 * too: a query that CAN satisfy every word must return the strict answer,
 * never the loose one. A loose-form-first design would quietly hand a
 * working query a bag of partial matches it never asked for.
 */
import { describe, expect, test, beforeEach } from "bun:test";
import { Hono } from "hono";
import { pinsRoute } from "../src/routes/pins";
import { truncateAll } from "./helpers";
import { searchCache, pinsCache } from "../src/cache";
import { getDb } from "../src/db";

const sql = getDb();
const app = new Hono();
app.route("/api", pinsRoute);

async function seed() {
  const [src] = await sql<{ id: number }[]>`
    INSERT INTO news_sources (name, feed_url, source_type, country, active)
    VALUES ('ZZ Two Pass Test', 'https://twopass.test.invalid/feed', 'rss', 'US', TRUE)
    RETURNING id`;
  const sid = Number(src.id);
  // EACH ARTICLE GETS ITS OWN location_id. The list query dedups with
  // ROW_NUMBER() OVER (PARTITION BY COALESCE(event_id, location_id)) —
  // four articles sharing one NULL location_id are ONE partition, so only
  // one of them survives and the OR pass looked like it had lost a row.
  // That is the dedup working as designed on a fixture that represented
  // four stories as one cluster, not a defect in the fallback.
  const mk = async (title: string, lng: number) => {
    const [loc] = await sql<{ id: number }[]>`
      INSERT INTO news_locations (place_name, lat, lng, precision, geom)
      VALUES (${title}, 0.44, ${lng}, 'city', ST_SetSRID(ST_MakePoint(${lng}, 0.44), 4326))
      RETURNING id`;
    await sql`
      INSERT INTO news_articles (title, url, source_id, status, hidden_at,
                                 extracted_lat, extracted_lng, location_id,
                                 fetched_at, published_at, event_type)
      VALUES (${title}, ${"https://twopass.test.invalid/" + Math.random().toString(36).slice(2)},
              ${sid}, 'extracted', NULL, 0.44, ${lng}, ${Number(loc.id)},
              now(), now(), 'technology')`;
  };
  // Carries ALL THREE of the reader's words — the strict pass must find it.
  await mk("Jinja district opens a new tech hub for farmers", 33.20);
  // Carries only TWO of them — reachable by the strict pass, never by a
  // pass that demanded a fourth word it never typed.
  await mk("Uganda Railways launches the Kampala-Jinja passenger train", 32.58);
  // Carries ONE of them.
  await mk("Semiconductor demand rises across Africa", 3.05);
  // Carries none of them.
  await mk("Local council approves a new park", -0.10);
  searchCache.clear();
  pinsCache.clear();
  return sid;
}

async function cleanup(sid: number) {
  await sql`DELETE FROM news_articles WHERE source_id = ${sid}`;
  await sql`DELETE FROM news_sources WHERE id = ${sid}`;
  searchCache.clear();
  pinsCache.clear();
}

const titles = (body: any) => (body.pins || []).map((p: any) => p.title);

describe("GET /api/pins?q= — strict first, OR only as a fallback", () => {
  beforeEach(async () => {
    await truncateAll();
    searchCache.clear();
    pinsCache.clear();
  }, 30_000);

  test("a query whose words are all present answers STRICT and says so", async () => {
    const sid = await seed();
    try {
      const res = await app.request("/api/pins?q=tech%20jinja&limit=50");
      expect(res.status).toBe(200);
      const body = (await res.json()) as any;

      expect(body.match_mode, "a query that CAN be satisfied must not fall back").toBe("all");
      expect(titles(body)).toContain("Jinja district opens a new tech hub for farmers");
      // The strict pass must NOT widen to a story missing a word: the
      // railway story has no "tech".
      expect(titles(body)).not.toContain(
        "Uganda Railways launches the Kampala-Jinja passenger train",
      );
    } finally {
      await cleanup(sid);
    }
  }, 60_000);

  test("a query that matches nothing strict falls back to the OR of ITS OWN words", async () => {
    const sid = await seed();
    try {
      // No article here has all three of tech / jinja / uganda …
      const res = await app.request("/api/pins?q=tech%20jinja%20uganda&limit=50");
      expect(res.status).toBe(200);
      const body = (await res.json()) as any;

      expect(body.match_mode, "the reader must be told these are partial").toBe("any");
      expect(body.terms).toEqual(["tech", "jinja", "uganda"]);
      const got = titles(body);
      expect(got, "an OR over the reader's own words must find something").not.toHaveLength(0);
      expect(got).toContain("Jinja district opens a new tech hub for farmers");
      expect(got).toContain("Uganda Railways launches the Kampala-Jinja passenger train");
      // …and it must not become a free-for-all: a story with NONE of the
      // words is not a match for any of them.
      expect(got).not.toContain("Local council approves a new park");
    } finally {
      await cleanup(sid);
    }
  }, 60_000);

  test("the expansion terms are never AND'd with what the reader typed", async () => {
    const sid = await seed();
    try {
      // "tech" puts this in the technology domain, whose expansion terms are
      // innovation / startup / semiconductor / chip. Requiring any of them
      // alongside the reader's three words made the strict pass unreachable
      // — that is the defect that shipped an empty map under "74 stories".
      const res = await app.request("/api/pins?q=tech%20jinja&limit=50");
      const body = (await res.json()) as any;
      const got = titles(body);
      expect(got.length, "the strict pass must return rows, not zero").toBeGreaterThan(0);
      // The seeded hub story says none of innovation/startup/chip/semiconductor
      // in its title — it survives only because expansions are not required.
      expect(got).toContain("Jinja district opens a new tech hub for farmers");
    } finally {
      await cleanup(sid);
    }
  }, 60_000);

  test("the broad pass ranks MORE of the reader's words first", async () => {
    const sid = await seed();
    try {
      const res = await app.request("/api/pins?q=tech%20jinja%20uganda&limit=50");
      const body = (await res.json()) as any;
      const got = titles(body);
      expect(body.match_mode).toBe("any");

      // How many of the reader's words each HEADLINE carries.
      const hits = (t: string) => ["tech", "jinja", "uganda"].filter((w) =>
        t.toLowerCase().includes(w),
      ).length;
      const scored = got.map(hits);
      // "Best" has to mean something measurable: the list is sorted by
      // descending word count, so no later row may carry more words than an
      // earlier one. Without the rank term these arrive in freshness order
      // and a story saying "tech" once outranks one about Jinja AND Uganda.
      for (let i = 1; i < scored.length; i++) {
        expect(scored[i], `row ${i} (${got[i]}) outranked a better match`).toBeLessThanOrEqual(
          scored[i - 1],
        );
      }
      expect(scored[0], "the top row must be the best match, not an arbitrary one").toBe(
        Math.max(...scored),
      );
    } finally {
      await cleanup(sid);
    }
  }, 60_000);

  test("a single-word query reports strict mode and never double-runs", async () => {
    const sid = await seed();
    try {
      const res = await app.request("/api/pins?q=jinja&limit=50");
      const body = (await res.json()) as any;
      // One word's strict leg already IS the OR of its own terms, so there
      // is nothing to fall back to — and saying "any" would be a lie about
      // a search that was never relaxed.
      expect(body.match_mode).toBe("all");
      expect(body.terms).toEqual(["jinja"]);
      expect(titles(body).length).toBeGreaterThan(0);
    } finally {
      await cleanup(sid);
    }
  }, 60_000);

  test("a strict match is never padded with partial matches", async () => {
    const sid = await seed();
    try {
      // Pass 1 matches, so pass 2 must not run: the railway story (2 of 3
      // words) must stay out of a query it only partially satisfies.
      const res = await app.request("/api/pins?q=tech%20jinja&limit=50");
      const body = (await res.json()) as any;
      expect(body.match_mode).toBe("all");
      expect(titles(body)).not.toContain(
        "Uganda Railways launches the Kampala-Jinja passenger train",
      );
    } finally {
      await cleanup(sid);
    }
  }, 60_000);
});
