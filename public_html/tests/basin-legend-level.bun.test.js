// basin-legend-level.bun.test.js — THE KEY MUST DESCRIBE THE PICTURE.
//
// OWNER REPORT (2026-11-21), on the link
//   #/…/overlay=…basins@100…/basins=internal
// with the basin legend open:
//
//   * the MAP drew the internal (endorheic) basins — 281 paths, of which
//     15 in view (measured in the browser);
//   * the KEY beside it said **"235 FAO basins"** and listed river
//     (146) / coastal (81) / interior (8) — the MAJOR level's numbers;
//   * and the "Basin detail level" chip row showed **NO pressed button
//     at all**, so the reader could not tell which level was in effect.
//
// REPRODUCED (Playwright, chromium, the owner's own localStorage: the
// basins layer on, the level stored as "internal"):
//
//   paths=281  drawn=15   ← the internal file IS on the map
//   foot: '235 FAO basins' ← the key describes the MAJOR level
//   chips: major=false detailed=false internal=false internal-detailed=false
//
// THE CAUSE: the legend is MOUNTED ONCE, when meta.json arrives — which
// is BEFORE the GeoJSON load has named the level:
//
//   if (state.legendMounted) return true;
//
// so the first build described the published DEFAULT (235) and the key
// was never rebuilt when the file landed. The chips compared against
// `state.level`, which was still null at that moment, so every chip came
// out unpressed.
//
// The fix: the guard is LEVEL-AWARE — the key is rebuilt whenever the
// level it describes is no longer the level in effect — and the key is
// re-synced when the file lands.
//
// THIS IS A BEHAVIOURAL GATE: the module is loaded into a stub DOM and
// driven, and the MUTATION at the end proves the gate bites against the
// pre-fix code. A source-shape test would pass against broken code.
import { describe, test, expect } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";

const ROOT = join(import.meta.dir, "..");
const basinJs = readFileSync(join(ROOT, "basin-layer.js"), "utf8");
const meta = JSON.parse(
  readFileSync(join(ROOT, "data", "basins", "meta.json"), "utf8")
);

const INTERNAL = meta.levels.find((l) => l.id === "internal");
const MAJOR = meta.levels.find((l) => l.id === "major");

// ── a stub DOM, just enough for the legend ────────────────────────────
function parseLevelBtns(html) {
  const out = [];
  for (const tag of (html.match(/<button[^>]*>/g) || [])) {
    const level = (tag.match(/data-level="([^"]*)"/) || [])[1];
    if (level == null) continue;
    out.push({
      level,
      pressed: (tag.match(/aria-pressed="([^"]*)"/) || [])[1],
      cls: (tag.match(/class="([^"]*)"/) || [])[1] || "",
    });
  }
  return out;
}

function makeButton(spec) {
  const attrs = { "data-level": spec.level, "aria-pressed": spec.pressed };
  const classes = spec.cls.split(/\s+/).filter(Boolean);
  return {
    getAttribute: (k) => (k in attrs ? attrs[k] : null),
    setAttribute: (k, v) => { attrs[k] = v; },
    addEventListener() {},
    classList: {
      toggle(name, on) {
        const i = classes.indexOf(name);
        if (on && i < 0) classes.push(name);
        if (!on && i >= 0) classes.splice(i, 1);
      },
    },
  };
}

function makeHost() {
  const host = {
    _html: "",
    _btns: [],
    get innerHTML() { return this._html; },
    set innerHTML(v) {
      this._html = v;
      this._btns = parseLevelBtns(v).map(makeButton);
    },
    querySelector() { return null; },
    querySelectorAll(sel) {
      if (sel === ".basin-level-btn") return this._btns;
      return [];
    },
    remove() {},
  };
  return host;
}

function makeDom() {
  const dom = { current: null };
  const list = {
    querySelector: () => null,
    appendChild: (el) => { dom.current = el; return el; },
    insertBefore: (el) => { dom.current = el; return el; },
  };
  const doc = {
    querySelector: (sel) => (sel === ".leaflet-control-layers-list" ? list : null),
    getElementById: (id) => (id === "basin-legend" ? dom.current : null),
    createElement: () => makeHost(),
  };
  return { doc, dom };
}

