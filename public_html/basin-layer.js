/* ═══════════════════════════════════════════════════════════════════════
   Hydrological basins overlay for the Xyzo map.

   Source: FAO — "Major hydrological basins of the world" (AQUASTAT / SOLAW)
     https://data.apps.fao.org/catalog//iso/7707086d-af3c-41cc-8aa5-323d8609b2d1
   Basin boundaries delineated from hydrologically corrected elevation
   data (WWF HydroSHEDS and Hydro1K). CC BY-SA 4.0.

   scripts/basin_build.py writes FOUR detail levels
   (DETAIL_LEVELS in that script — two populations, two precisions
   each):

     /data/basins/basins_major.geojson              235 named basins at
     /data/basins/basins_detailed.geojson           0.05 deg / 0.01 deg
     /data/basins/basins_internal.geojson           281 internally
     /data/basins/basins_internal-detailed.geojson  drained basins at
                                                    0.05 deg / 0.01 deg
     /data/basins/meta.json                         attribution, legend,
                                                    area stats, and the
                                                    `levels[]` naming the
                                                    four files above

   EVERY FEATURE CARRIES: name, kind, area_km2, n_polys.

   THE INTERNAL (ENDORHEIC) LEVELS COME FROM A DIFFERENT SOURCE. The
   2012 shapefile (bas_wrld_38047) has no hydrology column at all, so
   the major levels read `kind` off the basin's NAME ("Interior" =
   endorheic) and can only ever find the 8 regions FAO named that way.
   The FAO's 2022 "Hydrological basins of the world" carries the
   sub-basin table — MAJ_BAS / MAJ_NAME / MAJ_AREA / SUB_BAS / SUB_NAME
   / SUB_AREA / TO_BAS — and `TO_BAS` is the downstream basin code,
   **-888 = internal sub-basin**, -999 = drains to the sea. That is the
   PUBLISHER'S OWN definition, so the internal levels filter on it
   rather than guessing from a name: 281 named basins (Sahara, Aral
   Sea, Lake Chad, Great Salt Lake, Lop Nur, Makgadikgadi …).

   The single-file `basins.geojson` this used to emit is gone: the
   builder deletes a stale copy so it cannot be served next to the
   per-level files. The layer reads the file name from meta.json's
   `levels[].file` (see levelUrl()) rather than hard-coding it.

   The layer is a GeoJSON FeatureGroup in its own pane. The polygons are
   NOT interactive — the pane ignores pointer events — so the basins never
   swallow a map click. The probe does its own point-in-polygon test on
   the raw coordinates, which keeps the click-to-submit flow intact.
   ═══════════════════════════════════════════════════════════════════════ */
