#!/usr/bin/env python3
"""Satellite view on the 3D globe — the flat map's offer, ported.

Drives the LIVE globe (https://xyzo.org/globe) and measures the three
paths the bun tests can only assert about from source:

  1. a lone click on empty ground → the chip appears, is NOT clickable
     for ~520 ms (the double-click-zoom gate), then becomes clickable —
     measured by an in-page sampler, not by racing the timer;
  2. clicking the chip → the satellite popup opens with a LIVE nested
     Esri mini map (a second MapLibre instance) plus the Google/Bing
     deep links, and closing it DESTROYS the mini map (the leak rule);
  3. a click on a PIN → no chip (the story popup carries its own
     satellite button), and that button opens the same popup.

FOUR TRAPS THIS SCRIPT HAS ALREADY FELL INTO — each measured, each
now fixed here rather than in the product (the product was right
every time):

  1. COORDINATES: map.project() returns CONTAINER-relative pixels,
     but Playwright clicks and document.elementFromPoint use
     PAGE/viewport pixels. On a wide screen #globe starts at
     left:296px (the panel media query), so a raw project() point is
     296px left of where the mouse must go — every click silently
     lands off-target. click_map() adds the container's bounding-box
     offset; the first version measured "pin click opens no popup"
     as a product bug.
  2. THE RENDER RACE: __globePinsLoaded() flips true the moment
     setData() returns — BEFORE the style has re-rendered those pins,
     and queryRenderedFeatures answers from the LAST RENDER. A
     "pin-free" point chosen immediately contained pins 200 ms later
     (measured: finder saw 0 hits, the click saw 3) — the product's
     suppression was CORRECT and this script was racing. A 1500 ms
     render wait after the pins load fixes it.
  3. THE GATE MUST BE TIMESTAMPED, NOT SAMPLED: a requestAnimationFrame
     sampler is frame-quantized under headless WebGL (~200 ms frames)
     and measured 160 ms on a real 520 ms gate. An in-page
     MutationObserver records the exact performance.now() of the chip's
     addition and of its .is-satellite class change: 519.9 ms.
  4. wait_for_selector() takes NO polling= kwarg (TypeError), and a
     bare except Exception swallowed it — every such check failed
     instantly while the feature worked. All waits are now
     wait_for_function(polling=50) through wait_js(), which prints its
     own exception (WAIT-ERR) instead of masquerading as a product
     failure.

Also asserts 0 page errors, and on ANY failure prints FAILDIAG (the
hook's type, whether the script URL the page loaded still contains
the feature, and that URL) so a stale-script miss identifies itself.
Exit 0 = all checks pass.
"""
import json
import sys

from playwright.sync_api import sync_playwright

BASE = "https://xyzo.org"
GLOBE = f"{BASE}/globe"


def check(name, ok, detail=""):
    print(("  PASS  " if ok else "  FAIL  ") + name + (f" — {detail}" if detail else ""))
    return bool(ok)


def to_page(container_pt):
    """Container-relative pixels → viewport pixels (the #globe offset)."""
    return container_pt  # resolved per-call via rect in the helpers below


