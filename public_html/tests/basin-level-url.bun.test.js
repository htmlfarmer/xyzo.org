/**
 * The hydrological basins' DETAIL LEVEL must travel in the URL.
 *
 * OWNER REPORT (2026-11-21), on the link
 *   #31.7562,-89.4067,6/density=max/overlay=…,basins@100,…
 * *"seems like hydrological basins INTERNAL isn't working? … is it in the url
 * path too?"*
 *
 * THE LEVEL WAS NOT IN THE URL. That is the whole defect, and it had two
 * halves:
 *
 *  1. THE LEVEL WAS NEVER WRITTEN. `getMapHash()` carried the isobar
 *     step and colour (`/iso=0.1:pressure`), the analysis
 *     (`/isoSrc=auto`), the change-map window (`/delta=24h`), the wind's
 *     style (`/wind=particles:colourful:25`) and the FAO rivers' detail
 *     level (`/rivers=medium`) — but NOTHING for the basins. The level
 *     lived only in `localStorage["xyzo.basinLevel"]`.
 *
 *     So a link reproduced the LAYER and not the MAP. A reader on
 *     "Major basins" (235 named drainage regions) sharing their map
 *     handed the recipient a map of a DIFFERENT POPULATION: the 281
 *     internally drained (endorheic) basins. The layer's own caption
 *     says the two are "different pictures" — but only one of them was
 *     in the link.
 *
 *  2. THE LEVEL WAS NOT READ BACK. Even a hand-written
 *     `/basins=internal` was ignored: the parser had no segment for it,
 *     so the layer fell back to the reader's own stored level.
 *
 * THE ORDERING IS LOAD-BEARING, and it is the same rule the isobar step
 * follows: the level decides WHICH FILE is fetched, so it must be
 * applied BEFORE the overlay is enabled. Applied after, the layer would
 * fetch the default 6 MB file and then the requested one — two
 * downloads for one picture. The test pins the position, not just the
 * presence, because a segment that arrives too late is a segment that
 * costs the reader a second download.
 */
import { describe, test, expect } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";

const ROOT = join(import.meta.dir, "..");
const basinJs = readFileSync(join(ROOT, "basin-layer.js"), "utf8");
const appJs = readFileSync(join(ROOT, "app.js"), "utf8");
const presetsJs = readFileSync(join(ROOT, "map-presets.js"), "utf8");
const globeJs = readFileSync(join(ROOT, "globe.js"), "utf8");

// The position of a needle inside a haystack.
function at(hay, needle) {
  const i = hay.indexOf(needle);
  expect(i, `"${needle}" not found`).toBeGreaterThan(-1);
  return i;
}

