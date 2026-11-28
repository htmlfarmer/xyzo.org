// search-honest-count.bun.test.js — the status line must not promise what
// the map cannot show.
//
// Reported 2026-11-27, on https://xyzo.org/?q=tech+jinja+uganda:
//
//   "it says there are 74 stories but the map shows nothing.. i even click
//    [Show All 74] but it doesn't work.. says.. No pins in view for all."
//
// FOUR lies in one line of text, each pinned here:
//
//   1. "74 stories" was NOT the search. It is /api/locations/search's
//      count of every article tagged to Jinja over 90 days — the query is
//      never read. Rendered beside the match count it claimed 74 RESULTS
//      while the map held zero.
//   2. "Show All 74" never could show 74. It only widens the TIME WINDOW
//      for the text query — a different question from the one the number
//      describes. Its label now says what the click does.
//   3. "No pins in view for all." — the tfName map had no "all" key, so
//      the raw token leaked into a sentence.
//   4. The banner then offered "Switch to Past Year", NARROWING the window
//      of a reader already on the widest one.
//
// AND the fifth, which is why the map was empty at all: when the API
// cannot match every word it falls back to matching ANY of them, and the
// reader was never told. See searchModeNote() — and
// api/tests/pins-search-fallback.test.ts for the server half.
//
// The functions are SLICED OUT of the shipped app.js and driven, not
// grepped for: a source-shape assertion passes against code that computes
// the wrong string, and this session already recorded one gate that did
// exactly that (README, "A GATE THAT PASSES AGAINST BROKEN CODE IS NOT A
// GATE").
import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";

const appJs = readFileSync(join(import.meta.dir, "..", "app.js"), "utf8");

/** The body of `function name(...) { … }`, braces balanced. */
function sliceFunction(src, name) {
  const start = src.indexOf(`function ${name}`);
  expect(start, `${name} not found in app.js`).toBeGreaterThan(-1);
  let i = src.indexOf("(", start);
  let paren = 0;
  for (; i < src.length; i++) {
    if (src[i] === "(") paren++;
    else if (src[i] === ")") {
      paren--;
      if (paren === 0) {
        i++;
        break;
      }
    }
  }
  const bodyStart = src.indexOf("{", i);
  let depth = 0;
  let end = -1;
  for (let j = bodyStart; j < src.length; j++) {
    if (src[j] === "{") depth++;
    else if (src[j] === "}") {
      depth--;
      if (depth === 0) {
        end = j + 1;
        break;
      }
    }
  }
  return src.slice(start, end);
}

const escapeHtml = sliceFunction(appJs, "escapeHtml");
const searchModeNote = sliceFunction(appJs, "searchModeNote");
const placeCountText = sliceFunction(appJs, "placeCountText");

const run = new Function(
  escapeHtml + "\n" + searchModeNote + "\n" + placeCountText +
  "\nreturn { searchModeNote, placeCountText };",
)();

describe("searchModeNote() — say HOW the search matched", () => {
  test("an OR fallback is announced, in the reader's own words", () => {
    const note = run.searchModeNote({ match_mode: "any", terms: ["tech", "jinja", "uganda"] });
    expect(note).toContain("matching any of:");
    expect(note).toContain("tech");
    expect(note).toContain("jinja");
    expect(note).toContain("uganda");
    // The whole point: the reader must not read these as ALL present.
    expect(note).toContain("none have all of them");
  });

  test("a strict search says NOTHING — silence is the honest output", () => {
    // A strict result's count already means what it says; an extra note
    // would explain a distinction that was never drawn.
    expect(run.searchModeNote({ match_mode: "all", terms: ["tech", "jinja"] })).toBe("");
  });

  test("an older cached / pre-indexed payload without the field is silent, not wrong", () => {
    // Pre-index rows written before this session have no match_mode. The
    // danger is a fallback that reports STRICT when it was not — or one
    // that throws. Defaulting to silent keeps the strict reading, which is
    // what those payloads actually are.
    expect(run.searchModeNote(undefined)).toBe("");
    expect(run.searchModeNote(null)).toBe("");
    expect(run.searchModeNote({})).toBe("");
    expect(run.searchModeNote({ terms: ["a", "b"] })).toBe("");
  });

  test("match_mode 'any' with no terms to name explains nothing", () => {
    expect(run.searchModeNote({ match_mode: "any" })).toBe("");
    expect(run.searchModeNote({ match_mode: "any", terms: [] })).toBe("");
  });

  test("terms are HTML-escaped — they come from the query string", () => {
    const note = run.searchModeNote({
      match_mode: "any",
      terms: ["<img src=x onerror=alert(1)>"],
    });
    expect(note).not.toContain("<img src=x");
    expect(note).toContain("&lt;img");
  });
});

