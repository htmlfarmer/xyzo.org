"""The older-browser gate — measured on the live site, three runs.

THE DEFECT THIS GATES (2026-12-05). A reader on Chromium >=117 running
macOS <= High Sierra/Mojave (an unofficial build — Chrome 116 was the
last official one for 10.13/10.14) reported a CRASH. The chain:

  * app.js used to call navigator.geolocation.getCurrentPosition one
    second after load (resolveLiveHome step 3), so every visitor got a
    passive permission prompt;
  * accepting it on that Chromium build reaches
    -[CLLocationManager requestWhenInUseAuthorization], an API macOS
    only gained in 10.15 (Apple docs) — SIGILL in the browser;
  * and separately, app.js is ES2020 (350 optional chains, 128 nullish
    coalesces): an engine that predates it cannot even PARSE the map.

The fix has three parts (public_html/tests/legacy-browser.bun.test.js
pins the SOURCE SHAPE of each; this script drives a REAL browser):

  1. an ES5 probe in <head> compiles one ES2020 expression; on
     SyntaxError it sets window.__xyzoLegacy + the xyzo-legacy class,
     and the inline stylesheet keeps #text-fallback visible, hides the
     map chrome, and shows #legacy-notice;
  2. geolocation is the "Set my location" BUTTON's job only — a real
     gesture, which is what both the crash and the reader needed;
  3. offline.js's boot probe stands down in legacy mode, or it would
     announce "the map didn't load" over a page that is deliberately
     showing its text edition.

THREE RUNS, because each half needs its own control:

  1. CONTROL — a normal load: the map boots, nothing legacy shows, and
     **zero geolocation calls** after resolveLiveHome's one-second
     timer (the crash trigger, counted by patching
     Geolocation.prototype in an init script).
  2. LEGACY SIM — the flag+class injected before any page script and
     app.js BLOCKED (a parse failure and a blocked fetch are the same
     thing to the page: app.js never runs): the text edition and the
     notice are visible, every piece of map chrome is hidden, and NO
     "map didn't load" notice appears after 7 s.
  3. THE CONTROL FOR RUN 2 — app.js blocked WITHOUT the legacy flag:
     the boot notice APPEARS. Without this run, run 2 passing would
     also pass if the notice were simply broken everywhere.

NOTE on the sim: a modern engine cannot be made to FAIL the probe (its
parser accepts the expression), so the flag is injected — what is being
tested here is everything DOWNSTREAM of the flag: the stylesheet, the
notice, the hide-script's condition and watchBoot's guard. The probe's
own payload and ES5-ness are pinned by the bun test.

Run:  python3 scripts/legacy_browser_check.py
"""
import sys

from playwright.sync_api import sync_playwright

BASE = "https://xyzo.org/"

# Count every getCurrentPosition call, from an init script that runs
# before any page script. The counter is what makes "the passive prompt
# is gone" a MEASUREMENT instead of a grep.
GEO_INIT = """
window.__geoCalls = 0;
if (window.Geolocation && Geolocation.prototype &&
    Geolocation.prototype.getCurrentPosition) {
  const orig = Geolocation.prototype.getCurrentPosition;
  Geolocation.prototype.getCurrentPosition = function () {
    window.__geoCalls++;
    return orig.apply(this, arguments);
  };
}
"""

# What a legacy engine would have done in <head>, injected here because
# a modern engine's parser cannot be talked out of accepting ES2020.
# The class-append mirrors the probe's own, space-guarded so it
# coexists with the textSize ts-* class.
LEGACY_INIT = GEO_INIT + """
window.__xyzoLegacy = 1;
(function flag() {
  if (document.documentElement) {
    document.documentElement.className +=
      (document.documentElement.className ? " " : "") + "xyzo-legacy";
  } else {
    setTimeout(flag, 0);
  }
})();
"""


def block_app_js(page):
    # The glob must swallow the ?v= token: a pattern ending in app.js
    # would not match app.js?v=202612031036.
    page.route("**/app.js*", lambda route: route.abort())


def page_state(page):
    return page.evaluate(
        """() => {
            const disp = (id) => {
                const el = document.getElementById(id);
                if (!el) return "absent";
                return getComputedStyle(el).display;
            };
            const boot = document.getElementById("xyzo-offline-banner");
            const notice = document.getElementById("legacy-notice");
            return {
                legacyFlag: !!window.__xyzoLegacy,
                legacyClass: document.documentElement.classList.contains("xyzo-legacy"),
                fallback: disp("text-fallback"),
                legacyNotice: disp("legacy-notice"),
                legacyNoticeText: notice ? notice.textContent.slice(0, 70) : null,
                map: disp("map"),
                topBar: disp("top-bar"),
                bottomBar: disp("bottom-bar"),
                livePanel: disp("live-panel"),
                helpBtn: disp("help-me-btn"),
                bootNotice: boot ? boot.textContent.slice(0, 140) : null,
                geoCalls: window.__geoCalls || 0,
                mapUp: typeof window._xyzoMap !== "undefined",
            };
        }"""
    )


