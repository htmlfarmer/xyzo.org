// globe-attribution.bun.test.js — the 3D globe must credit what it draws.
//
// WHY THIS FILE EXISTS: the globe showed exactly ONE credit — the Esri
// basemap — while carrying twenty CC BY / CC BY-SA overlays on top of it
// (measured 2026-11-29: every source except the basemap read "no
// attribution", and with Koppen + Cropland on the bar still said only
// "Source: Esri, Maxar, Earthstar Geographics | MapLibre"). The flat map
// credits all of them through Leaflet's options.attribution; MapLibre's
// control reads source.attribution instead, and nobody had set it.
//
// The mechanism the tests below pin:
//
//   * MapLibre prints a source's credit ONLY while a layer using that
//     source is visible — so a credit appears and disappears with its
//     checkbox, exactly like Leaflet's control. A hidden layer leaving
//     its credit behind would be worse than no credit at all.
//   * Attribution is assigned to the source object AFTER addSource, never
//     passed in the spec: the IMAGE source schema has no attribution
//     property, so passing one is a validation error that REFUSES TO
//     CREATE THE SOURCE (measured: 'sources.c: unknown property
//     "attribution"', console error, no layer). Raster and GeoJSON do
//     accept it — which is why a test that only checked those two would
//     pass against code that breaks the image fields.
//   * The strings are the flat map's own, so the two views credit the
//     same publisher in the same words.

import { describe, test, expect } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";

const ROOT = join(import.meta.dir, "..");
const globeJs = readFileSync(join(ROOT, "globe.js"), "utf8");

function readLayer(name) {
  return readFileSync(join(ROOT, name), "utf8");
}

/**
 * Parse a { key: "value", key2: "a" + "b" } shaped string map out of a
 * source file. Brace counting skips braces inside string literals, so a
 * value containing {z}/{x}/{y} cannot end the block early.
 */