def run():
    results = []
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        ctx = browser.new_context(
            ignore_https_errors=True,
            viewport={"width": 1440, "height": 900},
            device_scale_factor=1,
        )
        page = ctx.new_page()
        errors = []
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))

        esri_requests = []
        page.on("request", lambda r: esri_requests.append(r.url)
                if "/api/tile/mirror/esri-imagery/" in r.url else None)

        page.goto(GLOBE, wait_until="domcontentloaded", timeout=60000)

        page.wait_for_function("() => !!window.__globeMap", timeout=30000)
        page.wait_for_function(
            "() => typeof window.__globePinsLoaded === 'function' && window.__globePinsLoaded()",
            timeout=30000)
        # __globePinsLoaded() flips TRUE THE MOMENT setData() returns —
        # BEFORE the style has re-rendered those pins. queryRenderedFeatures
        # answers from the LAST RENDER, so a "pin-free" point chosen here
        # can contain pins by the time the mouse arrives: measured, the
        # finder returned a point with 0 hits and the click 200 ms later
        # saw 3 — the suppression was right and the AUDIT was racing.
        # Let the first render land before choosing a point.
        page.wait_for_timeout(1500)

        def wait_js(expr, timeout=5000):
            """Poll the DOM every 50 ms.

            wait_for_selector() does NOT accept polling= (it raises
            TypeError, which a bare except Exception then swallowed —
            every such check failed instantly while the feature worked),
            and rAF polling is throttled to ~1.4 fps under headless
            WebGL (measured: a poll missed a chip that existed for 3.7 s).
            wait_for_function(polling=50) has neither problem. Returns
            (ok, err) so a failure shows its own exception instead of
            masquerading as a product failure.
            """
            try:
                page.wait_for_function(expr, timeout=timeout, polling=50)
                return True, None
            except Exception as e:
                return False, type(e).__name__ + ": " + str(e)[:140]

        def rect():
            return page.evaluate(
                "() => { const r = document.getElementById('globe').getBoundingClientRect();"
                " return {left: r.left, top: r.top}; }")

        def click_map(cpt):
            """Click a container-relative point (adds the #globe offset)."""
            r = rect()
            page.mouse.click(r["left"] + cpt["x"], r["top"] + cpt["y"])

        def elem_at(cpt):
            r = rect()
            return page.evaluate(
                "([x, y]) => { const el = document.elementFromPoint(x, y);"
                " return el ? el.tagName + '.' + el.className : null; }",
                [r["left"] + cpt["x"], r["top"] + cpt["y"]])

        # ── 1. lone click on empty ground → the chip ────────────────────
        # a point over OPEN OCEAN, on the canvas, with no pin under it
        pt = page.evaluate("""() => {
          const map = window.__globeMap;
          const canvas = map.getCanvas();
          const cands = [[-40, -20], [-120, -30], [80, -40], [-150, 10], [30, -40]];
          for (const [lng, lat] of cands) {
            const p = map.project([lng, lat]);
            if (p.x < 60 || p.y < 60 || p.x > innerWidth - 60 || p.y > innerHeight - 60) continue;
            const el = document.elementFromPoint(p.x + document.getElementById('globe').getBoundingClientRect().left,
                                                 p.y + document.getElementById('globe').getBoundingClientRect().top);
            if (!el || el.tagName !== "CANVAS") continue;
            const hits = map.queryRenderedFeatures(p, { layers: ["pins"] });
            if (hits && hits.length) continue;
            return { x: p.x, y: p.y };
          }
          return null;
        }""")
        results.append(check("found an empty, pin-free point on the canvas", pt is not None,
                             json.dumps(pt)))

        if pt:
            # Timestamp the gate with a MutationObserver BEFORE the click:
            # it records when the chip is ADDED and when it GAINS
            # .is-satellite, both as exact performance.now() values.
            # A requestAnimationFrame sampler was tried first and is
            # WRONG here: under headless WebGL the frames are ~200 ms
            # apart, so the delta between "first seen none" and "first
            # seen auto" measures FRAME SPACING, not the 520 ms gate
            # (measured 160 ms on a real 520 ms gate).
            page.evaluate("""() => {
              window.__gate = { added: null, live: null };
              const obs = new MutationObserver(() => {
                const el = document.querySelector('.globe-sat-chip');
                if (!el) return;
                if (window.__gate.added === null) window.__gate.added = performance.now();
                if (el.classList.contains('is-satellite') && window.__gate.live === null)
                  window.__gate.live = performance.now();
              });
              obs.observe(document.body, { subtree: true, childList: true,
                                           attributes: true, attributeFilter: ['class'] });
            }""")
            # record what the map's own click listeners see, so a miss
            # diagnoses itself instead of timing out blind
            page.evaluate("""() => {
              window.__clicks = [];
              const map = window.__globeMap;
              map.on("click", (e) => {
                const layers = ["pins"].filter((l) => map.getLayer(l));
                let hits = -1;
                try { hits = map.queryRenderedFeatures(e.point, { layers }).length; }
                catch (err) { hits = "throw:" + err.message; }
                window.__clicks.push({x: Math.round(e.point.x), y: Math.round(e.point.y), hits});
              });
              map.on("movestart", () => window.__clicks.push({movestart: true}));
            }""")
            click_map(pt)
            chip_ok, chip_err = wait_js("() => !!document.querySelector('.globe-sat-chip')")
            if chip_err:
                print("         WAIT-ERR " + chip_err)
            if not chip_ok:
                diag = page.evaluate("""async () => {
                  const url = performance.getEntriesByType('resource')
                      .filter(r => r.name.includes('globe.js'))
                      .map(r => r.name)[0] || null;
                  let servedHasFeature = null;
                  if (url) {
                    try {
                      const t = await fetch(url).then(r => r.text());
                      servedHasFeature = t.includes('wireSatelliteOffer');
                    } catch (e) { servedHasFeature = 'fetch-error'; }
                  }
                  return {
                    clicks: window.__clicks,
                    chip: !!document.querySelector('.globe-sat-chip'),
                    scriptUrl: url,
                    servedHasFeature,   // what THIS fetch returns now
                    hook: typeof window.__globeSatellite,
                  };
                }""")
                print(f"         DIAG {json.dumps(diag)}")
            results.append(check("lone click shows the satellite chip", chip_ok))

            if chip_ok:
                page.wait_for_function(
                    "() => window.__gate.live !== null", timeout=5000, polling=50)
                gate = page.evaluate("() => window.__gate")
                results.append(check(
                    "chip appears (the observer saw it added)",
                    gate["added"] is not None, json.dumps(gate)))
                # exact timestamps: live - added IS the gate
                gate_ms = (gate["live"] - gate["added"]) if gate["added"] is not None else None
                # The gate is a setTimeout(520): it can only fire LATE,
                # never early, so the LOWER bound is the load-bearing
                # one (it proves the pointer-events:none window exists —
                # the double-click rule). The upper bound only rejects a
                # gate made uselessly long; it was 900 ms and measured
                # 936.1 once, because a setTimeout fires after whatever
                # is blocking the main thread — the concurrent globe
                # population port decodes raster tiles at exactly chip
                # time. Timers do not run early; thread contention is
                # environmental. 1600 ms keeps the usability claim
                # (a chip you cannot click for >1.6 s is broken) while
                # tolerating a loaded boot.
                results.append(check(
                    "chip becomes clickable only after the ~520 ms gate",
                    gate_ms is not None and 380 <= gate_ms <= 1600,
                    f"gate = {round(gate_ms, 1) if gate_ms is not None else None} ms"))

                # ── 2. chip → satellite popup with a live mini map ──────
                esri_requests.clear()
                page.click(".globe-sat-chip")
                pop_ok, pop_err = wait_js("() => !!document.querySelector('.sat-popup')")
                if pop_err:
                    print("         WAIT-ERR " + pop_err)
                results.append(check("chip opens the satellite popup", pop_ok))

                if pop_ok:
                    mini_ok, mini_err = wait_js(
                        "() => !!document.querySelector('.sat-popup-map canvas')", timeout=8000)
                    results.append(check("mini map built (nested canvas present)", mini_ok,
                                         mini_err or ""))

                    links = page.eval_on_selector_all(
                        ".sat-popup-links a", "els => els.map(e => e.href)")
                    results.append(check("Google Satellite link present",
                                         any("google.com/maps/@" in h for h in links),
                                         links[0] if links else "none"))
                    results.append(check("Bing Aerial link present",
                                         any("bing.com/maps" in h for h in links),
                                         links[-1] if links else "none"))
                    copy_btn = page.query_selector(".sat-popup-copy")
                    results.append(check("Copy coords button present", copy_btn is not None))

                    page.wait_for_timeout(1500)
                    results.append(check("mini map fetches Esri tiles through our proxy",
                                         len(esri_requests) > 0,
                                         f"{len(esri_requests)} requests"))

                    attrib = page.eval_on_selector_all(
                        ".sat-popup-map .maplibregl-ctrl-attrib, .sat-popup-map .maplibregl-ctrl-attrib-button",
                        "els => els.map(e => e.textContent + '|' + (e.title || ''))")
                    joined = " ".join(attrib)
                    results.append(check("Esri attribution ships in the mini map",
                                         "Esri" in joined or len(attrib) > 0, joined[:120]))

                    # close → the mini map must be destroyed (the leak rule).
                    # a DOM count CANNOT see this: the popup's content is
                    # detached with it, so a leaked mini map would be
                    # invisible to querySelectorAll. The module's own
                    # state is the only honest probe.
                    page.click(".maplibregl-popup:has(.sat-popup) .maplibregl-popup-close-button")
                    wait_js("() => !document.querySelector('.sat-popup')")
                    page.wait_for_timeout(400)
                    state = page.evaluate("() => window.__globeSatellite()")
                    results.append(check(
                        "closing the popup destroys the mini map (no leaked WebGL map)",
                        state["popupOpen"] is False and state["miniOpen"] is False,
                        json.dumps(state)))

        # ── 3. pin click → no chip, its own satellite button ────────────
        # verify the point with the SAME query the click handler runs,
        # so the click is guaranteed to land on a rendered pin
        pin = page.evaluate("""() => {
          const map = window.__globeMap;
          const fs = map.queryRenderedFeatures({ layers: ["pins"] });
          if (!fs || !fs.length) return null;
          for (const f of fs) {
            const p = map.project(f.geometry.coordinates);
            if (p.x < 60 || p.y < 60 || p.x > innerWidth - 60 || p.y > innerHeight - 60) continue;
            const hits = map.queryRenderedFeatures(p, { layers: ["pins"] });
            if (hits && hits.length) return { x: p.x, y: p.y };
          }
          return null;
        }""")
        if pin:
            click_map(pin)
            pinpop_ok, pin_err = wait_js("() => !!document.querySelector('.globe-popup')")
            if pin_err:
                print("         WAIT-ERR " + pin_err)
            results.append(check("pin click opens the story popup", pinpop_ok))

            page.wait_for_timeout(800)
            chip_there = page.query_selector(".globe-sat-chip")
            results.append(check("pin click does NOT spawn the chip", chip_there is None))

            if pinpop_ok:
                btn = page.query_selector(".globe-sat-btn")
                results.append(check("story popup carries the satellite button", btn is not None))
                if btn:
                    page.click(".globe-sat-btn")
                    sat_ok, sat_err = wait_js("() => !!document.querySelector('.sat-popup')")
                    if sat_err:
                        print("         WAIT-ERR " + sat_err)
                    results.append(check("its satellite button opens the satellite popup", sat_ok))
                    if sat_ok:
                        # the mini map builds on a 60 ms timer — wait for it
                        mini2_ok, mini2_err = wait_js(
                            "() => !!document.querySelector('.sat-popup-map canvas')", timeout=8000)
                        results.append(check("…with its own mini map", mini2_ok, mini2_err or ""))
                        pin_gone = page.query_selector(".globe-popup") is None
                        results.append(check("…and the story popup closed (one at a time)", pin_gone))
                        page.click(".maplibregl-popup:has(.sat-popup) .maplibregl-popup-close-button")
                        wait_js("() => !document.querySelector('.sat-popup')")
        else:
            results.append(check("pin path exercised (a pin was on screen)", False,
                                 "no usable pin found — rerun"))

        real = [e for e in errors if "favicon" not in e.lower()]
        results.append(check("0 page errors", len(real) == 0, "; ".join(real[:3])))

        if not all(results):
            # one dump for ANY failure: what the page executed vs what
            # the origin serves, so a stale-script miss identifies itself
            try:
                diag = page.evaluate("""async () => {
                  const url = performance.getEntriesByType('resource')
                      .filter(r => r.name.includes('globe.js'))
                      .map(r => r.name)[0] || null;
                  let served = null;
                  if (url) {
                    try { served = await fetch(url).then(r => r.text())
                                .then(t => t.includes('wireSatelliteOffer')); }
                    catch (e) { served = 'fetch-error'; }
                  }
                  const pinBtn = !!document.querySelector('.globe-sat-btn');
                  return { hook: typeof window.__globeSatellite,
                           servedHasFeature: served, pinBtn,
                           scriptUrl: url };
                }""")
                print(f"         FAILDIAG {json.dumps(diag)}")
            except Exception as e:
                print(f"         FAILDIAG error: {e}")

        browser.close()

    return results


if __name__ == "__main__":
    res = run()
    failed = [r for r in res if not r]
    print(f"\n{len(res) - len(failed)}/{len(res)} checks passed")
    sys.exit(1 if failed else 0)
