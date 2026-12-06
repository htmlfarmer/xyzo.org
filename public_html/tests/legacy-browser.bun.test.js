/**
 * The older-browser gate — the shape of it, in source.
 *
 * WHY THIS EXISTS. A reader on Chromium >=117 running macOS <=10.14
 * (an unofficial build — 116 was the last official Chrome for
 * 10.13/10.14) reported a CRASH: accepting the passive geolocation
 * prompt this page used to raise one second after load reaches
 * -[CLLocationManager requestWhenInUseAuthorization], an API macOS only
 * gained in 10.15. Separately, app.js is ES2020 (350 optional chains,
 * 128 nullish coalesces) — a browser that predates it cannot even
 * PARSE the map, and would have been handed a dead screen.
 *
 * The gate has three parts, each pinned here:
 *
 *   1. an ES5 probe in <head> that compiles one ES2020 expression and,
 *      on SyntaxError, sets window.__xyzoLegacy + the xyzo-legacy class;
 *   2. an INLINE stylesheet (styles.css is async — only an inline sheet
 *      dresses the first paint) that keeps #text-fallback visible, hides
 *      the map chrome, and shows #legacy-notice;
 *   3. the behavioural half: geolocation only from the button, the
 *      boot probe standing down in legacy mode, and the runtime-API
 *      guards for the cohort that PASSES the probe but still predates
 *      AbortSignal.timeout / randomUUID / createImageBitmap.
 *
 * WHAT THIS FILE CANNOT CHECK: that an actual ES2017 engine rejects
 * the probe's expression. That is scripts/legacy_browser_check.py's
 * job (a real browser, three runs); here we pin the SOURCE SHAPE.
 */
import { describe, test, expect } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";

const ROOT = join(import.meta.dir, "..");
const indexHtml = readFileSync(join(ROOT, "index.html"), "utf8");
const appJs = readFileSync(join(ROOT, "app.js"), "utf8");
const guardJs = readFileSync(join(ROOT, "console-guard.js"), "utf8");
const offlineJs = readFileSync(join(ROOT, "offline.js"), "utf8");
const analyticsJs = readFileSync(join(ROOT, "analytics.js"), "utf8");
const climateJs = readFileSync(join(ROOT, "climate-layer.js"), "utf8");
const perfReportJs = readFileSync(join(ROOT, "perf-report.js"), "utf8");
const stylesCss = readFileSync(join(ROOT, "styles.css"), "utf8");

const TICK = String.fromCharCode(96);   // a backtick, without writing one

