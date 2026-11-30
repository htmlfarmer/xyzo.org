import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

/* ═══════════════════════════════════════════════════════════════════
   tile-heal.js — the contract, EXECUTED rather than grepped.

   The module's logic (classify / bustUrl / sweep) is run against stub
   DOMs here; `scripts/tile_heal_check.py` is the behavioural half
   (block the basemap on the LIVE map, let the sweep restore it,
   asserted on the DOM and on screenshot pixels). A source-shape test
   alone would pass against code that computes the wrong thing — the
   repo's standing rule.
   ═══════════════════════════════════════════════════════════════════ */

const src = readFileSync("public_html/tile-heal.js", "utf8");
const html = readFileSync("public_html/index.html", "utf8");
const bump = readFileSync("scripts/bump_frontend.sh", "utf8");

/** Run the IIFE with injected window/document/timers; returns the API. */
function load({ tiles = [], noAuto = true, intervals = [] } = {}) {
  const win = noAuto ? { __xyzoTileHealNoAuto: true } : {};
  const doc = { querySelectorAll: () => tiles };
  const fn = new Function("window", "document", "setInterval", src);
  fn(win, doc, (cb, ms) => { intervals.push(ms); return intervals.length; });
  return { api: win.__xyzoTileHeal, win, intervals };
}

/** A Leaflet tile <img> stand-in. */
function tile(over = {}) {
  return {
    tagName: "IMG",
    src: "https://xyzo.org/api/tile/mirror/esri-imagery/10/766/446",
    complete: true,
    naturalWidth: 256,
    naturalHeight: 256,
    offsetParent: {},          // visible (null inside display:none)
    dataset: {},
    ...over,
  };
}

