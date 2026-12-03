// search-qualified-city.bun.test.js — "<city>, <country-or-state>".
//
// Reported 2026-11-29: searching "Taraz, Kazakhstan" did not zoom in or
// show the city. Measured on the live site (Playwright, Sydney start):
//
//     Taraz, Kazakhstan  -> 20,0 z2  (the whole world)
//     Taraz              -> 20,0 z2  (same, while the index was cold)
//     Taraz  [index warm]-> 42.90,71.37 z9  "All news in Taraz, Zhambyl, KZ"
//     Almaty, Kazakhstan -> 43.22,76.95 z10  (worked — its location row
//                                              is literally named that)
//
// THREE things had to fail at once, and each is a separate defect:
//
//   1. detectCitySearch() matched the WHOLE query against a city name,
//      so "taraz, kazakhstan" never matched "Taraz".
//   2. The geocoder answers in the local script ("Тараз, ..."), so
//      frameSearchRegion()'s name gate rejected it; and
//      /api/locations/search ranks the COUNTRY row ("Kazakhstan", 80
//      events) first, so its gate rejected it too. No anchor -> the
//      region came from the STORIES, which were match_mode "any" over
//      1000 pins spanning lng -122..151 -> WORLD_SPAN_DEG -> world view.
//   3. The index is fetched lazily, so a search that beats the fetch
//      gets null from detectCitySearch() even for a bare "Taraz".
//
// Fixes: (1) detectCitySearch() splits a comma query and qualifies the
// city — the head must be an EXACT name and the qualifier must actually
// DESCRIBE that city; (2) unchanged, but the city path now answers
// first; (3) both search paths await ensureCityIndex() first.
//
// The tests run the SHIPPED city-engine against the real city index and
// read app.js as source, because every assertion below is about the code
// that actually ships.
import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";

const ROOT = join(import.meta.dir, "..");
const engineJs = readFileSync(join(ROOT, "city-engine.js"), "utf8");
const appJs = readFileSync(join(ROOT, "app.js"), "utf8");

let Engine = null;
const savedGlobals = {};

