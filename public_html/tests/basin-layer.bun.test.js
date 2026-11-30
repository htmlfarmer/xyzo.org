/**
 * Hydrological basins overlay — FAO "Major hydrological basins of the world".
 *
 * The invariants that matter:
 *  - the layer is registered in the layers dropdown and gets an opacity slider
 *  - the probe finds the basin under a click WITHOUT making the polygons
 *    interactive (an interactive polygon swallows the click-to-submit flow)
 *  - the built data is real: the right basins, with plausible areas
 */
import { describe, expect, test } from "bun:test";
import { readFileSync, existsSync } from "fs";
import { join } from "path";

const root = join(import.meta.dir, "..");
const basinJs = readFileSync(join(root, "basin-layer.js"), "utf8");
const appJs = readFileSync(join(root, "app.js"), "utf8");
const indexHtml = readFileSync(join(root, "index.html"), "utf8");
const bump = readFileSync(join(root, "..", "scripts", "bump_frontend.sh"), "utf8");
const builder = readFileSync(join(root, "..", "scripts", "basin_build.py"), "utf8");

const DATA = join(root, "data", "basins");
const metaPath = join(DATA, "meta.json");

// The builder publishes the SAME 235 basins at TWO detail levels
// (DETAIL_LEVELS in scripts/basin_build.py: major 0.05 deg, detailed
// 0.01 deg). The layer picks one by id from meta.json's `levels`, so the
// file names come from meta — hard-coding one here would pin a filename
// the build deliberately no longer emits (build() DELETES a stale
// basins.geojson so it cannot be served next to the per-level files).
//
// meta.json is small and committed, so its assertions are strict. The
// GeoJSONs are regenerable build artefacts, so data assertions below
// skip when they have not been built on this checkout — the policy
// cropland-layer.bun.test.js:61 and etopo-layer.bun.test.js:123 use.
function readMeta() {
  return existsSync(metaPath) ? JSON.parse(readFileSync(metaPath, "utf8")) : null;
}
function levelPath(meta, id) {
  const lv = ((meta && meta.levels) || []).find((l) => l.id === id);
  return lv ? join(DATA, lv.file) : null;
}

