/**
 * custom-layer.bun.test.js — the reader's own overlays.
 *
 * WHAT THIS GUARDS
 * ----------------
 * Two promises, each a different kind of danger:
 *
 *   1. A URL the reader pastes must be VALIDATED before it becomes a
 *      layer. A template that is not a tile grid produces a layer that
 *      draws nothing, and a WMS without a layers= parameter produces one
 *      that 404s forever — both look like "the feature is broken".
 *   2. A dropped file must never be able to capture the map's pointer
 *      events. An interactive polygon swallows the click that opens the
 *      submitter, and a full-pane interactive element kills story-pin
 *      hover — the exact failure overlay-contracts exists for.
 *
 * The pane declarations are asserted as LITERALS because
 * overlay-contracts.bun.test.js scans source with regexes: a pane
 * created as createPane("user" + i) with a variable z is invisible to
 * that gate, which is a gap rather than a pass.
 */
import { describe, test, expect } from "bun:test";
import { readFileSync, readdirSync } from "fs";
import { join } from "path";

const ROOT = join(import.meta.dir, "..");
const src = readFileSync(join(ROOT, "custom-layer.js"), "utf8");
const appJs = readFileSync(join(ROOT, "app.js"), "utf8");
const indexHtml = readFileSync(join(ROOT, "index.html"), "utf8");
const bump = readFileSync(join(ROOT, "..", "scripts", "bump_frontend.sh"), "utf8");

/** Run the module against stubs and hand back the exported object. */
function load(opts) {
  opts = opts || {};
  const win = opts.win || {};
  const store = opts.store || new Map();
  const localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  const calls = [];
  const L = {
    tileLayer: function (url, o) { calls.push(["xyz", url, o]); return { kind: "xyz", url, opts: o, addTo() {}, on() {} }; },
    geoJSON: function (data, o) { calls.push(["geojson", data, o]); return { kind: "geojson", data, opts: o, addTo() {}, on() {} }; },
    circleMarker: function (latlng, o) { return { kind: "marker", latlng, opts: o }; },
  };
  L.tileLayer.wms = function (url, o) { calls.push(["wms", url, o]); return { kind: "wms", url, opts: o, addTo() {}, on() {} }; };

  // querySelector returns null so mountRow() early-returns; the DOM path
  // is asserted statically below instead of driven here.
  const document = { querySelector: () => null, createElement: () => ({ style: {}, appendChild() {} }) };

  const fn = new Function("window", "L", "document", "localStorage", src);
  fn(win, L, document, localStorage);

  // A map stub: ensurePane() reads getPane() before createPane(), and
  // addTile()/addGeoJsonText() both go through it — so nothing can be
  // added until init() has run, exactly as in the browser.
  const panes = {};
  const map = {
    getPane: (n) => panes[n] || null,
    createPane: (n) => { panes[n] = { style: {} }; return panes[n]; },
    hasLayer: () => false,
    removeLayer: () => {},
  };
  const control = { addOverlay() {}, removeOverlay() {} };
  win.CustomLayer.init(map, control);

  return { CustomLayer: win.CustomLayer, store, L, calls, map, panes };
}

// ── wiring ────────────────────────────────────────────────────────────

describe("custom layers — wiring", () => {
  test("the module loads BEFORE app.js and is stamped", () => {
    const at = indexHtml.indexOf('src="custom-layer.js');
    const appAt = indexHtml.indexOf('src="app.js');
    expect(at, "custom-layer.js missing from index.html").toBeGreaterThan(-1);
    expect(at, "must load before app.js").toBeLessThan(appAt);
    expect(indexHtml.slice(at, at + 90)).toMatch(/\?v=\d+/);
    expect(bump, "bump_frontend must stamp custom-layer.js").toMatch(/custom-layer\.js/);
  });

  test("app.js initialises it with the layers control", () => {
    expect(appJs).toMatch(/window\.CustomLayer\.init\(map, layersControl\)/);
    // Initialised AFTER the control exists — addOverlay() needs it.
    const controlAt = appJs.indexOf("const layersControl = L.control.layers");
    const initAt = appJs.indexOf("window.CustomLayer.init(map, layersControl)");
    expect(controlAt).toBeGreaterThan(-1);
    expect(initAt).toBeGreaterThan(controlAt);
  });

  test("the row is re-mounted after Leaflet rebuilds the dropdown", () => {
    // Leaflet empties the overlays list on every layer change, so a row
    // injected into it disappears on the first toggle.
    expect(appJs).toMatch(/window\.CustomLayer\.mountRow\(\)/);
    expect(appJs).toMatch(/remountOverlaySliders/);
  });

  test("it is NOT registered in WEATHER_OVERLAYS — by design", () => {
    // getMapHash() slugifies every WEATHER_OVERLAYS key into an
    // overlay= segment; a URL would become garbage, and
    // OverlayOpacity.mount()'s positional key↔label matching would lose
    // alignment for every row after it.
    //
    // CODE, NOT PROSE: the module's header comment names the table it
    // deliberately avoids, so a bare "does the string appear" check
    // would fail on the words that record the decision. Strip comments
    // first, then look for real use.
    const code = src
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/.*$/gm, "$1");
    expect(code).not.toMatch(/WEATHER_OVERLAYS/);
    expect(appJs).not.toMatch(/WEATHER_OVERLAYS\[[^\]]*CustomLayer/);
    expect(appJs).not.toMatch(/CustomLayer[^;]{0,80}WEATHER_OVERLAYS/);
  });
});