describe("tile-heal wiring (index.html + the stamp list)", () => {
  test("index.html loads it, with a ?v= token", () => {
    expect(html).toMatch(/<script src="tile-heal\.js\?v=\d{12}" defer><\/script>/);
  });

  test("it is in bump_frontend.sh's ASSETS — a tag the stamp loop does not know about keeps a stale ?v= forever", () => {
    const assets = bump.match(/^ASSETS=".*"$/m);
    expect(assets).toBeTruthy();
    expect(assets[0]).toContain(" tile-heal.js ");
  });

  test("loads after console-guard (XLog exists before the module can log) and is defer", () => {
    const guard = html.indexOf("console-guard.js");
    const heal = html.indexOf("tile-heal.js");
    expect(guard).toBeGreaterThan(-1);
    expect(heal).toBeGreaterThan(guard);
    expect(html).toMatch(/tile-heal\.js\?v=\d+" defer/);
  });

  test("never touches console.* — XLog only (house rule)", () => {
    expect(src).not.toMatch(/console\.(log|warn|error|debug)\s*\(/);
    expect(src).toMatch(/XLog/);
  });
});

describe("classify — what a dead tile looks like", () => {
  const { api } = load();
  const now = 1_000_000;

  test("failed request → 'failed'", () => {
    expect(api.classify(tile({ complete: true, naturalWidth: 0 }), now)).toBe("failed");
  });

  test("the 1×1 house placeholder → 'placeholder' (Leaflet's 256px box stretches it into a solid rectangle)", () => {
    const ph = tile({ naturalWidth: 1, naturalHeight: 1 });
    expect(api.classify(ph, now)).toBe("placeholder");
  });

  test("a real tile → 'ok'", () => {
    expect(api.classify(tile(), now)).toBe("ok");
  });

  test("a srcless img is never touched", () => {
    expect(api.classify(tile({ src: "" }), now)).toBe("ok");
    expect(api.classify(null, now)).toBe("ok");
  });

  test("first sighting of an incomplete tile is 'pending' — a cold FAO tile takes 1.5–2 s and must not be punished", () => {
    const hung = tile({ complete: false, naturalWidth: 0 });
    expect(api.classify(hung, now)).toBe("pending");
    // still pending well before HUNG_MS has elapsed
    hung.dataset.healSeen = String(now - api.HUNG_MS + 1);
    expect(api.classify(hung, now)).toBe("pending");
  });

  test("incomplete for a full HUNG_MS → 'hung'", () => {
    const hung = tile({ complete: false, naturalWidth: 0 });
    hung.dataset.healSeen = String(now - api.HUNG_MS);
    expect(api.classify(hung, now)).toBe("hung");
  });
});

describe("bustUrl — the cache-buster", () => {
  const { api } = load();

  test("adds the param to a bare URL", () => {
    expect(api.bustUrl("https://xyzo.org/api/tile/mirror/worldpop/10/766/446", 1))
      .toBe("https://xyzo.org/api/tile/mirror/worldpop/10/766/446?xyzo_heal=1");
  });

  test("preserves an existing query — the FAO rivers proxy REQUIRES its ?v= build token", () => {
    const out = api.bustUrl("https://xyzo.org/api/tile/fao-rivers/medium/10/446/764?v=20261106b", 2);
    expect(out).toContain("v=20261106b");
    expect(out).toContain("&xyzo_heal=2");
  });

  test("REPLACES a previous heal param instead of appending — three retries, one param", () => {
    const once = api.bustUrl("https://xyzo.org/tile/1/2/3", 1);
    const twice = api.bustUrl(once, 2);
    const thrice = api.bustUrl(twice, 3);
    expect(twice.match(/xyzo_heal=/g)).toHaveLength(1);
    expect(thrice.match(/xyzo_heal=/g)).toHaveLength(1);
    expect(thrice.endsWith("xyzo_heal=3")).toBe(true);
  });
});

describe("sweep — the behaviour", () => {
  test("retries a failed visible tile, once, with a busted URL", () => {
    const dead = tile({ naturalWidth: 0 });
    const { api } = load({ tiles: [dead] });
    expect(api.sweep()).toBe(1);
    expect(dead.src).toContain("xyzo_heal=1");
    expect(api.stats().healed).toBe(1);
  });

  test("retries a placeholder tile (the stretched 1×1)", () => {
    const ph = tile({ naturalWidth: 1, naturalHeight: 1 });
    const { api } = load({ tiles: [ph] });
    expect(api.sweep()).toBe(1);
    expect(ph.src).toContain("xyzo_heal=1");
  });

  test("STAMPS an incomplete tile instead of touching it — pending first, hung only after HUNG_MS", () => {
    const slow = tile({ complete: false, naturalWidth: 0 });
    const { api } = load({ tiles: [slow] });
    expect(api.sweep()).toBe(0);
    expect(slow.dataset.healSeen).toBeTruthy();
    expect(slow.src).not.toContain("xyzo_heal");
    // second sweep, still within HUNG_MS: still untouched
    expect(api.sweep()).toBe(0);
    expect(slow.src).not.toContain("xyzo_heal");
    // age it past HUNG_MS: now it is hung and gets retried
    slow.dataset.healSeen = String(Date.now() - api.HUNG_MS - 1);
    expect(api.sweep()).toBe(1);
    expect(slow.src).toContain("xyzo_heal=1");
  });

  test("SKIPS a hidden tile (offsetParent null — a display:none zoom container)", () => {
    const hiddenDead = tile({ naturalWidth: 0, offsetParent: null });
    const { api } = load({ tiles: [hiddenDead] });
    expect(api.sweep()).toBe(0);
    expect(hiddenDead.src).not.toContain("xyzo_heal");
  });

  test("SKIPS non-IMG nodes and leaves a healthy tile's counter clean", () => {
    const div = { tagName: "DIV", src: "", dataset: {}, offsetParent: {} };
    const good = tile({ dataset: { healTries: "2" } });
    const { api } = load({ tiles: [div, good] });
    expect(api.sweep()).toBe(0);
    expect(good.dataset.healTries).toBe("0");   // reset on ok
  });

  test("gives up after MAX_TRIES — a genuinely absent tile (a GIBS ocean cell) must not be re-requested forever", () => {
    const dead = tile({ naturalWidth: 0, dataset: { healTries: String(apiMax()) } });
    function apiMax() { return 3; }
    const { api } = load({ tiles: [dead] });
    expect(api.sweep()).toBe(0);
    expect(api.stats().gaveUp).toBeGreaterThan(0);
    expect(dead.src).not.toContain("xyzo_heal");
  });

  test("one broken img must not kill the sweep — a throwing entry is skipped, the rest run", () => {
    const poison = tile({ naturalWidth: 0 });
    Object.defineProperty(poison, "src", { get() { throw new Error("boom"); }, set() {} });
    const healthy = tile({ naturalWidth: 0 });   // a second dead tile, reachable
    const { api } = load({ tiles: [poison, healthy] });
    expect(() => api.sweep()).not.toThrow();
    expect(healthy.src).toContain("xyzo_heal=1");
  });

  test("the sweep counts its own runs", () => {
    const { api } = load({ tiles: [] });
    api.sweep();
    api.sweep();
    expect(api.stats().sweeps).toBe(2);
    expect(api.stats().lastSweepAt).toBeGreaterThan(0);
  });
});

describe("the timer and the exposed contract", () => {
  test("auto-start registers ONE interval at SWEEP_MS (60 s — the owner's 'after say 1 min or 2 min')", () => {
    const intervals = [];
    load({ noAuto: false, intervals });
    expect(intervals).toEqual([60000]);
  });

  test("the NoAuto flag suppresses the timer (the tests supply their own)", () => {
    const intervals = [];
    load({ noAuto: true, intervals });
    expect(intervals).toEqual([]);
  });

  test("MAX_TRIES is 3 and both knobs are exposed for the gates", () => {
    const { api } = load();
    expect(api.MAX_TRIES).toBe(3);
    expect(api.SWEEP_MS).toBe(60000);
    expect(api.HUNG_MS).toBe(60000);
    expect(typeof api.sweep).toBe("function");
    expect(typeof api.classify).toBe("function");
    expect(typeof api.bustUrl).toBe("function");
    expect(typeof api.stats).toBe("function");
  });
});
