// preset-affinity.bun.test.js — the presets are TUNED by what readers
// actually do, not hand-sized. (Owner spec 2026-12-07.)
//
// Owner: *"lets redo all the presets to be more dynamic and based on
// what users actually use and are fast... we just need to keep track
// of what other overlays people do when they look at each 'primary'
// preset"* — and, on size: *"it shouldn't be a fixed value.. but for
// most users we need it to be minimal"*.
//
// Every test here EXECUTES MapPresets.tunePresets() against synthetic
// affinity payloads. Nothing greps: a source-shape assertion passes
// against code that computes the wrong answer, and this is arithmetic
// where the wrong answer is easy to write and hard to see.
import { describe, test, expect, beforeEach } from "bun:test";
import "../map-presets.js";

const MP = globalThis.MapPresets;

// A vocabulary covering every slug the shipped presets name, plus the
// ones a tune might reach for. Deliberately NOT derived from the
// presets: a test that builds its vocabulary from the thing it is
// testing cannot notice that the thing stopped naming anything.
const KNOWN = new Set([
  "wind-gfs", "wind-speed-gfs", "isobars", "koppen", "etopo",
  "population-density-worldpop-1-km", "cropland-esa", "soil-soilgrids",
  "land-cover-esa", "temperature", "lightning", "nasa-rain",
  "magnetic", "basins", "rivers", "geology-macrostrat",
  "nasa-night", "transport", "facebook", "city-names",
  "salinity", "ocean", "waves", "phytoplankton",
  // The additions the live data actually shows:
  "rivers-fao-2026", "ocean-currents-live", "soil-type-hwsd-v2-2",
  "tectonic-faults-usgs", "nasa-sat",
]);

// A throwaway localStorage, so a test that touches storage cannot leak
// into the next one.
function makeStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
    clear: () => { m.clear(); },
  };
}
beforeEach(() => { globalThis.localStorage = makeStorage(); });

/**
 * An affinity body for ONE preset, with sensible defaults.
 *
 * `budgets` belongs to the BODY (it is a property of the whole answer)
 * and `changers` to the PRESET — keeping them apart here is what stops
 * a test from silently measuring the default budget while it thinks it
 * set its own.
 */
function affinityFor(id, openers, overlays, opts) {
  const o = opts || {};
  const preset = { id, openers, changers: openers, overlays: overlays || [] };
  if (Number.isFinite(o.changers)) preset.changers = o.changers;
  const body = {
    window_days: 30,
    sessions: 2000,
    budgets: { overall: 9, phone: 7, desktop: 9 },
    presets: [preset],
  };
  if (o.budgets) body.budgets = o.budgets;
  return body;
}

/** pct_of_openers / pct_of_changers / median_pct in one call. */
function ov(slug, openers, changers, median, inSeed) {
  return {
    slug,
    pct_of_openers: openers,
    pct_of_changers: changers == null ? null : changers,
    median_pct: median == null ? 100 : median,
    in_seed: !!inSeed,
  };
}

const tune = (affinity, opts) => MP.tunePresets(affinity,
  Object.assign({ knownSlugs: KNOWN }, opts || {}));

const pick = (list, id) => list.find((p) => p.id === id);
const seedSlugs = (id) => MP.presetSeed(MP.presetById(id)).map((o) => o.slug);

