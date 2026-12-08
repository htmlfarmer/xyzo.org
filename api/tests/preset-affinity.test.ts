// POST /api/analytics/preset-affinity — what readers actually do with
// each Cool-maps preset. (Owner spec 2026-12-08.)
//
// Hermetic: mounts analyticsRoute on a bare Hono app against xyzo_test,
// seeds map_settings_usage rows under a session prefix of its own, and
// deletes only those rows afterwards.
//
// WHY EACH TEST EXISTS IS IN THE COMMENT ABOVE IT — every one of these
// is a way the answer can be wrong while still looking well-formed.
// The percentages one in particular is the bug this suite caught in
// development: a numerator counted over one population and a
// denominator over another produced pct_of_changers of 974 %.

import { describe, expect, test, afterAll } from "bun:test";
import { Hono } from "hono";
import { analyticsRoute } from "../src/routes/analytics";
import { getDb } from "../src/db";

const app = new Hono();
app.route("/api", analyticsRoute);

const PREFIX = "xyzo-preset-affinity-test-";
let seq = 0;

/** One session's rows. overlays are slug -> pct, base is the basemap. */
async function seedSession(overlays: Record<string, number>, base?: string) {
  const sql = getDb();
  const sid = PREFIX + String(seq++);
  for (const [slug, pct] of Object.entries(overlays)) {
    await sql`
      INSERT INTO map_settings_usage (day, session_id, kind, key, name, pct, reason)
      VALUES (current_date, ${sid}, 'overlay', ${slug}, ${slug}, ${pct}::smallint, 'settle')
      ON CONFLICT (day, session_id, kind, key) DO NOTHING`;
  }
  if (base) {
    await sql`
      INSERT INTO map_settings_usage (day, session_id, kind, key, name, reason)
      VALUES (current_date, ${sid}, 'base', ${base}, ${base}, 'settle')
      ON CONFLICT (day, session_id, kind, key) DO NOTHING`;
  }
  return sid;
}

function ask(presets: unknown[], ip: string) {
  return app.request("/api/analytics/preset-affinity", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": ip },
    body: JSON.stringify({ days: 30, presets }),
  });
}

afterAll(async () => {
  const sql = getDb();
  await sql`DELETE FROM map_settings_usage WHERE session_id LIKE ${PREFIX + "%"}`;
});

describe("preset-affinity — the three numbers", () => {
  test("a percentage can never exceed 100 — one population, one denominator", async () => {
    // THE BUG THIS SUITE EXISTS FOR. The changer tally counted every
    // opener whose map differed while the per-overlay tally only
    // counted the lean ones, so the numerator was a superset of the
    // denominator and pct_of_changers came out at 974 %.
    //
    // Shape: 20 openers carrying the seed, of which 10 are ALSO above
    // the budget (so not changers) and those 10 carry an extra layer.
    // The extra layer may be held by at most the 10 changers.
    // The over-budget sessions carry FOURTEEN overlays, not six: the
    // budget is clamped to [4, 10], so fourteen clears it whatever the
    // percentile of the whole window comes out as — the assertion must
    // not depend on how many other rows the test database happens to
    // hold.
    const fat: Record<string, number> = { "aff-a": 100, "aff-extra": 50, "aff-b": 1 };
    for (let i = 0; i < 11; i++) fat["aff-pad" + i] = 1;
    for (let i = 0; i < 20; i++) {
      await seedSession(i < 10 ? { "aff-a": 100, "aff-extra": 50 } : fat);
    }
    const res = await ask([{ id: "aff-one", slugs: ["aff-a"] }], "10.0.0.1");
    expect(res.status).toBe(200);
    const body = await res.json();
    const p = body.presets.find((x: any) => x.id === "aff-one");
    expect(p.openers).toBe(20);
    expect(p.changers).toBe(10);
    for (const o of p.overlays) {
      expect(o.pct_of_changers ?? 0).toBeLessThanOrEqual(100);
    }
    const extra = p.overlays.find((o: any) => o.slug === "aff-extra");
    expect(extra.pct_of_openers).toBe(100);
    expect(extra.pct_of_changers).toBe(100);
    const b = p.overlays.find((o: any) => o.slug === "aff-b");
    // Held only by the over-budget sessions: an opener figure, and NO
    // changer figure at all — they are not changers.
    expect(b.pct_of_openers).toBe(50);
    expect(b.pct_of_changers).toBe(0);
  });

  test("the budget is the 30th percentile of what sessions actually run", async () => {
    // Eleven sessions at 1 overlay and one at 11: the 30th percentile
    // of twelve values is index floor(0.3 * 11) = 3, the 4th smallest.
    for (let i = 0; i < 11; i++) await seedSession({ "aff-s": 100 });
    await seedSession({
      "aff-s": 100, "aff-o2": 1, "aff-o3": 1, "aff-o4": 1, "aff-o5": 1,
      "aff-o6": 1, "aff-o7": 1, "aff-o8": 1, "aff-o9": 1, "aff-o10": 1, "aff-o11": 1,
    });
    const res = await ask([{ id: "aff-two", slugs: ["aff-s"] }], "10.0.0.2");
    const body = await res.json();
    expect(body.budgets.overall).toBeGreaterThanOrEqual(4);
    expect(body.budgets.overall).toBeLessThanOrEqual(10);
    expect(body.presets[0].budget).toBe(body.budgets.overall);
  });

  test("an unmeasured device segment answers null, never a guess", async () => {
    // Only desktop sessions: a phone budget must be null so the caller
    // falls back to the overall figure rather than shipping a preset
    // sized on no evidence.
    for (let i = 0; i < 60; i++) {
      await seedSession({ "aff-d": 100, "aff-d2": 50 }, "satellite");
    }
    const sql = getDb();
    await sql`
      INSERT INTO map_settings_usage (day, session_id, kind, key, name, reason)
      SELECT current_date, session_id, 'setting', 'device', 'device', 'desktop'
      FROM map_settings_usage
      WHERE session_id LIKE ${PREFIX + "%"} AND kind = 'overlay'
      ON CONFLICT (day, session_id, kind, key) DO NOTHING`;
    const res = await ask([{ id: "aff-three", slugs: ["aff-d"] }], "10.0.0.3");
    const body = await res.json();
    expect(body.budgets.desktop).not.toBeNull();
    expect(body.budgets.phone).toBeNull();
    expect(body.budgets.overall).not.toBeNull();
  });
});

