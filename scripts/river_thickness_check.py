#!/usr/bin/env python3
"""
The rivers' LINE THICKNESS, end to end on the shipped page.

Owner report (2026-11-30): *"it looks like the river thickness isn't
working after you zoom in i clicked 5x and it shows 1 px"* — with a
link already carrying `rivers=medium:5`.

Two independent halves have to hold, and this drives BOTH:

  1. THE CLIENT must ask for the thickness (tiles carry `w=5` above
     the static-pyramid cut, `/tiles/w5/` below it) and the chips must
     say so.
  2. THE SERVER must honour it. It did not: the API had been running
     since 05:27, before `faoRiversProxy.ts` gained `scaleSld()`, so
     the proxy answered the SAME PNG for `w=1` and `w=5` — measured,
     identical md5. `systemctl restart xyzo-api` is part of deploying
     an api/src change, and this check is what notices if it is missed
     again.

The verdict is a PIXEL COUNT, not a DOM assertion: the same view is
loaded at 1x and at 5x in fresh contexts, every loaded tile of the FAO
pane is drawn to a canvas, and the 5x run must carry substantially more
ink. A page can report weight 5, tick the right chip and fetch the right
URL while the bytes are identical — which is exactly the bug.

Usage:
  python3 scripts/river_thickness_check.py
  python3 scripts/river_thickness_check.py --url http://xyzo.org
"""
from __future__ import annotations

import argparse
import re
import sys

from playwright.sync_api import sync_playwright

URL = "https://xyzo.org"
# The owner's own link, zoom 6 (above the static-pyramid cut, so the
# tiles come from the PROXY — the half that was broken).
HASH = ("#20.8691,80.9253,6/density=max/"
        "overlay=population-density-worldpop-1-km@45,rivers-fao-2026@100,"
        "rivers@100,wind-gfs@100,basins@100,soil-soilgrids@55,"
        "cropland-esa@100,land-cover-esa@20,soil-type-hwsd-v2-2@40/"
        "wind=particles:speed:25/rivers=medium:5/riverwidth=1/"
        "basins=major:black:3")

MEASURE_INK = """
async () => {
  const L = window.FaoRiversLayer;
  const map = L && L._state && L._state.map;
  const pane = map && map.getPane('faoRiverPane');
  if (!pane) return { found: false };
  const imgs = Array.from(pane.querySelectorAll('img.leaflet-tile'))
    .filter(im => im.complete && im.naturalWidth > 1);
  let ink = 0, px = 0;
  for (const im of imgs) {
    try {
      const c = document.createElement('canvas');
      c.width = im.naturalWidth; c.height = im.naturalHeight;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(im, 0, 0);
      const d = ctx.getImageData(0, 0, c.width, c.height).data;
      for (let i = 3; i < d.length; i += 4) { if (d[i] > 8) { ink++; px++; } }
    } catch (_) { /* tainted canvas: skip, the count still says so */ }
  }
  return { found: true, tiles: imgs.length, ink };
}
"""


def log(msg: str) -> None:
    print(f"[river-thickness] {msg}", flush=True)


def run(base: str, weight: int) -> dict:
    """One fresh load at one thickness. Returns what it measured."""
    out: dict = {"weight": weight, "errors": []}
    # The same link, with only the FAO thickness changed — the NE
    # thickness stays at the owner's 1x so the two runs differ in
    # exactly one thing.
    h = re.sub(r"rivers=medium:\d+", f"rivers=medium:{weight}", HASH)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(args=["--no-sandbox"])
        page = browser.new_page(viewport={"width": 1400, "height": 900})
        page.on("console", lambda m: out["errors"].append(m.text)
                if m.type == "error" else None)
        page.on("request", lambda r: out.setdefault("urls", []).append(r.url)
                if "/api/tile/fao-rivers" in r.url or
                "/data/rivers/fao/tiles/" in r.url else None)

        log(f"loading at {weight}x …")
        page.goto(base + "/" + h, wait_until="domcontentloaded")
        page.wait_for_timeout(12000)

        out["state"] = page.evaluate("""() => {
            const FR = window.FaoRiversLayer, RL = window.RiverLayer;
            const pressed = sel => Array.from(document.querySelectorAll(sel))
              .filter(b => b.getAttribute('aria-pressed') === 'true')
              .map(b => b.textContent.trim());
            return {
              fao: FR && FR.getWeight && FR.getWeight(),
              ne: RL && RL.getWeight && RL.getWeight(),
              stored: localStorage.getItem('xyzo.faoRivers.weight'),
              faoPressed: pressed('.fao-river-weight-btn'),
              nePressed: pressed('.river-weight-btn'),
            };
        }""")

        # Wait for tiles to finish arriving, then measure.
        for _ in range(6):
            page.wait_for_timeout(3000)
            m = page.evaluate(MEASURE_INK)
            if m.get("found") and m.get("tiles", 0) >= 6:
                break
        out["ink"] = m
        page.screenshot(path=f"/tmp/river-thickness-{weight}x.png")
        browser.close()
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", default=URL)
    args = ap.parse_args()

    failures: list[str] = []
    runs = {}
    for w in (1, 5):
        runs[w] = run(args.url, w)
        s, ink = runs[w]["state"], runs[w]["ink"]
        log(f"{w}x: layer says {s.get('fao')}, chip pressed "
            f"{s.get('faoPressed')}, stored {s.get('stored')}, "
            f"NE {s.get('ne')}x pressed {s.get('nePressed')}, "
            f"tiles {ink.get('tiles')}, ink {ink.get('ink')}")

        if s.get("fao") != w:
            failures.append(f"at {w}x the layer reports {s.get('fao')}")
        if s.get("faoPressed") != [f"{w}\u00d7"]:
            failures.append(f"at {w}x the pressed chip is {s.get('faoPressed')}")

        urls = runs[w].get("urls", [])
        with_w = [u for u in urls if "w=" in u or "/tiles/w" in u]
        if w == 5 and not any("w=5" in u or "/tiles/w5/" in u for u in urls):
            failures.append("no tile was requested at the 5x thickness")
        if w == 1 and with_w:
            # The default omits the parameter — every tile already
            # cached must stay valid.
            bad = [u for u in with_w if "w=1" in u or "/tiles/w1/" in u]
            if bad:
                failures.append(f"the default should not carry a weight: {bad[0]}")
        if runs[w]["errors"]:
            failures.append(f"{w}x console errors: {runs[w]['errors'][:3]}")

    ink1 = runs[1].get("ink", {}).get("ink") or 0
    ink5 = runs[5].get("ink", {}).get("ink") or 0
    log(f"ink 1x = {ink1}, 5x = {ink5} "
        f"({(ink5 / ink1 if ink1 else 0):.2f}x)")
    if not ink1 or not ink5:
        failures.append(f"nothing was measured (1x={ink1}, 5x={ink5})")
    elif ink5 < ink1 * 1.4:
        failures.append(
            f"5x carries only {ink5 / ink1:.2f}x the ink of 1x — "
            "the tiles are not actually thicker")

    print()
    if failures:
        for f in failures:
            print(f"FAIL: {f}")
        print(f"\n{len(failures)} failure(s)")
        return 1
    print("all checks passed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
