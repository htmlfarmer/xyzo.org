#!/usr/bin/env python3
"""MEASURE the bottom bar's "Clear the map" label — on screen, readable,
translated, and clickable.

    python3 scripts/default_map_label_check.py

WHY A SCRIPT AND NOT A GLANCE (owner, 2026-12-07: *"… with the word
'clear' so people know what it does … and make sure the translator
works on it"*):

THE 600 PX RUN IS THE ONE THAT MATTERS. The button is HIDDEN below
559 px (the bar has no room on a phone) and VISIBLE from 560 px up,
while #bottom-bar .bar-btn--icon-label > span is blanked at <=720 px.
So a button carrying bar-btn--icon-label reads perfectly at 1280 px
and at 393 px (hidden there anyway) and shows an EMPTY 44 px box at
600 px — the exact band where the label is the only thing on screen.
A desktop screenshot cannot see that; only the middle viewport can.

FIVE RUNS: desktop, the 560-720 band, a phone, and ?lang=es +
?lang=de (two dictionaries — de is one of the four files missing 24
OTHER keys, so it proves these keys are PRESENT rather than quietly
falling back to English).

For each: the label text, the aria-label and the title (all three must
translate), whether the button is on screen and hit-testable, whether
the label is CLIPPED, whether the gear — the last thing in the bar —
is still on screen, whether the bar has to scroll, and whether a click
actually applies the default map. Zero page errors, every run.

Exits 1 on any failed check.
"""
import json
import sys

from playwright.sync_api import sync_playwright

BASE = "https://xyzo.org"

PROBE = """() => {
  const b = document.getElementById('default-map-btn');
  if (!b) return {found: false};
  const r = b.getBoundingClientRect();
  const span = b.querySelector('span');
  const hit = document.elementFromPoint(Math.round(r.left + r.width/2),
                                        Math.round(r.top + r.height/2));
  return {
    found: true,
    visible: r.width > 0 && r.height > 0,
    onScreen: r.left >= -1 && r.right <= window.innerWidth + 1,
    onTop: hit ? (hit === b || b.contains(hit)) : false,
    text: (span ? span.innerText : b.innerText).trim(),
    w: Math.round(r.width), h: Math.round(r.height),
    clipped: b.scrollWidth > b.clientWidth + 1,
    aria: b.getAttribute('aria-label'),
    title: b.title,
    gearOnScreen: (() => {
      const g = document.getElementById('control-menu-btn');
      if (!g) return null;
      return g.getBoundingClientRect().right <= window.innerWidth + 1;
    })(),
    barScrolls: (() => {
      const bar = document.getElementById('bottom-bar');
      return bar ? bar.scrollWidth > bar.clientWidth + 1 : null;
    })(),
  };
}"""

ROW = """() => {
  const b = document.getElementById('ctrl-default-map-btn');
  const l = document.querySelector('.control-row-label[data-i18n="default_map.menu"]');
  if (!b) return {found: false};
  return {found: true, btn: b.textContent.trim(),
          label: l ? l.textContent.trim() : null,
          title: l ? l.title : null};
}"""

failures = []


def check(ok, what, detail=""):
    print(("  ok   " if ok else "  FAIL ") + what + (f"  [{detail}]" if detail else ""))
    if not ok:
        failures.append(what)


def run(pw, tag, width, height, url=BASE, mobile=False, expect_label=None,
        expect_aria=None, click=False):
    print(f"--- {tag} ({width}x{height}) {url}")
    browser = pw.chromium.launch()
    ctx = browser.new_context(viewport={"width": width, "height": height},
                              is_mobile=mobile, has_touch=mobile)
    page = ctx.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(url, wait_until="domcontentloaded", timeout=60000)
    try:
        page.wait_for_function(
            "() => !!document.getElementById('default-map-btn')", timeout=20000)
    except Exception as e:
        check(False, f"{tag}: the button exists", str(e)[:80])
        browser.close()
        return
    page.wait_for_timeout(2500)

    probe = page.evaluate(PROBE)
    row = page.evaluate(ROW)
    print("  " + json.dumps(probe, ensure_ascii=False))
    print("  gear row: " + json.dumps(row, ensure_ascii=False))

    check(probe.get("found"), f"{tag}: the button is in the DOM")
    check(not errors, f"{tag}: zero page errors", str(errors[:1])[:90])
    check(probe.get("gearOnScreen"), f"{tag}: the gear is still ON the screen")
    check(not probe.get("barScrolls"), f"{tag}: the bar does not have to scroll")

    if expect_label is None:
        # A hidden button (the phone) is not asked to show anything.
        if probe.get("visible"):
            check(probe.get("text", "").strip() != "",
                  f"{tag}: the label is NOT blank", repr(probe.get("text")))
    else:
        check(probe.get("text", "").strip() == expect_label,
              f"{tag}: the label reads {expect_label!r}", repr(probe.get("text")))
        # The aria-label and the title BOTH come from default_map.title,
        # so both are asserted exactly — a label that translated and a
        # tooltip that did not has merely moved the English to line two.
        if expect_aria is not None:
            check(probe.get("aria") == expect_aria,
                  f"{tag}: the aria-label translated", repr(probe.get("aria")))
            check(probe.get("title") == expect_aria,
                  f"{tag}: the tooltip translated",
                  repr(probe.get("title")))
        check(not probe.get("clipped"), f"{tag}: the label is not clipped")
        check(probe.get("onTop"), f"{tag}: the button can be tapped")

    if row.get("found"):
        check(bool(row.get("label")), f"{tag}: the gear row translated",
              repr(row.get("label")))

    if click and probe.get("visible") and probe.get("onScreen"):
        before = page.evaluate("() => location.hash")
        page.click("#default-map-btn", timeout=8000)
        page.wait_for_timeout(2500)
        after = page.evaluate("() => location.hash")
        check(after != before and after.startswith("#19.9733,0.0000,2/density=max"),
              f"{tag}: clicking it applies the default map", after[:70])

    browser.close()


def main() -> int:
    EN_ARIA = "Clear the map \u2014 satellite view, no overlays"
    ES_ARIA = "Limpiar el mapa \u2014 vista de sat\u00e9lite, sin capas"
    DE_ARIA = "Karte zur\u00fccksetzen \u2014 Satellitenansicht, keine Ebenen"

    with sync_playwright() as pw:
        run(pw, "desktop", 1280, 800, expect_label="Clear",
            expect_aria=EN_ARIA, click=True)
        # The band where the button is on screen AND the <=720 px rule
        # would blank a .bar-btn--icon-label span.
        run(pw, "the 560-720 band", 600, 800, expect_label="Clear",
            expect_aria=EN_ARIA)
        run(pw, "phone", 393, 852, mobile=True)
        run(pw, "es", 1280, 800, url=BASE + "/?lang=es",
            expect_label="Limpiar", expect_aria=ES_ARIA, click=True)
        run(pw, "de", 1280, 800, url=BASE + "/?lang=de",
            expect_label="L\u00f6schen", expect_aria=DE_ARIA, click=True)

    print()
    if failures:
        print(f"{len(failures)} FAILED:")
        for f in failures:
            print("  - " + f)
        return 1
    print("OK \u2014 the button says the word, in every language, at every width.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