describe("tunePresets — when there is no evidence, nothing moves", () => {
  test("no affinity at all leaves every preset exactly as shipped", () => {
    const out = tune(null);
    expect(out.length).toBe(MP.presets().length);
    for (const p of out) {
      expect(p.tune, `${p.id} untouched`).toBeNull();
      expect(p.hash).toBe(MP.presetById(p.id).hash);
    }
  });

  test("a preset below the minimum opener count is left alone", () => {
    // Below TUNE.minOpeners the numbers are noise, and a preset that
    // changed on three readers' say-so would be changing on nothing.
    const out = tune(affinityFor("wind", 3, [
      ov("wind-gfs", 100, 100, 100, true),
      ov("rivers-fao-2026", 100, 100, 100, false),
    ]));
    expect(pick(out, "wind").tune).toBeNull();
    expect(pick(out, "wind").hash).toBe(MP.presetById("wind").hash);
  });

  test("a preset the payload does not mention is left alone", () => {
    // The client asks about all eleven; a server that only knows about
    // one must not leave the other ten half-tuned.
    const out = tune(affinityFor("storm", 500, [
      ov("temperature", 100, 100, 30, true),
      ov("lightning", 100, 100, 60, true),
      ov("nasa-rain", 100, 100, 100, true),
      ov("wind-gfs", 100, 100, 100, true),
      ov("isobars", 100, 100, 90, true),
      ov("rivers-fao-2026", 80, 80, 100, false),
    ]));
    expect(pick(out, "storm").tune).toBeTruthy();
    for (const p of out) {
      if (p.id === "storm") continue;
      expect(p.tune, `${p.id} was not in the payload`).toBeNull();
      expect(p.hash).toBe(MP.presetById(p.id).hash);
    }
  });

  test("a payload with no budgets at all tunes nothing", () => {
    const aff = affinityFor("portrait", 900, [ov("wind-gfs", 100, 100, 100, true)]);
    delete aff.budgets;
    const out = tune(aff);
    for (const p of out) expect(p.tune).toBeNull();
  });
});

describe("tunePresets — additions come from the CHANGERS", () => {
  test("a layer a majority of changers chose is added, best first", () => {
    const out = tune(affinityFor("portrait", 911, [
      ov("wind-gfs", 100, 100, 100, true),
      ov("isobars", 100, 100, 100, true),
      ov("koppen", 100, 100, 55, true),
      ov("etopo", 100, 100, 45, true),
      ov("population-density-worldpop-1-km", 100, 100, 25, true),
      ov("rivers-fao-2026", 44, 52, 100, false),
      ov("basins", 30, 41, 100, false),
      ov("rivers", 20, 31, 100, false),
      // …and one just under the threshold, which must NOT come in.
      ov("nasa-sat", 18, 29, 90, false),
    ]));
    const t = pick(out, "portrait").tune;
    expect(t).toBeTruthy();
    expect(t.added).toEqual(["rivers-fao-2026", "basins", "rivers"]);
    expect(t.added).not.toContain("nasa-sat");
    // The seed is still all there — nothing was dropped or moved.
    expect(t.dropped).toEqual([]);
    expect(t.shifted).toEqual([]);
  });

  test("an unresolvable slug is never introduced", () => {
    // A slug outside the vocabulary is a checkbox that does nothing.
    // The tuner refuses it even with overwhelming "evidence".
    const out = tune(affinityFor("portrait", 911, [
      ov("wind-gfs", 100, 100, 100, true),
      ov("isobars", 100, 100, 100, true),
      ov("koppen", 100, 100, 55, true),
      ov("etopo", 100, 100, 45, true),
      ov("population-density-worldpop-1-km", 100, 100, 25, true),
      ov("layer-that-does-not-exist", 99, 99, 100, false),
    ]));
    const p = pick(out, "portrait");
    // Nothing else changed either, so the tune is empty AND the hash
    // is the curated one — the unresolvable layer left no trace.
    expect(p.tune).toBeNull();
    expect(p.hash).toBe(MP.presetById("portrait").hash);
    expect(MP.presetSeed(p).map((o) => o.slug))
      .not.toContain("layer-that-does-not-exist");
  });

  test("no changers means no additions, whatever the openers say", () => {
    // Every opener is still on the map they were handed, so nothing
    // has been CHOSEN — the boot doing its job is not evidence.
    const out = tune(affinityFor("portrait", 911, [
      ov("wind-gfs", 100, 100, 100, true),
      ov("isobars", 100, 100, 100, true),
      ov("koppen", 100, 100, 55, true),
      ov("etopo", 100, 100, 45, true),
      ov("population-density-worldpop-1-km", 100, 100, 25, true),
      ov("rivers-fao-2026", 44, null, 100, false),
    ], { changers: 0 }));
    expect(pick(out, "portrait").tune).toBeNull();
  });
});