describe("preset-affinity — what counts as having opened one", () => {
  test("a preset with no overlays and no base matches NOTHING", async () => {
    // Otherwise an empty question calls every session on the site an
    // opener of it — the failure mode a one-slug seed also has, which
    // is why Climate skin carries tune: false client-side.
    for (let i = 0; i < 5; i++) await seedSession({ "aff-x": 100 });
    const res = await ask([{ id: "aff-empty", slugs: [] }], "10.0.0.4");
    const body = await res.json();
    const p = body.presets.find((x: any) => x.id === "aff-empty");
    expect(p.openers).toBe(0);
    expect(p.overlays).toEqual([]);
  });

  test("the base layer narrows the match — that is what separates two presets", async () => {
    // Street mode IS its street basemap: without this, the many
    // presets sharing eight overlays would all match the same sessions.
    await seedSession({ "aff-st": 100 }, "street");
    await seedSession({ "aff-st": 100 }, "satellite");
    await seedSession({ "aff-st": 100 }, "satellite");

    const r1 = await ask(
      [{ id: "aff-street", slugs: ["aff-st"], base: "street" }], "10.0.0.5");
    const b1 = await r1.json();
    expect(b1.presets.find((x: any) => x.id === "aff-street").openers).toBe(1);

    const r2 = await ask([{ id: "aff-any", slugs: ["aff-st"] }], "10.0.0.6");
    const b2 = await r2.json();
    expect(b2.presets.find((x: any) => x.id === "aff-any").openers).toBe(3);
  });

  test("recall below 75 % of the seed is not an opener", async () => {
    // Two of four seed slugs = 50 %: this session is running a
    // different map, not this preset's.
    await seedSession({ "aff-r1": 100, "aff-r2": 100 });
    await seedSession({ "aff-r1": 100, "aff-r2": 100, "aff-r3": 100, "aff-r4": 100 });
    const res = await ask(
      [{ id: "aff-recall", slugs: ["aff-r1", "aff-r2", "aff-r3", "aff-r4"] }],
      "10.0.0.7");
    const body = await res.json();
    expect(body.presets.find((x: any) => x.id === "aff-recall").openers).toBe(1);
  });

  test("a session with everything switched on matches nothing", async () => {
    // One session carries 166 overlays in the live table. Matching on
    // containment alone would make it an opener of EVERY preset, and
    // its extras would then become everyone's additions.
    const fat: Record<string, number> = {};
    for (let i = 0; i < 40; i++) fat["aff-f" + i] = 100;
    await seedSession(fat);
    // The control: carries the whole seed, at a plausible size. It has
    // to — a three-slug seed needs all three to clear 75 % recall.
    await seedSession({ "aff-f0": 100, "aff-f1": 100, "aff-f2": 100 });
    const res = await ask(
      [{ id: "aff-fat", slugs: ["aff-f0", "aff-f1", "aff-f2"] }], "10.0.0.8");
    const body = await res.json();
    // Only the lean session clears the 30-overlay ceiling.
    expect(body.presets.find((x: any) => x.id === "aff-fat").openers).toBe(1);
  });
});

describe("preset-affinity — it must degrade, not throw", () => {
  test("a payload that names nothing usable still answers 200", async () => {
    const res = await ask(
      [{ id: "aff-none", slugs: ["never-seen-anywhere"] }], "10.0.0.9");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(Array.isArray(body.presets)).toBe(true);
  });
});
