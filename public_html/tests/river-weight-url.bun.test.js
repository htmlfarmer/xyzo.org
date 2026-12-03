/**
 * THE RIVERS' LINE THICKNESS IN THE URL (2026-11-30).
 *
 * Owner: *"we kinda need the thickness in the url.."* — after the
 * control itself shipped without it (README Q-N70).
 *
 * Two segments, one grammar, four readers:
 *
 *   rivers=<level>:<weight>   the FAO network's detail AND thickness
 *   riverwidth=<weight>       the Natural Earth rivers' thickness
 *
 * Everything after the level is OPTIONAL (the basins' rule), so a link
 * written before this change still parses and leaves the reader's own
 * thickness in force. And an UNKNOWN thickness is DROPPED, never
 * applied: a hand-edited `rivers=medium:99` must not quietly reset
 * the reader's stored 5x to the default 1x.
 *
 * What is gated here:
 *   - the preset grammar, BEHAVIOURALLY (map-presets.js is pure state
 *     and is RUN — it is the one reader of the four that can be);
 *   - app.js's four hops by SOURCE (the house rule: app.js cannot be
 *     sandboxed honestly, so the gate asserts the wiring and the live
 *     Playwright run asserts the behaviour);
 *   - the globe's MIRRORED list against the layer's own list, read
 *     from both files — a mirror nothing checks is how they drift.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";

import "../map-presets.js";

const root = join(import.meta.dir, "..");
const appJs = readFileSync(join(root, "app.js"), "utf8");
const presetsJs = readFileSync(join(root, "map-presets.js"), "utf8");
const globeJs = readFileSync(join(root, "globe.js"), "utf8");
const riverJs = readFileSync(join(root, "river-layer.js"), "utf8");
const faoJs = readFileSync(join(root, "fao-rivers-layer.js"), "utf8");

const MP = globalThis.MapPresets;

// The choice lists, READ FROM THE LAYER FILES — the parser looks them
// up on the layer at run time (one source of truth), so the test hands
// it the real ones rather than a copy of its own.
function choicesFrom(src, decl) {
  const m = src.match(new RegExp(decl + " = \\[([0-9, ]+)\\]"));
  return m ? m[1].split(",").map((s) => Number(s.trim())) : null;
}
const NE_CHOICES = choicesFrom(riverJs, "WEIGHT_CHOICES");
const FAO_CHOICES = choicesFrom(faoJs, "WEIGHT_CHOICES");

function withLayers(fn) {
  const g = globalThis;
  const hadNE = "RiverLayer" in g;
  const hadFAO = "FaoRiversLayer" in g;
  const prevNE = g.RiverLayer;
  const prevFAO = g.FaoRiversLayer;
  g.RiverLayer = { WEIGHT_CHOICES: NE_CHOICES };
  g.FaoRiversLayer = { WEIGHT_CHOICES: FAO_CHOICES };
  try {
    return fn();
  } finally {
    if (hadNE) g.RiverLayer = prevNE; else delete g.RiverLayer;
    if (hadFAO) g.FaoRiversLayer = prevFAO; else delete g.FaoRiversLayer;
  }
}

describe("the preset grammar speaks both thicknesses", () => {
  test("the layer files really do publish the lists the parser reads", () => {
    // If either extraction fails every parse test below would pass
    // for the wrong reason (no list -> every weight dropped), so the
    // fixtures are asserted first.
    expect(NE_CHOICES).toEqual([1, 2, 3, 5]);
    expect(FAO_CHOICES).toEqual([1, 2, 3, 5]);
  });

  test("a link's thickness parses back — and a pre-thickness link still parses", () => {
    withLayers(() => {
      const both = MP.parseHash("#1.5,2.5,4/rivers=medium:5/riverwidth=3");
      expect(both.riversLevel).toBe("medium");
      expect(both.riversWeight).toBe(5);
      expect(both.riverWidth).toBe(3);

      // Everything after the level is optional: a link written before
      // this change carries the level and says NOTHING about thickness,
      // so the reader's own choice stands.
      const old = MP.parseHash("#1.5,2.5,4/rivers=full");
      expect(old.riversLevel).toBe("full");
      expect(old.riversWeight).toBeUndefined();
      expect(old.riverWidth).toBeUndefined();

      // …and neither segment at all is also fine.
      const none = MP.parseHash("#1.5,2.5,4/density=max");
      expect(none.riversWeight).toBeUndefined();
      expect(none.riverWidth).toBeUndefined();
    });
  });

  test("an UNKNOWN thickness is dropped, never applied as a default", () => {
    withLayers(() => {
      // A hand-edited link must not be able to force the default over
      // the reader's stored 5x — dropping the field is what leaves
      // their choice in force.
      for (const bad of ["0", "99", "2.5"]) {
        const st = MP.parseHash("#1,2,3/rivers=medium:" + bad);
        expect(st.riversLevel, "the level still parses at " + bad).toBe("medium");
        expect(st.riversWeight, "rivers=medium:" + bad).toBeUndefined();
      }
      for (const bad of ["0", "99", "abc"]) {
        const st = MP.parseHash("#1,2,3/riverwidth=" + bad);
        expect(st.riverWidth, "riverwidth=" + bad).toBeUndefined();
      }
      // The whitelist is the LAYER's: with no layer loaded nothing is
      // legal, which is the same rule with the copy removed.
      const g = globalThis;
      const had = "RiverLayer" in g;
      const prev = g.RiverLayer;
      delete g.RiverLayer;
      try {
        expect(MP.parseHash("#1,2,3/riverwidth=3").riverWidth).toBeUndefined();
      } finally {
        if (had) g.RiverLayer = prev;
      }
    });
  });

  test("sanitizeState keeps both and strips junk", () => {
    const keep = MP.sanitizeState({ lat: 1, lng: 2, zoom: 3, riversWeight: 5, riverWidth: 3 });
    expect(keep.riversWeight).toBe(5);
    expect(keep.riverWidth).toBe(3);
    const drop = MP.sanitizeState({ lat: 1, lng: 2, zoom: 3, riversWeight: "5x", riverWidth: null });
    expect(drop.riversWeight).toBeUndefined();
    expect(drop.riverWidth).toBeUndefined();
  });
});

describe("app.js carries them through every hop", () => {
  test("the WRITER emits both — defaults included, when the layer is on", () => {
    // The FAO segment grows an optional second field (the basins'
    // grammar) — written ALWAYS when the layer is on, or the
    // RECEIVER's stored thickness would decide the picture.
    expect(appJs).toContain("rivers += `:\${wt}`");
    // The Natural Earth thickness gets its own segment, and it too is
    // written whenever that layer is on.
    expect(appJs).toContain("riverWidth = `/riverwidth=\${wt}`");
    // …and both are gated on the layer being ENABLED.
    expect(appJs).toMatch(/neRiversOn = RL && typeof RL\.isEnabled/);
    // Nothing unvalidated reaches the URL: the writer asks the layer.
    expect(appJs).toMatch(/riverWeightOk\(RL, wt\)/);
    expect(appJs).toMatch(/riverWeightOk\(FR, wt\)/);
    // The segment is in the assembled hash.
    expect(appJs).toMatch(/\${rivers}\${riverWidth}\${basins}/);
  });

  test("the PARSER reads both back, through the layer's own list", () => {
    expect(appJs).toMatch(/riverWidthMatch = p\.match\(\/\^riverwidth=/);
    expect(appJs).toMatch(/riverWeightOk\(window\.FaoRiversLayer, rw\)/);
    expect(appJs).toMatch(/riverWeightOk\(window\.RiverLayer, rw\)/);
    // There is ONE helper, not a list per call site: a second copy of
    // [1,2,3,5] in app.js is a copy that eventually drifts from the
    // chips the reader clicked.
    expect(appJs).toMatch(/function riverWeightOk\(layer, w\)/);
    expect((appJs.match(/WEIGHT_CHOICES\.indexOf/g) || []).length).toBe(1);
  });

  test("the APPLY treats both as a VIEW, and before the overlay fetch", () => {
    expect(appJs).toMatch(/FaoRiversLayer\.setWeight\(parsed\.riversWeight, \{ persist: false \}\)/);
    expect(appJs).toMatch(/RiverLayer\.setWeight\(parsed\.riverWidth, \{ persist: false \}\)/);
    // The same on the same-document path (a pasted link never re-runs
    // the boot restore, so this handler is the only thing that can).
    expect(appJs).toMatch(/FaoRiversLayer\.setWeight\(hashView\.riversWeight, \{ persist: false \}\)/);
    expect(appJs).toMatch(/RiverLayer\.setWeight\(hashView\.riverWidth, \{ persist: false \}\)/);
    // The weight is applied BEFORE the overlay loop, so the FAO layer's
    // ONE tile fetch already carries it (the isobar-step rule).
    const weightIdx = appJs.indexOf("window.FaoRiversLayer.setWeight(parsed.riversWeight");
    const loopIdx = appJs.indexOf("Apply Weather Overlays if specified");
    expect(weightIdx).toBeGreaterThan(-1);
    expect(loopIdx).toBeGreaterThan(-1);
    expect(weightIdx).toBeLessThan(loopIdx);
  });

  test("a saved style and a preset carry both, in and out", () => {
    // captureStyle reads them off the live layers…
    expect(appJs).toMatch(/riversWeight: \(window\.FaoRiversLayer/);
    expect(appJs).toMatch(/riverWidth: \(window\.RiverLayer/);
    // …and all three restore paths pass them on.
    expect(appJs).toMatch(/riversWeight: style\.riversWeight != null/);
    expect(appJs).toMatch(/riverWidth: style\.riverWidth != null/);
    expect(appJs).toMatch(/riversWeight: s\.riversWeight/);
    expect(appJs).toMatch(/riverWidth: s\.riverWidth/);
    expect(appJs).toMatch(/riversWeight: state\.riversWeight != null/);
    expect(appJs).toMatch(/riverWidth: state\.riverWidth != null/);
  });
});

describe("the 3D globe mirrors the flat map's thickness", () => {
  test("its list is IDENTICAL to the layer's — a mirror nothing checks drifts", () => {
    const globeList = choicesFrom(globeJs, "RIVER_WEIGHTS");
    expect(globeList, "globe.js must declare RIVER_WEIGHTS").toEqual([1, 2, 3, 5]);
    expect(globeList).toEqual(NE_CHOICES);
    expect(choicesFrom(globeJs, "RIVER_DEFAULT_WEIGHT")).toBeNull(); // scalar, not a list
    expect(globeJs).toMatch(/const RIVER_DEFAULT_WEIGHT = 1;/);
    expect(globeJs).toMatch(/localStorage\.getItem\("xyzo\.rivers\.weight"\)/);
  });

  test("the paint SCALES by it, so 1x is exactly what always shipped", () => {
    expect(globeJs).toMatch(/"line-width": RIVER_BASE_WIDTH \* riverWeight\(\)/);
    expect(globeJs).toMatch(/const RIVER_BASE_WIDTH = 1\.1;/);
    // The chips repaint the LIVE layer (the paint is built once).
    expect(globeJs).toMatch(/setPaintProperty\("rivers", "line-width"/);
    expect(globeJs).toMatch(/dataset\.riverWeight/);
    // …and they write the FLAT map's key, so a choice made in 3D is
    // the map 2D draws on the way back.
    expect(globeJs).toMatch(/localStorage\.setItem\("xyzo\.rivers\.weight"/);
  });

  test("the globe writes the segment too, and owns it", () => {
    // Written whenever its rivers overlay is on, read through the same
    // accessor the paint uses — the link says what it is drawing.
    expect(globeJs).toContain("h += `/riverwidth=\${riverWeight()}`");
    expect(globeJs).toMatch(/"riverwidth="/);
    // …and it is in GLOBE_OWNED_PREFIXES so the carried copy cannot
    // fight the live one (the same reason "basins=" is there).
    const owned = globeJs.match(/const GLOBE_OWNED_PREFIXES = \[[^\]]+\]/);
    expect(owned).toBeTruthy();
    expect(owned[0]).toContain('"riverwidth="');
    // A link's thickness is captured BEFORE the paint is built, or the
    // layer would be added at the reader's stored width.
    const capIdx = globeJs.indexOf("captureRiverWidthFromLink");
    const paintIdx = globeJs.indexOf('key: "rivers"');
    expect(capIdx).toBeGreaterThan(-1);
    expect(paintIdx).toBeGreaterThan(capIdx);
  });
});