describe("tunePresets — the budget is measured, and it binds", () => {
  test("the seed is trimmed to the budget, least-retained first", () => {
    // 🌍 portrait ships five; the measured budget is four. The one
    // readers keep least is the one that goes — and it goes because
    // the evidence separates it, not because it is fifth in a list.
    const out = tune(affinityFor("portrait", 911, [
      ov("wind-gfs", 100, 100, 100, true),
      ov("isobars", 100, 100, 100, true),
      ov("koppen", 100, 100, 55, true),
      ov("etopo", 100, 100, 45, true),
      ov("population-density-worldpop-1-km", 60, 60, 25, true),
    ], { budgets: { overall: 4 } }));
    const p = pick(out, "portrait");
    expect(p.tune.budget).toBe(4);
    expect(p.tune.dropped).toEqual(["population-density-worldpop-1-km"]);
    expect(MP.presetSeed(p).length).toBe(4);
  });

  test("additions stop at the budget too", () => {
    const out = tune(affinityFor("portrait", 911, [
      ov("wind-gfs", 100, 100, 100, true),
      ov("isobars", 100, 100, 100, true),
      ov("koppen", 100, 100, 55, true),
      ov("etopo", 100, 100, 45, true),
      ov("population-density-worldpop-1-km", 100, 100, 25, true),
      ov("rivers-fao-2026", 90, 90, 100, false),
      ov("basins", 80, 80, 100, false),
      ov("rivers", 70, 70, 100, false),
      ov("magnetic", 60, 60, 100, false),
    ], { budgets: { overall: 8 } }));
    const p = pick(out, "portrait");
    // Five in the seed, three more fitted, then the budget says stop.
    expect(p.tune.added.length).toBe(3);
    expect(MP.presetSeed(p).length).toBe(8);
    expect(p.tune.budget).toBe(8);
  });

  test("with no evidence to separate them, no seed layer is dropped", () => {
    // The ANTI-ARBITRARY rule. Every layer retained at 100 % gives
    // the trim nothing to choose on, so it stops — dropping one would
    // be picking a name out of a hat, and an arbitrary removal is
    // worse than a preset sitting one layer over a guideline.
    const out = tune(affinityFor("portrait", 911, [
      ov("wind-gfs", 100, 100, 100, true),
      ov("isobars", 100, 100, 100, true),
      ov("koppen", 100, 100, 55, true),
      ov("etopo", 100, 100, 45, true),
      ov("population-density-worldpop-1-km", 100, 100, 25, true),
    ], { budgets: { overall: 4 } }));
    const p = pick(out, "portrait");
    // NOTHING changed — so there is no tune to report at all. The
    // preset is still five layers against a budget of four, and that
    // is the rule working: an arbitrary removal is worse than a preset
    // sitting one layer over a guideline.
    expect(p.tune).toBeNull();
    expect(p.hash).toBe(MP.presetById("portrait").hash);
    expect(MP.presetSeed(p).length).toBe(5);
  });

  test("a 99-vs-100 retention gap is noise, not a preference", () => {
    // The trimGap floor: acting on one reader in a hundred would have
    // removed the wind animation from the WIND portrait to save a
    // layer. Measured on the live table, portrait's layers ran
    // 92/96/96/96/99/100 — the old trim walked straight down that.
    const out = tune(affinityFor("portrait", 911, [
      ov("wind-gfs", 99, 99, 100, true),
      ov("isobars", 100, 100, 100, true),
      ov("koppen", 99, 99, 55, true),
      ov("etopo", 100, 100, 45, true),
      ov("population-density-worldpop-1-km", 98, 98, 25, true),
    ], { budgets: { overall: 4 } }));
    // One reader in a hundred is not a preference, so nothing moved.
    expect(pick(out, "portrait").tune).toBeNull();
  });

  test("the budget prefers this device's own measurement", () => {
    const aff = affinityFor("portrait", 911, [
      ov("wind-gfs", 100, 100, 100, true),
      ov("isobars", 100, 100, 100, true),
      ov("koppen", 100, 100, 55, true),
      ov("etopo", 100, 100, 45, true),
      ov("population-density-worldpop-1-km", 100, 100, 25, true),
      ov("rivers-fao-2026", 90, 90, 100, false),
      ov("basins", 80, 80, 100, false),
    ]);
    expect(pick(tune(aff, { device: "phone" }), "portrait").tune.budget).toBe(7);
    expect(pick(tune(aff, { device: "desktop" }), "portrait").tune.budget).toBe(9);
  });

  test("an unmeasured device segment falls back — it never invents one", () => {
    // A phone segment with too few sessions answers null. Reading null
    // as 0 would ship a preset with no layers at all, so it falls
    // back to the overall figure, which is always measured.
    const aff = affinityFor("portrait", 911, [
      ov("wind-gfs", 100, 100, 100, true),
      ov("isobars", 100, 100, 100, true),
      ov("koppen", 100, 100, 55, true),
      ov("etopo", 100, 100, 45, true),
      ov("population-density-worldpop-1-km", 100, 100, 25, true),
      ov("rivers-fao-2026", 90, 90, 100, false),
      ov("basins", 80, 80, 100, false),
    ], { budgets: { overall: 9, phone: null, desktop: 9 } });
    expect(pick(tune(aff, { device: "phone" }), "portrait").tune.budget).toBe(9);
  });
});