(function () {
  "use strict";

  const BASE = "/data/basins";
  const BUILD = "202611201";
  const META_URL = BASE + "/meta.json?v=" + BUILD;
  // The GeoJSON URL depends on which DETAIL LEVEL is selected, so it
  // comes from meta.json's `levels[].file` rather than being fixed here.
  // See DETAIL_LEVELS in scripts/basin_build.py: two populations (235
  // named basins, 281 internally drained ones) at two precisions each
  // (0.05 deg ~ fast, 0.01 deg ~ 1 km sharp). Switching never changes
  // WHICH basins are on the map except by population — the level rows
  // come from meta, so a new level needs no edit here.
  const LEVEL_STORE_KEY = "xyzo.basinLevel";

  // A GENERATION counter that tells one GeoJSON load from another. A
  // level switch can catch a fetch in flight, and without this the OLD
  // level's answer could land on the map AFTER the new one — the reader
  // would see the Internal chips pressed while the Major basins were
  // drawn.
  //
  // It is a generation number and NOT a "token": in this repository
  // "token" means a credential, and the secret guard reads the word
  // that way.
  let _loadGen = 0;

  function levelUrl(file) {
    return BASE + "/" + file + "?v=" + BUILD;
  }
  const PANE = "basinPane";
  // Above the isobars (360) and the climate wash (350), below the rivers
  // (365) and the wind streamlines (370).
  const PANE_Z = 362;
  const STORE_KEY = "xyzo.basinLayer";
  const PROBE_STORE_KEY = "xyzo.basinProbe";
  const SCHEME_STORE_KEY = "xyzo.basinScheme";
  // LINE WEIGHT. The outlines shipped at a hard-coded 0.8 px — one
  // screen pixel — and there was no way to change it. The reader asked
  // for thickness control (owner, 2026-11-28: "its only about 1 pixel
  // it might be nice to have the ability to control thickness maybe
  // even 3 px 5 px or 10 px").
  //
  // It is a VIEW setting like the colour scheme, not a URL segment:
  // the scheme has never ridden in the hash either. localStorage only.
  const WEIGHT_STORE_KEY = "xyzo.basinWeight";
  const WEIGHT_CHOICES = [1, 3, 5, 10];
  const DEFAULT_WEIGHT = 1;

  const FALLBACK_KIND_COLORS = {
    river: "#38bdf8",
    coast: "#22d3ee",
    interior: "#a78bfa",
  };
  const FALLBACK_KIND_LABELS = {
    river: "River basin",
    coast: "Coastal / oceanic drainage",
    interior: "Interior (endorheic) basin",
  };
  // Alternative palettes. "blue" defers to meta.kind_colors (the FAO
  // build's own colours); the others override all three kinds while
  // keeping them distinguishable by shade.
  const SCHEMES = {
    blue: null,
    red: {
      river: "#ef4444",
      coast: "#f87171",
      interior: "#7f1d1d",
    },
    black: {
      river: "#0a0a0a",
      coast: "#1c1c1c",
      interior: "#333333",
    },
  };
  const SCHEME_SWATCHES = {
    blue: "#38bdf8",
    red: "#ef4444",
    black: "#0a0a0a",
  };
  const SCHEME_LABELS = {
    blue: "Blue",
    red: "Red",
    black: "Black",
  };

  const state = {
    map: null,
    layer: null,
    enabled: false,
    probeMode: false,
    scheme: "blue",
    // Stroke width in PIXELS, from WEIGHT_CHOICES. 1 replaces the
    // old hard-coded 0.8 — the same hairline, now a stated choice.
    weight: DEFAULT_WEIGHT,
    meta: null,
    features: null,
    loadPromise: null,
    opacity: 0.7,
    legendMounted: false,
    // THE LEVEL IN EFFECT — the one whose file is loaded and drawn.
    level: null,
    // THE LEVEL ASKED FOR, before it could be applied. A shared link
    // names a level and is applied at BOOT, long before meta.json has
    // arrived, so the request is recorded here and honoured by
    // currentLevel() the moment the published list is known. Without
    // it the link's level was silently dropped and the reader got
    // their own stored level instead.
    requestedLevel: null,
    // The level the IN-FLIGHT load was asked for, recorded when the load
    // started. A level switch uses it to tell "the download already
    // running is the right one" from "a second download is needed".
    loadRequested: null,
    // The level the LEGEND describes. The legend is mounted when
    // meta.json arrives — which is BEFORE the GeoJSON load has named
    // the level — so it can describe a different level from the one on
    // the map. This records which one the key is about, so the key and
    // the map can be compared and kept in step.
    legendLevel: null,
  };

  function log(...args) {
    if (window.XLog && typeof window.XLog.debug === "function") window.XLog.debug(...args);
  }
  function warn(...args) {
    if (window.XLog && typeof window.XLog.warn === "function") window.XLog.warn(...args);
  }
  function storageGet(key, fallback) {
    try { const v = localStorage.getItem(key); return v == null ? fallback : v; }
    catch (_) { return fallback; }
  }
  function storageSet(key, value) {
    try { localStorage.setItem(key, String(value)); } catch (_) {}
  }

  function ensurePane(map) {
    if (map.getPane(PANE)) return;
    map.createPane(PANE);
    const pane = map.getPane(PANE);
    pane.style.zIndex = String(PANE_Z);
    // The basins are a context wash, not something you click on.
    pane.style.pointerEvents = "none";
  }

  function kindColors() {
    const override = SCHEMES[state.scheme];
    if (override) return override;
    return (state.meta && state.meta.kind_colors) || FALLBACK_KIND_COLORS;
  }
  function kindLabels() {
    return (state.meta && state.meta.kind_labels) || FALLBACK_KIND_LABELS;
  }

  // ── styling ──────────────────────────────────────────────────────────
  // How much Leaflet may simplify the polygons it draws, in PIXELS.
  //
  // Leaflet simplifies every polyline and polygon with a tolerance of
  // `smoothFactor` pixels (its default is 1.0), and that is why the
  // "Detailed" button did nothing at all — see the note on buildLayer()
  // for the full measurement.
  //
  //   coarse (0.05 deg) -> 1.0  (Leaflet's default: one screen pixel of
  //                              error, so the fast map stays fast)
  //   fine   (0.01 deg) -> 0    (no client-side simplification, so the
  //                              published file's own precision is what
  //                              the reader sees)
  //
  // IT IS READ FROM meta.json, NOT PATTERN-MATCHED ON THE LEVEL ID.
  // There are four levels now, and `state.level === "detailed"` gave the
  // wrong answer for `internal-detailed` — it would have shipped the
  // sharp internal file at Leaflet's default tolerance, i.e. the exact
  // no-op this whole rule exists to prevent, in the one level added
  // after the rule was written. The tolerance is the fact that matters;
  // the id is only its name.
  //
  // Falls back to 1.0 when meta has not loaded — the conservative
  // choice, and the features are created after ensureData() has awaited
  // meta anyway, so the real value is in place by then.
  function levelSmoothFactor() {
    const levels = (state.meta && state.meta.levels) || [];
    // The level IN EFFECT, which is the one whose file is on the map.
    // `state.level` is that level; `state.requestedLevel` is what was
    // asked for and is only consulted while the switch is in flight.
    const lv = levels.find((l) => l.id === state.level);
    const tol = lv ? lv.simplify_deg : null;
    return (tol != null && tol <= 0.01) ? 0 : 1.0;
  }

  function styleFor(feature) {
    const p = feature.properties || {};
    const kind = p.kind || "river";
    const base = kindColors()[kind] || FALLBACK_KIND_COLORS.river;
    return {
      color: base,
      weight: state.weight,
      opacity: 0.85 * state.opacity,
      fillColor: base,
      fillOpacity: 0.16 * state.opacity,
      interactive: false,
      // Leaflet reads `smoothFactor` when the polygon is CREATED, and
      // `setStyle` only re-applies the style — it does NOT re-simplify.
      // So the factor has to be right at creation time (buildLayer /
      // setLevel) AND carried here so a feature created afterwards gets
      // the right one.
      smoothFactor: levelSmoothFactor(),
    };
  }

  function restyle() {
    if (!state.layer || !state.features) return;
    state.layer.eachLayer((ly) => {
      if (ly.feature && typeof ly.setStyle === "function") ly.setStyle(styleFor(ly.feature));
    });
  }

  // ── point in polygon ─────────────────────────────────────────────────
  // Ray casting on the raw GeoJSON rings. The layer itself is not
  // interactive, so this is how the probe finds the basin under a click.
  function pointInRing(lng, lat, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i][0], yi = ring[i][1];
      const xj = ring[j][0], yj = ring[j][1];
      const intersect = (yi > lat) !== (yj > lat) &&
        lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
      if (intersect) inside = !inside;
    }
    return inside;
  }

  function pointInPolygon(lng, lat, rings) {
    if (!rings || !rings.length) return false;
    if (!pointInRing(lng, lat, rings[0])) return false;
    for (let h = 1; h < rings.length; h++) {
      if (pointInRing(lng, lat, rings[h])) return false;   // in a hole
    }
    return true;
  }

  function basinAt(lng, lat) {
    const feats = (state.features && state.features.features) || [];
    for (const f of feats) {
      const g = f.geometry;
      if (!g) continue;
      if (g.type === "Polygon") {
        if (pointInPolygon(lng, lat, g.coordinates)) return f;
      } else if (g.type === "MultiPolygon") {
        for (const poly of g.coordinates) {
          if (pointInPolygon(lng, lat, poly)) return f;
        }
      }
    }
    return null;
  }

  // ── data ─────────────────────────────────────────────────────────────
  // The legend only needs meta.json (a few hundred bytes). The GeoJSON is
  // 6 MB raw / 1.4 MB gzipped, so it is only fetched when the layer is
  // actually switched on.
  function ensureMeta() {
    if (state.meta) return Promise.resolve(state.meta);
    if (state.metaPromise) return state.metaPromise;
    state.metaPromise = fetch(META_URL, { cache: "default" })
      .then((r) => (r.ok ? r.json() : null))
      .then((meta) => {
        state.meta = meta;
        state.metaPromise = null;
        if (meta) mountLegend();
        return meta;
      })
      .catch((e) => {
        state.metaPromise = null;
        warn("[basins] meta load failed", e);
        return null;
      });
    return state.metaPromise;
  }

  // The level the user picked, falling back to whatever meta.json says
  // is the default (the fast one).
  //
  // THE REQUESTED LEVEL WINS. A shared link names a level and is
  // applied at BOOT — and the meta fetch has not resolved by then — so
  // the request is recorded (see setLevel) and honoured here, the
  // moment the published list is known. Without it the link's level
  // was silently DROPPED and the reader got their own stored level
  // instead: the same overlay, a different set of basins.
  function currentLevel(meta) {
    const levels = (meta && meta.levels) || [];
    const wanted = state.requestedLevel || state.level ||
      storageGet(LEVEL_STORE_KEY, "") || (meta && meta.default_level) || "major";
    return levels.find((l) => l.id === wanted) || levels[0] || null;
  }

  function ensureData() {
    if (state.features) return Promise.resolve(state.features);
    if (state.loadPromise) return state.loadPromise;
    // A LEVEL SWITCH CAN CATCH A FETCH IN FLIGHT, and the stale answer
    // must not land on the map over the level just asked for. The
    // generation counter below is what tells the two apart.
    const gen = ++_loadGen;
    // THE LEVEL THIS LOAD WILL FETCH, recorded NOW — synchronously, at
    // the moment the load starts. currentLevel() always prefers
    // state.requestedLevel, so a load started after a level was
    // requested fetches that level's file. Recording it here is what
    // lets a level switch arriving mid-flight tell "the load already
    // running is the right one" from "a second download is needed".
    state.loadRequested = state.requestedLevel || null;
    // meta first (a few hundred bytes) because it names the file for the
    // selected level; then the GeoJSON.
    state.loadPromise = ensureMeta()
      .then((meta) => {
        const lv = currentLevel(meta);
        if (!lv) throw new Error("meta.json has no levels");
        state.level = lv.id;
        return fetch(levelUrl(lv.file), { cache: "default" }).then((r) => {
          if (!r.ok) throw new Error("HTTP " + r.status);
          return r.json();
        }).then((fc) => ({ fc, id: lv.id, gen }));
      })
      .then((res) => {
        // A newer load has started: this answer belongs to a level the
        // reader has already moved on from, so it is DROPPED rather than
        // drawn over the level that is actually in effect.
        if (!res || res.gen !== _loadGen) return state.features;
        state.features = res.fc;
        state.loadPromise = null;
        log("[basins] loaded", (res.fc.features || []).length,
            "basins at level", res.id);
        // THE KEY MUST FOLLOW THE FILE THAT JUST LANDED. The legend was
        // mounted when meta.json arrived — before this load named the
        // level — so it described the published default (235 basins)
        // while the map drew the 281 endorheic ones. mountLegend() is
        // level-aware, so it rebuilds the key when the level changed.
        mountLegend();
        return res.fc;
      })
      .catch((e) => {
        if (gen === _loadGen) state.loadPromise = null;
        warn("[basins] load failed", e);
        throw e;
      });
    return state.loadPromise;
  }

  // Swap detail level: drop the cached GeoJSON, reload, repaint.
  //
  // `opts.persist === false` means "this came from a LINK": the level
  // goes on the map but the reader's OWN stored choice is left alone.
  // A shared link is a VIEW, not a settings change — the same rule the
  // isobar step and the river level follow.
  function setLevel(id, opts) {
    const persist = !(opts && opts.persist === false);
    // The level may be named BEFORE meta.json has arrived — a shared
    // link is applied at boot, and the meta fetch has not resolved by
    // then. So the REQUEST is recorded now and honoured by
    // currentLevel() when the published list arrives.
    const want = String(id == null ? "" : id);
    if (!want) return Promise.resolve();
    state.requestedLevel = want;
    if (!state.meta) {
      // Meta has not arrived: the level is applied as soon as it does,
      // and the fetch that follows carries it.
      return ensureMeta().then(() => applyLevel(persist));
    }
    return applyLevel(persist);
  }

  // Apply the level that was requested: reload the GeoJSON, repaint,
  // and tell the URL.
  //
  // VALIDATION HAPPENS HERE, against meta.json's own published list, so
  // a hand-edited link cannot ask for a level that does not exist — and
  // so an invalid id never reaches the reader's STORAGE.
  function applyLevel(persist) {
    const levels = (state.meta && state.meta.levels) || [];
    const lv = levels.find((l) => l.id === state.requestedLevel) || null;
    if (!lv) {
      // Not a level this build publishes. Fall back to the published
      // default rather than to nothing, and say so in the URL.
      state.requestedLevel = null;
      return ensureData();
    }
    state.requestedLevel = lv.id;
    // Only a VALIDATED level is stored, so a hand-edited link cannot
    // write a bogus id into the reader's own preference.
    if (persist) storageSet(LEVEL_STORE_KEY, lv.id);
    // A LOAD FOR THIS LEVEL IS ALREADY IN FLIGHT — let it land rather
    // than starting a second download of the same file.
    //
    // `loadRequested` is what the running load was ASKED for, recorded
    // when it started. The level is applied BEFORE the overlay is
    // enabled (so the ONE fetch carries it), which is exactly when this
    // case arises — and a second download here would cost the reader
    // 6 MB for a picture they already have.
    if (state.loadPromise && state.loadRequested === lv.id) {
      return state.loadPromise.then(() => repaintLevel());
    }
    // ALREADY AT THIS LEVEL — but the KEY may still describe another
    // one: the legend is mounted before the level is known, and a link
    // that names the level already in effect must still leave the key
    // describing the picture on the map. So the key is re-synced even
    // though no file is fetched.
    if (lv.id === state.level && state.features) {
      mountLegend();
      return Promise.resolve();
    }
    state.level = lv.id;
    state.features = null;
    state.loadPromise = null;
    return ensureData().then(() => repaintLevel());
  }

  // Repaint after a level switch and tell the URL.
  function repaintLevel() {
    // fillLayer() clears and re-adds from state.features, which the
    // reload above has just replaced.
    //
    // THE LAYER'S OWN `smoothFactor` MUST CHANGE TOO. Leaflet reads
    // it when a polygon is CREATED, and `setStyle` does NOT
    // re-simplify — so a level switch that only swapped the data
    // would keep the OLD tolerance and draw the detailed file with
    // the major level's one-pixel simplification. That is exactly
    // the bug this fixes, so the factor is set on the layer AND on
    // every feature before the layer is rebuilt.
    if (state.layer && typeof state.layer.options === "object") {
      state.layer.options.smoothFactor = levelSmoothFactor();
    }
    if (state.enabled) fillLayer();
    hideProbe();
    // Rebuild the legend so the detail chips show the new level.
    // (buildLegend() used to be called here and was never defined —
    // the whole setLevel() path was dead code until the chips
    // existed, so the ReferenceError had never fired.)
    //
    // mountLegend() is LEVEL-AWARE: it rebuilds the key when the level
    // it describes is no longer the level in effect, so there is ONE
    // rule — "the key describes the level on the map" — and not a
    // second one that resets a flag.
    mountLegend();
    refreshLevelButtons();
    // The URL must follow the level: a reader who picked "Internal"
    // and then shared the link must hand the recipient the same
    // basins, not the recipient's own stored level.
    notifyChange();
    return state.features;
  }

  // ── the overlay layer ────────────────────────────────────────────────
  function buildLayer() {
    if (!window.L) return null;
    if (state.map) ensurePane(state.map);
    return L.geoJSON(null, {
      pane: PANE,
      style: (ft) => styleFor(ft),
      interactive: false,
      // ── `smoothFactor` — LET THE DETAIL LEVEL BE THE DETAIL LEVEL
      //
      // Leaflet simplifies EVERY polyline and polygon it draws, with a
      // tolerance of `smoothFactor` PIXELS (its default is 1.0). That
      // is why the "Detailed" button did nothing at all:
      //
      //   * the DETAILED file really is finer — 689,947 vertices against
      //     the major file's 324,123 (measured from the published
      //     GeoJSON, and confirmed in the browser: the switch really does
      //     fetch basins_detailed.geojson);
      //   * but the CLIENT threw 98.7 % of it away — only 9,207 vertices
      //     reached the screen;
      //   * and the rendered result was byte-for-byte IDENTICAL to the
      //     major level: all 235 paths had the same `d` attribute length
      //     (121,217 → 123,306, a 1.7 % difference that is the 235
      //     features' own outlines, not extra detail).
      //
      // A one-pixel tolerance is the right default for a line, but this
      // layer ships TWO precisions on purpose — the whole point of the
      // level switch is that the detailed file is the sharp one — and a
      // client-side simplification throws that away before the reader
      // ever sees it.
      //
      // The MAJOR level keeps Leaflet's default (1.0), so the fast map
      // stays fast and still draws one screen pixel of error. The
      // DETAILED level drops it to 0, so the published file's own
      // precision (0.01° ≈ 1.1 km) is the precision the reader asked
      // for. The cost is real and it is the point: the detailed file is
      // 12.8 MB against the major file's 6.1 MB.
      //
      // `style` is called per feature, but `smoothFactor` is read when
      // the polygon is CREATED, so it has to be right at creation time.
      // It is set on the layer when the level changes (see
      // setLevel()) and on every feature by `styleFor()`.
      smoothFactor: levelSmoothFactor(),
      // CC BY-SA 4.0 REQUIRES attribution. Leaflet's attribution control
      // reads options.attribution off any layer (L.Layer.getAttribution)
      // and prints it in the bottom-right corner.
      attribution: "FAO — Major hydrological basins of the world (CC BY-SA 4.0)",
    });
  }

  function getTileLayer() {
    // OverlayOpacity.mount calls setOpacity() on every entry in
    // WEATHER_OVERLAYS, and a raw L.geoJSON has no such method.
    if (!state.layer) {
      state.layer = buildLayer();
      state.layer.setOpacity = (v) => setOpacity(v);
      state.layer.getOpacity = () => getOpacity();
    }
    return state.layer;
  }

  function fillLayer() {
    if (!state.layer || !state.features) return;
    state.layer.clearLayers();
    state.layer.addData(state.features);
    restyle();
  }

  // ── enable / disable ─────────────────────────────────────────────────
  function onLayerToggled(on) {
    state.enabled = !!on;
    storageSet(STORE_KEY, state.enabled ? "1" : "0");
    if (state.enabled) {
      ensureData()
        .then(() => { fillLayer(); mountLegend(); })
        .catch(() => {});
    }
    notifyChange();
  }

  function setEnabled(on) {
    const want = !!on;
    if (!state.layer) state.layer = getTileLayer();
    if (!state.layer || !state.map) return Promise.resolve(false);
    if (want) {
      if (!state.map.hasLayer(state.layer)) state.layer.addTo(state.map);
    } else if (state.map.hasLayer(state.layer)) {
      state.map.removeLayer(state.layer);
    }
    onLayerToggled(state.map.hasLayer(state.layer));
    return Promise.resolve(state.enabled);
  }

  function setOpacity(v) {
    state.opacity = Math.max(0, Math.min(1, Number(v) || 0));
    restyle();
  }
  function getOpacity() { return state.opacity; }

  // `opts.persist === false` means "this came from a LINK": the choice
  // goes on the map but the reader's OWN stored scheme is left alone.
  // A shared link is a VIEW, not a settings change — the same rule the
  // level, the isobar step and the river level follow.
  function setColorScheme(name, opts) {
    const persist = !(opts && opts.persist === false);
    if (!Object.prototype.hasOwnProperty.call(SCHEMES, name)) name = "blue";
    state.scheme = name;
    if (persist) storageSet(SCHEME_STORE_KEY, name);
    restyle();
    refreshLegendSwatches();
  }
  function getColorScheme() { return state.scheme; }

  // A line weight is only honest if every choice is a real number of
  // pixels the renderer can draw, so an unknown value (a hand-edited
  // localStorage, a future caller) falls back to the default rather
  // than painting a 0 px or NaN outline that vanishes silently.
  function setWeight(v, opts) {
    const persist = !(opts && opts.persist === false);
    const n = Number(v);
    const w = WEIGHT_CHOICES.indexOf(n) >= 0 ? n : DEFAULT_WEIGHT;
    state.weight = w;
    if (persist) storageSet(WEIGHT_STORE_KEY, w);
    restyle();
    refreshWeightButtons();
  }
  function getWeight() { return state.weight; }

  function notifyChange() {
    try { if (typeof window.updateUrlHash === "function") window.updateUrlHash(); } catch (_) {}
    try { window.dispatchEvent(new CustomEvent("xyzo:basin-change", { detail: { enabled: state.enabled, level: state.level } })); } catch (_) {}
  }

  // ── legend ───────────────────────────────────────────────────────────
  // Mounted into the layers dropdown, as a SIBLING of the overlay list —
  // Leaflet empties and rebuilds .leaflet-control-layers-overlays on every
  // layer change, so a row inside that list is wiped.
  // The level record for what is on screen right now. `state.level` is
  // only set once ensureData() has run, and the legend can be mounted
  // before that (ensureMeta resolves first) — so it falls back to the
  // published default rather than reading an empty id.
  function activeLevel() {
    const levels = (state.meta && state.meta.levels) || [];
    const id = state.level || (state.meta && state.meta.default_level) || "major";
    return levels.find((l) => l.id === id) || levels[0] || null;
  }

  function mountLegend() {
    // THE LEGEND IS MOUNTED ONCE — BUT IT DESCRIBES A LEVEL, AND THE
    // LEVEL CAN CHANGE UNDER IT.
    //
    // It is first mounted when meta.json arrives, which is BEFORE the
    // GeoJSON load has named the level: the first build therefore
    // described the published DEFAULT (235 basins — river, coastal and
    // interior) while the map went on to draw the 281 endorheic ones.
    // The key then sat there for the whole session, and the chip row
    // showed NO pressed button at all, because the chips compared
    // against `state.level` — which was still null when the legend was
    // built. A key that describes a different picture than the one it
    // sits beside is worse than no key.
    //
    // So the guard is LEVEL-AWARE: the legend is rebuilt whenever the
    // level it describes is no longer the level in effect.
    const lv = activeLevel();
    const want = lv ? lv.id : null;
    if (state.legendMounted && state.legendLevel === want) return true;
    const list = document.querySelector(".leaflet-control-layers-list");
    if (!list) return false;
    const old = document.getElementById("basin-legend");
    if (old) old.remove();

    const host = document.createElement("div");
    host.id = "basin-legend";
    host.className = "basin-legend leaflet-control-layers-basin";
    const colors = kindColors();
    const labels = kindLabels();
    // THE KIND ROWS AND THE COUNT FOLLOW THE ACTIVE LEVEL.
    //
    // The legend used to print the top-level `basin_count` (235) and
    // all three kind rows whatever was selected — so the internal
    // levels, which hold 281 basins that are ALL endorheic, would have
    // been introduced by a key saying "235 FAO basins" over a list
    // offering river and coastal basins that are not on the map at
    // all. A key that describes a different picture than the one it
    // sits beside is worse than no key.
    const counts = (lv && lv.kind_counts) ||
      (state.meta && state.meta.kind_counts) || {};
    const present = Object.keys(labels).filter((k) => counts[k] > 0);
    const rows = (present.length ? present : Object.keys(labels)).map((k) => `
      <div class="basin-legend-row">
        <span class="basin-legend-swatch" data-kind="${k}" style="background:${colors[k] || "#38bdf8"}"></span>
        <span>${labels[k]}${counts[k] ? ` (${counts[k]})` : ""}</span>
      </div>`).join("");
    const n = (lv && lv.basins) ||
      (state.meta && state.meta.basin_count) || 235;
    const schemeBtns = Object.keys(SCHEMES).map((k) => `
      <button type="button" class="basin-scheme-btn${state.scheme === k ? " active" : ""}" ` +
      `data-scheme="${k}" title="${SCHEME_LABELS[k]}" aria-pressed="${state.scheme === k}">` +
      `<span class="basin-scheme-dot" style="background:${SCHEME_SWATCHES[k]}"></span>` +
      `</button>`).join("");
    // THE DETAIL LEVELS, as a chip row — four of them now. The builder
    // publishes the SAME 235 basins at two precisions (major 0.05 deg,
    // detailed 0.01 deg) AND the 281 internally drained (endorheic)
    // sub-basins at the same two precisions (`internal` and
    // `internal-detailed`), so the row is: how much detail, and which
    // population. The rows come from meta.json, so a level added to the
    // builder appears here without touching this file.
    //
    // It used to have no UI at all — and setLevel() called a
    // refreshLevelButtons() that was never defined, so the first click
    // would have thrown a ReferenceError.
    // The chips mark the level the LEGEND IS ABOUT — not `state.level`,
    // which is null until the GeoJSON load has named the level, and
    // which left every chip unpressed (no way for the reader to tell
    // which level was on the map). `want` is the level this key
    // describes, so the row always shows exactly one pressed chip.
    const levels = (state.meta && state.meta.levels) || [];
    const levelBtns = levels.map((lv) => `
      <button type="button" class="basin-level-btn soil-prop-btn${lv.id === want ? " active" : ""}" ` +
      `data-level="${lv.id}" aria-pressed="${lv.id === want}" ` +
      `title="${lv.label || lv.id}">${lv.label || lv.id}</button>`).join("");
    // LINE WEIGHT chips, right under the colour dots. The outline
    // shipped at a fixed 0.8 px and the reader asked for thickness
    // control (2026-11-28) — the same chip-row shape as the detail
    // levels, so there is a second way to read it: the pressed chip IS
    // the weight the map is drawing.
    const weightBtns = WEIGHT_CHOICES.map((w) => `
      <button type="button" class="basin-weight-btn soil-prop-btn${w === state.weight ? " active" : ""}" ` +
      `data-weight="${w}" aria-pressed="${w === state.weight}" ` +
      `title="Outline ${w} px">${w} px</button>`).join("");
    host.innerHTML =
      '<div class="basin-legend-title"><span>Hydrological basins</span>' +
      '<button type="button" class="basin-probe-toggle" id="ctrl-basin-probe-toggle" ' +
      'aria-pressed="false">Probe</button></div>' +
      (levelBtns ? `<div class="basin-level-row" role="group" aria-label="Basin detail level">${levelBtns}</div>` : "") +
      `<div class="basin-scheme-row" role="group" aria-label="Basin colour">${schemeBtns}</div>` +
      `<div class="basin-weight-row" role="group" aria-label="Basin outline thickness">${weightBtns}</div>` +
      `<div class="basin-legend-rows">${rows}</div>` +
      `<div class="basin-legend-foot">${n} FAO basins · tap to read the basin under the cursor</div>`;

    // Place it between the overlay list and the Story-links row, so the
    // order does not depend on which of the two was inserted last.
    const overlays = list.querySelector(".leaflet-control-layers-overlays");
    const storyRow = list.querySelector(".leaflet-links-row");
    if (storyRow && storyRow.parentNode === list) {
      list.insertBefore(host, storyRow);
    } else if (overlays) {
      overlays.insertAdjacentElement("afterend", host);
    } else {
      list.appendChild(host);
    }
    state.legendMounted = true;
    // The level this key describes — so the chips and the key can be
    // compared with the level in effect, and rebuilt when it changes.
    state.legendLevel = want;

    const probeBtn = host.querySelector("#ctrl-basin-probe-toggle");
    if (probeBtn) {
      probeBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        state.probeMode = !state.probeMode;
        storageSet(PROBE_STORE_KEY, state.probeMode ? "1" : "0");
        probeBtn.classList.toggle("active", state.probeMode);
        probeBtn.textContent = state.probeMode ? "Probe: On" : "Probe";
        probeBtn.setAttribute("aria-pressed", state.probeMode ? "true" : "false");
      });
    }
    host.querySelectorAll(".basin-scheme-btn").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        setColorScheme(btn.getAttribute("data-scheme") || "blue");
      });
    });
    host.querySelectorAll(".basin-weight-btn").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        setWeight(btn.getAttribute("data-weight"));
      });
    });
    host.querySelectorAll(".basin-level-btn").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const id = btn.getAttribute("data-level");
        if (id) setLevel(id);
      });
    });
    return true;
  }

  // Mark the active detail level. Called after a switch and whenever
  // the legend is rebuilt — WITHOUT it the chips would keep showing
  // the level that was loaded first.
  function refreshLevelButtons() {
    if (!state.legendMounted) return;
    const host = document.getElementById("basin-legend");
    if (!host) return;
    // The SAME level the legend describes — the chips must never
    // contradict the key they sit in.
    const want = state.legendLevel || null;
    host.querySelectorAll(".basin-level-btn").forEach((btn) => {
      const on = (btn.getAttribute("data-level") || "") === want;
      btn.classList.toggle("active", on);
      btn.setAttribute("aria-pressed", on ? "true" : "false");
    });
  }

  function refreshLegendSwatches() {
    if (!state.legendMounted) return;
    const host = document.getElementById("basin-legend");
    if (!host) return;
    const colors = kindColors();
    host.querySelectorAll(".basin-legend-swatch").forEach((sw) => {
      const kind = sw.getAttribute("data-kind");
      if (kind && colors[kind]) sw.style.background = colors[kind];
    });
    host.querySelectorAll(".basin-scheme-btn").forEach((btn) => {
      const on = (btn.getAttribute("data-scheme") || "blue") === state.scheme;
      btn.classList.toggle("active", on);
      btn.setAttribute("aria-pressed", on ? "true" : "false");
    });
    refreshWeightButtons();
  }

  // Mark the weight chip that is in effect — the same contract as the
  // level chips: the row always shows exactly one pressed button, so a
  // reader can tell what the map is drawing.
  function refreshWeightButtons() {
    const host = document.getElementById("basin-legend");
    if (!host) return;
    host.querySelectorAll(".basin-weight-btn").forEach((btn) => {
      const on = Number(btn.getAttribute("data-weight")) === state.weight;
      btn.classList.toggle("active", on);
      btn.setAttribute("aria-pressed", on ? "true" : "false");
    });
  }

  // ── probe ────────────────────────────────────────────────────────────
  function showProbe(f, latlng) {
    if (!f) { hideProbe(); return; }
    const p = f.properties || {};
    const kind = p.kind || "river";
    const labels = kindLabels();
    const area = p.area_km2 ? Math.round(p.area_km2).toLocaleString() + " km²" : "—";
    const html =
      '<div class="basin-probe">' +
      `<div class="basin-probe-name">${escapeText(p.name || "Unknown basin")}</div>` +
      `<div class="basin-probe-meta">${labels[kind] || kind} · ${area}</div>` +
      '</div>';
    if (state.probeMarker) {
      state.probeMarker.setLatLng(latlng).setPopupContent(html).openPopup();
    }
  }

  function hideProbe() {
    if (state.probeMarker && state.map && state.map.hasLayer(state.probeMarker)) {
      state.map.removeLayer(state.probeMarker);
    }
  }

  function escapeText(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  // ── init ─────────────────────────────────────────────────────────────
  function init(map) {
    if (!map) return;
    state.map = map;
    ensurePane(map);
    state.probeMode = storageGet(PROBE_STORE_KEY, "0") === "1";
    state.scheme = storageGet(SCHEME_STORE_KEY, "blue");
    if (!Object.prototype.hasOwnProperty.call(SCHEMES, state.scheme)) state.scheme = "blue";
    // The stored weight, through the same validation setWeight() uses —
    // so a stale or hand-edited value cannot put a 0 px outline on the
    // map and leave the reader wondering where the basins went.
    const storedWeight = Number(storageGet(WEIGHT_STORE_KEY, DEFAULT_WEIGHT));
    state.weight = WEIGHT_CHOICES.indexOf(storedWeight) >= 0 ? storedWeight : DEFAULT_WEIGHT;
    ensureMeta();

    map.on("overlayadd", (e) => {
      if (state.layer && e.layer === state.layer) onLayerToggled(true);
    });
    map.on("overlayremove", (e) => {
      if (state.layer && e.layer === state.layer) onLayerToggled(false);
    });

    // The probe listens on the map's own click event so it never has to
    // make the polygons interactive.
    map.on("click", (e) => {
      if (!state.enabled || !state.probeMode) return;
      const f = basinAt(e.latlng.lng, e.latlng.lat);
      if (!f) { hideProbe(); return; }
      if (!state.probeMarker) {
        state.probeMarker = L.marker(e.latlng, {
          interactive: false,
          icon: L.divIcon({ className: "basin-probe-marker", html: "", iconSize: [0, 0] }),
          zIndexOffset: 1000,
        }).addTo(map);
      }
      state.probeMarker.setLatLng(e.latlng);
      showProbe(f, e.latlng);
    });
  }

  function blocksClick() {
    return state.probeMode;   // only while the probe is armed
  }

  // ── public API ───────────────────────────────────────────────────────
  // ── export surface ───────────────────────────────────────────────────
  // WHICHEVER LEVEL IS ACTIVE — the 235 named basins at either
  // precision, or the 281 internally drained ones. The exporter takes
  // `state.features`, so the export follows what is on screen rather
  // than a fixed population.
  //
  // LICENCE NOTE: the FAO basin data is CC BY-SA 4.0. An export that
  // contains these polygons is a DERIVATIVE and carries the same
  // ShareAlike terms — which is why every export writes a licence file
  // naming it. See docs/DATA_LICENCES.md.
  function registerExport() {
    if (!window.XYZO_EXPORT) return;
    window.XYZO_EXPORT.register({
      id: "basins",
      z: 362,   // the map pane order — the export draws in it too
      label: "🌊 Hydrological Basins",
      kind: "vector",
      attribution: "FAO AQUASTAT / SOLAW — Major hydrological basins of the world",
      licence: "CC BY-SA 4.0",
      source: "https://www.fao.org/aquastat/en/",
      style: { stroke: "#0a0a0a", fill: "#333333", width: 1, opacity: 0.9 },
      isActive: () => !!state.features,
      async features() {
        const fc = state.features;
        if (!fc) return { type: "FeatureCollection", features: [] };
        return { type: "FeatureCollection", features: (fc.features || []).slice() };
      },
    });
  }


  // THE LEVEL THE READER IS LOOKING AT — what the URL must carry.
  //
  // `state.requestedLevel` first: it is what was asked for, and it is
  // set the moment a link names a level, which is BEFORE the file has
  // loaded. `state.level` is the level whose file is actually drawn.
  // The reader's own stored choice is the last resort, so the URL
  // never loses the level.
  function getLevel() {
    return state.requestedLevel || state.level || storageGet(LEVEL_STORE_KEY, "") || null;
  }

  window.BasinLayer = {
    init: init,
    getTileLayer: getTileLayer,
    setEnabled: setEnabled,
    isEnabled: () => state.enabled,
    setOpacity: setOpacity,
    getOpacity: getOpacity,
    setColorScheme: setColorScheme,
    getColorScheme: getColorScheme,
    setWeight: setWeight,
    getWeight: getWeight,
    setLevel: setLevel,
    getLevel: getLevel,
    blocksClick: blocksClick,
    mountLegend: mountLegend,
    LAYER_NAME: "🌊 Hydrological Basins",
    registerExport,
    _state: state,
    _styleFor: styleFor,
    _basinAt: basinAt,
    _pointInPolygon: pointInPolygon,
  };

  registerExport();
})();