// ── the pane ──────────────────────────────────────────────────────────

describe("custom layers — the pane", () => {
  test("declared with LITERALS so overlay-contracts' source scan sees it", () => {
    // Those regexes match createPane("XPane") / pane: "XPane" and
    // getPane("X").style.zIndex = "N" — a variable in either position
    // makes the pane invisible to the uniqueness gate.
    expect(src).toMatch(/map\.createPane\("userOverlayPane"\)/);
    expect(src).toMatch(/getPane\("userOverlayPane"\)\.style\.zIndex\s*=\s*"372"/);
  });

  test("z 372 is the only z it declares, and no other file claims it", () => {
    const zs = [...src.matchAll(/\.style\.zIndex\s*=\s*"(\d+)"/g)].map((m) => Number(m[1]));
    expect(zs).toEqual([372]);
    expect(372).toBeLessThan(400); // the pin canvas owns overlayPane

    const others = readdirSync(ROOT).filter((f) => f.endsWith(".js") && f !== "custom-layer.js");
    for (const f of others) {
      const js = readFileSync(join(ROOT, f), "utf8");
      const taken = js.includes('zIndex = "372"') || js.includes("paneZ: 372") || js.includes("PANE_Z = 372");
      if (taken) expect(f, "z=372 claimed by " + f).toBe("never");
    }
  });

  test("the pane is pointer-events:none", () => {
    // A full-map element with pointer-events:auto swallows every click —
    // the failure that killed story-pin hover when a canvas renderer
    // landed in overlayPane without being told its pane.
    expect(src).toMatch(/pointerEvents\s*=\s*"none"/);
  });
});

// ── URL validation ────────────────────────────────────────────────────

describe("custom layers — tile URL validation", () => {
  const classify = () => load().CustomLayer.classifyTileUrl;

  test("a normal XYZ template is accepted", () => {
    const r = classify()("https://tiles.example.com/{z}/{x}/{y}.png");
    expect(r.ok).toBe(true);
    expect(r.kind).toBe("xyz");
  });

  test("a URL that is not http(s) is rejected", () => {
    expect(classify()("javascript:alert(1)//{z}/{x}/{y}").ok).toBe(false);
    expect(classify()("ftp://tiles.example.com/{z}/{x}/{y}").ok).toBe(false);
    expect(classify()("javascript:alert(1)//{z}/{x}/{y}").reason).toMatch(/http/);
  });

  test("a URL with no tile grid is rejected and says why", () => {
    const r = classify()("https://example.com/image.png");
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/\{z\}/);
  });

  test("a partial template ({z}/{x} but no {y}) is rejected", () => {
    expect(classify()("https://t.example.com/{z}/{x}/tile.png").ok).toBe(false);
  });

  test("a WMS URL with layers= is accepted and split into base + params", () => {
    const r = classify()("https://wms.example.com/ows?service=WMS&request=GetMap&layers=foo,bar&srs=EPSG:3857&format=image/png");
    expect(r.ok).toBe(true);
    expect(r.kind).toBe("wms");
    expect(r.url).toBe("https://wms.example.com/ows");
    expect(r.params.layers).toBe("foo,bar");
    expect(r.params.srs).toBe("EPSG:3857");
    expect(r.params.service).toBe("WMS");
  });

  test("a WMS URL with no layers= is rejected — it can only ever 404", () => {
    const r = classify()("https://wms.example.com/ows?service=WMS&request=GetMap");
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/layers=/);
  });
});

// ── adding layers ─────────────────────────────────────────────────────