describe("tunePresets — drops, opacity, and the promises a chip makes", () => {
  test("a seed layer most openers took off is dropped", () => {
    const out = tune(affinityFor("portrait", 911, [
      ov("wind-gfs", 100, 100, 100, true),
      ov("isobars", 100, 100, 100, true),
      ov("koppen", 30, 30, 55, true),
      ov("etopo", 100, 100, 45, true),
      ov("population-density-worldpop-1-km", 100, 100, 25, true),
    ]));
    const t = pick(out, "portrait").tune;
    expect(t.dropped).toEqual(["koppen"]);
    expect(MP.presetSeed(pick(out, "portrait")).map((o) => o.slug))
      .not.toContain("koppen");
  });

  test("an opacity readers moved a long way is inherited", () => {
    // A nudge is not a decision: only a shift of OPACITY_SHIFT points
    // or more is a choice somebody made deliberately.
    const out = tune(affinityFor("portrait", 911, [
      ov("wind-gfs", 100, 100, 100, true),
      ov("isobars", 100, 100, 100, true),
      ov("koppen", 100, 100, 20, true),   // seed says 55, readers say 20
      ov("etopo", 100, 100, 45, true),
      ov("population-density-worldpop-1-km", 100, 100, 25, true),
    ]));
    const p = pick(out, "portrait");
    expect(p.tune.shifted).toEqual(["koppen"]);
    const koppen = MP.presetSeed(p).find((o) => o.slug === "koppen");
    expect(koppen.pct).toBe(20);
    // …and everything else kept the curated opacity.
    expect(MP.presetSeed(p).find((o) => o.slug === "etopo").pct).toBe(45);
  });

  test("a small opacity difference is left as the owner wrote it", () => {
    const out = tune(affinityFor("portrait", 911, [
      ov("wind-gfs", 100, 100, 100, true),
      ov("isobars", 100, 100, 100, true),
      ov("koppen", 100, 100, 50, true),   // seed 55 — five points, not a choice
      ov("etopo", 100, 100, 45, true),
      ov("population-density-worldpop-1-km", 100, 100, 25, true),
    ]));
    const p = pick(out, "portrait");
    expect(p.tune).toBeNull();
    expect(p.hash).toBe(MP.presetById("portrait").hash);
  });

  test("one reader's map is not a mandate — additions need a crowd", () => {
    // A preset with forty openers and a single adjuster would
    // otherwise inherit that one person's entire layer stack.
    const aff = affinityFor("geology", 40, [
      ov("geology-macrostrat", 100, 100, 40, true),
      ov("basins", 100, 100, 80, true),
      ov("rivers", 100, 100, 100, true),
      ov("soil-soilgrids", 25, 100, 100, false),
    ], { changers: 3 });
    const p = pick(tune(aff), "geology");
    // Drops and opacity still run — the OPENERS are there. Only the
    // additions wait for enough people to have chosen.
    expect(p.tune).toBeNull();
    expect(p.hash).toBe(MP.presetById("geology").hash);

    // …and the same payload with a crowd behind it does add.
    const withCrowd = affinityFor("geology", 40, [
      ov("geology-macrostrat", 100, 100, 40, true),
      ov("basins", 100, 100, 80, true),
      ov("rivers", 100, 100, 100, true),
      ov("soil-soilgrids", 60, 80, 100, false),
    ], { changers: 30 });
    expect(pick(tune(withCrowd), "geology").tune.added)
      .toEqual(["soil-soilgrids"]);
  });

  test("🌱 Climate skin is frozen — its weight is a promise", () => {
    // Two reasons, both in map-presets.js: it is a LOW-TIER chip, so
    // "light enough for any device" is a promise rather than a
    // preference; and its seed is ONE slug, so shape-matching calls
    // every session carrying the Köppen wash an opener of it
    // (measured: 1,135 of 1,445). A population that broad is evidence
    // about the map, not about this chip.
    const out = tune(affinityFor("climate", 1135, [
      ov("koppen", 100, 100, 35, true),
      ov("cropland-esa", 90, 90, 45, false),
      ov("soil-soilgrids", 85, 85, 50, false),
      ov("wind-gfs", 80, 80, 100, false),
    ], { changers: 400 }));
    const p = pick(out, "climate");
    expect(p.tune).toBeNull();
    expect(p.hash).toBe(MP.presetById("climate").hash);
    expect(MP.presetSeed(p).length).toBe(1);
  });

  test("🛰️ Satellite promises an empty map and is never tuned", () => {
    // The chip is advertised as "the satellite basemap alone". Growth
    // evidence against it would quietly break the one promise the low
    // tier is built on — the absence of layers IS the feature.
    const out = tune(affinityFor("plain", 911, [
      ov("wind-gfs", 95, 95, 100, false),
      ov("isobars", 90, 90, 100, false),
      ov("koppen", 85, 85, 55, false),
      ov("etopo", 80, 80, 45, false),
    ]));
    const p = pick(out, "plain");
    expect(p.tune).toBeNull();
    expect(p.hash).toBe(MP.presetById("plain").hash);
    expect(MP.presetSeed(p).length).toBe(0);
  });
});

