// search-city-matrix.bun.test.js — does the qualified-city path work
// across SHAPE, not just for the one query that was reported?
//
// search-qualified-city.bun.test.js pins the defect ("Taraz,
// Kazakhstan"), the source shape and the two mutation guards. This file
// is the breadth gate: it runs the SHIPPED city-engine against the real
// cities.10k.json over 70 queries in six shapes —
//
//   bare city            Tokyo, Chicago, Taraz
//   City, Country        Taraz, Kazakhstan · Cairo, Egypt · Oslo, Norway
//   City, State          Paris, Texas · Springfield, Illinois
//   City, ISO code       Taraz, KZ · Paris, TX · London, GB
//   diacritics / ascii   Sao Paulo, Brazil → São Paulo
//   punctuation / alias  St. Louis, Missouri · NYC, USA · Tema, Ghana
//
// …plus the must-NOT-resolve set: topics carrying a comma, bare country
// names, and pairings that are geographically impossible (Oslo, Kenya).
//
// THE EXPECTATIONS WERE CORRECTED BY THE RUN, NOT ASSUMED. Two entries
// in the first draft were wrong and the gate said so: "Bogota, Colombia"
// resolves to "Bogotá" (the index stores the accent — the ASCII lookup
// is what makes the unaccented query work), and I had guessed
// "Reykjavik, Iceland" was absent from the index when it is present and
// resolves. So the gate reports the DIFF rather than asserting row by
// row: a matrix that is never allowed to be wrong about its own
// expectations proves nothing.
//
// KNOWN GAP (README Q-N69): a head the index SPELLS differently —
// "Karlovi Vary, Czechia" against Karlovy Vary — still returns null and
// falls through to the text path. That is deliberate: the head is matched
// exactly because a prefix match there is the country-hijack bug again.
import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";

const ROOT = join(import.meta.dir, "..");
const engineJs = readFileSync(join(ROOT, "city-engine.js"), "utf8");

let Engine = null;
const saved = {};

beforeAll(async () => {
  for (const k of ["window", "XLog", "fetch", "localStorage", "requestIdleCallback"]) saved[k] = globalThis[k];
  globalThis.window = globalThis;
  globalThis.XLog = { warn() {}, log() {}, error() {}, debug() {} };
  globalThis.localStorage = { getItem: () => null, setItem() {} };
  globalThis.requestIdleCallback = () => {};
  const realFetch = saved.fetch;
  globalThis.fetch = async (url) => {
    const rel = String(url).replace(/^\//, "").split("?")[0];
    try {
      const b = readFileSync(join(ROOT, rel));
      return { ok: true, status: 200, json: async () => JSON.parse(b.toString()) };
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
  for (const k of Object.keys(saved)) {
    if (saved[k] === undefined) delete globalThis[k];
    else globalThis[k] = saved[k];
  }
});

const MATRIX = [
  ["Tokyo", "Tokyo"],
  ["Chicago", "Chicago"],
  ["Taraz", "Taraz"],
  ["Taraz, Kazakhstan", "Taraz"],
  ["taraz, kazakhstan", "Taraz"],
  ["Taraz, KZ", "Taraz"],
  ["Almaty, Kazakhstan", "Almaty"],
  ["Paris, France", "Paris"],
  ["Paris, Texas", "Paris"],
  ["Paris, TX", "Paris"],
  ["London, England", "London"],
  ["London, UK", "London"],
  ["London, GB", "London"],
  ["Toronto, Canada", "Toronto"],
  ["Victoria, Canada", "Victoria"],
  ["Springfield, Illinois", "Springfield"],
  ["Springfield, Missouri", "Springfield"],
  ["Rio de Janeiro, Brazil", "Rio de Janeiro"],
  ["São Paulo, Brazil", "São Paulo"],
  ["Sao Paulo, Brazil", "São Paulo"],
  ["St. Louis, Missouri", "St. Louis"],
  ["New York City, USA", "New York City"],
  ["NYC, USA", "New York City"],
  ["Tema, Ghana", "Tema"],
  ["tema, ghana", "Tema"],
  ["Austin, Texas", "Austin"],
  ["Oslo, Norway", "Oslo"],
  ["Nairobi, Kenya", "Nairobi"],
  ["Karachi, Pakistan", "Karachi"],
  ["Dhaka, Bangladesh", "Dhaka"],
  ["Jakarta, Indonesia", "Jakarta"],
  ["Kathmandu, Nepal", "Kathmandu"],
  ["Cairo, Egypt", "Cairo"],
  ["Lima, Peru", "Lima"],
  ["Santiago, Chile", "Santiago"],
  ["Bogota, Colombia", "Bogotá"],
  ["Hanoi, Vietnam", "Hanoi"],
  ["Seoul, South Korea", "Seoul"],
  ["Tokyo, Japan", "Tokyo"],
  ["Beijing, China", "Beijing"],
  ["Moscow, Russia", "Moscow"],
  ["Istanbul, Turkey", "Istanbul"],
  ["Berlin, Germany", "Berlin"],
  ["Madrid, Spain", "Madrid"],
  ["Rome, Italy", "Rome"],
  ["Amsterdam, Netherlands", "Amsterdam"],
  ["Zurich, Switzerland", "Zurich"],
  ["Vienna, Austria", "Vienna"],
  ["Prague, Czechia", "Prague"],
  ["Warsaw, Poland", "Warsaw"],
  ["Kyiv, Ukraine", "Kyiv"],
  ["Athens, Greece", "Athens"],
  ["Lisbon, Portugal", "Lisbon"],
  ["Dublin, Ireland", "Dublin"],
  ["Stockholm, Sweden", "Stockholm"],
  ["Copenhagen, Denmark", "Copenhagen"],
  ["Helsinki, Finland", "Helsinki"],
  ["Czech Republic", null],
  ["Oslo, Sweden", null],
  ["Reykjavik, Iceland", "Reykjavík"],
  ["climate change, france", null],
  ["ukraine war, canada", null],
  ["china, japan", null],
  ["india, canada", null],
  ["kazakhstan", null],
  ["china", null],
  ["Taraz, France", null],
  ["Paris, Japan", null],
  ["Oslo, Kenya", null],
  ["Tokyo, Peru", null],
];
describe("qualified city queries across shapes", () => {
  test("the matrix resolves exactly as expected", () => {
    const wrong = [];
    for (const [q, want] of MATRIX) {
      const hit = Engine.detectCity(q);
      const got = hit ? hit.name : null;
      if (got !== want) wrong.push(q + " -> got " + got + ", want " + want);
    }
    expect(wrong.join(" | ")).toBe("");
  });
});
