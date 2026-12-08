#!/usr/bin/env python3
"""The globe's Markers toggle — owner: "is there a way to TURN OFF
MARKERS in 3d view ??? would be nice to have a clean map."

Drives the LIVE globe and checks the four things the contract test
cannot (it executes functions, not the page):

  1. the row exists and starts CHECKED (markers are the default);
  2. unchecking hides all three pin layers and puts `markers=off` in
     the URL (the debounce is 250 ms);
  3. RELOADING that URL must draw an empty globe **without ever
     requesting `/api/pins/map`** — the gated fetch is the whole point
     of shipping a segment instead of a store-only switch: a reader
     who keeps markers off must not pay for 2,000 pins;
  4. re-checking fetches on the spot and the layers come back.

`window.__globeMap` (globe.js's own hook) reads the layout property;
`window.__globePinsLoaded()` says whether the fetch has run.
Exit 0 = all checks pass.
"""
import sys

from playwright.sync_api import sync_playwright

BASE = "https://xyzo.org"
GLOBE = f"{BASE}/globe"

ROW = "input[data-markers]"

LAYER_VIS = """() => {
  const m = window.__globeMap;
  if (!m) return null;
  return {
    pins: m.getLayoutProperty("pins", "visibility"),
    halo: m.getLayoutProperty("pins-halo", "visibility"),
    ring: m.getLayoutProperty("pin-hover-ring", "visibility"),
  };
}"""


def check(name, ok, detail=""):
    print(("  PASS  " if ok else "  FAIL  ") + name + (f" — {detail}" if detail else ""))
    return bool(ok)


def main():
    results = []
    errors = []
    pins_fetches = {"n": 0}

    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        ctx = browser.new_context(viewport={"width": 1440, "height": 900})
        page = ctx.new_page()
        page.on("pageerror", lambda e: errors.append(str(e)[:200]))
        # ONLY THE PAGE'S OWN REQUESTS COUNT.
        #
        # The service worker answers every /api/ URL with
        # networkFirst(), and networkFirst() calls fetch(request)
        # ITSELF to reach the network. The browser records that as a
        # SECOND request with resource_type="other" — so a listener
        # that counts every request sees TWO for one logical fetch.
        #
        # MEASURED: the pre-existing build counts 2 as well (4/4 runs
        # with this session's changes stashed), and the live page makes
        # exactly ONE window.fetch (proved by wrapping window.fetch and
        # reading the stack: the single call is loadPins()). The
        # service worker's own network leg is not a second fetch.
        page.on("request",
                lambda r: pins_fetches.__setitem__("n", pins_fetches["n"] + 1)
                if "/api/pins/map" in r.url and r.resource_type == "fetch" else None)

        def wait_js(expr, timeout=15000):
            try:
                page.wait_for_function(expr, timeout=timeout, polling=50)
                return True, None
            except Exception as e:
                return False, f"{type(e).__name__}: {str(e)[:120]}"

        # ── 1. default state: row checked, layers visible, fetch ran ──
        page.goto(GLOBE, wait_until="domcontentloaded", timeout=60000)
        ok, err = wait_js(
            "() => !!window.__globeMap && !!window.__globeMap.getLayer('pins')",
            timeout=30000)
        results.append(check("the globe map is up with its pins layers", ok, err or ""))
        ok, err = wait_js(f"() => !!document.querySelector('{ROW}')")
        results.append(check("the Markers row exists in the panel", ok, err or ""))
        checked = page.evaluate(f"() => document.querySelector('{ROW}').checked")
        results.append(check("markers start ON (the default)", checked is True,
                             f"checked={checked}"))
        vis = page.evaluate(LAYER_VIS)
        results.append(check("all three pin layers visible at boot",
                             vis and all(v == "visible" for v in vis.values()),
                             str(vis)))
        ok, err = wait_js("() => window.__globePinsLoaded && window.__globePinsLoaded()",
                          timeout=30000)
        results.append(check("the default-on boot FETCHED the pins", ok, err or ""))
        results.append(check("…so at least one /api/pins/map request happened",
                             pins_fetches["n"] >= 1, f"n={pins_fetches['n']}"))

        # ── 2. uncheck → layers none + URL says markers=off ──
        page.click(ROW)
        ok, err = wait_js("() => location.hash.indexOf('markers=off') >= 0")
        results.append(check("unchecking writes markers=off into the URL",
                             ok, err or ""))
        vis = page.evaluate(LAYER_VIS)
        results.append(check("all three pin layers hidden",
                             vis and all(v == "none" for v in vis.values()),
                             str(vis)))
        checked = page.evaluate(f"() => document.querySelector('{ROW}').checked")
        results.append(check("the checkbox agrees", checked is False,
                             f"checked={checked}"))

        # ── 3. RELOAD that URL: empty globe, NO pins fetch ──
        pins_fetches["n"] = 0
        page.reload(wait_until="domcontentloaded", timeout=60000)
        ok, err = wait_js(
            "() => !!window.__globeMap && !!window.__globeMap.getLayer('pins')",
            timeout=30000)
        results.append(check("the globe comes back up", ok, err or ""))
        ok, err = wait_js(f"() => !!document.querySelector('{ROW}')")
        results.append(check("…with the row restored from the URL", ok, err or ""))
        checked = page.evaluate(f"() => document.querySelector('{ROW}').checked")
        vis = page.evaluate(LAYER_VIS)
        results.append(check("markers still OFF after reload",
                             checked is False and all(v == "none" for v in vis.values()),
                             f"checked={checked} vis={vis}"))
        # give a non-gated boot every chance to fire before judging
        page.wait_for_timeout(4000)
        loaded = page.evaluate("() => !!(window.__globePinsLoaded && window.__globePinsLoaded())")
        results.append(check(
            "THE GATED FETCH: reload with markers=off never requests /api/pins/map",
            pins_fetches["n"] == 0 and not loaded,
            f"requests={pins_fetches['n']} pinsLoaded={loaded}"))

        # ── 4. re-enable → fetch on the spot, layers back ──
        page.click(ROW)
        ok, err = wait_js(
            "() => window.__globePinsLoaded && window.__globePinsLoaded()",
            timeout=30000)
        results.append(check("re-checking fetches the pins on the spot", ok, err or ""))
        vis = page.evaluate(LAYER_VIS)
        results.append(check("…and all three layers return",
                             vis and all(v == "visible" for v in vis.values()),
                             str(vis)))
        ok, err = wait_js("() => location.hash.indexOf('markers=on') >= 0")
        results.append(check("…and the URL flips back to markers=on", ok, err or ""))
        results.append(check("exactly one fetch on re-enable",
                             pins_fetches["n"] == 1, f"n={pins_fetches['n']}"))

        real = [e for e in errors if "favicon" not in e.lower()]
        results.append(check("0 page errors", len(real) == 0, "; ".join(real[:3])))
        browser.close()

    passed = sum(1 for r in results if r)
    print(f"\n{passed}/{len(results)} checks passed")
    return 0 if passed == len(results) else 1


if __name__ == "__main__":
    sys.exit(main())