describe("placeCountText() — the place's total, never the search's", () => {
  test("states it as a fact ABOUT the place", () => {
    const t = run.placeCountText({ place_name: "Jinja, UG", events_count: 74 });
    // The old form was `Jinja, UG · 74 stories` — a bare count glued to the
    // place name, which next to "0 matches" reads as 74 results.
    expect(t).not.toBe("Jinja, UG · 74 stories");
    expect(t).toContain("Jinja, UG");
    expect(t).toContain("74");
    // …and it must attribute the number to the place, not leave it dangling.
    expect(t).toContain("has");
  });

  test("reads as a singular story", () => {
    expect(run.placeCountText({ place_name: "Uganda", events_count: 1 }))
      .toContain("1 story");
    expect(run.placeCountText({ place_name: "Uganda", events_count: 2 }))
      .toContain("2 stories");
  });

  test("accepts either count field the API emits", () => {
    expect(run.placeCountText({ place_name: "X", event_count: 9 })).toContain("9");
    expect(run.placeCountText({ place_name: "X", events_count: 9 })).toContain("9");
  });

  test("a MISSING count is not reported as zero", () => {
    // A gazetteer-only row carries no count at all. Asserting "has 0
    // stories" would be a claim we never checked — false even though every
    // character in it is individually honest. Say nothing instead.
    expect(run.placeCountText({ place_name: "Nowhere" })).toBe("");
    // …but a count that really IS zero is still reported as zero.
    expect(run.placeCountText({ place_name: "Nowhere", events_count: 0 }))
      .toContain("0 stories");
  });
});

describe("the shipped status line", () => {
  test("both search paths call the honest helpers", () => {
    expect(appJs).toMatch(/searchModeNote\(pins\)/);
    expect(appJs).toMatch(/placeCountText\(bestLoc\)/);
    // The old dishonest rendering, gone from BOTH builders.
    expect(appJs).not.toMatch(/place_name\} · \$\{n\} \$\{n === 1 \? "story"/);
    expect(appJs).not.toMatch(/\$\{bestLoc\.place_name\} · \$\{totalLocEvents\}/);
  });

  test("the button no longer promises a number it cannot deliver", () => {
    // "Show All 74" promised the place's standing total while only ever
    // widening the time window for the query.
    expect(appJs).not.toContain("Show All ${totalLocEvents}");
    expect(appJs).not.toContain('title="Show all indexed stories"');
    // What it actually does, said out loud:
    expect(appJs).toContain("Search All Time");
  });

  test("the empty banner names 'all time', not the raw token", () => {
    expect(appJs).toContain('"all": "all time"');
    // …and offers no NARROWING window to a reader already on the widest.
    expect(appJs).toMatch(
      /counts\["365d"\] > 0 && timeFilter !== "365d" && timeFilter !== "all"/,
    );
  });

  test("the location events are merged, not allowed to wipe the search's", () => {
    // renderEvents() is diff-and-replace: a second call carrying ONLY the
    // location's events deletes the search's markers. Measured: 30
    // markers painted at t+1.3s, 0 at t+4.1s, status still saying 30.
    expect(appJs).toContain("renderEvents([...events, ...extra])");
    // The bare place name: "Jinja, UG" matches no headline, so the fetch
    // always came empty — and an empty second call is what did the wiping.
    expect(appJs).toMatch(/String\(bestLoc\.place_name \|\| ""\)\.split\(","\)\[0\]/);
  });
});
