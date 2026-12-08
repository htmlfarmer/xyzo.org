// layers-panel-sections.bun.test.js — the layers panel is a fixed 300px
// column filed into five collapsible <details>, and the search pill is
// anchored to the far LEFT of the viewport.
//
// Owner report (2026-12-07): "when the screen shrinks it hides the
// leaflet-right under the search bar we cant have that... lets make the
// leaflet width smaller and also move the search to the far left side...
// and also organize it better with drop downs and more compact".
//
// Three pieces, one per clause:
//   1. #top-bar moved from left:50% to left:60px (8px below 900px, where
//      the zoom bar drops under the top band),
//   2. .leaflet-control-layers-expanded got width: 300px,
//   3. app.js's mountPanelSections() files the flat scroll into
//      Base map / Cool maps / Overlays / Pressure settings / Keys &
//      legends.
//
// The classifier is EXECUTED here, not just grepped: a source-shape
// assertion passes against a classifier that routes everything to the
// wrong section (the "a gate that passes against broken code" rule).

import { describe, test, expect } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";

const ROOT = join(import.meta.dir, "..");
const appJs = readFileSync(join(ROOT, "app.js"), "utf8");
const stylesCss = readFileSync(join(ROOT, "styles.css"), "utf8");
const hwsdJs = readFileSync(join(ROOT, "hwsd-layer.js"), "utf8");

function sliceFrom(src, startMarker, endMarker) {
  const i = src.indexOf(startMarker);
  if (i < 0) return "";
  const j = src.indexOf(endMarker, i + startMarker.length);
  return j < 0 ? src.slice(i) : src.slice(i, j);
}

// A stand-in element: the classifier only reads nodeType, dataset,
// classList.contains and id.
function el({ cls = "", id = "", dataset = {} } = {}) {
  const set = new Set(cls.split(" ").filter(Boolean));
  return { nodeType: 1, id, dataset, classList: { contains: (c) => set.has(c) } };
}

// The end marker starts AFTER the function's closing brace — a marker
// that swallows the "}" extracts an unbalanced body, and new Function()
// reports it as "Unexpected end of script".
const classifierSrc = sliceFrom(appJs, "function panelSectionFor", "\n\n// Open one section");
const sectionsSrc = sliceFrom(appJs, "const PANEL_SECTIONS", "];");