describe("tunePresets — the tuned hash is still the same MAP", () => {
  test("only the overlay segment changes", () => {
    const out = tune(affinityFor("portrait", 911, [
      ov("wind-gfs", 100, 100, 100, true),
      ov("isobars", 100, 100, 100, true),
      ov("koppen", 100, 100, 55, true),
      ov("etopo", 100, 100, 45, true),
      ov("population-density-worldpop-1-km", 100, 100, 25, true),
      ov("rivers-fao-2026", 60, 60, 100, false),
    ]));
    const p = pick(out, "portrait");
    const before = MP.presetById("portrait").hash;
    // Everything BEFORE the overlay segment is byte-identical…
    expect(p.hash.slice(0, p.hash.indexOf("overlay=")))
      .toBe(before.slice(0, before.indexOf("overlay=")));
    // …and everything after it, which is where the four style
    // segments live.
    const tail = (h) => h.slice(h.indexOf("/", h.indexOf("overlay=")));
    expect(tail(p.hash)).toBe(tail(before));
    expect(tail(p.hash)).toBe("/iso=0.25:pressure/isoSrc=gfs/wind=particles:speed");
  });

  test("the tuned hash parses into the state the map consumes", () => {
    const out = tune(affinityFor("portrait", 911, [
      ov("wind-gfs", 100, 100, 100, true),
      ov("isobars", 100, 100, 100, true),
      ov("koppen", 100, 100, 55, true),
      ov("etopo", 100, 100, 45, true),
      ov("population-density-worldpop-1-km", 100, 100, 25, true),
      ov("rivers-fao-2026", 60, 100, 100, false),
    ]));
    const s = MP.presetState(pick(out, "portrait"));
    expect(s).toBeTruthy();
    expect(s.lat).toBeCloseTo(2.1967, 3);
    expect(s.zoom).toBe(3);
    expect(s.isoStep).toBe(0.25);
    expect(s.isoSource).toBe("gfs");
    expect(s.wind).toEqual({ style: "particles", colour: "speed" });
    expect(s.overlays.map((o) => o.slug)).toContain("rivers-fao-2026");
  });

  test("every preset — tuned or not — still parses", () => {
    const many = [];
    for (const p of MP.presets()) {
      const st = MP.presetState(p) || {};
      many.push({
        id: p.id, openers: 500, changers: 400,
        overlays: (st.overlays || []).map((o) =>
          ov(o.slug, 100, 95, o.pct || 100, true))
          .concat([ov("rivers-fao-2026", 90, 90, 100, false)]),
      });
    }
    const out = tune({ budgets: { overall: 9 }, presets: many });
    for (const p of out) {
      const s = MP.presetState(p);
      expect(s, `${p.id} parses after tuning`).toBeTruthy();
      expect(Number.isFinite(s.zoom), `${p.id} keeps a zoom`).toBe(true);
    }
  });

  test("tuning NEVER mutates the shipped presets", () => {
    // A tune that edited PRESETS in place would make the second call
    // measure the first call's output — and would leave a reader's
    // curated hash changed by a fetch they never saw.
    const before = MP.presets().map((p) => p.hash);
    tune(affinityFor("portrait", 911, [
      ov("wind-gfs", 100, 100, 100, true),
      ov("rivers-fao-2026", 99, 99, 100, false),
    ]));
    tune(affinityFor("portrait", 911, [
      ov("wind-gfs", 10, 10, 10, true),
      ov("rivers-fao-2026", 99, 99, 100, false),
    ]));
    expect(MP.presets().map((p) => p.hash)).toEqual(before);
    expect(MP.presetById("portrait").tune).toBeUndefined();
  });
});

