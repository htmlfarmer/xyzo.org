"""Playwright end-to-end: do 2D and 3D actually show the SAME map?

Run: python3 scripts/globe_settings_parity_check.py [--shots DIR]

Three settings used to diverge between the views. Each one is checked
against the LIVE page here, because a source-shape test passes against
code that reads correctly and renders wrong:

  1. SOIL PROPERTY — the flat map opens on wrb (soil-layer.js
     defaultProp), the globe hardcoded the TEXTURE pyramid, so the same
     link opened on two different soil maps.
  2. BASIN OUTLINE WIDTH — the flat map offers 1/3/5/10 px persisted in
     xyzo.basinWeight; the globe hardcoded 0.8 px and never read the
     store, so thickening the basins in 2D changed nothing in 3D.
  3. BASIN COLOUR — the globe READ xyzo.basinScheme but had no
     selector, so a reader could not change it from 3D at all.

The assertion for (1) and (2) reads the paint OFF THE LIVE MAPLIBRE
INSTANCE (window.__globeMap), not the source: that is the only way to
tell "the code says wrb" from "the tiles are wrb".

Exit code 0 only if every assertion holds.
"""
import argparse
import os
import sys
from playwright.sync_api import sync_playwright

BASE = "https://xyzo.org"
FLAT = f"{BASE}/"
GLOBE = f"{BASE}/globe"

FLAT_HASH = "#-7.7763,-55.1953,5/overlay=basins@100,soil-soilgrids@65"


def fail(msg, errors):
    print(f"  FAIL  {msg}")
    for e in errors[:8]:
        print(f"        {e}")
    return False


def ok(msg):
    print(f"  ok    {msg}")
    return True


