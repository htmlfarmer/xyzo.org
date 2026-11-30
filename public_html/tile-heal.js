/* ═══════════════════════════════════════════════════════════════════
   Tile self-heal — dead map tiles are retried within a minute, so a
   transient failure cleans itself up without the reader having to pan.

   Owner report (2026-11-29): *"clean up these bad tile loading problem
   after say 1 min or 2 min? we see blue tiles sometimes on playwrite"*
   — the same shape as his 2026-11-19 report (*"if you wait like 2 min
   or 3 min finally the last tiles will all turn blue .. you maybe even
   have to pan around the map"*), whose STAGING half was fixed on
   11-20 (the deferred overlay queue now drains on every outcome —
   README, 11-20 row). This is the OTHER half: a tile that fails ON
   ITS OWN is retried by nothing.

   WHY NOTHING RETRIES TODAY — measured from the vendored Leaflet:
     • `_tileOnError` only swaps in `errorTileUrl` (unset here) and
       then reports the error; the <img> keeps its failed src forever.
     • The dead tile is only replaced when the VIEW changes — which is
       exactly the owner's *"you maybe even have to pan around"*.

   WHAT A DEAD TILE LOOKS — each case measured, not assumed:
     • `naturalWidth === 0`            → the request failed outright.
     • `naturalWidth === 1 × 1`        → the house PLACEHOLDER.
       Leaflet's `_initTile` sets an explicit 256px width/height on
       every tile img, so a 1×1 source STRETCHES to a solid-coloured
       rectangle. The visible "blue tiles" are largely this class:
       the FAO WorldPop population tiles are blue-DOMINANT by design
       (measured at z10 over the Ganges delta: 47–72 % blue pixels,
       top colour (72,72,216)) — a hole the population layer paints
       over reads as a blue rectangle, and a population tile that
       arrives late turns a grey hole blue (the owner's own words,
       11-19).
     • `!img.complete` for > 60 s      → HUNG: the request never
       settled (a heavy link can leave one in the browser's queue).

   THE SWEEP — every 60 s, first sweep 60 s after the script runs:
     • only `.leaflet-tile` imgs with a real `offsetParent` (a hidden
       zoom container would cost requests for tiles that may never
       show);
     • failed and placeholder tiles are re-requested at once; a tile
       first seen INCOMPLETE is stamped and only retried if it is
       still incomplete 60 s later (a cold FAO tile takes 1.5–2 s —
       never punish a tile for being slow, only for being stuck);
     • the retry re-sets `img.src` with a cache-busting `xyzo_heal=N`
       — the mirror and both proxies parse PATH segments only, so the
       param is invisible server-side, and it steps around the
       browser's short-TTL copy of the placeholder;
     • MAX 3 tries per tile ELEMENT: a genuinely absent tile (a GIBS
       ocean cell, a mirror placeholder that persists) must not be
       re-requested forever. The counter resets when the tile loads.
     • On success Leaflet's OWN bound handlers run
       (`_tileOnLoad` → `_tileReady`), so the tile fades in exactly
       as if it had loaded first time. No Leaflet state is touched
       directly — the layer keeps believing what it has always
       believed.

   Logs through XLog only, never console (the house rule). The module
   exposes `window.__xyzoTileHeal` for the gates: the bun contract
   test EXECUTES classify/bustUrl/sweep against stub DOMs, and
   `scripts/tile_heal_check.py` drives the live map (block the
   basemap → dead tiles → unblock → the sweep restores them, asserted
   on both the DOM and screenshot pixels).
   ═══════════════════════════════════════════════════════════════════ */