function makeLeaflet() {
  return {
    geoJSON: (data, opts) => ({
      options: opts || {},
      _layers: [],
      clearLayers() { this._layers = []; },
      addData(fc) {
        (fc.features || []).forEach((f) =>
          this._layers.push({ feature: f, setStyle() {} }));
      },
      eachLayer(fn) { this._layers.slice().forEach(fn); },
    }),
    marker: () => ({ addTo() { return this; }, setLatLng() {} }),
    divIcon: (o) => o,
  };
}

function makeMap() {
  const handlers = {};
  const panes = {};
  return {
    handlers,
    getPane: (name) => panes[name] || null,
    createPane: (name) => { panes[name] = { style: {} }; return panes[name]; },
    on(ev, fn) { handlers[ev] = fn; },
    hasLayer: () => false,
  };
}

// ── the scenario ───────────────────────────────────────────────────────
async function settle() {
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0));
}

function readKey(dom) {
  const html = dom.current ? dom.current.innerHTML : "";
  const foot = (html.match(/basin-legend-foot">([^<]*)</) || [])[1] || null;
  const chips = parseLevelBtns(html).map((b) => `${b.level}=${b.pressed}`);
  // The KIND ROWS — the block between the rows and the foot.
  const block = (html.match(/basin-legend-rows">([\s\S]*?)<\/div>\s*<div class="basin-legend-foot"/) || [])[1] || "";
  const rows = (block.match(/<span>[^<]*<\/span>/g) || [])
    .map((s) => s.replace(/<\/?span>/g, "").trim())
    .filter(Boolean);
  return { foot, chips, rows };
}

async function scenario({ storedLevel, source = basinJs }) {
  const { doc, dom } = makeDom();
  const L = makeLeaflet();
  const store = {};
  if (storedLevel) store["xyzo.basinLevel"] = storedLevel;
  const ls = {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
  };
  const fetched = [];
  const fetchImpl = async (url) => {
    const u = String(url);
    fetched.push(u);
    if (u.includes("meta.json")) return { ok: true, json: async () => meta };
    const file = u.split("/").pop().split("?")[0];
    const lv = meta.levels.find((l) => l.file === file) || MAJOR;
    return {
      ok: true,
      json: async () => ({
        type: "FeatureCollection",
        features: Array.from({ length: lv.basins }, () => ({
          type: "Feature", geometry: null, properties: { kind: "interior" },
        })),
      }),
    };
  };
  const w = {
    L,
    XLog: { debug() {}, warn() {}, log() {} },
    XYZO_EXPORT: { register() {} },
    dispatchEvent() {},
    addEventListener() {},
  };
  new Function("window", "L", "document", "localStorage", "fetch", source)(
    w, L, doc, ls, fetchImpl
  );
  const BL = w.BasinLayer;
  const map = makeMap();
  BL.init(map);
  await settle();
  const afterMeta = readKey(dom);
  // The reader switches the layer on — the overlay is added to the map.
  map.handlers.overlayadd({ layer: BL.getTileLayer() });
  await settle();
  const afterLoad = readKey(dom);
  return {
    BL, map, dom, fetched, afterMeta, afterLoad,
    read: () => readKey(dom),
  };
}

describe("the basin key describes the picture on the map", () => {
  test("the key follows the level that lands", async () => {
    // THE OWNER'S CASE: the basins layer is on, the reader's stored
    // level is "internal", and the map draws the 281 endorheic basins —
    // while the key beside it said 235 and listed the major level's
    // kinds.
    const { BL, afterMeta, afterLoad, fetched } = await scenario({
      storedLevel: "internal",
    });
    // The right FILE was fetched.
    expect(fetched.some((u) => u.includes("basins_internal.geojson"))).toBe(true);
    expect(fetched.some((u) => u.includes("basins_major.geojson"))).toBe(false);
    // The key now describes THAT file.
    expect(afterLoad.foot).toContain(`${INTERNAL.basins} FAO basins`);
    // THREE ROWS, because the level is MAJOR ∪ INTERNAL now: the
    // owner asked for "all the stuff from [major] as well as new
    // INTERNAL basins" (2026-11-28), so the map draws 235 major +
    // 281 endorheic = 516 and the key must describe THAT picture.
    // A key offering one row over a map showing three kinds would
    // be the same defect this test exists for, in reverse.
    expect(afterLoad.rows).toEqual([
      "River basin (146)",
      "Coastal / oceanic drainage (81)",
      "Interior (endorheic) basin (289)",
    ]);
    expect(afterLoad.chips).toContain("internal=true");
    expect(BL.getLevel()).toBe("internal");
    // Before the file landed the key described the published default —
    // which is fine, as long as it is REPLACED when the file lands.
    expect(afterMeta.foot).toContain(`${MAJOR.basins} FAO basins`);
  });

  test("the chip row always shows exactly one pressed chip", async () => {
    // With `state.level` null (the legend is built before the load has
    // named the level) the chips compared against null and EVERY chip
    // came out unpressed — so the reader could not tell which level was
    // on the map.
    for (const stored of ["internal", "major", null]) {
      const { afterMeta, afterLoad } = await scenario({ storedLevel: stored });
      for (const key of [afterMeta, afterLoad]) {
        const pressed = key.chips.filter((c) => c.endsWith("=true"));
        expect(pressed.length).toBe(1);
      }
    }
  });

  test("a link naming the level already in effect still leaves the key right", async () => {
    // The URL path applied a level that was ALREADY in effect, so
    // applyLevel() returned early — and the key was never re-synced.
    const { BL, read } = await scenario({ storedLevel: "internal" });
    expect(read().foot).toContain(`${INTERNAL.basins} FAO basins`);
    await BL.setLevel("internal", { persist: false });
    await settle();
    const key = read();
    expect(key.foot).toContain(`${INTERNAL.basins} FAO basins`);
    expect(key.chips).toContain("internal=true");
  });

  test("the key follows a level switch", async () => {
    const { BL, read } = await scenario({ storedLevel: "major" });
    expect(read().foot).toContain(`${MAJOR.basins} FAO basins`);
    await BL.setLevel("internal");
    await settle();
    const key = read();
    expect(key.foot).toContain(`${INTERNAL.basins} FAO basins`);
    expect(key.rows).toEqual([
      "River basin (146)",
      "Coastal / oceanic drainage (81)",
      "Interior (endorheic) basin (289)",
    ]);
    expect(key.chips).toContain("internal=true");
    expect(key.chips).not.toContain("major=true");
  });
});

describe("the gate bites", () => {
  test("the pre-fix code fails this gate", async () => {
    // THE MUTATION: the level-aware guard becomes the old one-shot
    // guard, the key is no longer re-synced when the file lands, and the
    // chips go back to comparing against `state.level` (which is null
    // when the legend is built). That is EXACTLY the code that shipped
    // the owner's screenshot.
    const mutated = basinJs
      .replace(
        "if (state.legendMounted && state.legendLevel === want) return true;",
        "if (state.legendMounted) return true;"
      )
      .replace(
        "        mountLegend();\n        return res.fc;",
        "        return res.fc;"
      )
      .replace(/lv\.id === want/g, "lv.id === state.level")
      .replace(
        "const want = state.legendLevel || null;",
        "const want = state.level;"
      );
    expect(mutated, "the mutation did not apply").not.toBe(basinJs);
    const { afterLoad } = await scenario({ storedLevel: "internal", source: mutated });
    // The old, wrong key: the major level's numbers over the internal
    // basins, and no chip pressed at all.
    expect(afterLoad.foot).toContain(`${MAJOR.basins} FAO basins`);
    expect(afterLoad.foot).not.toContain(`${INTERNAL.basins} FAO basins`);
    expect(afterLoad.chips.filter((c) => c.endsWith("=true")).length).toBe(0);
  });
});