// Strip // and /* */ comments and quoted strings, leaving code — so a
// token scan cannot be fooled by a comment that MENTIONS a modern
// operator or a string that contains one (the probe's payload is a
// string, deliberately). A template-literal backtick is a VIOLATION,
// not a string delimiter: this gate is ES5. Regex literals are consumed
// so their bodies cannot fake tokens; the prev-character heuristic
// decides slash-as-regex from slash-as-division.
function strip(src) {
  let out = "";
  let i = 0;
  let prev = "";
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const c2 = i + 1 < n ? src[i + 1] : "";
    if (c === "/" && c2 === "/") {
      while (i < n && src[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && c2 === "*") {
      i += 2;
      while (i < n && !(src[i] === "*" && src[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    if (c === '"' || c === "'") {
      const q = c;
      i++;
      while (i < n && src[i] !== q) {
        if (src[i] === "\\") i++;
        i++;
      }
      i++;
      out += " S";
      prev = "s";
      continue;
    }
    if (c === TICK) {
      out += c; // a template literal is an ES5 violation: keep it visible
      prev = c;
      i++;
      continue;
    }
    if (c === "/" && /[=(,;!&|?:{}[\n+\-*%~^<>]/.test(prev || "\n")) {
      i++;
      let inClass = false;
      while (i < n) {
        const d = src[i];
        if (d === "\\") { i += 2; continue; }
        if (d === "[") inClass = true;
        else if (d === "]") inClass = false;
        else if (d === "\n") break;
        else if (d === "/" && !inClass) break;
        i++;
      }
      i++;
      while (i < n && /[a-z]/.test(src[i])) i++;
      out += " R";
      prev = "r";
      continue;
    }
    out += c;
    if (!/\s/.test(c)) prev = c;
    i++;
  }
  return out;
}

const ES2015_PLUS = /\?\.|\?\?|=>|\bconst\b|\blet\b|\bclass\b|\.\.\./g;

function modernTokens(code) {
  const bad = code.match(ES2015_PLUS) || [];
  if (code.indexOf(TICK) !== -1) bad.push("template-literal-backtick");
  return bad;
}

// Every inline (no src) JavaScript block in index.html — ld+json is
// not executed as script and is skipped.
const inlineScripts = [...indexHtml.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)]
  .filter((m) => !/\ssrc=/.test(m[0]) && !/application\/ld\+json/.test(m[0]));

describe("the ES2020 probe in <head>", () => {
  test("it compiles exactly one modern expression and flags the document", () => {
    const head = indexHtml.slice(0, indexHtml.indexOf("</head>"));
    // The payload: optional chaining AND nullish coalescing in one
    // expression — either one missing from an engine fails it.
    expect(head).toMatch(/new Function\("return \(\{a:1\}\)\?\.a \?\? 0"\)/);
    expect(head).toMatch(/window\.__xyzoLegacy=1/);
    expect(head).toMatch(/\+"xyzo-legacy"/);
    // ONLY a SyntaxError counts: an EvalError means a CSP blocked the
    // Function constructor, which says nothing about the engine's age.
    expect(head).toMatch(/e instanceof SyntaxError\|\|e\.name==="SyntaxError"/);
  });

  test("it sits ahead of console-guard.js, before anything else can act", () => {
    // The class must exist before the hide-script (end of body) and
    // before any defer script runs.
    const probeAt = indexHtml.indexOf("new Function(");
    const hideAt = indexHtml.indexOf("if(!window.__xyzoLegacy");
    expect(probeAt).toBeGreaterThan(-1);
    expect(indexHtml.indexOf("console-guard.js")).toBeGreaterThan(probeAt);
    expect(hideAt).toBeGreaterThan(probeAt);
  });

  test("the probe script itself is ES5 — it must run on the engines it tests", () => {
    const probe = inlineScripts.find((m) => m[1].includes("new Function("));
    expect(probe, "the probe is missing from index.html").toBeTruthy();
    const bad = modernTokens(strip(probe[1]));
    expect(bad, "the probe carries modern tokens outside its string payload").toEqual([]);
  });
});

describe("the legacy stylesheet and notice", () => {
  const styleBlock = (indexHtml.match(/<style>[\s\S]*?xyzo-legacy[\s\S]*?<\/style>/) || [])[0] || "";

  test("the rules are INLINE in <head> — styles.css is async and cannot dress the first paint", () => {
    expect(styleBlock).not.toBe("");
    const head = indexHtml.slice(0, indexHtml.indexOf("</head>"));
    expect(head).toContain(styleBlock.slice(0, 60));
  });

  test("legacy hides every body child except main, and every main child except the text edition", () => {
    expect(styleBlock).toMatch(/html\.xyzo-legacy body > \*:not\(main\)\s*\{\s*display: none !important;/);
    expect(styleBlock).toMatch(/html\.xyzo-legacy main > \*:not\(#text-fallback\)\s*\{\s*display: none !important;/);
    expect(styleBlock).toMatch(/html\.xyzo-legacy #text-fallback\s*\{\s*display: block !important;/);
    // The offline banner is NOT exempted: its wording promises "the map
    // and the data already downloaded", and neither exists here.
    expect(styleBlock).not.toContain("xyzo-offline-banner");
    // Nothing outside the gate may style the notice into existence.
    expect(stylesCss).not.toContain("#legacy-notice");
  });

  test("the notice is hidden by default and shown only by the legacy class", () => {
    expect(styleBlock).toMatch(/#legacy-notice \{\s*display: none;/);
    expect(styleBlock).toMatch(/html\.xyzo-legacy #legacy-notice \{\s*display: block;/);
    expect(indexHtml).toContain("Your browser is too old for the interactive map.");
    expect(indexHtml).toContain("The text edition below works in full");
  });

  test("the notice is the FIRST child of #text-fallback", () => {
    const fb = indexHtml.indexOf('id="text-fallback"');
    const notice = indexHtml.indexOf('id="legacy-notice"');
    expect(fb).toBeGreaterThan(-1);
    expect(notice).toBeGreaterThan(fb);
    // …and ahead of every other thing in the fallback (the Header is
    // its first content block).
    expect(notice).toBeLessThan(indexHtml.indexOf("<!-- Header -->"));
  });

  test("the hide-script never hides the text edition in legacy mode", () => {
    expect(indexHtml).toMatch(/if\(!window\.__xyzoLegacy&&document\.getElementById\('text-fallback'\)\)/);
  });
});

describe("every inline script parses on a legacy engine", () => {
  test("no inline script carries ES2015+ tokens (the probe's string payload excepted)", () => {
    // One unparseable token kills a WHOLE inline script, and three of
    // these are load-bearing (the textSize class, the hide, the gate's
    // own neighbours). The probe's payload is inside a string, which
    // strip() removes — so it passes like everything else.
    expect(inlineScripts.length).toBeGreaterThanOrEqual(5);
    for (let i = 0; i < inlineScripts.length; i++) {
      const bad = modernTokens(strip(inlineScripts[i][1]));
      const label = "inline script #" + i + " (" + inlineScripts[i][1].slice(0, 40) + "…)";
      expect(bad, label + " has: " + bad.join(", ")).toEqual([]);
    }
  });
});

describe("geolocation — button only, the crash trigger is gone", () => {
  test("resolveLiveHome never touches navigator.geolocation", () => {
    const start = appJs.indexOf("async function resolveLiveHome");
    const end = appJs.indexOf("function requestBrowserLocation");
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const body = appJs.slice(start, end);
    expect(body).not.toMatch(/getCurrentPosition/);
    expect(body).not.toMatch(/navigator\.geolocation/);
  });

  test("the ONE remaining getCurrentPosition lives in the button handler", () => {
    const start = appJs.indexOf("function requestBrowserLocation");
    const end = appJs.indexOf("// ── Explore Region");
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const buttonBody = appJs.slice(start, end);
    expect(buttonBody).toMatch(/navigator\.geolocation\.getCurrentPosition/);
    const elsewhere = appJs.slice(0, start) + appJs.slice(end);
    expect(elsewhere).not.toMatch(/navigator\.geolocation\.getCurrentPosition/);
    // …and the button is still wired to a real, clickable element.
    expect(appJs).toMatch(/setLocBtn\.addEventListener\("click"/);
  });
});

describe("runtime APIs above the parse gate's floor", () => {
  test("ApiHealth builds its timeout without assuming AbortSignal.timeout", () => {
    // Missing AbortSignal.timeout (Chrome 80–115, Safari 13.1–15,
    // Firefox 79–99) used to throw INSIDE the try, and the catch
    // COUNTED it as a health-check failure — a false
    // "Live data is unavailable" banner on a healthy site.
    const at = appJs.indexOf("AbortSignal.timeout(12000)");
    expect(at).toBeGreaterThan(-1);
    const win = appJs.slice(at - 800, at + 800);
    const guardAt = win.indexOf('typeof AbortSignal.timeout === "function"');
    expect(guardAt).toBeGreaterThan(-1);
    expect(guardAt).toBeLessThan(win.indexOf("AbortSignal.timeout(12000)"));
    // The hand-built fallback the guard falls through to:
    expect(win).toContain("new AbortController()");
  });

  test("getSessionId survives a browser without crypto.randomUUID", () => {
    // randomUUID is Safari 15.4+/Chrome 92+ — Safari 13.1–15.3 PASSES
    // the ES2020 probe and lacks it, and this line runs at module
    // load: the bare call killed all analytics, not one event.
    expect(analyticsJs).not.toMatch(/id = 'sess_' \+ crypto\.randomUUID\(\);/);
    const start = analyticsJs.indexOf("function getSessionId");
    const end = analyticsJs.indexOf("function uuidShaped");
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const body = analyticsJs.slice(start, end);
    expect(body).toContain("typeof crypto !== 'undefined' && crypto && typeof crypto.randomUUID === 'function'");
    expect(body).toContain("uuidShaped()");
    expect(analyticsJs).toContain("xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx");
  });

  test("the Köppen overlay decodes without createImageBitmap", () => {
    // Safari 13.1–15.3 lacks it; the throw sat inside a try, so the
    // overlay blanked SILENTLY. Same pixels through an <img>.
    const at = climateJs.indexOf('if (typeof createImageBitmap === "function")');
    expect(at).toBeGreaterThan(-1);
    expect(climateJs.indexOf("await createImageBitmap(blob)")).toBeGreaterThan(at);
    expect(climateJs).toContain("URL.createObjectURL(blob)");
    expect(climateJs).toContain("img.src = url");
  });

  test("perf-report.js parses on a pre-ES2020 engine — legacy visits report in", () => {
    // The telemetry that COUNTS legacy visits must itself survive the
    // legacy engine: no optional chaining, no nullish coalescing.
    const bad = strip(perfReportJs).match(/\?\.|\?\?/g) || [];
    expect(bad, "perf-report.js cannot parse on the browsers it is meant to count").toEqual([]);
  });
});

describe("console-guard — ES5, XLog first", () => {
  test("the file carries no ES2015+ tokens once comments and strings are stripped", () => {
    const bad = modernTokens(strip(guardJs));
    expect(bad, "console-guard.js is not ES5: " + bad.join(", ")).toEqual([]);
  });

  test("XLog is assigned BEFORE anything that can throw", () => {
    // The whole point of the rewrite: a guard that dies halfway has
    // not guarded anything. Order: logger → Firefox patch → console
    // interception.
    const code = strip(guardJs);
    const xlog = code.indexOf("window.XLog = {");
    const patch = code.indexOf("deprecatedProps");
    const intercept = code.indexOf("console[level] = function");
    expect(xlog).toBeGreaterThan(-1);
    expect(patch).toBeGreaterThan(xlog);
    expect(intercept).toBeGreaterThan(patch);
    // …and the console access is guarded, for engines with no console
    // at all (IE without devtools open). (Raw source: strip() replaces
    // the string literal with a placeholder, so these two cannot be
    // asserted against the stripped text.)
    expect(guardJs).toContain('typeof console !== "undefined" && console');
    expect(guardJs).toContain("if (window.addEventListener)");
  });

  // Behavioural, like console-guard.bun.test.js: run the real file
  // against a stub window and invoke the onerror it installs.
  function runGuard() {
    const listeners = {};
    const win = {
      addEventListener: (name, fn) => { (listeners[name] ||= []).push(fn); },
      onerror: null,
      XYZO_DEBUG: false,
    };
    const quiet = { warn() {}, error() {}, log() {}, info() {}, debug() {} };
    new Function("window", "MouseEvent", "console", guardJs)(win, class Bare {}, quiet);
    return { win, listeners };
  }

  test("legacy mode silences SyntaxErrors from unparsable scripts — and nothing else", () => {
    const { win } = runGuard();
    // Flag unset: a SyntaxError reports exactly as always.
    expect(win.onerror("Uncaught SyntaxError: Unexpected token '?'", "app.js", 1, 1, null))
      .toBe(false);
    // Flag set (the probe fired): the one class of error a legacy
    // engine cannot avoid — one per ES2020 file it failed to compile.
    win.__xyzoLegacy = 1;
    expect(win.onerror("Uncaught SyntaxError: Unexpected token '?'", "app.js", 1, 1, null))
      .toBe(true);
    // …and a real runtime error still reports even in legacy mode.
    expect(win.onerror("Uncaught TypeError: x is undefined", "app.js", 1, 1, null))
      .toBe(false);
  });

  test("the ordinary suppression patterns still lead", () => {
    const { win } = runGuard();
    win.__xyzoLegacy = 1;
    expect(win.onerror("MouseEvent.mozPressure is deprecated", "leaflet.js", 1, 1, null))
      .toBe(true);
  });
});

describe("the boot probe stands down in legacy mode", () => {
  test("watchBoot's first statement is the legacy guard", () => {
    const watch = offlineJs.slice(offlineJs.indexOf("function watchBoot()"));
    const guardAt = watch.indexOf("if (window.__xyzoLegacy) return;");
    expect(guardAt).toBeGreaterThan(-1);
    // Before the map-element check, before anything arms: a legacy
    // page must never be told "the map didn't load" — it was never
    // going to, by design.
    expect(guardAt).toBeLessThan(700);
    expect(guardAt).toBeLessThan(watch.indexOf('if (!document.getElementById("map")) return;'));
    // The map-element guard itself stays (map-failed-notice pins it too).
    expect(watch).toMatch(/if \(!document\.getElementById\("map"\)\) return;/);
  });
});

describe("the gate's floor is real", () => {
  test("app.js still carries ES2020 syntax — the probe is not guarding nothing", () => {
    // Raw counts (comments included): the gate exists because these
    // are here. If a future rewrite de-modernises app.js wholesale,
    // this test failing is the signal to revisit the gate itself.
    expect((appJs.match(/\?\./g) || []).length).toBeGreaterThan(100);
    expect((appJs.match(/\?\?/g) || []).length).toBeGreaterThan(50);
  });
});
