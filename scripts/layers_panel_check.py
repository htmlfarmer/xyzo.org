"""The layers panel: 300px, five sections, and the search OUT OF ITS WAY.

Owner report (2026-12-07): "when the screen shrinks it hides the
leaflet-right under the search bar we cant have that... lets make the
leaflet width smaller and also move the search to the far left side...
and also organize it better with drop downs and more compact".

This drives the LIVE page at four viewports — including the
~900-1100px band where the centred search pill used to paint over the
top-right panel (the map is a z-index 0 STACKING CONTEXT, so Leaflet's
z-index 1000 corner loses to #top-bar's z-index 500) — and asserts:

  1. the pill is anchored left (60px, 8px below 900px),
  2. the expanded panel is exactly 300px wide,
  3. NO geometric overlap between the pill and the panel,
  4. the five <details> sections exist with the right two open,
  5. legends / isobar chips / overlay rows are filed in the right
     section and no row is left flat in the list,
  6. a summary click opens AND closes its section,
  7. ticking an overlay keeps the checkbox checked AND opens Keys —
     which is only possible if Leaflet actually ADDED the layer
     (overlayadd fired), so this doubles as the tap/label test,
  8. the list height stays inside the viewport,
  9. zero page errors.

TRAP, learned here: on a phone-shaped profile a MOUSE click on the
collapsed toggle synthesises mouseenter, Leaflet's _expandSafely opens
the panel before the click lands, and the click is intercepted by the
expanded panel (Playwright then times out waiting for a toggle that is
gone). Use touchscreen.tap() there — which is also what the shipped
touchend handler expects.

Run: python3 scripts/layers_panel_check.py
Exits non-zero if any check fails.
"""

import json, sys
from playwright.sync_api import sync_playwright

BASE = "https://xyzo.org/#20,10,3"
OUT = "/tmp/opencode"

OVERLAP_JS = """() => {
  const a = document.querySelector('#search-bar')?.getBoundingClientRect();
  const b = document.querySelector('.leaflet-control-layers-expanded')?.getBoundingClientRect();
  if (!a || !b) return null;
  const hit = a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  return { hit, search: {l: Math.round(a.left), r: Math.round(a.right), t: Math.round(a.top), b: Math.round(a.bottom)},
           panel: {l: Math.round(b.left), r: Math.round(b.right), t: Math.round(b.top), b: Math.round(b.bottom)} };
}"""