def hidden(v):
    # "absent" counts as hidden — there is nothing to show.
    return v in ("none", "absent")


def main():
    failures = []
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)

        # ── run 1: CONTROL — the map boots, nothing legacy, no prompt ──
        print("run 1 — control (a normal load)")
        ctx = browser.new_context(ignore_https_errors=True,
                                   viewport={"width": 1440, "height": 900})
        page = ctx.new_page()
        page.add_init_script(GEO_INIT)
        page.goto(BASE, wait_until="domcontentloaded", timeout=60000)
        page.wait_for_function("window._xyzoMap !== undefined", timeout=40000)
        # resolveLiveHome fires its one-second timer, then geoip — give
        # the old auto-prompt window every chance to have happened.
        page.wait_for_timeout(4500)
        st = page_state(page)
        print("  " + str(st))
        if st["legacyFlag"] or st["legacyClass"]:
            failures.append("control run is flagged legacy on a modern engine: " + str(st))
        if st["fallback"] != "none":
            failures.append("control run left the text edition visible: " + st["fallback"])
        if st["legacyNotice"] != "none":
            failures.append("control run showed the legacy notice: " + st["legacyNotice"])
        if not st["mapUp"]:
            failures.append("control run did not build the map")
        if st["bootNotice"]:
            failures.append("control run raised a boot notice: " + str(st["bootNotice"]))
        if st["geoCalls"] != 0:
            failures.append(
                "THE CRASH TRIGGER IS BACK: %d geolocation call(s) without a gesture"
                % st["geoCalls"])
        ctx.close()

        # ── run 2: LEGACY — the text edition, the notice, no chrome ────
        print("run 2 — legacy sim (flag injected, app.js blocked)")
        ctx2 = browser.new_context(ignore_https_errors=True,
                                    viewport={"width": 1440, "height": 900})
        page2 = ctx2.new_page()
        page2.add_init_script(LEGACY_INIT)
        block_app_js(page2)
        page2.goto(BASE, wait_until="domcontentloaded", timeout=60000)
        # Long enough for the boot probe's grace period to have fired
        # (2 s) had watchBoot not stood down.
        page2.wait_for_timeout(7000)
        st2 = page_state(page2)
        print("  " + str(st2))
        if not st2["legacyFlag"] or not st2["legacyClass"]:
            failures.append("legacy sim did not carry the flag/class: " + str(st2))
        if st2["fallback"] == "none":
            failures.append("legacy sim HID the text edition")
        if st2["legacyNotice"] != "block":
            failures.append("legacy notice is not shown in legacy mode: " + st2["legacyNotice"])
        if not st2["legacyNoticeText"] or "too old" not in st2["legacyNoticeText"]:
            failures.append("legacy notice text is wrong: " + str(st2["legacyNoticeText"]))
        for chrome in ("map", "topBar", "bottomBar", "livePanel", "helpBtn"):
            if not hidden(st2[chrome]):
                failures.append("legacy sim left chrome visible: %s=%s" % (chrome, st2[chrome]))
        if st2["bootNotice"]:
            failures.append(
                "legacy sim was told the map failed to load (watchBoot guard broken): "
                + str(st2["bootNotice"]))
        if st2["mapUp"]:
            failures.append("legacy sim somehow built the map — the sim is not simulating")
        page2.screenshot(path="/tmp/opencode/legacy_gate_run2.png", full_page=False)
        ctx2.close()

        # ── run 3: app.js blocked, NOT legacy — the notice MUST appear ─
        print("run 3 — control for run 2 (app.js blocked, no legacy flag)")
        ctx3 = browser.new_context(ignore_https_errors=True,
                                    viewport={"width": 1440, "height": 900})
        page3 = ctx3.new_page()
        page3.add_init_script(GEO_INIT)
        block_app_js(page3)
        page3.goto(BASE, wait_until="domcontentloaded", timeout=60000)
        page3.wait_for_timeout(7000)
        st3 = page_state(page3)
        print("  " + str(st3))
        if not st3["bootNotice"] or "didn't load" not in st3["bootNotice"]:
            failures.append(
                "the boot notice did NOT appear without the legacy flag — run 2's "
                "pass would be meaningless: " + str(st3["bootNotice"]))
        page3.screenshot(path="/tmp/opencode/legacy_gate_run3.png", full_page=False)
        ctx3.close()

        browser.close()

    if failures:
        print("\nFAIL")
        for f in failures:
            print("  - " + f)
        return 1
    print("\nPASS — control boots clean with zero geolocation calls; legacy shows "
          "the text edition + notice with no chrome and no false boot notice; "
          "the boot notice still appears when it should.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