beforeAll(async () => {
  for (const k of ["window", "XLog", "fetch", "localStorage", "requestIdleCallback"]) {
    savedGlobals[k] = globalThis[k];
  }
  globalThis.window = globalThis;
  globalThis.XLog = { warn() {}, log() {}, error() {}, debug() {} };
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  globalThis.requestIdleCallback = () => {};
  const realFetch = savedGlobals.fetch;
  globalThis.fetch = async (url) => {
    const rel = String(url).replace(/^\//, "").split("?")[0];
    try {
      const buf = readFileSync(join(ROOT, rel));
      return { ok: true, status: 200, json: async () => JSON.parse(buf.toString()) };
    } catch {
      return { ok: false, status: 404, json: async () => ({}) };
    }
  };
  try {
    new Function(engineJs)();
    Engine = globalThis.window.CityEngine;
    expect(Engine, "city-engine did not export window.CityEngine").toBeTruthy();
    await Engine.load();
    expect(Engine.isLoaded(), "cities.10k.json did not load").toBe(true);
  } finally {
    globalThis.fetch = realFetch;
  }
});

afterAll(() => {
  for (const k of ["window", "XLog", "fetch", "localStorage", "requestIdleCallback"]) {
    if (savedGlobals[k] === undefined) delete globalThis[k];
    else globalThis[k] = savedGlobals[k];
  }
});

describe("a city qualified by its country or state resolves", () => {
  test("Taraz, Kazakhstan — the reported query", () => {
    const hit = Engine.detectCity("Taraz, Kazakhstan");
    expect(hit, "the reported query must resolve to Taraz").toBeTruthy();
    expect(hit.name).toBe("Taraz");
    expect(hit.country_code).toBe("KZ");
    expect(hit.state).toBe("Zhambyl");
    expect(hit.lat).toBeCloseTo(42.898, 2);
    expect(hit.lng).toBeCloseTo(71.373, 2);
  });

  test("case, spacing and a bare ISO code all work", () => {
    const qs = ["taraz, kazakhstan", "  TARAZ, KAZAKHSTAN  ",
                "Taraz, KZ", "Taraz,kazakhstan"];
    for (const q of qs) {
      const hit = Engine.detectCity(q);
      expect(hit, "must resolve: " + q).toBeTruthy();
      expect(hit.country_code).toBe("KZ");
    }
  });

  test("a qualifier picks the RIGHT one of several same-named cities", () => {
    // The measured matrix: the index holds three Parises and nine
    // Victorias, and without the qualifier check the biggest would win.
    const want = [
      ["Paris, France", "FR", "Île-de-France"],
      ["Paris, Texas", "US", "TX"],
      ["Paris, TX", "US", "TX"],
      ["London, England", "GB", "England"],
      ["London, UK", "GB", "England"],
      ["Victoria, Canada", "CA", "British Columbia"],
      ["Springfield, Illinois", "US", "Illinois"],
      ["Springfield, Missouri", "US", "Missouri"],
      ["Almaty, Kazakhstan", "KZ", "Almaty"],
      ["Toronto, Canada", "CA", "Ontario"],
    ];
    for (const row of want) {
      const q = row[0], cc = row[1], st = row[2];
      const hit = Engine.detectCity(q);
      expect(hit, "must resolve: " + q).toBeTruthy();
      expect(hit.country_code, q + " -> " + hit.name + "/" + hit.country_code).toBe(cc);
      expect(hit.state, q + " -> " + hit.name + "/" + hit.state).toBe(st);
    }
  });

  test("an impossible pairing does not resolve — no guessing", () => {
    // Mutation guard: drop qualifierMatches() from the filter and the
    // biggest same-named city answers for every one of these — on the
    // wrong continent. The branch may only ADD an answer, never guess.
    const impossible = ["Taraz, France", "Paris, Japan", "Toronto, Japan",
                        "Almaty, Peru", "Oslo, Kenya", "Tokyo, Peru",
                        "Paris, Wyoming", "Springfield, Japan"];
    for (const q of impossible) {
      expect(Engine.detectCity(q), q + " must not resolve").toBe(null);
    }
  });

  test("a comma that names no city stays on the text path", () => {
    // The comma branch may only ADD an answer; these must keep falling
    // through to /api/pins?q= exactly as before.
    const none = ["climate change, france", "ukraine war, canada",
                  "artificial intelligence, japan", "news, france",
                  ", france", "france,"];
    for (const q of none) {
      expect(Engine.detectCity(q), q + " must not resolve to a city").toBe(null);
    }
  });

  test("the country-hijack guard still holds WITH a comma", () => {
    // "china, japan" must not become Chinandega: the head is matched
    // EXACTLY on this path, never by prefix.
    const hijack = ["china, japan", "india, canada", "peru, france",
                    "florida, canada", "korea, japan"];
    for (const q of hijack) {
      expect(Engine.detectCity(q), q + " must not hijack").toBe(null);
    }
  });

  test("a city with no comma is untouched by the new branch", () => {
    const want = { tokyo: "Tokyo", chicago: "Chicago", paris: "Paris",
                   taraz: "Taraz", london: "London" };
    for (const q of Object.keys(want)) {
      const hit = Engine.detectCity(q);
      expect(hit, "should still resolve: " + q).toBeTruthy();
      expect(hit.name).toBe(want[q]);
    }
    for (const q of ["china", "india", "kazakhstan"]) {
      expect(Engine.detectCity(q), q + " must not resolve to a city").toBe(null);
    }
  });
});

describe("the split lives in detectCitySearch, not in one caller", () => {
  test("all three app.js search paths reach it through the same alias", () => {
    // runSearch, runTextSearch and the search-mode pin fetch must all
    // keep going through detectCitySearch: a comma branch written in one
    // caller would leave the other two framing the world — the same
    // drift the country-hijack fix had to avoid.
    const sites = [...appJs.matchAll(/const cityHit = ([^;]+);/g)].map((m) => m[1]);
    expect(sites.length).toBeGreaterThanOrEqual(3);
    for (const expr of sites) {
      expect(expr, "a search path skips the city lookup: " + expr)
        .toMatch(/detectStateSearch\(q\) \|\| detectCitySearch\(q\)/);
    }
    expect(engineJs).toMatch(/function detectQualifiedCity\(query\)/);
    const body = engineJs.slice(engineJs.indexOf("function detectCitySearch(query)"),
                                engineJs.indexOf("\n  function cityToBbox"));
    expect(body, "the comma branch is not inside detectCitySearch").toMatch(/q\.includes\(","\)/);
    expect(body).toMatch(/detectQualifiedCity\(query\)/);
    // The head is matched EXACTLY — a prefix here is the hijack bug again.
    expect(body).toMatch(/state\.citiesByName\.get\(h\)/);
  });

  test("the qualifier check rejects rather than guesses", () => {
    const fn = engineJs.slice(engineJs.indexOf("function qualifierMatches"));
    expect(fn).toMatch(/countryNameFor\(city\.cc\)/);
    expect(fn).toMatch(/COUNTRY_ALIAS\[tailNorm\]/);
    expect(fn).toMatch(/normPlace\(city\.s\) === tailNorm/);
    const q = engineJs.slice(engineJs.indexOf("function detectQualifiedCity"));
    expect(q, "an unmatched qualifier must return null, not a guess")
      .toMatch(/if \(!matched\.length\) return null;/);
  });
});

describe("the search waits for the lazily-fetched city index", () => {
  test("ensureCityIndex exists and is awaited before every city decision", () => {
    expect(appJs).toMatch(/function ensureCityIndex\(\)/);
    const waits = [...appJs.matchAll(/await ensureCityIndex\(\);/g)].map((m) => m.index);
    expect(waits.length, "a search path decides the city without the index")
      .toBeGreaterThanOrEqual(3);
    const hits = [...appJs.matchAll(/const cityHit = /g)].map((m) => m.index);
    for (const h of hits) {
      expect(waits.some((w) => w < h && h - w < 400),
        "no ensureCityIndex() await immediately before a cityHit decision").toBe(true);
    }
  });

  test("the wait is bounded and memoised", () => {
    // Unbounded: every search hangs behind a stalled download.
    // Unrepeated: every map move during a search pays the same wait.
    const at = appJs.indexOf("function ensureCityIndex()");
    expect(at, "ensureCityIndex not found").toBeGreaterThan(-1);
    const fn = appJs.slice(at, at + 1400);
    expect(fn).toMatch(/setTimeout\(settle, \d+\)/);
    expect(fn).toMatch(/_cityIndexWait/);
    expect(fn).toMatch(/isLoaded\(\)/);
  });
});
