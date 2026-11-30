#!/usr/bin/env python3
"""Tile self-heal — block the basemap, then prove the sweep restores it.

The owner's ask (2026-11-29): *"clean up these bad tile loading
problem after say 1 min or 2 min"*. Leaflet never retries a dead tile
(`_tileOnError` only swaps in `errorTileUrl`, which is unset), so a
tile that failed — a mirror placeholder, an upstream timeout, an
aborted request — sat there until the reader PANNED. `tile-heal.js`
sweeps every 60 s and re-requests the dead ones.

WHY A NATURAL REPRO IS NOT THE GATE: the failure is intermittent
("sometimes on playwright"). Three instrumented natural runs came back
healthy (0 broken tiles, 0 console errors), so a gate that waited for
it would be a gate that passes by luck. This script MAKES the failure
deterministically:

  1. block `/api/tile/mirror/esri-imagery/**` (the basemap) → every
     basemap tile dies on load — Leaflet reports them, no retry runs;
  2. screenshot A — the broken state (must contain dead tiles, or the
     test proves nothing);
  3. unblock;
  4. wait for the module's own stats (`healed > 0`) AND zero dead
     tiles — the sweep at +60 s does it, no panning;
  5. screenshot B — assert the PIXELS came back too: mean |A−B| over
     the whole frame must be large. A DOM assertion alone would pass
     against a fix that re-marked imgs without fetching (the repo's
     "a gate that passes against broken code" rule).

Service workers are BLOCKED for this run so page.route sees every
tile request (the SW would otherwise answer some of them itself).

Exit 0 = all checks pass. Screenshots: /tmp/opencode/heal_a.png, _b.png.
"""
import json
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

BASE = "https://xyzo.org"
URL = (
    BASE +
    "/#22.2154,89.7075,10/density=max/overlay="
    "population-density-worldpop-1-km@45,rivers-fao-2026@100,rivers@100,"
    "basins@100,wind-gfs@100,isobars@100"
    "/iso=0.1:pressure/isoSrc=auto/wind=particles:speed:25"
    "/rivers=medium/basins=major:black:3"
)
BLOCK = "**/api/tile/mirror/esri-imagery/**"
OUT = Path("/tmp/opencode")

DEAD_JS = """() => {
  const imgs = [...document.querySelectorAll('.leaflet-tile')];
  const dead = imgs.filter(i =>
    i.tagName === 'IMG' && i.complete && i.naturalWidth === 0);
  const ph = imgs.filter(i =>
    i.tagName === 'IMG' && i.naturalWidth === 1 && i.naturalHeight === 1);
  return { total: imgs.length, dead: dead.length, ph: ph.length };
}"""


def check(name, ok, detail=""):
    print(("  PASS  " if ok else "  FAIL  ") + name + (f" — {detail}" if detail else ""))
    return bool(ok)