describe("the basin level travels in the URL", () => {
  test("the hash writer emits the level when the layer is on", () => {
    expect(appJs).toMatch(/basins=\$\{encodeURIComponent\(lvl\)\}/);
  });

  test("the hash parser reads the level back", () => {
    // The pattern allows a HYPHEN: one of the four published ids is
    // "internal-detailed", and `[a-z]+` would drop it.
    //
    // It carries THREE fields now — basins=<level>:<scheme>:<weight>
    // — and everything after the level is OPTIONAL, so a link written
    // before this change (basins=internal) still parses. Asserting
    // only the old single-token form would pass against code that had
    // dropped the new fields entirely.
    const line = appJs.split("\n").find((l) => l.includes("basinsMatch = p.match")) || "";
    expect(line, "basins parser line not found").toContain("[a-z-]+");
    expect(line).toContain("(?::([a-z]+))?");
    expect(line).toContain("(?::(\\d+))?");
    // The parsed fields exist and reach the layer.
    expect(appJs).toMatch(/res\.basinScheme = basinsMatch\[2\]/);
    expect(appJs).toMatch(/res\.basinWeight = w/);
  });

  test("the level is applied BEFORE the overlay is enabled", () => {
    // ONE fetch, not two. The level decides which file is downloaded,
    // so it has to be in place before the overlay goes on the map.
    const applyLevel = at(appJs, "window.BasinLayer.setLevel(parsed.basinLevel");
    const overlayLoop = at(appJs, "WEATHER_OVERLAYS[ovName]) {");
    expect(applyLevel).toBeLessThan(overlayLoop);
  });

  test("a link's level is a VIEW — it does not overwrite the reader's own", () => {
    // `persist: false` is the rule every layer preference follows at
    // boot: the link shows the sender's map without changing the
    // reader's stored choice.
    expect(appJs).toMatch(
      /window\.BasinLayer\.setLevel\(parsed\.basinLevel, \{ persist: false \}\)/);
  });

  test("the preset grammar speaks it too", () => {
    // A preset, a pasted link and a saved style must never diverge.
    expect(presetsJs).toMatch(/basins=\(\[a-z-\]\+\)/);
    expect(presetsJs).toMatch(/basinLevel/);
  });

  test("a saved style carries it", () => {
    // "MY STYLE" is the same promise as a shared link: the EXACT map.
    expect(appJs).toMatch(/basinLevel: \(window\.BasinLayer/);
    expect(appJs).toMatch(/basinLevel: style\.basinLevel/);
  });

  test("the globe honours the level and writes it back", () => {
    // The globe draws the basins too, so a link naming a level has to
    // mean the same thing in both views — and the segment it writes
    // must be the one it is actually drawing.
    expect(globeJs).toMatch(/function globeBasinLevel\(\)/);
    expect(globeJs).toMatch(/basins=\$\{encodeURIComponent\(basinLevelInUse\)\}/);
    // …and it must be a GLOBE-OWNED prefix, or the carried copy of the
    // segment would fight the live one and the hash would carry two.
    expect(globeJs).toMatch(/GLOBE_OWNED_PREFIXES = \[[^\]]*"basins="/);
  });

  test("the layer accepts a level and can report the one in effect", () => {
    expect(basinJs).toMatch(/setLevel: setLevel/);
    expect(basinJs).toMatch(/getLevel: getLevel/);
  });
});

describe("the basin scheme and weight travel in the URL too", () => {
  // Owner, 2026-11-28: "is that also in the URL we maybe need to
  // recheck and makes sure all these setting like this are available
  // in the URL … here is the url with 10px is it showing up?"
  //
  // It was NOT: the weight lived in localStorage only, and so did the
  // colour scheme. The segment is basins=<level>:<scheme>:<weight>.

  test("the writer emits the scheme and the weight with the level", () => {
    const line = appJs.split("\n").find((l) => l.includes("getColorScheme()"));
    expect(line, "scheme getter not read by the writer").toBeTruthy();
    expect(appJs).toMatch(/\$\{encodeURIComponent\(sch\)\}/);
    expect(appJs).toMatch(/\$\{wt\}/);
    // Written ALWAYS when the layer is on — defaults and all — or the
    // READER's stored choice decides what the receiver sees.
    expect(appJs).toMatch(/const wt = \(typeof BL\.getWeight === "function"\)/);
  });

  test("the parser reads both optional fields back", () => {
    const line = appJs.split("\n").find((l) => l.includes("basinsMatch = p.match")) || "";
    expect(line).toContain("(?::([a-z]+))?");
    expect(line).toContain("(?::(\\d+))?");
    expect(appJs).toMatch(/res\.basinScheme = basinsMatch\[2\]/);
    expect(appJs).toMatch(/res\.basinWeight = w/);
  });

  test("an OLD link still parses — the new fields are optional", () => {
    // basins=internal (written before this change) must keep working:
    // a missing field means "the reader's own choice stands", never a
    // forced default that overwrites it.
    const src = appJs;
    const m = src.match(/basins=\(\[a-z-\]\+\)\(\?::\(\[a-z\]\+\)\)\?\(\?::\(\\d\+\)\)\?/);
    expect(m, "three-field pattern not found").toBeTruthy();
    expect(m[0]).toContain("?");
  });

  test("both are applied as a VIEW — persist:false", () => {
    expect(appJs).toMatch(/setColorScheme\(parsed\.basinScheme, \{ persist: false \}\)/);
    expect(appJs).toMatch(/setWeight\(parsed\.basinWeight, \{ persist: false \}\)/);
    // A pasted link is a SAME-DOCUMENT navigation: the hashchange
    // handler is the only thing that can apply it.
    expect(appJs).toMatch(/setColorScheme\(hashView\.basinScheme, \{ persist: false \}\)/);
    expect(appJs).toMatch(/setWeight\(hashView\.basinWeight, \{ persist: false \}\)/);
  });

  test("the layer honours persist:false on both setters", () => {
    expect(basinJs).toMatch(/function setColorScheme\(name, opts\)/);
    expect(basinJs).toMatch(/function setWeight\(v, opts\)/);
    expect(basinJs).toMatch(/if \(persist\) storageSet\(SCHEME_STORE_KEY/);
    expect(basinJs).toMatch(/if \(persist\) storageSet\(WEIGHT_STORE_KEY/);
  });

  test("the preset grammar speaks it too", () => {
    // A preset, a pasted link and a saved style must never diverge.
    const line = presetsJs.split("\n").find((l) => l.includes("basins = p.match")) || "";
    expect(line).toContain("(?::([a-z]+))?");
    expect(line).toContain("(?::(\\d+))?");
    expect(presetsJs).toMatch(/state\.basinScheme = basins\[2\]/);
    expect(presetsJs).toMatch(/state\.basinWeight = bw/);
    // …and sanitizeState must KEEP them, or a saved state would carry
    // them to the gate and be silently stripped on the way through.
    expect(presetsJs).toMatch(/out\.basinScheme = state\.basinScheme/);
    expect(presetsJs).toMatch(/out\.basinWeight = state\.basinWeight/);
  });

  test("a saved style and the map state carry them", () => {
    expect(appJs).toMatch(/basinScheme: \(window\.BasinLayer/);
    expect(appJs).toMatch(/basinWeight: \(window\.BasinLayer/);
    expect(appJs).toMatch(/basinScheme: style\.basinScheme/);
    expect(appJs).toMatch(/basinWeight: style\.basinWeight/);
    expect(appJs).toMatch(/basinScheme: state\.basinScheme/);
    expect(appJs).toMatch(/basinWeight: state\.basinWeight/);
  });

  test("the globe reads them, honours them, and writes them back", () => {
    // A round trip through the globe must not drop them — otherwise
    // "share the exact map" stops being true the moment the 3D view
    // is opened on the way.
    expect(globeJs).toMatch(/linkBasinScheme = m\[2\]/);
    expect(globeJs).toMatch(/linkBasinWeight = w/);
    // The link's value WINS for the view but never touches storage.
    expect(globeJs).toMatch(/if \(linkBasinScheme && Object\.prototype\.hasOwnProperty/);
    expect(globeJs).toMatch(/if \(linkBasinWeight != null\) return linkBasinWeight/);
    // …and the reader's own click ends the override, or the chips in
    // the globe's legend would repaint and then read the sender's
    // colour straight back.
    expect(globeJs).toMatch(/linkBasinScheme = name/);
    expect(globeJs).toMatch(/linkBasinWeight = valid/);
    // The writer emits all three.
    expect(globeJs).toMatch(/seg \+= `:\$\{encodeURIComponent\(sch\)\}:\$\{wt\}`/);
  });
});
describe("a level that this build does not publish is refused", () => {
  test("the id is validated against meta.json's own list", () => {
    // A hand-edited link must not be able to ask for a level that does
    // not exist, and a bogus id must never reach the reader's STORAGE.
    const applyLevel = basinJs.match(
      /function applyLevel\(persist\) \{[\s\S]*?\n  \}/);
    expect(applyLevel, "applyLevel() not found").toBeTruthy();
    expect(applyLevel[0]).toMatch(/levels\.find\(\(l\) => l\.id === state\.requestedLevel\)/);
    // The storage write happens AFTER the validation, never before.
    const validate = applyLevel[0].indexOf("levels.find");
    const store = applyLevel[0].indexOf("storageSet(LEVEL_STORE_KEY");
    expect(validate).toBeGreaterThan(-1);
    expect(store).toBeGreaterThan(-1);
    expect(validate).toBeLessThan(store);
  });

  test("setLevel itself never writes to storage", () => {
    // THE RAW, UNVALIDATED ID MUST NOT REACH THE READER'S PREFERENCE.
    //
    // setLevel() is handed the id straight from the URL, and the meta
    // that says which levels exist may not have arrived yet — so the id
    // cannot be validated there. If setLevel wrote it to storage, a
    // hand-edited link saying `/basins=not-a-level` would leave the
    // reader's own stored preference pointing at a level that does not
    // exist, and every later visit would open on it.
    //
    // Only applyLevel() stores, and it stores the id it has just
    // VALIDATED against meta.json's published list.
    const start = basinJs.indexOf("function setLevel(id, opts) {");
    expect(start).toBeGreaterThan(-1);
    const end = basinJs.indexOf("function applyLevel(persist)", start);
    expect(end).toBeGreaterThan(start);
    const setLevel = basinJs.slice(start, end);
    expect(setLevel).not.toMatch(/storageSet\(/);
  });

  test("a level named before meta.json has arrived is remembered", () => {
    // A shared link is applied at BOOT, and the meta fetch has not
    // resolved by then — so the REQUEST is recorded and honoured when
    // the published list arrives. Without this the link's level was
    // silently DROPPED and the reader got their own stored level.
    expect(basinJs).toMatch(/state\.requestedLevel = want/);
    expect(basinJs).toMatch(/currentLevel\(meta\)[\s\S]{0,200}?state\.requestedLevel/);
  });

  test("a level switch cannot be overwritten by a fetch already in flight", () => {
    // The reader switches level while the old file is still arriving.
    // The stale answer must not land on the map over the new level.
    expect(basinJs).toMatch(/const gen = \+\+_loadGen/);
    expect(basinJs).toMatch(/res\.gen !== _loadGen/);
  });

  test("a level switch does not start a second download of the same file", () => {
    // The level is applied BEFORE the overlay is enabled, so the fetch
    // that follows is already for the right level. A second download
    // here would cost the reader 6 MB for a picture they already have.
    expect(basinJs).toMatch(/state\.loadPromise && state\.loadRequested === lv\.id/);
  });
});
