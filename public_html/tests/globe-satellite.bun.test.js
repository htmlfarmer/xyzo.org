/**
 * The 3D globe's satellite view (2026-11-29) — the flat map's satellite
 * popup and lone-click offer, ported to MapLibre.
 *
 * globe.html loads NEITHER app.js NOR styles.css, so globe.js carries its
 * own copy of the two deep-link builders and globe.css its own copy of the
 * popup styles. The URL builders are pure functions of two numbers, so the
 * parity test EXECUTES both copies against the same inputs — the same
 * arrangement the fault/isobar wrapLine pair uses. Everything else is
 * source-shape: the contracts a rename or a deletion would break.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";

const root = join(import.meta.dir, "..");
const globeJs = readFileSync(join(root, "globe.js"), "utf8");
const globeCss = readFileSync(join(root, "globe.css"), "utf8");
const globeHtml = readFileSync(join(root, "globe.html"), "utf8");
const appJs = readFileSync(join(root, "app.js"), "utf8");
const stylesCss = readFileSync(join(root, "styles.css"), "utf8");

// Comments are stripped before the negative assertions — a fix NOTE
// quotes the broken call, exactly like the broken call it replaced.
const code = (s) => s
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/(^|[^:])\/\/.*$/gm, "$1");

// ── the URL builders: EXECUTED against both copies ─────────────────────
// Brace-counted, not line-matched: app.js's builders sit at column 0,
// globe.js's are indented inside its IIFE, and the bodies contain ${}
// inside template literals — counting braces handles all three.
function extractBuilder(src, name) {
  const start = src.indexOf(`function ${name}(latlng)`);
  expect(start, `${name} missing from source`).toBeGreaterThanOrEqual(0);
  let depth = 0;
  let i = src.indexOf("{", start + `function ${name}(latlng)`.length);
  expect(i, `${name} has no body`).toBeGreaterThan(start);
  for (; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") { depth--; if (depth === 0) break; }
  }
  expect(depth, `${name} braces unbalanced`).toBe(0);
  return src.slice(start, i + 1);
}

function loadBuilder(src, name) {
  const body = extractBuilder(src, name);
  return new Function(`${body}; return ${name};`)();
}

describe("globe satellite view — URL parity (executed, not grepped)", () => {
  test("both copies of googleSatelliteUrl produce the same URL", () => {
    const flat = loadBuilder(appJs, "googleSatelliteUrl");
    const globe = loadBuilder(globeJs, "googleSatelliteUrl");
    const cases = [
      { lat: 0, lng: 0 },
      { lat: -33.8688, lng: 151.2093 },
      { lat: 89.123456789, lng: -179.999999 },
      { lat: 10, lng: 190 },   // wraps to -170
      { lat: 10, lng: -190 },  // wraps to 170
    ];
    for (const c of cases) {
      expect(globe(c), `google parity at ${JSON.stringify(c)}`).toBe(flat(c));
    }
    // The shape itself, so a "valid but different" URL also fails:
    expect(globe({ lat: 1.5, lng: -190 })).toBe(
      "https://www.google.com/maps/@1.50000,170.00000,16z/data=!3m1!1e3");
  });

  test("both copies of bingAerialUrl produce the same URL", () => {
    const flat = loadBuilder(appJs, "bingAerialUrl");
    const globe = loadBuilder(globeJs, "bingAerialUrl");
    const cases = [
      { lat: 0, lng: 0 },
      { lat: -33.8688, lng: 151.2093 },
      { lat: 10, lng: 190 },
      { lat: 10, lng: -190 },
    ];
    for (const c of cases) {
      expect(globe(c), `bing parity at ${JSON.stringify(c)}`).toBe(flat(c));
    }
    expect(globe({ lat: 1.5, lng: -190 })).toBe(
      "https://www.bing.com/maps?cp=1.50000~170.00000&lvl=16&style=a");
  });
});

describe("globe satellite popup", () => {
  test("the popup exists, is single-instance, and clamps to the viewport", () => {
    expect(globeJs).toMatch(/function openSatellitePopup\(latlng\)/);
    // MapLibre's default maxWidth is 240px — too narrow for a mini map;
    // the flat map clamps to the viewport, so this copy does too.
    expect(globeJs).toMatch(/Math\.min\(420, Math\.max\(240, window\.innerWidth - 24\)\)/);
    // one at a time — a second popup would be a second WebGL context
    expect(globeJs).toMatch(/if \(_satPopup\) \{ try \{ _satPopup\.remove\(\);/);
    // every popup renders a close button (house rule)
    expect(globeJs).toMatch(/closeButton: true/);
  });

  test("the mini map's host is found THROUGH the popup, never by id", () => {
    const popAt = globeJs.indexOf("function openSatellitePopup");
    expect(popAt).toBeGreaterThan(-1);
    const body = globeJs.slice(popAt, globeJs.indexOf("\n  function ", popAt));
    expect(body).toMatch(/querySelector\("\.sat-popup-map"\)/);
    // NO document-wide id lookup anywhere in the satellite code.
    const sat = globeJs.slice(globeJs.indexOf("function buildSatMini") - 800,
                              globeJs.indexOf("function wireSatelliteOffer"));
    expect(code(sat)).not.toMatch(/getElementById\("sat-popup-map"\)/);
    // the build is cancelled if the popup closes first
    expect(body).toMatch(/if \(_satPopup !== popup\) return;/);
    // dropSatMini (called on close AND before a rebuild) clears the timer
    const dropAt = globeJs.indexOf("function dropSatMini");
    expect(dropAt).toBeGreaterThan(-1);
    expect(globeJs.slice(dropAt, dropAt + 300)).toMatch(/clearTimeout\(_satMiniTimer\)/);
    // and the mini map is destroyed WITH the popup — the leak rule.
    // The close handler itself must call dropSatMini: asserting only
    // that both strings exist somewhere would pass a mutation that
    // deleted the call from the handler (checked: it does fail now).
    const closeAt = body.indexOf('popup.on("close"');
    expect(closeAt, "no close handler").toBeGreaterThan(-1);
    const closeBody = body.slice(closeAt, body.indexOf("\n    });", closeAt));
    expect(closeBody).toMatch(/dropSatMini\(\)/);
    expect(globeJs).toMatch(/function dropSatMini\(\)/);
    expect(code(globeJs)).toMatch(/_satMiniMap\.remove\(\)/);
    // a failure is LOGGED, never thrown
    expect(code(globeJs)).toMatch(/XLog\.warn\("\[globe-satellite\] mini map failed:"/);
  });

  test("the mini map uses our own Esri proxy at z12 with attribution", () => {
    expect(globeJs).toMatch(/\/api\/tile\/mirror\/esri-imagery\/\{z\}\/\{x\}\/\{y\}/);
    // attribution travels with the tiles (licence rule)
    expect(globeJs).toMatch(/Source: Esri, Maxar, Earthstar Geographics/);
    expect(globeJs).toMatch(/zoom:\s*12/);
    expect(globeJs).toMatch(/maxzoom:\s*19/);
  });

  test("the popup offers Google + Bing satellite of the EXACT point", () => {
    expect(globeJs).toMatch(/google\.com\/maps\/@/);
    expect(globeJs).toMatch(/bing\.com\/maps\?cp=/);
    // coordinates are wrapped to [-180,180] before going in a URL
    expect(globeJs).toMatch(/latlng\.lng \+ 180\) % 360|lng \+ 180\) % 360/);
    expect(globeJs).toMatch(/target="_blank" rel="noopener noreferrer"/);
  });
});

describe("globe lone-click chip", () => {
  test("a click on empty ground offers the satellite view", () => {
    expect(globeJs).toMatch(/function showSatelliteChip/);
    expect(globeJs).toMatch(/View satellite of this spot/);
    expect(globeJs).toMatch(/function wireSatelliteOffer\(\)/);
    // registered from the load handler, beside the pins wiring
    expect(globeJs).toMatch(/wirePinPopup\(\);\s*\n\s*wireSatelliteOffer\(\);/);
    // the chip never lets its click reach the map (the flat map's rule)
    const chipAt = globeJs.indexOf("chip.addEventListener(\"click\"");
    expect(chipAt).toBeGreaterThan(-1);
    expect(globeJs.slice(chipAt, chipAt + 400)).toMatch(/stopPropagation/);
    // the 520 ms double-click-zoom gate, then 3200 ms of life — same
    // numbers as the flat map's morph and auto-hide
    expect(globeJs).toMatch(/\}, 520\);/);
    expect(globeJs).toMatch(/setTimeout\(hideSatelliteChip, 3200\)/);
    expect(globeJs).toMatch(/classList\.add\("is-satellite"\)/);
  });

  test("the chip dies on any camera move — its position is container pixels", () => {
    for (const ev of ["movestart", "zoomstart", "dblclick", "projectiontransition"]) {
      expect(globeJs, `missing hide on ${ev}`).toMatch(
        new RegExp(`map\\.on\\("${ev}", hideSatelliteChip\\)`));
    }
  });

  test("a pin click never spawns the chip — its popup carries the button", () => {
    // the suppression asks the SAME question the pins listener asks
    const wireAt = globeJs.indexOf("function wireSatelliteOffer");
    expect(wireAt).toBeGreaterThan(-1);
    const body = globeJs.slice(wireAt, wireAt + 1200);
    expect(body).toMatch(/queryRenderedFeatures\(e\.point, \{ layers \}\)/);
    expect(body).toMatch(/if \(hits && hits\.length\) return;/);
    // the pin popup has its own satellite button, delegated from the popup
    expect(globeJs).toMatch(/globe-sat-btn/);
    expect(globeJs).toMatch(/closest\("\.globe-sat-btn"\)/);
    expect(globeJs).toMatch(/popup\.remove\(\); \/\/ one popup at a time/);
  });

  test("right-click stays the browser's native menu (same rule as 2D)", () => {
    // The offer hangs off the lone click, so nothing may intercept the
    // context menu — Inspect / Save image must survive on the globe too.
    expect(code(globeJs)).not.toMatch(/addEventListener\(\s*["']contextmenu["']/);
    expect(code(globeJs)).not.toMatch(/["']contextmenu["'][\s\S]{0,160}preventDefault\(/);
  });
});

describe("globe satellite styles (globe.css — styles.css never loads here)", () => {
  test("globe.html does not load styles.css, so the rules must be here", () => {
    expect(globeHtml).not.toMatch(/styles\.css/);
    expect(globeCss).toMatch(/\.sat-popup-map\s*\{/);
    expect(globeCss).toMatch(/\.sat-popup-links\s*\{/);
    expect(globeCss).toMatch(/\.globe-sat-chip\s*\{/);
    expect(globeCss).toMatch(/\.globe-sat-btn\s*\{/);
    // the flat map's rules stayed put (they serve the flat map)
    expect(stylesCss).toMatch(/\.sat-popup-map\s*\{/);
  });

  test("the chip is pointer-events:none until the double-click window closes", () => {
    const chipAt = globeCss.indexOf(".globe-sat-chip {");
    expect(chipAt).toBeGreaterThan(-1);
    const chipBlock = globeCss.slice(chipAt, globeCss.indexOf("}", chipAt));
    expect(chipBlock).toMatch(/pointer-events:\s*none/);
    const gateAt = globeCss.indexOf(".globe-sat-chip.is-satellite {");
    expect(gateAt).toBeGreaterThan(-1);
    const gateBlock = globeCss.slice(gateAt, globeCss.indexOf("}", gateAt));
    expect(gateBlock).toMatch(/pointer-events:\s*auto/);
  });
});
