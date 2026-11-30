import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

/* ═══════════════════════════════════════════════════════════════════
   globe markers toggle — owner: "is there a way to TURN OFF MARKERS
   in 3d view ??? would be nice to have a clean map."

   The three functions that carry the behaviour (parseGlobeHash,
   applyPinsVisibility, markersOn) are EXECUTED against stub maps —
   a source-shape test alone passes against code that computes the
   wrong visibility. `scripts/globe_markers_check.py` is the
   behavioural half (toggle → URL → reload without a pins fetch →
   re-enable fetches).
   ═══════════════════════════════════════════════════════════════════ */

const globeJs = readFileSync("public_html/globe.js", "utf8");
const globeHtml = readFileSync("public_html/globe.html", "utf8");

/** Pull a top-level function declaration out of the IIFE by braces. */
function extractFn(src, name) {
  const start = src.indexOf(`function ${name}(`);
  expect(start, `function ${name} not found`).toBeGreaterThan(-1);
  let depth = 0;
  let i = src.indexOf("{", start);
  const begin = i;
  for (; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") {
      depth--;
      if (!depth) break;
    }
  }
  return src.slice(start, i + 1);
}

/** A MapLibre map stand-in recording layout visibility + the ring. */
function stubMap() {
  const vis = { pins: "visible", "pins-halo": "visible", "pin-hover-ring": "visible" };
  const ring = { data: null, setData(d) { this.data = d; } };
  const canvas = { style: { cursor: "pointer" } };
  return {
    vis, ring, canvas,
    getLayer: (id) => id in vis,
    setLayoutProperty: (id, _k, v) => { vis[id] = v; },
    getLayoutProperty: (id) => vis[id],
    getSource: (id) => (id === "pin-hover-ring" ? ring : null),
    getCanvas: () => canvas,
  };
}

describe("parseGlobeHash — the markers segment", () => {
  const parse = new Function(extractFn(globeJs, "parseGlobeHash") +
    "\nreturn parseGlobeHash;")();

  test("markers=off reads as false", () => {
    const r = parse("#1.5,2.5,3/markers=off");
    expect(r.markers).toBe(false);
  });

  test("markers=on reads as true", () => {
    expect(parse("#1,2,3/markers=on").markers).toBe(true);
  });

  test("an unrecognised value is null — a hand-edited link must not flip the reader's markers by accident", () => {
    expect(parse("#1,2,3/markers=banana").markers).toBeNull();
  });

  test("absent → undefined (the store decides), and position in the hash does not matter", () => {
    expect(parse("#1,2,3").markers).toBeUndefined();
    expect(parse("#1,2,3/overlay=x@50/markers=off/iso=4").markers).toBe(false);
  });

  test("the coordinate head still parses alongside it", () => {
    const r = parse("#10.5,-20.25,6/markers=off");
    expect(r.lat).toBe(10.5);
    expect(r.lng).toBe(-20.25);
    expect(r.zoom).toBe(6);
    expect(r.markers).toBe(false);
  });
});

describe("applyPinsVisibility — all three layers move together", () => {
  const fn = new Function("map", extractFn(globeJs, "applyPinsVisibility") +
    "\nreturn applyPinsVisibility;");

  test("off hides pins, halo AND hover ring, clears the ring, resets the cursor", () => {
    const m = stubMap();
    fn(m)(false);
    expect(m.vis.pins).toBe("none");
    expect(m.vis["pins-halo"]).toBe("none");
    expect(m.vis["pin-hover-ring"]).toBe("none");
    // a ring left floating with no pins is a ghost — cleared
    expect(m.ring.data.features).toEqual([]);
    expect(m.canvas.style.cursor).toBe("");
  });

  test("on shows all three and does NOT wipe the ring (a live hover may be showing)", () => {
    const m = stubMap();
    m.ring.data = { type: "FeatureCollection", features: [{ id: 1 }] };
    fn(m)(true);
    expect(m.vis.pins).toBe("visible");
    expect(m.vis["pins-halo"]).toBe("visible");
    expect(m.vis["pin-hover-ring"]).toBe("visible");
    expect(m.ring.data.features).toHaveLength(1);
  });

  test("a missing layer is skipped, never thrown (MapLibre before style load)", () => {
    const m = stubMap();
    delete m.vis["pin-hover-ring"];
    expect(() => fn(m)(false)).not.toThrow();
    expect(m.vis.pins).toBe("none");
  });
});

describe("markersOn — the hash writer reads what is DRAWN", () => {
  const fn = new Function("map", "markersOnAtBoot",
    extractFn(globeJs, "markersOn") + "\nreturn markersOn;");

  test("reads the live layout property, not the store", () => {
    const m = stubMap();
    expect(fn(m, true)()).toBe(true);
    m.vis.pins = "none";
    expect(fn(m, true)()).toBe(false);   // boot said on; the map says off
  });

  test("falls back to the boot decision while the layers do not exist", () => {
    const m = stubMap();
    delete m.vis.pins;
    expect(fn(m, false)()).toBe(false);
    expect(fn(m, true)()).toBe(true);
  });
});

describe("the wiring (source shape, each load-bearing)", () => {
  test("the boot applies visibility BEFORE the fetch — and the fetch is GATED", () => {
    const applyAt = globeJs.indexOf("applyPinsVisibility(markersOnAtBoot)");
    const gateAt = globeJs.indexOf("if (markersOnAtBoot) loadPins();");
    expect(applyAt).toBeGreaterThan(-1);
    expect(gateAt).toBeGreaterThan(applyAt);
    // the un-gated boot call must be gone
    expect(globeJs).not.toMatch(/\n\s*loadPins\(\);/);
  });

  test("the panel row exists, is checked from LIVE state, persists, and lazy-fetches on enable", () => {
    expect(globeJs).toMatch(/input type="checkbox" data-markers/);
    expect(globeJs).toMatch(/\(markersOn\(\) \? " checked" : ""\)/);
    expect(globeJs).toMatch(/settings\.markers = on;\s*\n\s*saveSettings\(settings\);/);
    expect(globeJs).toMatch(/if \(on && !pinsLoaded\) loadPins\(\);/);
  });

  test("the URL carries markers= ALWAYS, read through markersOn()", () => {
    expect(globeJs).toMatch(/`\/markers=\$\{markersOn\(\) \? "on" : "off"\}`/);
  });

  test("markers= is GLOBE-OWNED — a carried copy can never fight the live one", () => {
    const owned = globeJs.match(/const GLOBE_OWNED_PREFIXES = \[[^\]]*\]/);
    expect(owned).toBeTruthy();
    expect(owned[0]).toContain('"markers="');
  });

  test("globe.html loads this file with a fresh token", () => {
    expect(globeHtml).toMatch(/globe\.js\?v=\d{12}/);
  });

  test("never touches console.* — XLog only (house rule)", () => {
    // The one match in the file is PRE-EXISTING and guarded: line 45's
    // shim falls back to window.console.warn only when XLog is absent
    // (present in HEAD too). A BARE console call is the violation.
    expect(globeJs).not.toMatch(/(?<!window\.)console\.(log|warn|error|debug)\s*\(/);
  });
});
