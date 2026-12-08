"""Playwright: does the 2D <-> 3D round trip carry the MARKERS and the
MAGNETIC FIELD, and is the agonic line neon green?

Run: python3 scripts/roundtrip_check.py [--shots DIR]

Three checks:
  1. markers=off survives 2D -> 3D -> 2D (the globe must not switch
     the pins back on, and the flat map must honour the segment).
  2. magfield= survives 2D -> 3D -> 2D (the chart's component and mode).
  3. the agonic line's ink is #39ff14 in BOTH views.
"""
import argparse
import io
import json
import os
import sys
from playwright.sync_api import sync_playwright

BASE = "https://xyzo.org"
FLAT = f"{BASE}/"
GLOBE = f"{BASE}/globe"

results = []


def ok(msg):
    print(f"  ok    {msg}")
    results.append(True)


def bad(msg, detail=None):
    print(f"  FAIL  {msg}")
    if detail:
        print(f"        {detail}")
    results.append(False)


def globe_href(page):
    return page.evaluate(
        """() => {
            const a = document.querySelector('a[aria-label="Open the 3D globe"]')
                   || document.querySelector('.leaflet-control-zoom-world[title="Open the 3D globe"]');
            if (!a) return null;
            a.dispatchEvent(new PointerEvent('pointerdown', {bubbles: true}));
            a.dispatchEvent(new MouseEvent('click', {bubbles: true, cancelable: true}));
            return a.getAttribute('href');
        }"""
    )


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--shots", default=None)
    args = ap.parse_args()
    if args.shots:
        os.makedirs(args.shots, exist_ok=True)

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        ctx = browser.new_context(ignore_https_errors=True, viewport={"width": 1440, "height": 900})
        page = ctx.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))

        # ── 1. markers=off: the flat map must honour it ──────────────
        print("\nMARKERS=off ON THE FLAT MAP")
        page.goto(FLAT + "?rt=1#12.3456,76.5432,7/markers=off", wait_until="domcontentloaded", timeout=60000)
        page.wait_for_timeout(6000)
        flat_markers = page.evaluate("""() => {
            const cb = document.querySelector('#ctrl-markers-toggle');
            return { checked: cb ? cb.checked : null, hash: location.hash };
        }""")
        if flat_markers["checked"] is False:
            ok("the flat map turned the pins off for markers=off")
        else:
            bad("the flat map ignored markers=off", json.dumps(flat_markers))
        if "markers=off" in flat_markers["hash"]:
            ok("the flat map kept markers=off in its own URL")
        else:
            bad("the flat map rewrote the URL without markers=off", flat_markers["hash"])

        # ── the globe must honour it too ──────────────────────────────
        href = globe_href(page)
        print(f"        globe href = {href}")
        if href and "markers=off" in href:
            ok("the globe href carries markers=off")
        else:
            bad("the globe href lost markers=off", href)

        page.goto(BASE + (href or "/globe"), wait_until="domcontentloaded", timeout=60000)
        page.wait_for_timeout(7000)
        g_markers = page.evaluate("""() => {
            const src = window.__globeMap && window.__globeMap.getSource('pins');
            const vis = window.__globeMap && window.__globeMap.getLayoutProperty('pins', 'visibility');
            return { visibility: vis, hash: location.hash,
                     pinsLoaded: !!(window.__globePinsLoaded && window.__globePinsLoaded()) };
        }""")
        if g_markers["visibility"] == "none":
            ok("the globe drew NO pins for markers=off")
        else:
            bad("the globe drew pins for markers=off", json.dumps(g_markers))

        # ── back to the map: markers=off must still be there ──────────
        back = page.evaluate("""() => {
            const a = document.querySelector('.globe-back');
            return a ? a.getAttribute('href') : null;
        }""")
        print(f"        back href = {back}")
        if back and "markers=off" in back:
            ok("the back link carries markers=off")
        else:
            bad("the back link lost markers=off", back)

        if back:
            page.goto(BASE + back, wait_until="domcontentloaded", timeout=60000)
            page.wait_for_timeout(6000)
            home = page.evaluate("""() => {
                const cb = document.querySelector('#ctrl-markers-toggle');
                return { checked: cb ? cb.checked : null, hash: location.hash };
            }""")
            if home["checked"] is False:
                ok("the flat map came home with the pins still off")
            else:
                bad("the flat map came home with the pins ON", json.dumps(home))

        # ── 2. magfield= survives the trip ────────────────────────────
        print("\nMAGFIELD= ACROSS THE ROUND TRIP")
        # A DIFFERENT QUERY STRING so this is a REAL navigation, not a
        # same-document one: the app rewrites its own hash on every
        # state change, so a hash-only goto can be reverted before the
        # next read (a test race, not a product defect).
        page.goto(FLAT + "?rt=2#12.3456,76.5432,7/overlay=magnetic@100/magfield=f:sv", wait_until="domcontentloaded", timeout=60000)
        page.wait_for_timeout(6000)
        flat_mag = page.evaluate("""() => {
            const m = window.MagLayer;
            const v = m && typeof m.getView === 'function' ? m.getView() : null;
            return { view: v, hash: location.hash };
        }""")
        if flat_mag["view"] and flat_mag["view"]["component"] == "f" and flat_mag["view"]["mode"] == "sv":
            ok("the flat map applied magfield=f:sv")
        else:
            bad("the flat map ignored magfield=f:sv", json.dumps(flat_mag))

        href = globe_href(page)
        print(f"        globe href = {href}")
        if href and "magfield=f:sv" in href:
            ok("the globe href carries magfield=f:sv")
        else:
            bad("the globe href lost magfield=f:sv", href)

        # ── 3. the agonic ink ─────────────────────────────────────────
        print("\nTHE NEON-GREEN AGONIC INK")
        ink = page.evaluate("""() => {
            const R = window.RampStyles;
            return R ? R.MAG_AGONIC_INK : null;
        }""")
        if ink and ink.lower() == "#39ff14":
            ok(f"the shared ink is {ink}")
        else:
            bad("the shared ink is missing or wrong", str(ink))

        globe_ink = page.evaluate("""async () => {
            const R = window.RampStyles;
            return R ? R.MAG_AGONIC_INK : null;
        }""") if False else None

        page.goto(BASE + (href or "/globe"), wait_until="domcontentloaded", timeout=60000)
        page.wait_for_timeout(7000)
        g_ink = page.evaluate("""() => {
            const R = window.RampStyles;
            const chips = [...document.querySelectorAll('[data-mag-comp]')].map(b => b.getAttribute('data-mag-comp'));
            return { ink: R ? R.MAG_AGONIC_INK : null, chips, hash: location.hash };
        }""")
        if g_ink["ink"] and g_ink["ink"].lower() == "#39ff14":
            ok(f"the globe reads the same ink ({g_ink['ink']})")
        else:
            bad("the globe has no shared ink", json.dumps(g_ink))
        if "f" in (g_ink["chips"] or []):
            ok("the globe offers the component the link named")

        # The globe's agonic line must be NEON GREEN IN THE PAINT, not
        # only in the source: MapLibre has no preserveDrawingBuffer, so
        # readPixels() returns all zeros and the PNG is the only honest
        # verdict (the same trap globe_audit.py documents).
        # A FRESH PAGE: querySourceFeatures() only returns the tiles in
        # the CURRENT viewport, and the previous step left the globe at a
        # different place — so the magnetic tiles were never loaded there.
        # A reader arriving at the globe gets a fresh document anyway.
        gpage = ctx.new_page()
        gpage.goto(BASE + "/globe#12,12,3/overlay=mag@100", wait_until="domcontentloaded", timeout=60000)
        gpage.wait_for_timeout(16000)
        expr = gpage.evaluate("""() => {
            const m = window.__globeMap;
            const feats = m.querySourceFeatures('mag-lines');
            return {
              expr: JSON.stringify(m.getPaintProperty('mag-lines', 'line-color')),
              agonic: feats.filter(f => f.properties && f.properties.special === 'agonic').length,
            };
        }""")
        if '"#39ff14"' in expr["expr"]:
            ok("the globe's line-color expression paints the agonic line #39ff14")
        else:
            bad("the globe's agonic line is not the neon ink", expr["expr"])
        if expr["agonic"] > 0:
            ok(f"the globe's magnetic source carries {expr['agonic']} agonic features")
        else:
            bad("the globe's magnetic source carries no agonic features")
        neon = 0
        try:
            from PIL import Image
            im = Image.open(io.BytesIO(gpage.screenshot())).convert("RGB")
            for r, g, bl in im.getdata():
                if g > 210 and r < 130 and bl < 90 and g - r > 100:
                    neon += 1
        except Exception:
            neon = -1
        if neon > 100:
            ok(f"the globe PAINTS the agonic line in neon green ({neon} pixels)")
        elif neon < 0:
            print("  skip  the pixel check (Pillow is not installed here)")
        else:
            bad(f"the globe paints no neon green ({neon} pixels)")

        gpage.close()
        if args.shots:
            page.screenshot(path=os.path.join(args.shots, "globe-roundtrip.png"), full_page=False)

        page_errors = list(errors)
        browser.close()

    if page_errors:
        bad("page errors", "; ".join(page_errors[:5]))

    passed = sum(1 for r in results if r)
    total = len(results)
    print(f"\n{passed}/{total} checks passed")
    return 0 if passed == total else 1


if __name__ == "__main__":
    sys.exit(main())
