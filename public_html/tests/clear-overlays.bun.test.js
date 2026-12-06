// clear-overlays.bun.test.js — "↺ Clear" must leave the BASE MAP.
//
// Owner report, 2026-12-05, on the owner's own fifteen-overlay link:
//
//   "when i have this map https://xyzo.org/#14.6048,10.8984,3/density=max/
//    overlay=soil-soilgrids@65,wind-gfs@100,basins@100,…,wind-speed-gfs@30,…/
//    iso=0.25:pressure/isoSrc=gfs/wind=particles:speed:100/riverwidth=1/
//    basins=major:black:1 and click clear.. for some reason 'wind speed' is
//    still kept as an option even though i wanted to clear it to the base
//    map??? or sometimes it keeps the others"
//
// TWO defects, both reproduced with Playwright against the live page:
//
//   1. THE REMOVAL HALF READ THE WRONG SET. It asked
//      _activeOverlayNames — the tracking Set, which is filled by the
//      layers control's 'overlayadd' event. Nine layer modules restore
//      THEMSELVES from their own localStorage key inside init(), and
//      init() runs BEFORE the layers control exists, so 'overlayadd'
//      never fires for them and the Set never learns they exist.
//      MEASURED: with xyzo.windSpeedLayer=1, xyzo.capeLayer=1,
//      xyzo.populationLayer=1 and xyzo.cityLabels=1 set, a "Clear" left
//      ALL FOUR on the map — while the URL said the map had no overlays
//      at all. The picture and the link disagreed, and the reader was
//      told the map was clear while four layers were still drawing.
//      THE FIX: read the MAP (map.hasLayer), the way the boot-time
//      enumeration gate in _restoreMapView already does.
//
//   2. THE BOOT'S STAGED OVERLAYS OUTLIVED THE CLEAR. The boot stages
//      the link's overlays so the MARKERS paint first (the pin query can
//      take 30–90 s to settle). Clicking Clear while that queue still
//      held the fifteen overlays removed nothing — they were not on the
//      map yet — and the queue then released them a minute later: the
//      map said "clear" and then was not.
//      MEASURED: Clear 3 s into the load → every overlay came back.
//      THE FIX: every state apply cancels the queue.
//
// The functions are SLICED OUT of the shipped app.js and DRIVEN, not
// grepped for — a source-shape assertion passes against code that
// computes the wrong thing (README, "A GATE THAT PASSES AGAINST BROKEN
// CODE IS NOT A GATE").
import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";

const appJs = readFileSync(join(import.meta.dir, "..", "app.js"), "utf8");

/** The body of `function name(...)`, braces balanced. */
function sliceFunction(src, name) {
  const start = src.indexOf("function " + name);
  expect(start, name + " not found in app.js").toBeGreaterThan(-1);
  let i = src.indexOf("(", start);
  let paren = 0;
  for (; i < src.length; i++) {
    if (src[i] === "(") paren++;
    else if (src[i] === ")") {
      paren--;
      if (paren === 0) {
        i++;
        break;
      }
    }
  }
  const bodyStart = src.indexOf("{", i);
  let depth = 0;
  let end = -1;
  for (let j = bodyStart; j < src.length; j++) {
    if (src[j] === "{") depth++;
    else if (src[j] === "}") {
      depth--;
      if (depth === 0) {
        end = j + 1;
        break;
      }
    }
  }
  return src.slice(start, end);
}

const cancelSrc = sliceFunction(appJs, "cancelStagedOverlayAdds");
const applySrc = sliceFunction(appJs, "applySavedStyle");

const ISOBAR = "⛅ Pressure lines (isobars)";

/**
 * A tiny map with the two methods the removal half uses.
 *
 * `layers` maps a DISPLAY NAME to a layer object — the same shape
 * app.js's WEATHER_OVERLAYS has. `onMap` is the set of layer objects
 * currently ON the map; `tracked` is _activeOverlayNames, the Set the
 * layers control's events fill.
 */
function harness(opts = {}) {
  const layers = opts.layers || {};
  const onMap = new Set(opts.onMap || []);
  const tracked = new Set(opts.tracked || []);
  const removed = [];
  const applied = [];

  const map = {
    setView: () => {},
    hasLayer: (l) => onMap.has(l),
    removeLayer: (l) => {
      if (!onMap.has(l)) return;
      onMap.delete(l);
      removed.push(l);
    },
  };

  const isobar = {
    on: opts.isobarOn !== undefined ? opts.isobarOn : false,
    isEnabled() { return this.on; },
    setEnabled(v) { this.on = !!v; },
  };

  const factory = new Function(
    "map", "WEATHER_OVERLAYS", "_activeOverlayNames", "resolveLayerName",
    "ISOBAR_LAYER_NAME", "window", "applyLayersFromParsedHash",
    "clearTimeout", "stagedInit",
    [
      "const _deferredOverlayAdds = stagedInit;",
      "let _overlayBackstop = 0;",
      "let _overlayStagedAt = 0;",
      cancelSrc,
      applySrc,
      "return {",
      "  applySavedStyle,",
      "  cancelStagedOverlayAdds,",
      "  staged: () => _deferredOverlayAdds,",
      "  backstop: () => _overlayBackstop,",
      "};",
    ].join("\n")
  );

  const H = factory(
    map,
    layers,
    tracked,
    // The real resolveLayerName answers a slug with the display name;
    // the harness needs the identity mapping plus the LAYER_SLUGS
    // aliases the URL grammar uses.
    (name) => {
      if (!name) return null;
      const ALIAS = {
        "wind-speed-gfs": "🌬️ Wind speed (GFS)",
        "wind-gfs": "💨 Wind (GFS)",
        "isobars": ISOBAR,
        "basins": "🌊 Hydrological Basins",
        "rivers": "💧 Rivers",
      };
      if (ALIAS[name]) return ALIAS[name];
      if (layers[name]) return name;
      for (const key of Object.keys(layers)) {
        if (key.toLowerCase() === String(name).toLowerCase()) return key;
      }
      return null;
    },
    ISOBAR,
    { IsobarLayer: isobar, __syncIsobarToggle: () => {} },
    (parsed) => applied.push(parsed),
    () => {},
    opts.staged || []
  );

  return { H, map, layers, onMap, tracked, removed, applied, isobar };
}