function parseStringMap(src, varName) {
  const at = src.indexOf(varName);
  if (at < 0) throw new Error(varName + " not found");
  const start = src.indexOf("{", at);
  let depth = 0, end = -1, quote = null;
  for (let j = start; j < src.length; j++) {
    const c = src[j];
    if (quote) {
      if (c === "\\") { j++; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === "{") depth++;
    else if (c === "}") { depth--; if (depth === 0) { end = j; break; } }
  }
  if (end < 0) throw new Error(varName + " block never closed");
  const body = src.slice(start + 1, end);
  const keys = [...body.matchAll(/(?:^|\n)\s*"?([a-zA-Z-]+)"?:/g)];
  const out = {};
  for (let k = 0; k < keys.length; k++) {
    const key = keys[k][1];
    const from = keys[k].index + keys[k][0].length;
    const to = k + 1 < keys.length ? keys[k + 1].index : body.length;
    const lits = [...body.slice(from, to).matchAll(/"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'/g)]
      .map((m) => m[1] ?? m[2]);
    out[key] = lits.join("");
  }
  return out;
}

/** The globe's table of static credits. */
function globeCredits() {
  return parseStringMap(globeJs, "const OVERLAY_ATTRIBUTION");
}

/** Every key in the globe's OVERLAYS array. */
function globeOverlayKeys() {
  const start = globeJs.indexOf("const OVERLAYS = [");
  const end = globeJs.indexOf("\n  ];", start);
  const block = globeJs.slice(start, end);
  return [...block.matchAll(/\n\s*key: "([^"]+)"/g)].map((m) => m[1]);
}

/**
 * The flat map's attribution strings from one layer module: every string
 * literal that follows an attribution: — joined (some are written as
 * concatenated pieces with an anchor tag in the middle) and un-tagged.
 */
function flatCredits(file) {
  const src = readLayer(file);
  const out = [];
  let i = src.indexOf("attribution:");
  while (i >= 0) {
    const win = src.slice(i, i + 500);
    const stop = win.search(/,\s*\n\s*(className|pane|id|crossOrigin|preferCanvas|renderer)/);
    const seg = stop > 0 ? win.slice(0, stop) : win;
    const lits = [...seg.matchAll(/"([^"]*)"|'([^']*)'/g)].map((m) => m[1] ?? m[2]);
    if (lits.length) {
      out.push(lits.join("").replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim());
    }
    i = src.indexOf("attribution:", i + 1);
  }
  return out;
}

// Which flat-map file each globe overlay's credit lives in. Two globe
// keys are deliberately absent — soil and isobars are DYNAMIC (the
// publisher changes with the property / analysis in effect) and are
// checked in their own tests below.
const FLAT_FILE = {
  koppen: "climate-layer.js",
  cropland: "cropland-layer.js",
  landcover: "cropland-layer.js",
  geology: "geology-layer.js",
  "nasa-sat": "app.js",
  "nasa-rain": "app.js",
  "nasa-night": "app.js",
  facebook: "app.js",
  population: "population-layer.js",
  rivers: "river-layer.js",
  basins: "basin-layer.js",
  mag: "mag-layer.js",
  temp: "temp-layer.js",
  lightning: "lightning-layer.js",
  "wind-speed": "wind-speed-layer.js",
  wind: "wind-layer.js",
  "ocean-current": "ocean-current-layer.js",
  earthquakes: "earthquake-layer.js",
  faults: "fault-layer.js",
  "language-regions": "languages-regions-layer.js",
};

// The two overlays whose credit is not one fixed string.
const DYNAMIC = ["soil", "isobars"];

describe("every globe overlay carries a credit", () => {
  test("the credit table covers every OVERLAYS entry", () => {
    const credits = globeCredits();
    const keys = globeOverlayKeys();
    expect(keys.length).toBeGreaterThanOrEqual(20);
    const missing = keys.filter((k) => !credits[k] && !DYNAMIC.includes(k));
    expect(missing, "globe overlays with no attribution: " + missing.join(", ")).toEqual([]);
  });

  test("no credit is blank or a placeholder", () => {
    for (const [k, v] of Object.entries(globeCredits())) {
      expect(v.length, k + " has an empty credit").toBeGreaterThan(8);
      expect(v, k + " looks like a TODO").not.toMatch(/TODO|FIXME|xxx/i);
    }
  });

  test("the population overlay credits WorldPop (it was the whole point)", () => {
    const c = globeCredits();
    expect(c.population).toMatch(/WorldPop/);
    expect(c.population).toMatch(/CC BY 4\.0/);
  });
});

describe("the globe credits the same publishers the flat map does", () => {
  test("each static credit is the flat map's own string", () => {
    const credits = globeCredits();
    const drifted = [];
    for (const [key, file] of Object.entries(FLAT_FILE)) {
      const globe = (credits[key] || "").replace(/\s+/g, " ").trim();
      if (!globe) { drifted.push(key + " (no globe credit)"); continue; }
      const flat = flatCredits(file);
      const ok = flat.some((f) => f === globe || f.includes(globe) || globe.includes(f));
      if (!ok) drifted.push(key + ': globe "' + globe + '" vs ' + file + " " + JSON.stringify(flat));
    }
    expect(drifted, "credits that disagree with the flat map:\n" + drifted.join("\n")).toEqual([]);
  });

  test("the isobar credits are isobar-layer.js's own, all three analyses", () => {
    // ECMWF's Terms of Use require THEIR wording, prominently — so a
    // paraphrase here is a licence problem, not a style one.
    const flat = parseStringMap(readLayer("isobar-layer.js"), "const SOURCE_ATTRIBUTIONS");
    const globe = parseStringMap(globeJs, "const ISO_ATTRIBUTION");
    expect(Object.keys(globe).sort()).toEqual(["ecmwf", "gfs", "hrrr"]);
    for (const k of ["ecmwf", "gfs", "hrrr"]) {
      expect(globe[k], "isobar credit for " + k + " drifted from the flat map").toBe(flat[k]);
    }
    expect(globe.ecmwf).toMatch(/ECMWF/);
    expect(globe.ecmwf).toMatch(/CC BY 4\.0/);
  });

  test("the soil credit follows the property's publisher", () => {
    // soil-layer.js: PROP_ATTRIBUTION has only usda; everything else is
    // ISRIC's default. The globe must resolve the same way or a USDA
    // map would be credited to ISRIC.
    const flat = readLayer("soil-layer.js");
    const usda = flat.match(/usda:\s*"([^"]+)"/);
    const dflt = flat.match(/\|\|\s*"([^"]+ISRIC[^"]*)"/);
    expect(usda, "soil-layer.js PROP_ATTRIBUTION.usda not found").toBeTruthy();
    expect(dflt, "soil-layer.js ISRIC default not found").toBeTruthy();
    expect(globeJs).toContain(usda[1]);
    expect(globeJs).toContain(dflt[1]);
  });
});

describe("attribution is assigned after addSource, never inside the spec", () => {
  /**
   * The balanced-brace body of every map.addSource(...) call. An image
   * source whose spec carries attribution is rejected outright, so this
   * is the one rule that keeps the temperature, lightning, magnetic-wash
   * and wind-speed fields alive.
   */
  function addSourceSpecs() {
    const specs = [];
    let i = globeJs.indexOf("map.addSource(");
    while (i >= 0) {
      const open = globeJs.indexOf("{", i);
      let depth = 0, end = -1, quote = null;
      for (let j = open; j < globeJs.length; j++) {
        const c = globeJs[j];
        if (quote) {
          if (c === "\\") { j++; continue; }
          if (c === quote) quote = null;
          continue;
        }
        if (c === '"' || c === "'") { quote = c; continue; }
        if (c === "{") depth++;
        else if (c === "}") { depth--; if (depth === 0) { end = j; break; } }
      }
      if (end > 0) specs.push(globeJs.slice(open, end + 1));
      i = globeJs.indexOf("map.addSource(", i + 1);
    }
    return specs;
  }

  test("no addSource spec carries an attribution property", () => {
    const offenders = addSourceSpecs().filter((s) => /\battribution\s*:/.test(s));
    expect(
      offenders,
      "attribution inside an addSource spec — image sources reject it and " +
        "the source is never created (console error, blank overlay)"
    ).toEqual([]);
  });

  test("the credit is written onto the source object instead", () => {
    expect(globeJs).toMatch(/function creditSource\(/);
    expect(globeJs).toMatch(/s\.attribution\s*=\s*text/);
    //
    // The CALL SITES, not a count. Counting creditSource( occurrences
    // passed against a build where addOverlay's tail — the line that
    // credits every synchronous branch — had been deleted, because
    // the loaders and the soil switcher still carried six of their
    // own. A number that cannot distinguish the load-bearing call
    // from the others is not checking the load-bearing call.
    const addOverlay = globeJs.slice(
      globeJs.indexOf("function addOverlay(o)"),
      globeJs.indexOf("async function loadGeoOverlay")
    );
    expect(addOverlay, "addOverlay does not credit the source it made")
      .toMatch(/creditSource\(o\.key, credit\)/);
    expect(addOverlay).toMatch(/const credit = attributionFor\(o, saved\)/);
  });
});

describe("a credit follows its checkbox", () => {
  test("the canvas animations own a credit layer they can toggle", () => {
    // Wind and the ocean currents are canvases with no MapLibre source,
    // so they get an empty source + zero-feature layer whose visibility
    // is the credit's on/off switch. Without it their credit could not
    // appear at all — or worse, could stay after switch-off.
    const applyVis = globeJs.slice(
      globeJs.indexOf("function applyVisibility"),
      globeJs.indexOf("function applyOpacity")
    );
    // The setLayoutProperty CALL, not the mere presence of the
    // string "-credit": dead-coding the guard (`if (false && …)`)
    // left the string in place and this assertion still passed,
    // while the credit would then stay on screen after switch-off.
    expect(applyVis, "the credit layer is not toggled with the canvas")
      .toMatch(/map\.setLayoutProperty\(o\.key \+ "-credit"/);
    expect(applyVis).not.toMatch(/if \(false/);
  });

  test("the isobar credit names the analysis that actually answered", () => {
    // source=hrrr outside CONUS falls back to gfs, so crediting the
    // REQUESTED source would name the wrong publisher.
    const load = globeJs.slice(
      globeJs.indexOf("async function loadIsobars"),
      globeJs.indexOf("async function loadTemp")
    );
    // The ARGUMENT, not the token: `data.source` also appears in the
    // comment right above the call, so asserting the bare token passed
    // against a build that credited the REQUESTED source instead of
    // the one that answered.
    expect(load).toMatch(
      /creditSource\("isobars",\s*ISO_ATTRIBUTION\[data\.source\]/
    );
    // …and it must not fall back to the requested source.
    expect(load).not.toMatch(/ISO_ATTRIBUTION\[isoSourceInUse\]/);
  });

  test("re-adding a source re-credits it", () => {
    // The soil property switcher removes and re-adds its source; a
    // credit set only at boot would vanish on the first switch.
    const sw = globeJs.slice(globeJs.indexOf('tiles: [q("/data/soil/"'));
    expect(sw.slice(0, 900)).toMatch(/creditSource\(o\.key, soilAttribution/);
  });
});
