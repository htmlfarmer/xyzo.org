/**
 * The 2D <-> 3D round trip must carry the view.
 *
 * Two owner reports, one cause:
 *
 *   1. "when we click 'back to the map' (meaning 2d view) it should keep
 *      the same settings as the 3d or if we click 2d to 3d it should keep
 *      the same settings"
 *   2. The magnetic chart's zero line must be bright neon green in BOTH
 *      views, like NOAA's historical-declination chart.
 *
 * The settings that were lost, and what each one now rides on:
 *
 *   . markers on/off       /markers=on|off   (the globe already wrote
 *                          it; the flat map did not know the segment)
 *   . magnetic field       /magfield=<c>:<m> (D/F/H/I x main/sv)
 *   . magnetic line ink    ramp-styles.js    (ONE hex, both views)
 *
 * The grammar rules these follow are the ones the isobar step, the
 * basin level and the river width already follow:
 *
 *   . A SEGMENT IS WRITTEN ALWAYS, not only when it differs from the
 *     default -- omitting it hands the READER's stored choice to the
 *     sender's receiver.
 *   . A LINK IS A VIEW, NOT A SETTINGS CHANGE -- the reader's own stored
 *     preference survives opening somebody else's map.
 *   . THE SETTING IS APPLIED BEFORE THE LAYER IS ENABLED -- the field
 *     decides WHICH FILE is fetched, so it has to be in place first.
 */
import { describe, test, expect } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";

const ROOT = join(import.meta.dir, "..");
const appJs = readFileSync(join(ROOT, "app.js"), "utf8");
const globeJs = readFileSync(join(ROOT, "globe.js"), "utf8");
const magJs = readFileSync(join(ROOT, "mag-layer.js"), "utf8");
const rampJs = readFileSync(join(ROOT, "ramp-styles.js"), "utf8");
const indexHtml = readFileSync(join(ROOT, "index.html"), "utf8");
const globeHtml = readFileSync(join(ROOT, "globe.html"), "utf8");
const magGate = readFileSync(join(ROOT, "..", "worker", "tests", "test_magmap.py"), "utf8");

// A source-shape assertion that reports the MISSING SNIPPET, not the
// whole 700 KB file -- a failed assertion that dumps a megabyte is a
// failed assertion nobody can read.
function describeSrc(src) {
  if (src === appJs) return "app.js";
  if (src === globeJs) return "globe.js";
  if (src === magJs) return "mag-layer.js";
  if (src === rampJs) return "ramp-styles.js";
  return "the source";
}
function has(src, needle, what) {
  if (src.includes(needle)) return true;
  throw new Error(
    (what ? what + ": " : "") +
    "expected to find " + JSON.stringify(needle) + " in " + describeSrc(src)
  );
}
function hasNo(src, needle, what) {
  if (!src.includes(needle)) return true;
  throw new Error(
    (what ? what + ": " : "") +
    "did NOT expect " + JSON.stringify(needle) + " in " + describeSrc(src)
  );
}

// -- the neon-green agonic line -------------------------------------------