describe("↺ Clear — the removal half reads the MAP, not the tracking Set", () => {
  test("a layer that restored ITSELF is removed even if the Set never heard of it", () => {
    // The wind-speed field, CAPE, the population wash and the city
    // names all put themselves on the map from their own localStorage
    // key inside init() — before the layers control exists, so
    // 'overlayadd' never fired and _activeOverlayNames is empty.
    const speed = { id: "wind-speed" };
    const h = harness({
      layers: { "🌬️ Wind speed (GFS)": speed },
      onMap: [speed],
      tracked: [],          // the Set knows nothing about it
    });
    h.H.applySavedStyle({ overlays: [] });
    expect(h.removed, "the wind-speed field stayed on the map after a Clear").toEqual([speed]);
    expect(h.onMap.size).toBe(0);
  });

  test("an overlay the snapshot KEEPS is not removed", () => {
    const rivers = { id: "rivers" };
    const wind = { id: "wind" };
    const h = harness({
      layers: { "💧 Rivers": rivers, "💨 Wind (GFS)": wind },
      onMap: [rivers, wind],
      tracked: ["💧 Rivers", "💨 Wind (GFS)"],
    });
    h.H.applySavedStyle({ overlays: [{ slug: "rivers", pct: 100 }] });
    expect(h.removed).toEqual([wind]);
    expect(h.onMap.has(rivers)).toBe(true);
    // …and the kept one is put back through the shared-link path.
    expect(h.applied.length).toBe(1);
    expect(h.applied[0].overlays).toEqual([{ name: "rivers", opacity: 1 }]);
  });

  test("the tracking Set is emptied — the next shared link must not carry them", () => {
    const a = { id: "a" }, b = { id: "b" };
    const h = harness({
      layers: { "🌬️ Wind speed (GFS)": a, "💨 Wind (GFS)": b },
      onMap: [a, b],
      tracked: ["🌬️ Wind speed (GFS)", "💨 Wind (GFS)"],
    });
    h.H.applySavedStyle({ overlays: [] });
    // The hash writer reads this Set: a name left in it would put the
    // overlay back into the next shared link even though it is off.
    expect([...h.tracked]).toEqual([]);
  });
});

describe("↺ Clear — the boot's staged overlays do not outlive it", () => {
  test("the staging queue is emptied", () => {
    const h = harness({
      staged: [
        { name: "💨 Wind (GFS)", opacity: 1 },
        { name: "🌬️ Wind speed (GFS)", opacity: 0.3 },
      ],
    });
    expect(h.H.staged().length).toBe(2);
    h.H.applySavedStyle({ overlays: [] });
    expect(h.H.staged().length, "the link's overlays came back after the Clear").toBe(0);
  });

  test("the boot plan leaves the queue alone (the ?base=&overlay= params are staged in the same breath)", () => {
    const h = harness({ staged: [{ name: "💧 Rivers", opacity: 1 }] });
    h.H.applySavedStyle({ overlays: [] }, { cancelStaged: false });
    expect(h.H.staged().length).toBe(1);
  });
});

describe("↺ Clear — the isobar layer, which is not a WEATHER_OVERLAYS entry", () => {
  test("it is turned off when the snapshot does not name it", () => {
    const h = harness({ isobarOn: true });
    h.H.applySavedStyle({ overlays: [] });
    expect(h.isobar.isEnabled()).toBe(false);
  });

  test("it is left alone when the snapshot names it", () => {
    const h = harness({ isobarOn: true });
    h.H.applySavedStyle({ overlays: [{ slug: "isobars", pct: 100 }] });
    expect(h.isobar.isEnabled()).toBe(true);
  });
});

describe("the wiring around the removal half", () => {
  test("applyMapState cancels the queue — except for the boot plan", () => {
    // The boot plan is consulted AFTER the "?base=&overlay=" query
    // params, which are staged in the same breath, so it must not take
    // them with it. Every OTHER apply is a reader who has asked for a
    // different map.
    expect(appJs).toMatch(/cancelStaged: !\(opts && opts\.boot\)/);
    expect(appJs).toMatch(/applyMapState\(plan\.state, \{ boot: true \}\)/);
  });

  test("the boot's own enumeration gate already reads the map — one rule, two callers", () => {
    // The gate in _restoreMapView is the precedent this fix follows.
    const at = appJs.indexOf("function _restoreMapView()");
    expect(at).toBeGreaterThan(-1);
    const gate = appJs.slice(at, at + 6000);
    expect(gate).toMatch(/map\.hasLayer\(layer\)/);
    expect(gate).toMatch(/_activeOverlayNames\.delete\(name\)/);
  });
});