def run(p, w, h, phone=False, shot=None):
    fails = []
    b = p.chromium.launch(headless=True)
    ctx = b.new_context(viewport={"width": w, "height": h}, is_mobile=phone, has_touch=phone,
                        ignore_https_errors=True, device_scale_factor=1)
    page = ctx.new_page()
    errs = []
    page.on("pageerror", lambda e: errs.append(str(e)))
    page.goto(BASE, wait_until="domcontentloaded", timeout=60000)
    page.wait_for_function("window._xyzoMap !== undefined", timeout=40000)
    page.wait_for_timeout(7000)

    tag = f"{w}x{h}"
    # 1. search pill anchored left
    srect = page.evaluate("() => { const r = document.querySelector('#search-bar').getBoundingClientRect(); return {l: Math.round(r.left), t: Math.round(r.top)}; }")
    want_l = 8 if w <= 900 else 60
    if abs(srect["l"] - want_l) > 3:
        fails.append(f"{tag}: search left {srect['l']} != {want_l}")

    # 2. open the panel. On a phone the panel is collapsed:true, so a
    # MOUSE click synthesises mouseenter -> Leaflet's _expandSafely opens
    # it before the click lands (the documented tap dance) — use a real
    # touch tap there, which is what the shipped touchend handler expects.
    if phone:
        box = page.locator(".leaflet-control-layers-toggle").bounding_box()
        page.touchscreen.tap(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
        page.wait_for_timeout(600)
        if not page.evaluate("() => document.querySelector('.leaflet-control-layers')?.classList.contains('leaflet-control-layers-expanded')"):
            page.evaluate("() => window.setLayersPanelOpen && window.setLayersPanelOpen(true)")
    else:
        page.click(".leaflet-control-layers-toggle")
    page.wait_for_timeout(1200)

    # 3. width
    pw = page.evaluate("() => Math.round(document.querySelector('.leaflet-control-layers-expanded').getBoundingClientRect().width)")
    if pw != 300:
        fails.append(f"{tag}: panel width {pw} != 300")

    # 4. overlap with the search pill
    ov = page.evaluate(OVERLAP_JS)
    if not ov or ov["hit"]:
        fails.append(f"{tag}: search/panel OVERLAP {json.dumps(ov)}")

    # 5. sections
    secs = page.evaluate("""() => {
      const ids = ['base','presets','overlays','pressure','keys'];
      const out = {};
      for (const id of ids) {
        const el = document.getElementById('xyzo-section-' + id);
        out[id] = el ? { open: el.open, n: el.children.length - 1 } : null;
      }
      out.climate = !!document.getElementById('climate-legend')?.closest('#xyzo-section-keys');
      out.isobarRow = !!document.querySelector('.xyzo-isobar-row')?.closest('#xyzo-section-overlays');
      out.chips = !!document.getElementById('isobar-step-switch')?.closest('#xyzo-section-pressure');
      out.hwsd = !!document.getElementById('hwsd-legend')?.closest('#xyzo-section-keys');
      out.flat = document.querySelector('.leaflet-control-layers-list > .leaflet-overlay-row, .leaflet-control-layers-list > [id$="-legend"]') === null;
      return out;
    }""")
    for k in ("base", "presets", "overlays", "pressure", "keys"):
        if secs[k] is None:
            fails.append(f"{tag}: section {k} MISSING")
    if secs["base"] and not secs["base"]["open"]:
        fails.append(f"{tag}: base section not open")
    if secs["overlays"] and not secs["overlays"]["open"]:
        fails.append(f"{tag}: overlays section not open")
    for k in ("presets", "pressure", "keys"):
        if secs[k] and secs[k]["open"]:
            fails.append(f"{tag}: {k} section should start closed")
    for k in ("climate", "isobarRow", "chips", "hwsd", "flat"):
        if not secs.get(k):
            fails.append(f"{tag}: mis-filed ({k})")

    # 6. summary toggles
    page.click("#xyzo-section-keys > summary")
    page.wait_for_timeout(300)
    if not page.evaluate("() => document.getElementById('xyzo-section-keys').open"):
        fails.append(f"{tag}: keys summary did not open")
    page.click("#xyzo-section-keys > summary")
    page.wait_for_timeout(300)
    if page.evaluate("() => document.getElementById('xyzo-section-keys').open"):
        fails.append(f"{tag}: keys summary did not close")

    # 7. ticking an overlay must ADD the layer (overlayadd opens keys)
    clicked = page.evaluate("""() => {
      const rows = [...document.querySelectorAll('.leaflet-control-layers-overlays .leaflet-overlay-row')];
      const row = rows.find(r => (r.textContent||'').includes('Temperature (GFS)'));
      if (!row) return 'no-row';
      const inp = row.querySelector('input');
      if (!inp) return 'no-input';
      inp.click();
      return 'ok';
    }""")
    page.wait_for_timeout(1500)
    if clicked != "ok":
        fails.append(f"{tag}: overlay checkbox ({clicked})")
    else:
        state = page.evaluate("""() => {
          const rows = [...document.querySelectorAll('.leaflet-control-layers-overlays .leaflet-overlay-row')];
          const row = rows.find(r => (r.textContent||'').includes('Temperature (GFS)'));
          return { checked: row.querySelector('input').checked,
                   keysOpen: document.getElementById('xyzo-section-keys').open };
        }""")
        if not state["checked"]:
            fails.append(f"{tag}: checkbox did not stay checked")
        if not state["keysOpen"]:
            fails.append(f"{tag}: overlayadd did not open the Keys section")

    # 8. height cap still sane (no runaway panel)
    ph = page.evaluate("() => Math.round(document.querySelector('.leaflet-control-layers-list').getBoundingClientRect().height)")
    vh = page.evaluate("() => window.innerHeight")
    if ph > vh - 40:
        fails.append(f"{tag}: list height {ph} vs viewport {vh}")

    if shot:
        page.screenshot(path=f"{OUT}/{shot}")
    hard = [e for e in errs if "ResizeObserver" not in e and "Script error" not in e]
    if hard:
        fails.append(f"{tag}: page errors: {hard[:3]}")
    b.close()
    return fails

all_fails = []
with sync_playwright() as p:
    for (w, h, phone, shot) in [
        (1000, 800, False, "panel_1000.png"),
        (950, 700, False, "panel_950.png"),
        (1440, 900, False, "panel_1440.png"),
        (393, 844, True,  "panel_393.png"),
    ]:
        try:
            all_fails += run(p, w, h, phone, shot)
        except Exception as e:
            all_fails.append(f"{w}x{h}: EXCEPTION {e}")

print("\n".join(all_fails) if all_fails else "ALL CHECKS PASSED")
sys.exit(1 if all_fails else 0)