(function () {
  "use strict";

  var SWEEP_MS = 60000;     // the owner's "after say 1 min or 2 min"
  var HUNG_MS = 60000;      // incomplete for this long = stuck, not slow
  var MAX_TRIES = 3;        // per tile element

  var stats = { sweeps: 0, healed: 0, gaveUp: 0, lastSweepAt: 0 };

  function log() {
    try {
      if (window.XLog && window.XLog.log) window.XLog.log.apply(window.XLog, arguments);
    } catch (_) { /* logging must never break the heal */ }
  }

  // ── classification ──────────────────────────────────────────────────
  // "ok" clears the retry counter; everything else is a reason to act.
  function classify(img, now) {
    if (!img || !img.src) return "ok";           // not a tile in flight
    if (img.complete) {
      if (img.naturalWidth === 0) return "failed";
      // 1×1 = the house placeholder (mirror / proxy / SW fallback),
      // stretched by Leaflet's explicit 256px box into a solid rect.
      if (img.naturalWidth === 1 && img.naturalHeight === 1) return "placeholder";
      return "ok";
    }
    // Not settled. First sighting is stamped; only a tile STILL
    // incomplete a full sweep later is hung.
    var seen = Number(img.dataset && img.dataset.healSeen || 0);
    if (!seen) return "pending";                // stamp it, do not touch
    return (now - seen) >= HUNG_MS ? "hung" : "pending";
  }

  // ── the cache-buster ────────────────────────────────────────────────
  // Replaces any previous heal param instead of appending, so a tile
  // healed three times does not carry three of them, and preserves
  // everything else — notably the `?v=` build token the FAO rivers
  // proxy requires.
  function bustUrl(url, n) {
    var cleaned = String(url)
      .replace(/[?&]xyzo_heal=\d+/g, "")
      .replace(/\?&/, "?")
      .replace(/[?&]$/, "");
    return cleaned + (cleaned.indexOf("?") === -1 ? "?" : "&") + "xyzo_heal=" + n;
  }

  function heal(img, tries, now) {
    var next = tries + 1;
    if (next > MAX_TRIES) {
      stats.gaveUp += 1;
      if (img.dataset) img.dataset.healTries = String(MAX_TRIES);
      return false;
    }
    if (img.dataset) {
      img.dataset.healTries = String(next);
      img.dataset.healSeen = "";               // it is in flight again
    }
    // Re-setting src fires Leaflet's own bound load/error handlers —
    // that is the whole integration; nothing else is touched.
    img.src = bustUrl(img.src, next);
    stats.healed += 1;
    log("[tile-heal] retry", next + "/" + MAX_TRIES, img.src.slice(0, 140));
    return true;
  }

  function sweep() {
    stats.sweeps += 1;
    stats.lastSweepAt = Date.now();
    var tiles;
    try {
      tiles = document.querySelectorAll(".leaflet-tile");
    } catch (_) {
      return 0;
    }
    var now = Date.now();
    var acted = 0;
    for (var i = 0; i < tiles.length; i++) {
      var img = tiles[i];
      try {
        // Only IMG tiles, only VISIBLE ones: offsetParent is null
        // inside a display:none zoom container, and a hidden tile may
        // never be shown at all.
        if (!img.tagName || img.tagName !== "IMG" || !img.offsetParent) continue;
        var state = classify(img, now);
        if (state === "ok") {
          if (img.dataset) { img.dataset.healTries = "0"; img.dataset.healSeen = ""; }
          continue;
        }
        if (state === "pending") {
          if (img.dataset && !img.dataset.healSeen) img.dataset.healSeen = String(now);
          continue;
        }
        // failed | placeholder | hung → retry (bounded)
        var tries = Number(img.dataset && img.dataset.healTries || 0);
        if (tries >= MAX_TRIES) { stats.gaveUp += 1; continue; }
        if (heal(img, tries, now)) acted += 1;
      } catch (err) {
        try {
          if (window.XLog && window.XLog.warn) window.XLog.warn("[tile-heal]", err);
        } catch (_) { /* one bad img must not kill the sweep */ }
      }
    }
    if (acted) log("[tile-heal] swept", tiles.length, "tiles,", acted, "retried");
    return acted;
  }

  function statsCopy() {
    return {
      sweeps: stats.sweeps,
      healed: stats.healed,
      gaveUp: stats.gaveUp,
      lastSweepAt: stats.lastSweepAt,
      sweepMs: SWEEP_MS,
      hungMs: HUNG_MS,
      maxTries: MAX_TRIES,
    };
  }

  // Contract for the gates. classify/bustUrl/sweep are pure enough to
  // EXECUTE against a stub DOM — the repo's rule: a source-shape test
  // passes against broken code, so the logic must be run, not read.
  window.__xyzoTileHeal = {
    sweep: sweep,
    classify: classify,
    bustUrl: bustUrl,
    stats: statsCopy,
    MAX_TRIES: MAX_TRIES,
    SWEEP_MS: SWEEP_MS,
    HUNG_MS: HUNG_MS,
  };

  // Auto-start unless a test asked not to (the bun contract test
  // supplies its own stub timers and asserts the interval itself).
  if (!window.__xyzoTileHealNoAuto) {
    setInterval(sweep, SWEEP_MS);
  }
})();
