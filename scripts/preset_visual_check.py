#!/usr/bin/env python3
"""Every Cool-maps preset, LOOKED AT — does it paint, is the opacity
the hash promised, and are the chips actually different maps?

WHY THIS EXISTS
---------------
Owner, 2026-12-07: *"we might need to also test opacity and other
details and make sure they all look nice"*.

The presets were reduced to minimal seeds the same day (🌍 Earth
portrait 14 → 5 overlays, ⛈️ Storm watch 11 → 5, 👥 Where people live
9 → 3). Fewer layers at opacities tuned for a fourteen-layer stack is
exactly the kind of change that looks fine in the source and reads as
a flat wash on screen — so the check is a SCREENSHOT, not a grep.

FOUR CHECKS, each with a failure mode a source-shape test cannot see:

  1. PAINTS.     The preset's screenshot differs from the same view
                 with no overlays. A layer that switched on and drew
                 nothing is invisible to every other gate.
  2. OPACITY.    Every overlay the hash names is CHECKED in the layers
                 dropdown and its slider reads the hash's own number.
                 Read from the live DOM after the map has applied the
                 view — not from localStorage, which holds the reader's
                 PREFERENCE and deliberately does not record a link's
                 view opacities.
  3. NOT FLAT.   The picture's luminance spread has to clear a floor.
                 A wash opaque enough to bury the basemap collapses
                 the contrast, and "the map is one colour" is not
                 something a diff against a baseline catches (the diff
                 would be enormous).
  4. DISTINCT.   Two chips that render the same picture are one chip
                 with a typo in it. This is what caught 🧭 Hidden forces
                 and 🪨 Geological, which differed by a single slug —
                 and "geology" and "geology-macrostrat" are the same
                 layer, so the real difference was soil alone.

Usage:
  python3 scripts/preset_visual_check.py
  python3 scripts/preset_visual_check.py --url http://127.0.0.1:8080/
  python3 scripts/preset_visual_check.py --presets portrait,geology
  python3 scripts/preset_visual_check.py --outdir /tmp/shots
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_URL = "https://xyzo.org/"

# A layer that changes fewer than this fraction of the screen has not
# painted. One pixel in 2,000 — far below any real overlay, far above
# the antialiasing noise of two identical screenshots. Same bound the
# overlay paint gate uses, for the same reason.
MIN_DELTA = 0.0005

# The luminance spread a preset must keep. Below this the picture is
# effectively one flat colour. Set from the measured run: the flattest
# real preset (🛰️ Satellite, which is the bare basemap) sits well
# above it, and a wash that buried the map would sit below.
MIN_LUM_STD = 12.0

# Two presets this close together at the SAME view are the same map.
MAX_PAIR_OVERLAP = 0.985


def log(msg: str) -> None:
    print(f"[preset-visual] {msg}", flush=True)


def read_presets(path: str) -> dict:
    """{id: {hash, name, desc}} out of public_html/map-presets.js.

    Read from SOURCE, not a copied table — a hand-kept list drifts the
    moment an owner edits a hash.
    """
    src = open(path, encoding="utf-8").read()
    out = {}
    for m in re.finditer(
        r'id:\s*"([a-z-]+)"[^}]*?name:\s*"([^"]+)"[^}]*?desc:\s*"([^"]+)"'
        r'[^}]*?hash:\s*"([^"]+)"', src, re.S):
        # `DEFAULT_MAP` is a BUTTON, not a chip, and its picture is the
        # same satellite view as 🛰️ Satellite — see preset_speed_check.
        if m.group(1) == "default":
            continue
        out[m.group(1)] = {"name": m.group(2), "desc": m.group(3),
                           "hash": m.group(4)}
    return out


def overlay_slugs(hash_str: str) -> list[str]:
    if "overlay=" not in hash_str:
        return []
    seg = hash_str.split("overlay=")[1].split("/")[0]
    return [e.split("@")[0] for e in seg.split(",") if e]


def without_overlays(hash_str: str) -> str:
    parts = hash_str.lstrip("#").split("/")
    return "#" + "/".join(p for p in parts if not p.startswith("overlay="))


def watch(page) -> list[str]:
    """Attach the listeners ONCE and return the error list.

    Registering inside `load()` looked tidy and double-counted: the
    second navigation on the same page fired the FIRST call's listener
    too, so one real error was reported twice and a preset could fail
    the zero-errors gate for a single console line.

    HTTP failures are captured from the RESPONSE as well as from the
    console, because the console only says *"Failed to load resource:
    the server responded with a status of 400"* and nothing about which
    resource — a gate that fails without naming the URL sends the next
    person to re-run it and hope. The URL is appended in brackets.
    """
    errors: list[str] = []
    telemetry: list[str] = []
    seen: set[str] = set()

    def note(msg: str, bucket: list[str]) -> None:
        if msg not in seen:
            seen.add(msg)
            bucket.append(msg)

    # The console's "Failed to load resource" line carries NO URL, so
    # it cannot be attributed — and it duplicates what `response` and
    # `requestfailed` already report WITH one. Taking failures from
    # those two instead is strictly better information: an HTTP failure
    # arrives with its status and address, a network failure with its
    # reason, and the telemetry exclusion can then actually work.
    page.on("console", lambda m: note(m.text, errors)
            if m.type == "error" and not m.text.startswith("Failed to load resource")
            else None)
    page.on("pageerror", lambda e: note(str(e), errors))
    # net::ERR_ABORTED is the CLIENT cancelling its own request — the
    # app aborts an in-flight /api/pins/map whenever the view or the
    # search changes, and that is the design, not a failure. Every
    # run of this gate saw one; counting it made the gate fail on a
    # healthy map.
    page.on("requestfailed",
            lambda req: note(f"FAILED {req.url.split('?')[0]} "
                             f"{req.failure or ''}", errors)
            if "ERR_ABORTED" not in (req.failure or "") else None)

    # OUR OWN TELEMETRY IS RECORDED BUT DOES NOT FAIL THE GATE.
    #
    # `POST /api/analytics/perf` is rate-limited (20/min per IP) and
    # validation-gated by zValidator BEFORE the limiter runs, and a
    # harness that loads eleven presets plus eleven baselines in a few
    # minutes trips it — measured: storm failed this gate twice on
    # `HTTP 400 /api/analytics/perf` while four standalone runs of the
    # same preset produced none, and nothing on the MAP was wrong (11/11
    # paint, opacity and contrast, 55/55 distinct pairs).
    #
    # The gate answers "does this preset draw the picture it promises",
    # and a rejected footnote about frame timing is not that. It is
    # still printed, because a gate that hides its own exclusions is
    # how a real API failure gets waved through later.
    def on_response(resp) -> None:
        if resp.status >= 400:
            msg = f"HTTP {resp.status} {resp.url.split('?')[0]}"
            note(msg, telemetry if "/api/analytics/" in resp.url else errors)

    page.on("response", on_response)
    return errors, telemetry


def load(page, url: str, hash_str: str) -> None:
    """Navigate and wait for the map AND its overlays to finish.

    A fixed 12 s was too tight for the heaviest preset: 🌍 Earth
    portrait runs the wind grid (3 MB), the isobars, the Köppen tiles
    and the relief, and on a cold cache the screenshot sometimes caught
    it six percent painted instead of eighty-eight — the same preset,
    the same code, a different amount of patience. Waiting for the
    network to go quiet first, with a bounded fallback, is what makes
    the number mean the same thing twice.
    """
    page.goto(url + hash_str, wait_until="domcontentloaded", timeout=90000)
    page.wait_for_function("window._xyzoMap !== undefined", timeout=60000)
    try:
        page.wait_for_load_state("networkidle", timeout=25000)
    except Exception:                       # noqa: BLE001
        pass                                # a live socket never idles
    page.wait_for_timeout(8000)


def capture(browser, url: str, hash_str: str, path: str) -> list[str]:
    """Screenshot `hash_str` in a FRESH context and return its errors.

    THE BASELINE MUST BE ITS OWN CONTEXT, and this is not about
    tidiness — two things made the first version of this gate report
    "forces painted 0.005 % of the screen", i.e. nothing at all, over
    a map whose panes all held their layers:

      1. **A `goto()` whose URL differs only by hash is a SAME-DOCUMENT
         navigation.** It does not reload, so the "baseline" screenshot
         was taken from the page still showing the preset.
      2. **Even with a reload, the baseline would inherit the preset's
         layers.** Every layer module writes its own localStorage key,
         and the field-layer family RESTORES ITSELF from it at boot
         before the layers control exists — so a second navigation in
         the same context comes up with relief already on.

    A fresh context is a real navigation AND an empty store, which is
    what "the same view with no overlays" has to mean.
    """
    ctx = browser.new_context(viewport={"width": 1400, "height": 900},
                              service_workers="block")
    page = ctx.new_page()
    errors, telemetry = watch(page)
    try:
        load(page, url, hash_str)
        page.screenshot(path=path)
    finally:
        ctx.close()
    return errors, telemetry


READ_ROWS = """() => {
  const out = [];
  const root = document.querySelector('.leaflet-control-layers-list');
  if (!root) return out;
  root.querySelectorAll('label').forEach((lab) => {
    const cb = lab.querySelector('input[type=checkbox]');
    if (!cb) return;
    const text = (lab.textContent || '').replace(/\s+/g, ' ').trim();
    const row = lab.closest('.leaflet-overlay-row') || lab;
    const range = row.querySelector('input[type=range]');
    // EVERY alias, not just the one derived from the display name:
    // a preset hash may say `transport` while the label reads
    // "Human Transportation", whose derived slug is
    // `human-transportation`. Both name the same layer, and comparing
    // one spelling against the other reported three presets with their
    // opacities "not applied" when every one of them was.
    const aliases = window.__xyzoLayerAliases
      ? window.__xyzoLayerAliases(text)
      : [window.__xyzoLayerSlug ? window.__xyzoLayerSlug(text) : text];
    out.push({
      text,
      aliases,
      checked: cb.checked,
      pct: range ? Math.round(Number(range.value)) : null,
    });
  });
  return out;
}"""


def luminance_stats(path: str) -> dict:
    from PIL import Image
    import numpy as np
    img = np.asarray(Image.open(path).convert("L"), dtype=float)
    return {"mean": round(float(img.mean()), 2),
            "std": round(float(img.std()), 2)}


def diff_fraction(a: str, b: str) -> float:
    from PIL import Image
    import numpy as np
    x = np.asarray(Image.open(a).convert("RGB"), dtype=int)
    y = np.asarray(Image.open(b).convert("RGB"), dtype=int)
    if x.shape != y.shape:
        return 1.0
    d = (np.abs(x - y).sum(axis=2) > 24)
    return float(d.sum()) / d.size


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", default=DEFAULT_URL)
    ap.add_argument("--presets", default="")
    ap.add_argument("--outdir", default="/tmp/opencode/preset_visual")
    ap.add_argument("--json", default=os.path.join(REPO, "reports", "preset_visual.json"))
    ap.add_argument("--skip-distinct", action="store_true",
                    help="skip the pairwise same-picture check")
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
    results = []
    failures: list[str] = []
    # Own-telemetry responses, recorded but not failed — see watch().
    telemetry_seen: list[str] = []

    with sync_playwright() as pw:
        browser = pw.chromium.launch(args=["--no-sandbox"])

        # ── per preset: paint, opacity, contrast ──────────────────────
        for i, (pid, spec) in enumerate(sorted(presets.items()), 1):
            ctx = browser.new_context(viewport={"width": 1400, "height": 900},
                                      service_workers="block")
            page = ctx.new_page()
            shot = os.path.join(args.outdir, f"{pid}.png")
            base_shot = os.path.join(args.outdir, f"{pid}__bare.png")
            entry = {"preset": pid, "name": spec["name"],
                     "slugs": overlay_slugs(spec["hash"])}
            errs, tele = watch(page)
            telemetry_seen.extend(tele)
            try:
                load(page, args.url, spec["hash"])
                page.screenshot(path=shot)

                # The same view with no overlays — in ITS OWN context,
                # because this one must be a real navigation with an
                # empty store. See capture().
                base_errs, base_tele = capture(
                    browser, args.url, without_overlays(spec["hash"]), base_shot)
                telemetry_seen.extend(base_tele)

                entry["errors"] = (errs + base_errs)[:8]
                entry["error_count"] = len(errs) + len(base_errs)
                entry["preset_error_count"] = len(errs)
                # Kept so a failure can be attributed: an error raised
                # by the BARE map is not this preset's fault.
                entry["baseline_error_count"] = len(base_errs)

                if entry["slugs"]:
                    entry["delta_pct"] = round(
                        diff_fraction(shot, base_shot) * 100, 3)
                    entry["painted"] = entry["delta_pct"] >= MIN_DELTA * 100
                else:
                    # A preset with no overlays IS the baseline; the
                    # claim to check is that nothing is switched on.
                    entry["delta_pct"] = 0.0
                    entry["painted"] = True

                entry["lum"] = luminance_stats(shot)
                entry["not_flat"] = entry["lum"]["std"] >= MIN_LUM_STD

                # The opacities, read from the live dropdown. The page
                # is STILL on the preset — the baseline ran in its own
                # context — so there is nothing to re-navigate to.
                page.evaluate("""() => {
                  const t = document.querySelector('.leaflet-control-layers-toggle');
                  if (t) t.click();
                }""")
                page.wait_for_timeout(800)
                # Indexed by EVERY alias each row answers to.
                rows = {}
                for r in page.evaluate(READ_ROWS):
                    for a in (r.get("aliases") or [r.get("text")]):
                        rows[a] = r
                entry["opacity"] = []
                entry["opacity_ok"] = True
                for slug in entry["slugs"]:
                    want = None
                    seg = spec["hash"].split("overlay=")[1].split("/")[0]
                    for e in seg.split(","):
                        if e.split("@")[0] == slug and "@" in e:
                            want = int(float(e.split("@")[1]))
                    row = rows.get(slug)
                    got = None if not row else row["pct"]
                    checked = bool(row and row["checked"])
                    ok = checked and (want is None or got == want)
                    entry["opacity"].append(
                        {"slug": slug, "want": want, "got": got,
                         "checked": checked, "ok": ok})
                    if not ok:
                        entry["opacity_ok"] = False
                        failures.append(
                            f"{pid}: {slug} expected checked@{want}, "
                            f"got checked={checked} pct={got}")
            except Exception as exc:          # noqa: BLE001
                entry["fatal"] = str(exc)
                failures.append(f"{pid}: {exc}")
            finally:
                ctx.close()

            paint = "ok  " if entry.get("painted") else "FAIL"
            opac = "ok  " if entry.get("opacity_ok") else "FAIL"
            flat = "ok  " if entry.get("not_flat") else "FAIL"
            log(f"  [{i}/{len(presets)}] {pid:12s} paint:{paint} "
                f"opacity:{opac} contrast:{flat} "
                f"Δ{entry.get('delta_pct', 0):6.3f}% "
                f"std={entry.get('lum', {}).get('std', 0):5.1f} "
                f"{entry.get('error_count', 0)} err")
            if not entry.get("painted"):
                failures.append(f"{pid}: switched on and drew nothing "
                                f"({entry.get('delta_pct')}% of the screen)")
            if not entry.get("not_flat"):
                failures.append(f"{pid}: luminance spread "
                                f"{entry.get('lum', {}).get('std')} "
                                f"< {MIN_LUM_STD} — the picture is flat")
            if entry.get("error_count"):
                failures.append(f"{pid}: {entry['error_count']} console errors")
            results.append(entry)

        # ── pairwise: no two chips are the same picture ──────────────
        if not args.skip_distinct and len(presets) > 1:
            log("pairwise distinctness at one shared view…")
            FIXED = "#10,10,3/density=low"
            shots = {}
            for pid, spec in presets.items():
                seg = spec["hash"].split("overlay=")[1].split("/")[0]                     if "overlay=" in spec["hash"] else ""
                h = FIXED + (f"/overlay={seg}" if seg else "")
                ctx = browser.new_context(viewport={"width": 1400, "height": 900})
                page = ctx.new_page()
                p = os.path.join(args.outdir, f"distinct__{pid}.png")
                try:
                    load(page, args.url, h)
                    page.screenshot(path=p)
                    shots[pid] = p
                except Exception as exc:      # noqa: BLE001
                    failures.append(f"{pid}: distinct shot failed: {exc}")
                finally:
                    ctx.close()
            ids = sorted(shots)
            pairs = []
            for a in range(len(ids)):
                for b in range(a + 1, len(ids)):
                    f = diff_fraction(shots[ids[a]], shots[ids[b]])
                    same = f < (1.0 - MAX_PAIR_OVERLAP)
                    pairs.append({"a": ids[a], "b": ids[b],
                                  "overlap": round(1.0 - f, 4), "same": same})
                    if same:
                        failures.append(
                            f"{ids[a]} and {ids[b]} render the same picture "
                            f"({(1.0-f)*100:.1f}% identical) — one chip too many")
            log(f"  {len(pairs)} pairs compared, "
                f"{sum(1 for p in pairs if p['same'])} indistinguishable")
            results.append({"pairs": pairs})

        browser.close()

    os.makedirs(os.path.dirname(args.json), exist_ok=True)
    with open(args.json, "w") as fh:
        json.dump({"url": args.url, "results": results,
                   "failures": failures}, fh, indent=1)

    print()
    if failures:
        print(f"  {len(failures)} PROBLEM(S):")
        for f in failures:
            print(f"    - {f}")
        return 2
    if telemetry_seen:
        # Printed on SUCCESS too — an exclusion nobody can see is an
        # exclusion that quietly grows.
        print(f"  (recorded, not failed: {len(telemetry_seen)} own-telemetry "
              f"response(s))")
        for t in sorted(set(telemetry_seen))[:5]:
            print(f"      {t}")
    print(f"  all {len(presets)} presets paint, carry their own opacity "
          f"and are their own map")
    return 0


if __name__ == "__main__":
    sys.exit(main())