def active_chip(page, group_label, selector=None):
    """The label of the pressed chip in a named chip group.

    `selector` narrows to one KIND of chip: the basin group carries the
    colour dots AND the width chips, and the first pressed button in it
    is always a colour — so without this the width check reads "blue".
    """
    return page.evaluate(
        """([label, sel]) => {
           const g = [...document.querySelectorAll("[role=group]")]
             .find(e => e.getAttribute("aria-label") === label);
           if (!g) return null;
           const b = g.querySelector(sel ||
             "button.active, button[aria-pressed=true]");
           if (!b) return null;
           return (b.textContent || "").trim() || b.dataset.prop ||
                  b.dataset.basinScheme || b.dataset.basinWeight || null;
        }"""
        , [group_label, selector])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--shots", default=None)
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args()
    if args.shots:
        os.makedirs(args.shots, exist_ok=True)

    checks = []

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        ctx = browser.new_context(
            ignore_https_errors=True, viewport={"width": 1440, "height": 900})
        page = ctx.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))

        # ── a FRESH profile: nothing stored on either side ──────────
        page.goto(GLOBE + "#-7.7763,-55.1953,5/overlay=soil@65,basins@100",
                  wait_until="domcontentloaded")
        page.wait_for_timeout(6000)

        # 1. The soil default is wrb on a fresh profile.
        chip = active_chip(page, "Soil property")
        checks.append((
            "fresh globe opens soil on wrb, not texture",
            chip == "wrb",
            f"active soil chip = {chip!r}"))

        # …and the tiles the LIVE source was built from are wrb.
        tiles = page.evaluate(
            """() => {
               const m = window.__globeMap;
               if (!m) return null;
               const s = m.getSource("soil");
               return s && s.serialize ?
                 JSON.stringify(s.serialize().tiles) : null;
            }"""
        )
        checks.append((
            "the live soil source serves the wrb pyramid",
            bool(tiles) and "soil/wrb/tiles" in tiles and
            "soil/texture/tiles" not in tiles,
            f"tiles = {tiles}"))

        # 2. The basin width chips exist and 1 px is pressed by default.
        #    Narrowed to the WIDTH chips: the group also holds the colour
        #    dots, whose first pressed button is always a colour.
        wchip = active_chip(page, "Basin colour and outline",
                            "[data-basin-weight]")
        checks.append((
            "fresh globe offers the basin width chips (1 px default)",
            wchip == "1 px",
            f"active basin chip = {wchip!r}"))

        # …and the LIVE line layer carries that width.
        width = page.evaluate(
            """() => {
               const m = window.__globeMap;
               if (!m || !m.getLayer("basins-line")) return null;
               return m.getPaintProperty("basins-line", "line-width");
            }"""
        )
        checks.append((
            "the live basin outline is 1 px, not the old 0.8 hairline",
            width == 1,
            f"line-width = {width!r}"))

        # 3. A width chosen HERE is written to the FLAT map's store…
        page.click('[data-basin-weight="10"]')
        page.wait_for_timeout(400)
        stored_w = page.evaluate('() => localStorage.getItem("xyzo.basinWeight")')
        live_w = page.evaluate(
            """() => window.__globeMap.getPaintProperty(
                 "basins-line", "line-width")"""
        )
        checks.append((
            "picking 10 px writes xyzo.basinWeight AND repaints live",
            stored_w == "10" and live_w == 10,
            f"store = {stored_w!r}, live line-width = {live_w!r}"))

        # …and a colour chosen HERE reaches the flat map's store too.
        page.click('[data-basin-scheme="black"]')
        page.wait_for_timeout(400)
        stored_s = page.evaluate('() => localStorage.getItem("xyzo.basinScheme")')
        live_c = page.evaluate(
            """() => window.__globeMap.getPaintProperty(
                 "basins-line", "line-color")"""
        )
        # MapLibre hands back the `match` EXPRESSION, so it arrives here
        # as a list, not a string. The assertion is that the black
        # scheme's own river colour is in it — i.e. the repaint really
        # took, rather than the old sky-blue still being served.
        flat = str(live_c)
        checks.append((
            "picking black writes xyzo.basinScheme AND repaints live",
            stored_s == "black" and "#0a0a0a" in flat,
            f"store = {stored_s!r}, line-color = {flat}"))

        # 4. THE ROUND TRIP: set the soil property on the FLAT map,
        #    then confirm the globe follows it.
        page.goto(FLAT + FLAT_HASH, wait_until="domcontentloaded")
        page.wait_for_timeout(6000)
        page.evaluate('() => localStorage.setItem("xyzo.soilProp", "clay")')
        page.evaluate('() => localStorage.setItem("xyzo.basinWeight", "5")')
        page.reload(wait_until="domcontentloaded")
        page.wait_for_timeout(5000)

        page.goto(GLOBE + "#-7.7763,-55.1953,5/overlay=soil@65,basins@100",
                  wait_until="domcontentloaded")
        page.wait_for_timeout(6000)

        chip2 = active_chip(page, "Soil property")
        tiles2 = page.evaluate(
            """() => {
               const m = window.__globeMap;
               const s = m && m.getSource("soil");
               return s && s.serialize ?
                 JSON.stringify(s.serialize().tiles) : null;
            }"""
        )
        checks.append((
            "a soil property set on the 2D map is what the 3D map draws",
            chip2 == "clay" and bool(tiles2) and "soil/clay/tiles" in tiles2,
            f"chip = {chip2!r}, tiles = {tiles2}"))

        width2 = page.evaluate(
            """() => window.__globeMap.getPaintProperty(
                 "basins-line", "line-width")"""
        )
        checks.append((
            "a basin width set on the 2D map is what the 3D map draws",
            width2 == 5,
            f"line-width = {width2!r}"))

        # 5. THE OTHER DIRECTION: a property set in 3D reaches 2D.
        page.click('[data-prop="soc"]')
        page.wait_for_timeout(400)
        back = page.evaluate('() => localStorage.getItem("xyzo.soilProp")')
        checks.append((
            "a soil property set in 3D is written for the 2D map",
            back == "soc",
            f"xyzo.soilProp = {back!r}"))

        if args.shots:
            page.screenshot(path=os.path.join(args.shots, "globe-parity.png"))

        checks.append((
            "no uncaught page errors",
            not errors,
            "; ".join(errors[:3])))

        ctx.close()
        browser.close()

    passed = sum(1 for _, good, _ in checks if good)
    print(f"\nglobe settings parity: {passed}/{len(checks)}")
    for name, good, detail in checks:
        print(f"  {'ok  ' if good else 'FAIL'}  {name}")
        if not good:
            print(f"          {detail}")

    if args.json:
        import json
        print(json.dumps([{"check": n, "ok": bool(g), "detail": d}
                           for n, g, d in checks], indent=2))

    return 0 if passed == len(checks) else 1


if __name__ == "__main__":
    sys.exit(main())