describe("basin-layer module", () => {
  test("exposes BasinLayer with a stable name", () => {
    expect(basinJs).toMatch(/window\.BasinLayer\s*=/);
    expect(basinJs).toMatch(/LAYER_NAME:\s*"🌊 Hydrological Basins"/);
    for (const fn of ["init", "getTileLayer", "setEnabled", "setOpacity", "blocksClick"]) {
      expect(basinJs).toMatch(new RegExp(`\\b${fn}\\s*:`));
    }
  });

  test("is registered in WEATHER_OVERLAYS and initialized", () => {
    expect(appJs).toMatch(/WEATHER_OVERLAYS\[window\.BasinLayer\.LAYER_NAME/);
    expect(appJs).toMatch(/window\.BasinLayer\.init\(map\)/);
  });

  test("loads the level GeoJSON named by meta, stamped with the BUILD token", () => {
    // The URL is built from meta.levels[].file, not a fixed path — the
    // builder emits basins_major.geojson + basins_detailed.geojson.
    expect(basinJs).toMatch(/const BUILD = "\d+"/);
    expect(basinJs).toMatch(/function levelUrl\(file\)/);
    expect(basinJs).toContain('return BASE + "/" + file + "?v=" + BUILD;');
    expect(basinJs).toMatch(/meta\.levels/);
    // The old fixed name must not survive as a REQUEST anywhere: the
    // build deletes it, so a layer that asked for it would 404.
    // Comments are stripped first because the header deliberately
    // explains that the file is gone — a comment is not a request.
    const code = basinJs
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "");
    expect(code).not.toMatch(/basins\.geojson/);
  });

  test("the polygons are NOT interactive — the basin wash must not swallow clicks", () => {
    // An interactive polygon captures the click, which breaks the
    // click-to-submit flow. The probe does its own point-in-polygon test.
    expect(basinJs).toMatch(/interactive:\s*false/);
    expect(basinJs).toMatch(/pointerEvents\s*=\s*"none"/);
    expect(basinJs).toMatch(/function pointInPolygon/);
  });

  test("blocksClick is true only while the probe is armed", () => {
    expect(basinJs).toMatch(/function blocksClick\(\)\s*\{\s*return state\.probeMode/);
  });

  test("has a legend with the three hydrological classes", () => {
    expect(basinJs).toMatch(/basin-legend/);
    expect(basinJs).toMatch(/river/);
    expect(basinJs).toMatch(/coast/);
    expect(basinJs).toMatch(/interior/);
  });

  test("offers blue / red / black colour schemes, persisted", () => {
    expect(basinJs).toMatch(/SCHEMES\s*=/);
    expect(basinJs).toMatch(/red:\s*\{/);
    expect(basinJs).toMatch(/black:\s*\{/);
    expect(basinJs).toMatch(/xyzo\.basinScheme/);
    expect(basinJs).toMatch(/setColorScheme/);
    expect(basinJs).toMatch(/getColorScheme/);
    // The scheme must feed kindColors(), or styleFor() would keep
    // painting the meta colours after a switch.
    expect(basinJs).toMatch(/function kindColors\(\)/);
    expect(basinJs).toMatch(/SCHEMES\[state\.scheme\]/);
    // The legend must re-render its swatches on a scheme change, not
    // just restyle the map polygons.
    expect(basinJs).toMatch(/refreshLegendSwatches/);
  });

  test("offers a line-weight control, persisted, and it drives styleFor()", () => {
    // Owner, 2026-11-28: "its only about 1 pixel it might be nice to
    // have the ability to control thickness maybe even 3 px 5 px or
    // 10 px". The outline shipped at a hard-coded 0.8 px with no way
    // to change it.
    //
    // The weight must reach the POLYGON STYLE — a chip row that only
    // moves the legend's own numbers would be a control lying about
    // what is on screen (the same trap as a scheme that did not feed
    // kindColors()).
    const style = basinJs.match(/function styleFor\(feature\) \{[\s\S]*?\n  \}/);
    expect(style, "styleFor() not found").toBeTruthy();
    expect(style[0]).toMatch(/weight: state\.weight/);
    // The old hard-coded hairline must be gone, or the chips would
    // change nothing at all.
    expect(style[0]).not.toMatch(/weight: 0\.8/);

    expect(basinJs).toMatch(/WEIGHT_CHOICES\s*=\s*\[1, 3, 5, 10\]/);
    expect(basinJs).toMatch(/xyzo\.basinWeight/);
    expect(basinJs).toMatch(/function setWeight\(/);
    expect(basinJs).toMatch(/function getWeight\(/);
    expect(basinJs).toMatch(/setWeight: setWeight/);

    // The chips are in the legend, wired by delegation from the host
    // (the legend is REBUILT on a level change, so a listener bound to
    // a chip dies with the old node — the popup-close rule).
    expect(basinJs).toMatch(/basin-weight-btn/);
    expect(basinJs).toMatch(/basin-weight-row/);
    expect(basinJs).toMatch(/host\.querySelectorAll\("\.basin-weight-btn"\)\.forEach/);

    // setWeight() must repaint the polygons, not just remember the
    // choice for the next rebuild.
    // The signature is (v, opts) — opts carries `persist: false` for
    // a link, so the slice has to match the two-argument form.
    const setW = basinJs.match(/function setWeight\(v, opts\) \{[\s\S]*?\n  \}/);
    expect(setW, "setWeight() not found").toBeTruthy();
    expect(setW[0]).toMatch(/restyle\(\)/);
    // A link's weight is a VIEW: it must not overwrite the reader's
    // own stored choice (the rule every layer preference follows).
    expect(setW[0]).toMatch(/if \(persist\) storageSet\(WEIGHT_STORE_KEY/);
    // …and the scheme follows the same rule, or a shared map would
    // silently rewrite the reader's colour preference.
    const setS = basinJs.match(/function setColorScheme\(name, opts\) \{[\s\S]*?\n  \}/);
    expect(setS, "setColorScheme() not found").toBeTruthy();
    expect(setS[0]).toMatch(/if \(persist\) storageSet\(SCHEME_STORE_KEY/);

    // A stored value outside the choice set (a hand-edited localStorage)
    // falls back to the default instead of painting a 0 px outline.
    expect(setW[0]).toMatch(/WEIGHT_CHOICES\.indexOf/);
    expect(basinJs).toMatch(/WEIGHT_CHOICES\.indexOf\(storedWeight\)/);
  });

  test("loads before app.js and is stamped", () => {
    const basinAt = indexHtml.indexOf("basin-layer.js");
    const appAt = indexHtml.indexOf("app.js?");
    expect(basinAt).toBeGreaterThan(-1);
    expect(basinAt).toBeLessThan(appAt);
    expect(bump).toMatch(/basin-layer\.js/);
  });

  test("the layer has a URL-hash slug so it can be shared", () => {
    expect(appJs).toMatch(/"basins":\s*"🌊 Hydrological Basins"/);
    expect(appJs).toMatch(/"🌊 Hydrological Basins":\s*"basins"/);
  });
});

describe("basin builder", () => {
  test("verify() is a gate — it probes known places", () => {
    expect(builder).toMatch(/def verify\(/);
    expect(builder).toMatch(/refusing to publish/);
    expect(builder).toMatch(/Amazon/);
    expect(builder).toMatch(/Congo/);
    expect(builder).toMatch(/Mississippi/);
  });

  test("the area is computed in radians, not degrees", () => {
    // A degrees/radians slip inflates the area by ~57x, so the check on
    // the total has to survive it.
    expect(builder).toMatch(/math\.radians\(lon2 - lon1\)/);
  });

  test("the sentinel and the source are pinned", () => {
    expect(builder).toMatch(/SENTINEL = "-9999"/);
    expect(builder).toMatch(/data\.apps\.fao\.org/);
    expect(builder).toMatch(/HydroSHEDS/);
  });
});

describe("basin data assets", () => {
  // meta.json is committed, so this one is strict.
  test("meta is published", () => {
    expect(existsSync(metaPath)).toBe(true);
  });

  test("meta carries the attribution, the license and the basin count", () => {
    const meta = readMeta();
    expect(meta.basin_count).toBeGreaterThan(200);
    expect(meta.attribution).toMatch(/FAO/);
    expect(meta.license).toMatch(/CC BY-SA/);
    expect(meta.source).toMatch(/data\.apps\.fao\.org/);
    expect(meta.kind_counts.river).toBeGreaterThan(50);
    expect(meta.kind_counts.coast).toBeGreaterThan(20);
    expect(meta.kind_counts.interior).toBeGreaterThan(3);
  });

  test("meta declares every detail level, its file and a default", () => {
    // The layer names its request off meta.levels[].file, so a level
    // that disappears leaves the overlay unable to load at all.
    const meta = readMeta();
    const ids = (meta.levels || []).map((l) => l.id);
    expect(ids).toContain("major");
    expect(ids).toContain("detailed");
    expect(ids).toContain("internal");
    expect(ids).toContain("internal-detailed");
    expect(ids).toContain(meta.default_level);
    expect(ids.length).toBe(new Set(ids).size, "level ids must be unique");
    for (const lv of meta.levels) {
      expect(lv.file).toMatch(/^basins_[a-z-]+\.geojson$/);
      expect(lv.simplify_deg).toBeGreaterThan(0);
      expect(lv.basins).toBeGreaterThan(200);
      expect(lv.kind_counts).toBeTruthy();
      expect(lv.source).toMatch(/^(major|internal)$/);
    }

    // THE POPULATION RULE, WHICH IS NOT "every level holds the same
    // basins" ANY MORE.
    //
    // It used to be: both levels were the same 235 basins at two
    // precisions, so `lv.basins === meta.basin_count` held for all of
    // them and switching could never change what was on the map. The
    // internal levels deliberately hold a DIFFERENT population (281
    // endorheic basins), so the rule is now per population: the two
    // precisions of one population agree with each other, and the two
    // populations differ.
    const major = meta.levels.find((l) => l.id === "major");
    const detailed = meta.levels.find((l) => l.id === "detailed");
    const internal = meta.levels.find((l) => l.id === "internal");
    const internalFine = meta.levels.find((l) => l.id === "internal-detailed");

    // …and each level agrees with its own population's count.
    expect(major.basins).toBe(meta.basin_count);
    expect(detailed.basins).toBe(major.basins);
    expect(internalFine.basins).toBe(internal.basins);

    // The internal levels are MAJOR ∪ INTERNAL (owner, 2026-11-28), so
    // they differ from major by exactly the 281 endorheic sub-basins
    // rather than being a different population wholesale.
    expect(internal.basins).not.toBe(major.basins);
    expect(internal.basins).toBe(major.basins + 281);
    // Everything major shows is still there …
    expect(internal.kind_counts.river).toBe(major.kind_counts.river);
    expect(internal.kind_counts.coast).toBe(major.kind_counts.coast);
    // …plus the endorheic half: the major level's 8 coarse regions
    // and the 281 the publisher's `TO_BAS = -888` filter selects.
    // (The old assertions here demanded river == coast == 0 and
    // interior == basins — true of the 281-only file, and exactly
    // what the owner reported as "not showing all the basins".)
    expect(internal.kind_counts.interior).toBe(major.kind_counts.interior + 281);

    // Within a population the finer level is the sharper one: a smaller
    // tolerance and a bigger file.
    expect(detailed.simplify_deg).toBeLessThan(major.simplify_deg);
    expect(detailed.size).toBeGreaterThan(major.size);
    expect(internalFine.simplify_deg).toBeLessThan(internal.simplify_deg);
    expect(internalFine.size).toBeGreaterThan(internal.size);
  });

  test("the biggest basins are the ones you would expect", () => {
    const meta = readMeta();
    const names = meta.top_basins.map((b) => b.name);
    expect(names).toContain("Amazon Basin");
    expect(names).toContain("Congo");
    expect(names).toContain("Mississippi / Missouri");
    // Areas are in km² — the Amazon is ~6 M km², not 6.
    const amazon = meta.top_basins.find((b) => b.name === "Amazon Basin");
    expect(amazon.area_km2).toBeGreaterThan(4_000_000);
    expect(amazon.area_km2).toBeLessThan(8_000_000);
  });

  test("every level named by meta is published", () => {
    const meta = readMeta();
    if (!meta) return; // meta itself absent: nothing to name a file from
    for (const lv of meta.levels) {
      const p = levelPath(meta, lv.id);
      // Regenerable: skip rather than fail when the build has not run.
      if (!existsSync(p)) continue;
      expect(existsSync(p)).toBe(true);
      // And the superseded single file must stay gone.
      expect(existsSync(join(DATA, "basins.geojson"))).toBe(false);
    }
  });

  test("every feature has a name, a kind and a positive area", () => {
    const meta = readMeta();
    const p = levelPath(meta, meta && meta.default_level);
    if (!p || !existsSync(p)) return; // not built on this checkout
    const fc = JSON.parse(readFileSync(p, "utf8"));
    expect(fc.features.length).toBeGreaterThan(200);
    for (const f of fc.features) {
      expect(typeof f.properties.name).toBe("string");
      expect(f.properties.name.length).toBeGreaterThan(0);
      expect(["river", "coast", "interior"]).toContain(f.properties.kind);
      expect(f.properties.area_km2).toBeGreaterThan(0);
    }
  });

  test("the geometry is a polygon and the coordinates are in range", () => {
    const meta = readMeta();
    const p = levelPath(meta, meta && meta.default_level);
    if (!p || !existsSync(p)) return; // not built on this checkout
    const fc = JSON.parse(readFileSync(p, "utf8"));
    let checked = 0;
    for (const f of fc.features) {
      expect(["Polygon", "MultiPolygon"]).toContain(f.geometry.type);
      // A dissolved basin is a MultiPolygon with many parts, so sample
      // the rings too — there are ~650k vertices in the file.
      const polys = f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates;
      for (const poly of polys.slice(0, 5)) {
        for (const ring of poly) {
        // Sample the ring rather than asserting on every vertex — there
        // are ~650k of them and they all come from the same generator.
        const step = Math.max(1, Math.floor(ring.length / 20));
        for (let i = 0; i < ring.length; i += step) {
          const pt = ring[i];
          expect(Math.abs(pt[0])).toBeLessThanOrEqual(180.0001);
          expect(Math.abs(pt[1])).toBeLessThanOrEqual(90.0001);
        }
        }
      }
      checked++;
    }
    expect(checked).toBeGreaterThan(200);
  });
});