def mean_diff(a: Path, b: Path) -> float:
    from PIL import Image
    ia = Image.open(a).convert("RGB")
    ib = Image.open(b).convert("RGB")
    pa, pb = ia.load(), ib.load()
    w, h = ia.size
    total = 0
    n = 0
    for y in range(0, h, 4):
        for x in range(0, w, 4):
            ra, ga, ba = pa[x, y]
            rb, gb, bb = pb[x, y]
            total += abs(ra - rb) + abs(ga - gb) + abs(ba - bb)
            n += 3
    return total / max(1, n)


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    results = []
    page_errors = []
    blocked_attempts = {"n": 0}

    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        ctx = browser.new_context(
            viewport={"width": 1440, "height": 900},
            service_workers="block",     # page.route must see every tile
        )
        page = ctx.new_page()
        page.on("pageerror", lambda e: page_errors.append(str(e)[:200]))

        def blocker(route):
            blocked_attempts["n"] += 1
            route.abort()

        page.route(BLOCK, blocker)
        page.goto(URL, wait_until="domcontentloaded", timeout=60000)
        page.wait_for_function("() => !!window._xyzoMap", timeout=30000)

        # the module must be present (index.html's tag, live)
        page.wait_for_function(
            "() => typeof window.__xyzoTileHeal === 'object'", timeout=15000,
            polling=50)
        api0 = page.evaluate("() => window.__xyzoTileHeal.stats()")

        # wait until the basemap really is dead (Leaflet created the
        # imgs and they failed)
        page.wait_for_function(
            """() => {
              const imgs = [...document.querySelectorAll('.leaflet-tile')];
              return imgs.filter(i => i.tagName === 'IMG' && i.complete &&
                                      i.naturalWidth === 0).length >= 5;
            }""", timeout=60000, polling=100)
        dead_a = page.evaluate(DEAD_JS)
        shot_a = OUT / "heal_a.png"
        page.screenshot(path=str(shot_a))
        results.append(check(
            "the blocked basemap really is broken (or the test proves nothing)",
            dead_a["dead"] >= 5,
            f"dead={dead_a['dead']} ph={dead_a['ph']} total={dead_a['total']} "
            f"aborted_by_route={blocked_attempts['n']}"))
        results.append(check(
            "the heal module loaded on the live page",
            api0["sweepMs"] == 60000 and api0["maxTries"] == 3,
            json.dumps(api0)))

        # unblock: the network is healthy again. Nothing else changes —
        # no pan, no zoom, no reload. The SWEEP is what must fix it.
        page.unroute(BLOCK)

        # first sweep is 60 s after the script ran; allow two cycles
        page.wait_for_function(
            """() => {
              const api = window.__xyzoTileHeal;
              if (!api) return false;
              const s = api.stats();
              if (s.healed < 1) return false;
              const imgs = [...document.querySelectorAll('.leaflet-tile')];
              const dead = imgs.filter(i => i.tagName === 'IMG' && i.complete &&
                                            i.naturalWidth === 0).length;
              return dead === 0;
            }""", timeout=180000, polling=500)
        stats = page.evaluate("() => window.__xyzoTileHeal.stats()")
        dead_b = page.evaluate(DEAD_JS)
        # SETTLE before the screenshot: naturalWidth flips the moment the
        # bytes decode, but Leaflet's _tileReady — which runs on the
        # healed img's own load event — sets opacity 0 and fades to 1
        # over 200 ms, and the compositor paints after that. Measured:
        # screenshotting at dead==0 caught opacity ~0 and reported
        # mean |A−B| = 4.0 for a fully restored map; 2 s later the
        # satellite is there (heal_debug.png). A gate must photograph
        # the FINISHED state, not the first instant it becomes true.
        page.wait_for_timeout(2000)
        dead_b2 = page.evaluate(DEAD_JS)
        shot_b = OUT / "heal_b.png"
        page.screenshot(path=str(shot_b))

        results.append(check(
            "the sweep retried the dead tiles (module's own counter)",
            stats["healed"] >= dead_a["dead"],
            f"healed={stats['healed']} sweeps={stats['sweeps']} "
            f"gaveUp={stats['gaveUp']} (dead was {dead_a['dead']})"))
        results.append(check(
            "zero dead tiles remain — without any pan or reload",
            dead_b["dead"] == 0 and dead_b["ph"] == 0 and
            dead_b2["dead"] == 0 and dead_b2["ph"] == 0,
            json.dumps(dead_b) + " after settle: " + json.dumps(dead_b2)))

        diff = mean_diff(shot_a, shot_b)
        results.append(check(
            "THE PIXELS CAME BACK — screenshot A vs B differ (a DOM-only "
            "'fix' would pass the checks above and fail here)",
            diff >= 8.0,
            f"mean |A−B| = {diff:.1f} (0–255 scale)"))

        real_errors = [e for e in page_errors]
        results.append(check("0 page errors", len(real_errors) == 0,
                             "; ".join(real_errors[:3])))

        browser.close()

    passed = sum(1 for r in results if r)
    print(f"\n{passed}/{len(results)} checks passed")
    if passed != len(results):
        print(f"screenshots: {shot_a} {shot_b}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