describe("tuneNote — the chip says what changed", () => {
  test("an untouched preset says nothing", () => {
    const out = tune(null);
    for (const p of out) expect(MP.tuneNote(p)).toBe("");
  });

  test("a tuned preset names the readers and the direction", () => {
    const out = tune(affinityFor("portrait", 1240, [
      ov("wind-gfs", 100, 100, 100, true),
      ov("isobars", 100, 100, 100, true),
      ov("koppen", 40, 40, 55, true),        // below dropAt -> dropped
      ov("etopo", 100, 100, 45, true),
      ov("population-density-worldpop-1-km", 100, 100, 25, true),
      ov("rivers-fao-2026", 70, 70, 100, false),
    ]));
    const note = MP.tuneNote(pick(out, "portrait"));
    // "sessions", not "readers": the table holds one row per session
    // per day, so that is what the number counts.
    expect(note).toContain("tuned from 1,240 sessions");
    expect(note).toContain("+1");
    expect(note).toContain("-");
  });

  test("an opacity-only tune is reported as no change at all", () => {
    // The note exists to tell a reader the MAP moved. An opacity
    // nudged by the same evidence is a detail, and "+0 -0" would be
    // noise in a tooltip.
    const out = tune(affinityFor("portrait", 911, [
      ov("wind-gfs", 100, 100, 100, true),
      ov("isobars", 100, 100, 100, true),
      ov("koppen", 100, 100, 20, true),
      ov("etopo", 100, 100, 45, true),
      ov("population-density-worldpop-1-km", 100, 100, 25, true),
    ]));
    expect(MP.tuneNote(pick(out, "portrait"))).toBe("");
  });
});

describe("withOverlays — the overlay segment and nothing else", () => {
  test("it replaces the segment in place", () => {
    const h = "#1,2,3/density=max/overlay=a@10,b@20/iso=4/wind=flow";
    expect(MP.withOverlays(h, [{ slug: "c", pct: 50 }]))
      .toBe("#1,2,3/density=max/overlay=c@50/iso=4/wind=flow");
  });

  test("a preset with no overlay segment gains one at the end", () => {
    expect(MP.withOverlays("#1,2,3/density=max", [{ slug: "a" }]))
      .toBe("#1,2,3/density=max/overlay=a");
  });

  test("an empty list removes the segment rather than leaving it blank", () => {
    // "overlay=" alone parses to an explicit "none", which is a
    // different statement from "I have nothing to say about layers".
    expect(MP.withOverlays("#1,2,3/overlay=a@10/iso=4", []))
      .toBe("#1,2,3/iso=4");
  });

  test("a slug with no opacity is written bare", () => {
    expect(MP.withOverlays("#1,2,3/overlay=a@10", [{ slug: "b", pct: null }]))
      .toBe("#1,2,3/overlay=b");
  });
});