describe("custom layers — adding", () => {
  test("addTile registers a layer under its host name", () => {
    const { CustomLayer } = load();
    const r = CustomLayer.addTile("https://tiles.example.com/{z}/{x}/{y}.png");
    expect(r.ok).toBe(true);
    expect(CustomLayer.list()).toContain("tiles.example.com");
    expect(CustomLayer.count()).toBe(1);
  });

  test("addTile reports the validation failure instead of adding nothing", () => {
    const { CustomLayer } = load();
    const r = CustomLayer.addTile("https://example.com/nope.png");
    expect(r.ok).toBe(false);
    expect(r.reason).toBeTruthy();
    expect(CustomLayer.count()).toBe(0);
  });

  test("GeoJSON is drawn with interactive:false — it must not eat clicks", () => {
    const { CustomLayer, calls } = load();
    const fc = JSON.stringify({
      type: "FeatureCollection",
      features: [{ type: "Feature", geometry: { type: "Point", coordinates: [1, 2] }, properties: {} }],
    });
    const r = CustomLayer.addGeoJsonText(fc, "my points");
    expect(r.ok).toBe(true);
    expect(CustomLayer.list()).toContain("my points");

    const geoCall = calls.find((c) => c[0] === "geojson");
    expect(geoCall, "L.geoJSON was called").toBeTruthy();
    expect(geoCall[2].interactive).toBe(false);
    expect(geoCall[2].pane).toBe("userOverlayPane");
  });

  test("a pointToLayer marker is also non-interactive", () => {
    const { CustomLayer, calls } = load();
    expect(CustomLayer.addGeoJsonText(JSON.stringify({ type: "Point", coordinates: [1, 2] }), "pt").ok).toBe(true);
    const geoCall = calls.find((c) => c[0] === "geojson");
    const marker = geoCall[2].pointToLayer({}, { lat: 1, lng: 2 });
    expect(marker.opts.interactive).toBe(false);
    expect(marker.opts.pane).toBe("userOverlayPane");
  });

  test("non-JSON is rejected with a reason", () => {
    const { CustomLayer } = load();
    const r = CustomLayer.addGeoJsonText("{not json", "bad");
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/JSON/);
    expect(CustomLayer.count()).toBe(0);
  });

  test("JSON that is not GeoJSON is rejected", () => {
    const { CustomLayer } = load();
    const r = CustomLayer.addGeoJsonText(JSON.stringify({ foo: 1 }), "bad");
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/GeoJSON/);
  });

  test("a file over the size cap is refused, not silently stored", () => {
    // localStorage is ~5 MB shared with every other key on the site; a
    // file past the cap would throw QuotaExceededError on save and the
    // layer would silently vanish on reload.
    const { CustomLayer } = load();
    const big = "x".repeat(CustomLayer._test.MAX_GEOJSON_BYTES + 1);
    const r = CustomLayer.addGeoJsonText(big, "big");
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/too large/);
  });

  test("the layer cap is enforced", () => {
    const { CustomLayer } = load();
    for (let i = 0; i < CustomLayer._test.MAX_LAYERS; i++) {
      expect(CustomLayer.addTile("https://t" + i + ".example.com/{z}/{x}/{y}.png").ok).toBe(true);
    }
    const r = CustomLayer.addTile("https://one-more.example.com/{z}/{x}/{y}.png");
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/limit/);
  });

  test("remove() takes it out and persists the rest", () => {
    const { CustomLayer, store } = load();
    CustomLayer.addTile("https://a.example.com/{z}/{x}/{y}.png");
    CustomLayer.addTile("https://b.example.com/{z}/{x}/{y}.png");
    expect(CustomLayer.count()).toBe(2);
    CustomLayer.remove("a.example.com");
    expect(CustomLayer.count()).toBe(1);
    expect(CustomLayer.list()).not.toContain("a.example.com");
    const saved = JSON.parse(store.get("xyzo.customLayers"));
    expect(saved.map((s) => s.name)).toEqual(["b.example.com"]);
  });

  test("blocksClick() is false — it never arms a click handler", () => {
    // app.js's click-to-submit guard calls blocksClick() on probe layers;
    // a user overlay must never join that list.
    expect(load().CustomLayer.blocksClick()).toBe(false);
  });
});

// ── persistence ───────────────────────────────────────────────────────

describe("custom layers — persistence", () => {
  test("a tile layer survives a reload through localStorage", () => {
    const first = load();
    first.CustomLayer.addTile("https://keep.example.com/{z}/{x}/{y}.png");
    const saved = first.store.get("xyzo.customLayers");
    expect(saved).toBeTruthy();

    // Second page load over the SAME storage.
    const store = new Map([["xyzo.customLayers", saved]]);
    const second = load({ store });
    expect(second.CustomLayer.list()).toContain("keep.example.com");
  });

  test("a corrupt stored value is ignored rather than throwing", () => {
    const store = new Map([["xyzo.customLayers", "{not json"]]);
    const { CustomLayer } = load({ store });
    expect(typeof CustomLayer.addTile).toBe("function");
    expect(CustomLayer.addTile("https://ok.example.com/{z}/{x}/{y}.png").ok).toBe(true);
  });

  test("stored specs that are not objects are skipped", () => {
    const store = new Map([["xyzo.customLayers", JSON.stringify([null, "string", 42, { type: "nope" }])]]);
    const { CustomLayer } = load({ store });
    expect(CustomLayer.count()).toBe(0);
  });
});