describe("the agonic line is neon green in BOTH views", () => {
  test("ONE ink, declared in the module both views load", () => {
    // Two hexes would be two answers to "what colour is the agonic
    // line?" -- and they would drift.
    has(rampJs, 'var MAG_AGONIC_INK = "#39ff14"', "the shared ink");
    has(rampJs, "MAG_AGONIC_INK: MAG_AGONIC_INK", "the export");
    // ramp-styles.js is loaded by BOTH pages -- that is what makes the
    // shared constant shared rather than merely copied.
    has(indexHtml, "ramp-styles.js", "the flat page loads it");
    has(globeHtml, "ramp-styles.js", "the globe page loads it");
  });

  test("the flat map paints the agonic line with that ink", () => {
    // ONLY the agonic line. The aclinic line (inclination zero) and
    // the no-change line (declination-rate zero) are landmarks of
    // DIFFERENT fields, and green on this chart means one thing.
    has(magJs, 'const ink = special === "agonic" ? agonicInk() : null;', "the agonic test");
    has(magJs, "color: ink || lineColorFor(", "the ink wins over the ramp");
    // And it reads the SHARED constant, never a local hex.
    has(magJs, "function agonicInk()", "the accessor");
    has(magJs, "R && R.MAG_AGONIC_INK", "the shared read");
    hasNo(magJs, "#39ff14", "no second copy of the hex");
  });

  test("the globe paints the agonic line with that ink", () => {
    // The globe keys on the GeoJSON's OWN special property, not on
    // level === 0 -- the two are not the same thing (the no-change line
    // is a zero too).
    has(globeJs, '["==", ["get", "special"], "agonic"]', "the agonic test");
    has(globeJs, "MAG_AGONIC_INK", "the shared read");
    // And it falls back to the old expression when the shared module is
    // absent -- never a crash, never a second copy of the hex.
    hasNo(globeJs, "#39ff14", "no second copy of the hex");
  });

  test("the agonic line carries NO LABEL", () => {
    // Owner, 2026-12-07: *"please dont lable anything 'agonic' it just
    // makes the map worse"*. The word was printed on the map as a
    // permanent tooltip; the neon-green stroke already says what the
    // reader is looking for. The LINE stays, the WORD goes.
    //
    // Checked in the CLIENT (before the published p.label, which still
    // carries the word until the data is rebuilt) AND in the worker
    // (so a rebuild does not reintroduce it).
    has(magJs, 'if (p.special === "agonic") return null;', "the client guard");
    hasNo(magJs, 'return "Agonic"', "no fallback label");
    const worker = readFileSync(join(ROOT, "..", "worker", "magmap.py"), "utf8");
    has(worker, 'return ""', "the worker publishes no label");
    hasNo(worker, 'return "Agonic"', "the worker publishes no word");
  });

  test("the WASH ramp stays green-free", () => {
    // The neon green is a LINE INK, not a ramp stop. A green plateau
    // in the diverging wash reads as "green on both sides of zero", and
    // the dD plateau covers 52 % of the globe -- the whole map looked
    // like a green ball. The worker's gate owns that rule.
    has(magGate, "def test_no_stop_on_the_ramp_is_green", "the worker gate");
    has(magGate, "assert not (g > r and g > b)", "the green check");
  });
});

// -- markers=on|off --------------------------------------------------------

describe("markers= is a segment BOTH views speak", () => {
  test("the flat map PARSES it, strictly", () => {
    has(appJs, "const markersMatch = p.match(/^markers=(on|off)$/);", "the strict pattern");
    has(appJs, 'res.markers = markersMatch[1] === "on";', "the parse");
  });

  test("the flat map WRITES it, always", () => {
    // Omitting it hands the READER's stored choice to the sender's
    // receiver -- the same reason the isobar step is written always.
    has(appJs, 'const markers = `/markers=${markersVisible ? "on" : "off"}`;', "the write");
  });

  test("the flat map applies it BEFORE the first pin fetch", () => {
    // fetchPinsForViewport() no-ops when every marker-ish mode is off,
    // so a markers=off link must be honoured before the fetch or it
    // pays for 2,000 pins it will throw away.
    has(appJs, "const _markersOn = (_linkMarkers !== null) ? _linkMarkers", "the decision");
    has(appJs, 'activeModes.delete("markers");', "the mode clear");
  });

  test("the globe already wrote it, and still does", () => {
    has(globeJs, 'h += `/markers=${markersOn() ? "on" : "off"}`;', "the write");
  });

  test("the reader's own choice survives opening a link", () => {
    // A LINK IS A VIEW, NOT A SETTINGS CHANGE.
    has(appJs, "setMarkersVisible(hashView.markers, { persist: false })", "the pasted-link apply");
    // The flat map's own toggle is persisted under its own key, so a
    // BARE revisit restores it.
    has(appJs, 'const MARKERS_STORE_KEY = "xyzo.markers";', "the store key");
    has(appJs, 'localStorage.setItem(MARKERS_STORE_KEY, want ? "1" : "0");', "the store write");
  });
});

// -- magfield=<component>:<mode> ------------------------------------------

