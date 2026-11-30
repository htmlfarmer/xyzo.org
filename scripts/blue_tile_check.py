#!/usr/bin/env python3
"""Blue tiles after 1–2 minutes — reproduce and identify what paints them.

Owner report (2026-11-29): on a heavy overlay link, "bad tile loading
after say 1 min or 2 min … we see blue tiles sometimes on playwright":

  https://xyzo.org/#22.2154,89.7075,10/density=max/overlay=population-density-worldpop-1-km@45,rivers-fao-2026@100,rivers@100,basins@100,wind-gfs@100,isobars@100/iso=0.1:pressure/isoSrc=auto/wind=particles:speed:25/rivers=medium/basins=major:black:3

"Blue" has exactly two candidates on this page and the probe must tell
them apart:

  1. the page BACKGROUND (#0b0f14 — a dark navy-tinted near-black)
     showing through DEAD tiles: every raster failure in this stack is
     answered with a 1×1 TRANSPARENT PNG (the house rule), so a tile
     whose request failed shows whatever is under the tile pane —
     `#map` has no background of its own, so it is `--bg`;
  2. the WorldPop tiles themselves, which FAO publishes PRE-COLOURED
     blue → purple → warm (blue = the low end).

The probe therefore:
  * screenshots the live page at 15/45/75/105/135/165 s;
  * classifies blue pixels in each shot (bright blue vs dark navy),
    clusters them and reports the biggest cluster's centroid + RGB;
  * records EVERY /api/tile/ response with its X-Tile-Mirror header —
    `placeholder; rate_limited`, `placeholder; upstream_error` etc. is
    the server telling us WHY a tile is dead;
  * records every >=400 response and every requestfailed;
  * at the end, probes the page: broken <img> counts, the computed
    --bg and #map background, and (from the last shot's biggest blue
    cluster) document.elementFromPoint() — the element actually
    painting blue.

Exit 0 = ran (this is a diagnostic, not a gate — the gate lands with
the fix). Screenshots go to /tmp/opencode/blue_t*.png.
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
OUT = Path("/tmp/opencode")
SHOTS = [15, 45, 75, 105, 135, 165]   # seconds — the report says 1–2 min


def analyse(png: Path):
    """Blue clusters in a screenshot → (bright, dark, clusters)."""
    from PIL import Image
    im = Image.open(png).convert("RGB")
    w, h = im.size
    px = im.load()
    step = 8                      # 8 px cells → a manageable grid
    cells = {}
    for cy in range(0, h // step):
        for cx in range(0, w // step):
            bright = dark = 0
            for y in range(cy * step, cy * step + step, 2):
                for x in range(cx * step, cx * step + step, 2):
                    r, g, b = px[x, y]
                    if b > 80 and b > r + 40 and b > g + 30:
                        bright += 1
                    elif b >= r and b >= g and (r + g + b) < 90:
                        dark += 1
            n = (step // 2) * (step // 2)
            if bright > n * 0.6:
                cells[(cx, cy)] = ("B", bright)
            elif dark > n * 0.6:
                cells[(cx, cy)] = ("D", dark)
    # flood-fill clusters
    seen, clusters = set(), []
    for c in list(cells):
        if c in seen:
            continue
        stack, comp = [c], []
        seen.add(c)
        while stack:
            k = stack.pop()
            comp.append(k)
            for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                n = (k[0] + dx, k[1] + dy)
                if n in cells and n not in seen:
                    seen.add(n)
                    stack.append(n)
        clusters.append(comp)
    clusters.sort(key=len, reverse=True)
    out = []
    for comp in clusters[:3]:
        kind = cells[comp[0]][0]
        n = len(comp)
        cx = int(sum(k[0] for k in comp) / n * step + step // 2)
        cy = int(sum(k[1] for k in comp) / n * step + step // 2)
        cx, cy = max(0, min(cx, w - 1)), max(0, min(cy, h - 1))
        rgb = px[cx, cy]
        xs = [k[0] * step for k in comp]
        ys = [k[1] * step for k in comp]
        out.append({"kind": kind, "cells": n,
                    "centroid": [cx, cy], "rgb": rgb,
                    "bbox": [min(xs), min(ys), max(xs), max(ys)]})
    nb = sum(1 for k in cells if cells[k][0] == "B")
    nd = sum(1 for k in cells if cells[k][0] == "D")
    return {"bright_cells": nb, "dark_cells": nd, "clusters": out,
            "size": [w, h]}


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    tile_resp, bad, failed, perr = [], [], [], []

    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        ctx = browser.new_context(viewport={"width": 1440, "height": 900})
        page = ctx.new_page()
        page.on("response", lambda r: _resp(r, tile_resp, bad))
        page.on("requestfailed",
                lambda r: failed.append(f"{r.url[:130]} "
                                        f"{r.failure or ''}"))
        page.on("pageerror", lambda e: perr.append(str(e)[:200]))

        page.goto(URL, wait_until="domcontentloaded", timeout=60000)
        page.wait_for_function("() => !!window._xyzoMap", timeout=30000)
        # count tile successes/failures from Leaflet's own events
        page.evaluate("""() => {
          const m = window._xyzoMap;
          window.__tl = { ok: 0, err: [] };
          m.eachLayer(l => {
            if (typeof l.getTileUrl !== 'function') return;
            l.on('tileload', () => window.__tl.ok++);
            l.on('tileerror', e => window.__tl.err.push(
              String(e.url || '').slice(0, 120)));
          });
        }""")

        import time
        t0 = time.time()
        shots = []
        for s in SHOTS:
            remain = s - (time.time() - t0)
            if remain > 0:
                page.wait_for_timeout(int(remain * 1000))
            png = OUT / f"blue_t{s}.png"
            page.screenshot(path=str(png))
            a = analyse(png)
            shots.append({"t": s, **a})
            print(f"t={s:3d}s  bright={a['bright_cells']:5d} "
                  f"dark={a['dark_cells']:5d}  "
                  f"top={json.dumps(a['clusters'][:1])}")

        # ── what is actually on the page at the end ──
        probe = page.evaluate("""() => {
          const cs = getComputedStyle(document.documentElement);
          const mapEl = document.getElementById('map');
          const imgs = [...document.querySelectorAll('img')];
          const broken = imgs.filter(i => i.complete && i.naturalWidth === 0);
          const tileImgs = imgs.filter(i => i.src.includes('/api/tile'));
          return {
            bgVar: cs.getPropertyValue('--bg').trim(),
            mapBg: mapEl ? getComputedStyle(mapEl).backgroundColor : null,
            imgs: imgs.length,
            brokenCount: broken.length,
            brokenSample: broken.slice(0, 6).map(i => i.src.slice(0, 130)),
            tileImgs: tileImgs.length,
            tileSample: tileImgs.slice(0, 6).map(
              i => ({ src: i.src.slice(0, 130), nw: i.naturalWidth })),
            leaflet: window.__tl || null,
          };
        }""")

        # element painting the biggest blue cluster of the last shot
        last = shots[-1]["clusters"][:1]
        at = None
        if last:
            cx, cy = last[0]["centroid"]
            at = page.evaluate("""([x, y]) => {
              const el = document.elementFromPoint(x, y);
              if (!el) return null;
              const chain = [];
              let n = el;
              while (n && n !== document.body && chain.length < 6) {
                chain.push(n.tagName + (n.className && typeof n.className === 'string'
                  ? '.' + n.className.split(' ').slice(0, 2).join('.') : '')
                  + (n.id ? '#' + n.id : ''));
                n = n.parentElement;
              }
              return chain;
            }""", [cx, cy])

        browser.close()

    print("\n=== tile responses (X-Tile-Mirror = the server's own reason) ===")
    mirrors = {}
    for r in tile_resp:
        key = (r["status"], r["mirror"])
        mirrors[key] = mirrors.get(key, 0) + 1
    for (st, m), n in sorted(mirrors.items(), key=lambda kv: -kv[1]):
        print(f"  {n:4d}  status={st}  X-Tile-Mirror={m}")
    print("=== >=400 ===")
    for b in bad[:15]:
        print("  " + b)
    print("=== requestfailed ===")
    for f in failed[:15]:
        print("  " + f)
    print("=== page errors ===")
    for e in perr[:5]:
        print("  " + e)
    print("=== page probe ===")
    print(json.dumps(probe, indent=2))
    print("=== element under the biggest blue cluster ===")
    print(json.dumps(at, indent=2))
    print("=== shots ===")
    print(json.dumps(shots, indent=1))
    return 0


def _resp(r, tile_resp, bad):
    u = r.url
    try:
        if "/api/tile/" in u:
            h = r.headers
            tile_resp.append({"status": r.status,
                              "mirror": h.get("x-tile-mirror", "-"),
                              "url": u[:130]})
        if r.status >= 400:
            bad.append(f"{r.status} {u[:130]}")
    except Exception:
        pass


if __name__ == "__main__":
    sys.exit(main())
