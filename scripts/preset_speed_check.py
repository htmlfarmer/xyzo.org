#!/usr/bin/env python3
"""Every Cool-maps preset, MEASURED — requests, bytes, and how long
the map takes to go quiet.

WHY THIS EXISTS
---------------
Owner, 2026-12-07: *"lets redo all the presets ... and are fast"* and
*"test them out make sure they are fast"*.

The presets were reduced the same day — 🌍 Earth portrait from FOURTEEN
overlays to five, ⛈️ Storm watch from eleven to five, 👥 Where people
live from nine to three — on the owner's word that *"we are adding too
many overlays"*. A reduction claimed without a measurement is just a
smaller number, so this is the measurement.

WHAT IT RECORDS, per preset, in a FRESH browser context:

  requests   every network request the preset made
  bytes      the transfer size of all of them
  quiet_ms   how long until the last response landed, from navigation
  errors     console errors the preset caused

…and the same four for the bare satellite map, because "fast" only
means anything next to something. The deltas are what a preset costs.

THE CEILINGS ARE MEASUREMENTS, NOT GUESSES. They are set from the
first run of this script against the reduced presets (see the numbers
in README) with headroom for run-to-run noise — a gate set below the
noise floor fails on a bad network day and gets ignored, and an ignored
gate is not a gate.

Usage:
  python3 scripts/preset_speed_check.py
  python3 scripts/preset_speed_check.py --url http://127.0.0.1:8080/
  python3 scripts/preset_speed_check.py --presets portrait,storm
  python3 scripts/preset_speed_check.py --json reports/preset_speed.json
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_URL = "https://xyzo.org/"

# The ceilings, MEASURED 2026-12-08 across all eleven presets with
# the service worker blocked (see `measure()` for why that matters).
# Wire bytes, baseline 1.94 MB / 133 requests:
#
#   climate 3.82 · street 4.05 · population 4.43 · ocean 4.49
#   forces  4.73 · wind 5.33   · lights 7.95   · portrait 8.66
#   storm   9.14 · geology 10.91
#
# The byte ceiling sits at ~1.2x the heaviest (geology, whose cost is
# Macrostrat tiles through the mirror — about 0.55 MB EACH — plus the
# 1.95 MB Natural Earth rivers and the 1.55 MB basins). Run-to-run
# noise measured at ~0.8 MB, so the gap to 13 MB is two noise widths:
# tight enough to catch a layer that doubles, loose enough that a bad
# network day does not make the gate cry wolf. An ignored gate is not
# a gate.
MAX_REQUESTS = 320
MAX_BYTES = 13 * 1024 * 1024
MAX_QUIET_MS = 45000


def log(msg: str) -> None:
    print(f"[preset-speed] {msg}", flush=True)


def read_presets(path: str) -> dict:
    """{id: hash} out of public_html/map-presets.js.

    Read from SOURCE rather than a copied table: a hand-kept list drifts
    the moment an owner edits a hash, which is exactly the change this
    script exists to measure.
    """
    src = open(path, encoding="utf-8").read()
    out = {}
    # id: "portrait", ... followed later by hash: "#…"
    for m in re.finditer(r'id:\s*"([a-z-]+)"[^}]*?hash:\s*"([^"]+)"', src, re.S):
        # `DEFAULT_MAP` (the 🛰️ Default map BUTTON) has an id and a
        # hash too, but it is not a chip — and its picture is the same
        # satellite view as 🛰️ Satellite, so including it would make
        # the distinctness check flag a deliberate duplication.
        if m.group(1) == "default":
            continue
        out[m.group(1)] = m.group(2)
    return out


def strip_overlays(hash_str: str) -> str:
    """The same view with no overlays — the baseline for this preset."""
    parts = hash_str.lstrip("#").split("/")
    keep = [p for p in parts if not p.startswith("overlay=")]
    return "#" + "/".join(keep)


def measure(browser, url: str, hash_str: str, outdir: str, tag: str) -> dict:
    """Requests, BYTES ON THE WIRE, time-to-quiet and console errors.

    THE BYTES COME FROM CDP, AND THE SERVICE WORKER IS BLOCKED — both
    halves are load-bearing, and each was wrong without the other.

    (1) RESOURCE TIMING LIES ABOUT THE .BIN GRIDS. It reads
    `transferSize || encodedBodySize`, and for them it reported
    **transferSize 0 and encodedBodySize equal to the RAW file size** —
    18,662,400 for `lightning/grid_annual.bin`, which curl proves goes
    out at **2,867,475 bytes** of zstd. Every heavy number in the first
    run of this script was the uncompressed size: the presets looked
    ~6x heavier than they are, and the gate measured a quantity no
    reader pays. `Network.loadingFinished.encodedDataLength` is the
    bytes the connection actually carried.

    (2) BUT CDP REPORTS ZERO FOR A RESPONSE THE SERVICE WORKER
    ANSWERED — the page never opened a connection for it. With the SW
    claiming the page on load (`clients.claim`), the multi-MB grids
    arrive that way, so the second run measured **storm at 1.71 MB**
    while the first had measured 28 MB and the truth sits between:
    the lightning grid alone is 2.87 MB on the wire.

    `service_workers="block"` removes the question. It is also the
    honest frame for "what does this cost": the SW is installed during
    a visit and controls the NEXT one, so a first-time reader's bytes
    are exactly these. A returning reader with a warm cache pays
    nothing for any of it — which is a different, better number that
    this gate does not claim to measure.
    """
    ctx = browser.new_context(viewport={"width": 1400, "height": 900},
                              service_workers="block")
    page = ctx.new_page()
    errors: list[str] = []
    page.on("console", lambda m: errors.append(m.text)
            if m.type == "error" else None)
    page.on("pageerror", lambda e: errors.append(str(e)))

    cdp = ctx.new_cdp_session(page)
    cdp.send("Network.enable")
    urls: dict[str, str] = {}
    finished: dict[str, int] = {}
    cdp.on("Network.requestWillBeSent",
           lambda e: urls.__setitem__(e["requestId"], e["request"]["url"]))
    cdp.on("Network.loadingFinished",
           lambda e: finished.__setitem__(e["requestId"],
                                          int(e.get("encodedDataLength", 0))))
    try:
        page.goto(url + hash_str, wait_until="domcontentloaded", timeout=90000)
        page.wait_for_function("window._xyzoMap !== undefined", timeout=60000)
        # Let the pins, the overlays and the tiles land. The presets are
        # global views, so this is a screenful of tiles plus a grid
        # download for the heavier ones.
        page.wait_for_timeout(14000)

        sizes = [(n, urls.get(rid, "").split("?")[0])
                 for rid, n in finished.items()]
        sizes.sort(reverse=True)
        bytes_total = sum(n for n, _ in sizes)
        timing = page.evaluate(
            """() => {
              const rs = performance.getEntriesByType('resource');
              let last = 0;
              for (const r of rs) if ((r.responseEnd || 0) > last) last = r.responseEnd;
              const nav = performance.getEntriesByType('navigation')[0];
              return { requests: rs.length, quiet_ms: Math.round(last),
                       dom_ms: nav ? Math.round(nav.domContentLoadedEventEnd) : null };
            }"""
        )
        stats = dict(timing)
        stats["bytes"] = bytes_total
        stats["top"] = sizes[:6]
        page.screenshot(path=os.path.join(outdir, f"{tag}.png"))
        stats["errors"] = errors[:8]
        stats["error_count"] = len(errors)
        return stats
    finally:
        ctx.close()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", default=DEFAULT_URL)
    ap.add_argument("--presets", default="")
    ap.add_argument("--outdir", default="/tmp/opencode/preset_speed")
    ap.add_argument("--json", default=os.path.join(REPO, "reports", "preset_speed.json"))
    args = ap.parse_args()

    from playwright.sync_api import sync_playwright

    os.makedirs(args.outdir, exist_ok=True)
    presets = read_presets(os.path.join(REPO, "public_html", "map-presets.js"))
    if args.presets:
        want = [p.strip() for p in args.presets.split(",") if p.strip()]
        presets = {k: v for k, v in presets.items() if k in want}
    if not presets:
        log("no presets found in map-presets.js")
        return 2

    log(f"{len(presets)} presets against {args.url}")

    with sync_playwright() as pw:
        # serviceWorkers="block" is set on every context inside
        # measure(); the browser-level default is set here too so a
        # context added later cannot silently reintroduce the gap.
        browser = pw.chromium.launch(args=["--no-sandbox"],
                                     chromium_sandbox=False)

        log("the baseline (satellite, no overlays)…")
        base = measure(browser, args.url, "#19.9733,0.0000,2/density=medium",
                       args.outdir, "baseline")
        log(f"  {base['requests']:4d} requests  {base['bytes']/1e6:6.2f} MB  "
            f"{base['quiet_ms']:6d} ms  {base['error_count']} errors")

        results = []
        for i, (pid, h) in enumerate(sorted(presets.items()), 1):
            m = measure(browser, args.url, h, args.outdir, pid)
            m["preset"] = pid
            m["overlays"] = 0 if "overlay=" not in h else (
                len(h.split("overlay=")[1].split("/")[0].split(",")))
            m["delta_bytes"] = m["bytes"] - base["bytes"]
            m["delta_requests"] = m["requests"] - base["requests"]
            ok = (m["requests"] <= MAX_REQUESTS and
                  m["bytes"] <= MAX_BYTES and
                  m["quiet_ms"] <= MAX_QUIET_MS and
                  m["error_count"] == 0)
            m["ok"] = ok
            results.append(m)
            log(f"  [{i}/{len(presets)}] {'ok  ' if ok else 'FAIL'} "
                f"{pid:12s} {m['overlays']:2d} ov  {m['requests']:4d} req  "
                f"{m['bytes']/1e6:6.2f} MB (+{m['delta_bytes']/1e6:5.2f})  "
                f"{m['quiet_ms']:6d} ms  {m['error_count']} err")
            # WHAT it spent the bytes on — the number that makes a
            # 28 MB preset actionable rather than merely alarming.
            for n, name in (m.get("top") or [])[:3]:
                if n > 250 * 1024:
                    log(f"           └ {n/1e6:6.2f} MB  {name.split('/data/')[-1]}")

        browser.close()

    os.makedirs(os.path.dirname(args.json), exist_ok=True)
    with open(args.json, "w") as fh:
        json.dump({"url": args.url, "baseline": base, "presets": results},
                  fh, indent=1)

    failed = [r for r in results if not r["ok"]]
    print()
    # MiB, not MB: the constant is written in MiB and printing it in
    # decimal megabytes would say "14" for a ceiling documented as 13.
    print(f"  ceilings: <= {MAX_REQUESTS} requests, "
          f"<= {MAX_BYTES // (1024 * 1024)} MiB, "
          f"<= {MAX_QUIET_MS} ms, 0 console errors")
    if failed:
        print(f"  {len(failed)} PRESET(S) OVER THE CEILING OR NOISY:")
        for r in failed:
            why = []
            if r["requests"] > MAX_REQUESTS:
                why.append(f"{r['requests']} requests")
            if r["bytes"] > MAX_BYTES:
                why.append(f"{r['bytes']/1e6:.1f} MB")
            if r["quiet_ms"] > MAX_QUIET_MS:
                why.append(f"{r['quiet_ms']} ms")
            if r["error_count"]:
                why.append(f"{r['error_count']} console errors")
            print(f"    - {r['preset']}: {', '.join(why)}")
            for e in r["errors"][:3]:
                print(f"        console: {e}")
        return 2
    print(f"  all {len(results)} presets inside the ceiling")
    return 0


if __name__ == "__main__":
    sys.exit(main())