describe("the search pill is anchored to the far left", () => {
  test("the centred anchor is gone", () => {
    const rule = sliceFrom(stylesCss, "#top-bar {", "}");
    expect(rule).toMatch(/left:\s*60px/);
    expect(rule).not.toMatch(/left:\s*50%/);
    expect(rule).not.toMatch(/transform:\s*translateX/);
    // It must clear the zoom/globe bar (26-30px buttons + 10px margin).
    expect(rule).toMatch(/left:\s*60px/);
  });

  test("below 900px it sits flush left, under the dropped zoom bar", () => {
    expect(stylesCss).toMatch(/#top-bar\s*\{[^}]*left:\s*8px/);
  });

  test("the wiki results follow the pill instead of the screen centre", () => {
    const rule = sliceFrom(stylesCss, ".wiki-search-results {", "}");
    expect(rule).toMatch(/left:\s*60px/);
    expect(rule).not.toMatch(/translateX\(-50%\)/);
  });
});

describe("the panel is a fixed compact column", () => {
  test("width: 300px, and the viewport cap the tap test pins stays", () => {
    const rule = sliceFrom(stylesCss, ".leaflet-control-layers-expanded {", "}");
    expect(rule).toMatch(/width:\s*300px/);
    expect(rule).toMatch(/max-width:\s*calc\(100vw - 20px\)/);
  });

  test("a row wraps instead of crushing its label through the slider", () => {
    // At the old shrink-to-fit width every row fit on one line; in a
    // 300px column a row whose label + slider + palette select exceed
    // the column shrinks the label BELOW min-width and the text
    // overflows into the slider (measured: "density" printed under the
    // slider knob on the Population density row).
    const rule = sliceFrom(stylesCss, ".leaflet-overlay-row {", "}");
    expect(rule).toMatch(/flex-wrap:\s*wrap/);
  });

  test("the section headers are styled for the white panel", () => {
    expect(stylesCss).toMatch(/\.leaflet-control-layers-group > summary\s*\{/);
    // Leaflet's own hairline is redundant between grouped sections and
    // Leaflet rewrites its inline display on every layer change.
    expect(stylesCss).toMatch(
      /\.leaflet-control-layers-group \.leaflet-control-layers-separator\s*\{[^}]*display:\s*none\s*!important/);
  });
});

describe("the five sections", () => {
  test("declared, in order, with the two open ones open", () => {
    const ids = [...sectionsSrc.matchAll(/id:\s*"([a-z]+)"/g)].map((m) => m[1]);
    expect(ids).toEqual(["base", "presets", "overlays", "pressure", "keys"]);
    const opens = [...sectionsSrc.matchAll(/open:\s*(true|false)/g)].map((m) => m[1]);
    // Base map and Overlays start open; the other three are where the
    // compactness comes from.
    expect(opens).toEqual(["true", "false", "true", "false", "false"]);
  });

  test("mountPanelSections runs after the synchronous mounts", () => {
    expect(appJs).toMatch(/function mountPanelSections\(\)/);
    expect(appJs).toMatch(/mountPanelSections\(\);\n\n\/\/ ASK WHAT READERS DO/);
  });

  test("later mounts are filed by a subtree observer", () => {
    // Every legend module does section.appendChild(host) on a 250ms
    // retry loop, and several insert relative to an ALREADY-MOVED node
    // (overlays.insertAdjacentElement("afterend", host)) — subtree: true
    // is what catches a row that lands inside the wrong section.
    const fn = sliceFrom(appJs, "function mountPanelSections", "\nmountPanelSections();");
    expect(fn).toMatch(/obs\.observe\(list,\s*\{\s*childList:\s*true,\s*subtree:\s*true\s*\}\)/);
    expect(fn).toMatch(/p === list \|\| p\.classList\.contains\("leaflet-control-layers-group"\)/);
    // The height cap is re-run when a section opens or closes — closing
    // "Keys & legends" would otherwise leave the panel taller than its
    // content (the clear lives here, not in capLayersListHeight, whose
    // own test forbids a clear on the expanded path).
    expect(fn).toMatch(/addEventListener\("toggle"/);
    expect(fn).toMatch(/capLayersListHeight\(\)/);
  });

  test("the classifier EXECUTES and routes each kind of child", () => {
    expect(classifierSrc).toContain("function panelSectionFor");
    const fn = new Function(classifierSrc + "; return panelSectionFor;")();
    expect(fn(el({ cls: "leaflet-control-layers-base" }))).toBe("base");
    expect(fn(el({ cls: "leaflet-control-layers-overlays" }))).toBe("overlays");
    expect(fn(el({ cls: "leaflet-overlay-row xyzo-isobar-row" }))).toBe("overlays");
    expect(fn(el({ cls: "leaflet-overlay-row leaflet-links-row" }))).toBe("overlays");
    expect(fn(el({ cls: "leaflet-control-layers-separator" }))).toBe("overlays");
    expect(fn(el({ cls: "leaflet-presets-row" }))).toBe("presets");
    expect(fn(el({ cls: "soil-prop-switch", id: "anything" }))).toBe("pressure");
    // Unrecognised (every legend, and anything a future layer mounts)
    // goes to Keys rather than falling out of the panel.
    expect(fn(el({ cls: "climate-legend", id: "climate-legend" }))).toBe("keys");
    expect(fn(el({ cls: "" }))).toBe("keys");
    // Our own <details> wrappers are never filed into each other.
    expect(fn(el({ cls: "leaflet-control-layers-group", dataset: { xyzoSection: "keys" } }))).toBe(null);
    // null for anything that is not an element at all.
    expect(fn({ nodeType: 3 })).toBe(null);
  });

  test("the classifier never names the isobar layer's chip ids", () => {
    // app.js must not re-implement the chips (isobar-step.bun.test.js
    // pins the same rule); the section is recognised by the container
    // CLASS the isobar layer itself chooses.
    expect(appJs).not.toMatch(/isobar-step-switch/);
    expect(classifierSrc).toMatch(/soil-prop-switch/);
  });

  test("ticking an overlay opens the Keys section", () => {
    expect(appJs).toMatch(/map\.on\("overlayadd",\s*\(\) => openPanelSection\("keys"\)\)/);
  });

  test("the isobar toggle and its restore path open Pressure settings", () => {
    // The isobar row is OUR row (it calls IsobarLayer.setEnabled), so
    // no overlayadd ever names it — both the click and the shared-link
    // restore open the section instead.
    expect(appJs).toMatch(/if \(on\) openPanelSection\("pressure"\)/);
    const sync = sliceFrom(appJs, "window.__syncIsobarToggle = () =>", "};");
    expect(sync).toMatch(/openPanelSection\("pressure"\)/);
  });
});

describe("the keys section is reachable", () => {
  test("the HWSD reveal opens the section before it scrolls", () => {
    // scrollIntoView on a key inside a CLOSED <details> does nothing —
    // the box has no rect — so the reveal would silently stop working.
    expect(hwsdJs).toMatch(/box\.closest\(&& box\.closest\("details"\)|box\.closest\("details"\)/);
    expect(hwsdJs).toMatch(/grp\.open = true/);
  });
});
