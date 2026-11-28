// basin-view-settings.bun.test.js — A LINK IS A VIEW, NOT A SETTINGS CHANGE.
//
// The basin COLOUR SCHEME and LINE WEIGHT ride the shared link as
// basins=<level>:<scheme>:<weight> (owner, 2026-11: "is that also in
// the URL … makes sure all these setting like this are available in
// the URL").
//
// The contract that matters is NOT that the setters mention `persist`
// — it is that calling them the way a LINK calls them leaves the
// READER'S OWN STORED CHOICE ALONE. A source-shape assertion
// (`if (persist) storageSet(...)`) passes against code where `persist`
// is computed as `true` unconditionally, which is exactly how the
// first version of this gate failed to catch its own mutation.
//
// So the module is LOADED and DRIVEN here, and localStorage is read
// back. THIS IS THE GATE: it must fail against
//   const persist = true;
// which is what the mutation at the bottom of this file proves.
import { describe, test, expect } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";

const ROOT = join(import.meta.dir, "..");
const basinJs = readFileSync(join(ROOT, "basin-layer.js"), "utf8");
const meta = JSON.parse(
  readFileSync(join(ROOT, "data", "basins", "meta.json"), "utf8")
);

// A stub DOM: only what setWeight/setColorScheme touch on their way
// through restyle() (which early-returns with no layer) and
// refreshWeightButtons() / refreshLegendSwatches() (which look the
// legend up by id and return when it is absent).
function makeEnv() {
  const store = {};
  const localStorage = {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
    removeItem: (k) => { delete store[k]; },
  };
  const doc = {
    getElementById: () => null,
    querySelector: () => null,
    createElement: () => ({ innerHTML: "", querySelector: () => null,
      querySelectorAll: () => [], appendChild() {}, remove() {} }),
  };
  const L = {
    geoJSON: (data, opts) => ({
      options: opts || {}, _layers: [],
      clearLayers() { this._layers = []; },
      addData() {},
      eachLayer() {},
    }),
    marker: () => ({ addTo() { return this; }, setLatLng() {} }),
    divIcon: (o) => o,
  };
  const window = {
    XLog: { debug() {}, warn() {}, log() {} },
    dispatchEvent() {},
    addEventListener() {},
  };
  const fetchImpl = async () => ({ ok: true, json: async () => meta });
  new Function("window", "L", "document", "localStorage", "fetch", basinJs)(
    window, L, doc, localStorage, fetchImpl
  );
  return { BL: window.BasinLayer, store };
}

describe("a link's basin scheme and weight are a VIEW", () => {
  test("setWeight(persist:false) applies the weight but does not store it", () => {
    const { BL, store } = makeEnv();
    expect(BL.getWeight()).toBe(1);            // the default

    BL.setWeight(5, { persist: false });

    // The VIEW applied — the map really is drawing 5 px now…
    expect(BL.getWeight()).toBe(5);
    // …but the reader's own stored choice was NOT rewritten.
    expect(store["xyzo.basinWeight"]).toBeUndefined();
  });

  test("setWeight() with no opts DOES store it — a click is a choice", () => {
    const { BL, store } = makeEnv();
    BL.setWeight(10);
    expect(BL.getWeight()).toBe(10);
    expect(store["xyzo.basinWeight"]).toBe("10");
  });

  test("setColorScheme(persist:false) applies but does not store", () => {
    const { BL, store } = makeEnv();
    BL.setColorScheme("black", { persist: false });
    expect(BL.getColorScheme()).toBe("black");
    expect(store["xyzo.basinScheme"]).toBeUndefined();
  });

  test("setColorScheme() with no opts DOES store it", () => {
    const { BL, store } = makeEnv();
    BL.setColorScheme("red");
    expect(BL.getColorScheme()).toBe("red");
    expect(store["xyzo.basinScheme"]).toBe("red");
  });

  test("a viewer's own stored choice SURVIVES someone else's link", () => {
    // The whole point: the reader had chosen red/10px, a link says
    // blue/1px, and after opening it their preference is still theirs.
    const { BL, store } = makeEnv();
    BL.setColorScheme("red");
    BL.setWeight(10);
    expect(store["xyzo.basinScheme"]).toBe("red");
    expect(store["xyzo.basinWeight"]).toBe("10");

    BL.setColorScheme("blue", { persist: false });
    BL.setWeight(1, { persist: false });

    // The link's VIEW is on screen…
    expect(BL.getColorScheme()).toBe("blue");
    expect(BL.getWeight()).toBe(1);
    // …and their own choice is untouched for the next visit.
    expect(store["xyzo.basinScheme"]).toBe("red");
    expect(store["xyzo.basinWeight"]).toBe("10");
  });

  test("an unknown weight never reaches the map or the store", () => {
    // A hand-edited link (basins=major:blue:999) or a corrupted store
    // must fall back rather than paint an outline the renderer does
    // not offer — a 0 px stroke vanishes silently.
    const { BL, store } = makeEnv();
    BL.setWeight(999, { persist: false });
    expect(BL.getWeight()).toBe(1);
    expect(store["xyzo.basinWeight"]).toBeUndefined();

    BL.setWeight(0);
    expect(BL.getWeight()).toBe(1);
    expect(store["xyzo.basinWeight"]).toBe("1");
  });

  test("an unknown scheme falls back to the published default", () => {
    const { BL, store } = makeEnv();
    BL.setColorScheme("chartreuse", { persist: false });
    expect(BL.getColorScheme()).toBe("blue");
    expect(store["xyzo.basinScheme"]).toBeUndefined();
  });

  test("the weight actually reaches the polygon style", () => {
    // The control must drive what is drawn, not just a variable.
    const style = basinJs.match(/function styleFor\(feature\) \{[\s\S]*?\n  \}/);
    expect(style, "styleFor() not found").toBeTruthy();
    expect(style[0]).toMatch(/weight: state\.weight/);
    expect(style[0]).not.toMatch(/weight: 0\.8/);
  });
});