describe("the magnetic chart's field travels in the link", () => {
  test("the flat map PARSES and WRITES it", () => {
    has(appJs, "const magFieldMatch = p.match(/^magfield=([a-z]+):([a-z]+)$/);", "the pattern");
    has(appJs, "res.magComponent = magFieldMatch[1];", "the component");
    has(appJs, "res.magMode = magFieldMatch[2];", "the mode");
    has(appJs, "magField = `/magfield=", "the write");
  });

  test("it is written only when the magnetic overlay is ON", () => {
    // A setting that describes something not on screen says nothing.
    has(appJs, "window.MagLayer.isEnabled()", "the enabled test");
  });

  test("the flat map applies it BEFORE the overlay is enabled", () => {
    // The field decides WHICH FILE is fetched -- the same ordering the
    // basin level and the isobar step follow.
    const setViewAt = appJs.indexOf("window.MagLayer.setView(hashView.magComponent");
    const applyAt = appJs.indexOf("applyLayersFromParsedHash(hashView);", setViewAt);
    expect(setViewAt).toBeGreaterThan(-1);
    expect(applyAt).toBeGreaterThan(setViewAt);
  });

  test("setView can apply a link WITHOUT changing the stored choice", () => {
    has(magJs, "function setView(component, mode, opts)", "the setter");
    has(magJs, "const persist = !(opts && opts.persist === false);", "the persist flag");
    has(magJs, "if (persist) {", "the guarded write");
  });

  test("the globe READS it, at module scope", () => {
    // Module scope, not after the meta.json fetch: the hash writer
    // runs on the first moveend and must publish the field the globe is
    // DRAWING, not the default it started with.
    has(globeJs, "function magFieldFromHash(raw)", "the reader");
    has(globeJs, "const LINK_MAG_FIELD = magFieldFromHash(RAW_HASH);", "the module-scope read");
    has(globeJs, "view: LINK_MAG_FIELD", "the seeded view");
  });

  test("the globe WRITES it, and it is globe-owned", () => {
    has(globeJs, "h += `/magfield=${encodeURIComponent(magState.view.component)}:", "the write");
    has(globeJs, '"magfield="]', "the globe-owned list");
  });

  test("both views share ONE store for the choice", () => {
    // Two stores cannot see each other: a reader who set "Total force"
    // in 2D opened the globe on DECLINATION -- a different chart on the
    // same map. The soil property already follows this pattern.
    has(magJs, 'const COMP_STORE_KEY = "xyzo.magComponent";', "the flat map's key");
    has(magJs, 'const MODE_STORE_KEY = "xyzo.magMode";', "the flat map's key");
    has(globeJs, 'const MAG_COMP_STORE_KEY = "xyzo.magComponent";', "the globe's copy");
    has(globeJs, 'const MAG_MODE_STORE_KEY = "xyzo.magMode";', "the globe's copy");
    // The globe WRITES them back, so a 3D choice becomes the 2D choice.
    has(globeJs, "localStorage.setItem(MAG_COMP_STORE_KEY, magState.view.component)", "the write-back");
    has(globeJs, "localStorage.setItem(MAG_MODE_STORE_KEY, magState.view.mode)", "the write-back");
  });

  test("the globe reads the shared store as its fallback", () => {
    has(globeJs, "function magSharedStore()", "the reader");
    has(globeJs, "const saved = LINK_MAG_FIELD || shared || settings.magView;", "the order");
  });
});

// -- the globe's pin popup links home with the VIEW ----------------------

describe("the globe's story popup links home with the view", () => {
  test("it goes through the SAME bridge as the back button", () => {
    // A hard-coded "https://xyzo.org/#lat,lng,8/pin=id" dropped every
    // overlay: a reader who set up a magnetic chart in 3D and clicked a
    // story arrived at a bare flat map.
    has(globeJs, "function flatPinHref(lng, lat, pinId)", "the builder");
    has(globeJs, "window.XYZO_HANDOFF.flatHref(location.hash, INCOMING_HASH)", "the bridge");
  });

  test("it puts the PIN's position and id on the link", () => {
    has(globeJs, 'kept.push("pin=" + encodeURIComponent(pinId));', "the pin segment");
    // Exactly one pin= segment survives.
    has(globeJs, 'x.indexOf("pin=") !== 0', "the dedupe");
  });

  test("it flushes the globe's hash first", () => {
    // writeGlobeHash() is debounced by 250 ms, so a reader who toggled
    // a layer and immediately clicked a story would be handed the
    // PREVIOUS view.
    const at = globeJs.indexOf("function flatPinHref(lng, lat, pinId)");
    const callAt = globeJs.indexOf("applyGlobeHash();", at);
    expect(at).toBeGreaterThan(-1);
    expect(callAt).toBeGreaterThan(at);
  });
});
