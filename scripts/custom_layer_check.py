#!/usr/bin/env python3
"""Gate for the reader's-own-layers row (public_html/custom-layer.js).

    python3 scripts/custom_layer_check.py

WHY A BROWSER GATE AND NOT ONLY A UNIT TEST
-------------------------------------------
custom-layer.bun.test.js (26) drives the module against STUBS: it proves
the URL validator rejects what it should and that the pane is declared
with literals. It cannot prove the row is actually MOUNTED in the layers
dropdown, that Leaflet accepts addOverlay(), or that a layer survives a
reload through localStorage — those are the browser's business.

A GATE THAT PRINTS "False" AND EXITS 0 IS NOT A GATE. Every check below
appends to a failures list and the process exits 1 if it is non-empty —
the first draft of this script only exited on page errors, so a row that
failed to mount would have been reported in green.

WHAT IT ASSERTS
---------------
* the row exists with its input, button and file picker;
* a NON-tile URL is REFUSED WITH A REASON and adds nothing — a layer
  that draws nothing looks exactly like a broken feature;
* a real XYZ template is accepted;
* the layer is still there after a RELOAD (the localStorage round trip);
* removing it empties the list;
* ZERO page errors — this file must not be the reason a reader's console
  carries a stack trace.

EXITS 1 ON ANY FAILURE.
"""
import sys
from playwright.sync_api import sync_playwright

URL = "https://xyzo.org/#19.9733,0.0000,2/density=medium"
failures = []
page_errors = []


def check(label, ok, detail=""):
    print(("  ok   " if ok else "  FAIL ") + label + ((" | " + str(detail)) if detail else ""))
    if not ok:
        failures.append(label)


with sync_playwright() as p:
    browser = p.chromium.launch()
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    page.on("pageerror", lambda e: page_errors.append(str(e)))
    page.goto(URL, wait_until="domcontentloaded", timeout=60000)
    page.wait_for_timeout(6000)

    # Open the layers dropdown.
    try:
        page.click(".leaflet-control-layers-toggle", timeout=8000)
        page.wait_for_timeout(1200)
    except Exception as e:
        check("layers dropdown opens", False, e)
    print("== the row is mounted ==")
    row = page.query_selector(".leaflet-custom-layer-row")
    check("row present in the layers dropdown", row is not None)
    check("URL input present", page.query_selector(".xyzo-custom-url") is not None)
    check("Add button present", page.query_selector(".xyzo-custom-add") is not None)
    check("GeoJSON file picker present", page.query_selector(".xyzo-custom-file") is not None)

    if row:
        print("== a non-tile URL is refused with a reason ==")
        page.fill(".xyzo-custom-url", "https://example.com/not-a-tile.png")
        page.click(".xyzo-custom-add")
        page.wait_for_timeout(400)
        msg = (page.text_content(".xyzo-custom-msg") or "").strip()
        check("bad URL is refused", bool(msg), msg[:80])
        check("the refusal names the rule", "{z}" in msg or "WMS" in msg, msg[:80])
        n = page.eval_on_selector_all(".xyzo-custom-list div", "els => els.length")
        check("nothing was added", n == 0, "layers=" + str(n))

        print("== a real XYZ template is accepted ==")
        page.fill(".xyzo-custom-url", "https://tile.openstreetmap.org/{z}/{x}/{y}.png")
        page.click(".xyzo-custom-add")
        page.wait_for_timeout(1500)
        names = page.eval_on_selector_all(".xyzo-custom-list div", "els => els.map(e => e.textContent)")
        check("layer appears in the list", len(names) == 1, names)
        check("named after its host", any("tile.openstreetmap.org" in (x or "") for x in names), names)

        print("== it survives a reload ==")
        page.reload(wait_until="domcontentloaded")
        page.wait_for_timeout(6000)
        try:
            page.click(".leaflet-control-layers-toggle", timeout=8000)
            page.wait_for_timeout(1200)
        except Exception:
            pass
        names2 = page.eval_on_selector_all(".xyzo-custom-list div", "els => els.map(e => e.textContent)")
        check("still there after reload", len(names2) == 1, names2)

        print("== removing it ==")
        if names2:
            page.click(".xyzo-custom-list button")
            page.wait_for_timeout(500)
            names3 = page.eval_on_selector_all(".xyzo-custom-list div", "els => els.length")
            check("list is empty after remove", names3 == 0, "left=" + str(names3))
        else:
            check("list is empty after remove", False, "nothing to remove")

    check("zero page errors", len(page_errors) == 0, page_errors[:3])
    browser.close()

print("")
if failures:
    print("FAILED %d check(s): %s" % (len(failures), "; ".join(failures)))
    sys.exit(1)
print("ALL CHECKS PASSED")
sys.exit(0)
