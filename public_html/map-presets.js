/**
 * Map presets, the first-visit "cool map", and the saved / last-used
 * default map.  (Owner spec 2026-10-30.)
 *
 * Three things live here, all of them about WHAT MAP OPENS NEXT TIME:
 *
 *  1. PRESETS — a handful of curated "cool maps" (the layers control
 *     gets a ✨ Cool maps chip strip; one click applies one). Each
 *     preset is stored as a real app hash (`#lat,lng,zoom/density=
 *     /overlay=slug@pct,…`) and goes through the SAME parse/apply path
 *     a shared URL uses — a preset, a pasted link and a saved style can
 *     therefore never diverge.
 *
 *  2. FIRST VISIT — if the machine looks capable (`deviceTier()`:
 *     enough cores / RAM, no save-data, no 2G/3G) the very first load
 *     opens the coolest preset instead of the bare world view. Phones
 *     and thin machines get a light preset (Köppen wash only — PNG
 *     tiles, no grids to download).
 *
 *  3. DEFAULTS — the user can ⭐ save the current map as their default
 *     ("Next visit → My default"), or leave it on "Last used", in which
 *     case whatever they had on screen when they left is what opens
 *     next time (app.js auto-saves it via autoSave()). "✨ Cool" re-opens
 *     the curated preset on every visit.
 *
 * app.js owns everything that touches the live map (applyMapState,
 * captureMapState); this module is pure state + storage so it can be
 * tested head-less. It reads `localStorage` lazily off the global scope
 * so tests can inject their own store.
 */
(function () {
  const G = (typeof window !== "undefined" && window) ||
            (typeof globalThis !== "undefined" ? globalThis : {});

  const DEFAULT_KEY = "xyzo.defaultMapState"; // ⭐ the saved default
  const LAST_KEY = "xyzo.lastMapState";       // auto-saved last used
  const MODE_KEY = "xyzo.nextVisitMap";       // "auto" | "saved" | "cool"
  const MODES = ["auto", "saved", "cool"];

  // ── storage ────────────────────────────────────────────────────────
  function store() {
    try { return G.localStorage || null; } catch (_) { return null; }
  }
  function loadJson(key) {
    const s = store();
    if (!s) return null;
    try {
      const raw = s.getItem(key);
      const v = raw ? JSON.parse(raw) : null;
      return v && typeof v === "object" ? v : null;
    } catch (_) { return null; }
  }
  function saveJson(key, value) {
    const s = store();
    if (!s) return false;
    try { s.setItem(key, JSON.stringify(value)); return true; } catch (_) { return false; }
  }

  // ── state hygiene ──────────────────────────────────────────────────
  // A stored state only ever carries the fields applyMapState() knows.
  // Anything else (a corrupted key, a future experiment) is dropped
  // here rather than handed to the map.
  const MAX_OVERLAYS = 30;

  function sanitizeState(state) {
    if (!state || typeof state !== "object") return null;
    const out = {};
    if (Number.isFinite(state.lat)) out.lat = state.lat;
    if (Number.isFinite(state.lng)) out.lng = state.lng;
    if (Number.isFinite(state.zoom)) out.zoom = state.zoom;
    if (typeof state.base === "string" && state.base) out.base = state.base;
    if (typeof state.density === "string" && state.density) out.density = state.density;
    // The isobar DETAIL step, in hPa. It is part of the style, so a
    // preset that names it must carry it — otherwise the preset opens
    // the isobars at the reader's own step and the curated view is
    // not the view that was curated.
    //
    // Round to TWO decimals, not to a whole number: Math.round(0.5) is 1
    // and Math.round(0.25) is 0, so the old `Math.round(isoStep)` saved
    // a 0.5 hPa style as 1 (which then applied as 1 — a wrong step, not
    // a missing one) and a 0.25 or 0.1 style as 0, which setStep rejects
    // so the value was quietly ignored. Every step on the ladder is at
    // most two decimals, so this normalises float noise without moving
    // any real choice.
    if (Number.isFinite(state.isoStep) && state.isoStep > 0) {
      out.isoStep = Math.round(state.isoStep * 100) / 100;
    }
    if (typeof state.isoColour === "string" && state.isoColour) {
      out.isoColour = state.isoColour;
    }
    // WHICH analysis the lines are drawn from — the same argument: a
    // curated view of ECMWF's pressure field is not the same view in
    // GFS's.
    if (typeof state.isoSource === "string" && state.isoSource) {
      out.isoSource = state.isoSource;
    }
    // The pressure CHANGE map's WINDOW, the same argument: "the change
    // over the last day" and "the change over the last year" are
    // different pictures.
    if (typeof state.deltaWindow === "string" && state.deltaWindow) {
      out.deltaWindow = state.deltaWindow;
    }
    // The wind's STYLE, COLOUR and DENSITY, the same argument: a
    // curated wind map is not the same map in a different rendering,
    // nor at a different density.
    if (state.wind && typeof state.wind === "object") {
      const w = {};
      if (typeof state.wind.style === "string" && state.wind.style) {
        w.style = state.wind.style;
      }
      if (typeof state.wind.colour === "string" && state.wind.colour) {
        w.colour = state.wind.colour;
      }
      if (Number.isFinite(state.wind.density)) {
        w.density = state.wind.density;
      }
      if (w.style || w.colour || w.density != null) out.wind = w;
    }
    // The 2026 FAO rivers' DETAIL LEVEL, the same argument: "Major" and
    // "Full detail" are different pictures of the same network.
    if (typeof state.riversLevel === "string" && state.riversLevel) {
      out.riversLevel = state.riversLevel;
    }
    // …and BOTH rivers' line thicknesses, the same argument: a preset
    // is the exact picture too, and hairline against 5x is a different
    // map of the same rivers. A preset written before this change omits
    // them, and the reader's own choice stands.
    if (Number.isFinite(state.riversWeight)) out.riversWeight = state.riversWeight;
    if (Number.isFinite(state.riverWidth)) out.riverWidth = state.riverWidth;
    // The hydrological basins' DETAIL LEVEL, the same argument, and for
    // a stronger one: "Major basins" (the 235 named drainage regions)
    // and "Internal" (the 281 internally drained ones) are DIFFERENT
    // POPULATIONS, not two renderings of one.
    if (typeof state.basinLevel === "string" && state.basinLevel) {
      out.basinLevel = state.basinLevel;
    }
    // …and the scheme and the weight, on the same segment
    // (basins=<level>:<scheme>:<weight>) — a preset is the exact
    // picture too, and black-5px against blue-1px is a different map
    // of the same basins. A preset written before this change simply
    // omits them, and the reader's own choice stands.
    if (typeof state.basinScheme === "string" && state.basinScheme) {
      out.basinScheme = state.basinScheme;
    }
    if (Number.isFinite(state.basinWeight)) {
      out.basinWeight = state.basinWeight;
    }
    if (Array.isArray(state.overlays)) {
      out.overlays = [];
      for (const ov of state.overlays.slice(0, MAX_OVERLAYS)) {
        if (!ov || typeof ov !== "object") continue;
        const slug = typeof ov.slug === "string" ? ov.slug : null;
        if (!slug) continue;
        const pct = Number.isFinite(ov.pct)
          ? Math.max(0, Math.min(100, Math.round(ov.pct)))
          : null;
        out.overlays.push(pct == null ? { slug } : { slug, pct });
      }
    }
    if (Number.isFinite(state.ts)) out.ts = state.ts;
    // A state with NOTHING in it is not a state — and handing `{}` to
    // applyMapState would run its removal half and strip every overlay
    // off the map. An explicit "overlays: []" (a deliberately cleared
    // map) still counts: that IS a meaningful state.
    const hasOverlays = Array.isArray(out.overlays);
    if (out.lat == null && out.lng == null && out.zoom == null &&
        out.base == null && out.density == null && !hasOverlays) return null;
    return out;
  }

  /**
   * Parse an app hash (`#lat,lng,zoom/base=…/density=…/overlay=a@50,b`)
   * into the state shape applyMapState() consumes. Mirrors app.js's
   * parseMapHash() grammar on purpose — this module never imports
   * app.js (it is a browser global, not a module), and a preset that
   * fails to parse is simply not applied.
   */
  function parseHash(hash) {
    if (typeof hash !== "string" || hash.length < 2) return null;
    const parts = hash.replace(/^#/, "").split("/");
    const state = {};
    const coords = parts[0].split(",").map(Number);
    if (coords.length >= 3 && coords.every((n) => Number.isFinite(n))) {
      const [lat, lng, zoom] = coords;
      if (lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180 && zoom >= 1 && zoom <= 19) {
        state.lat = lat; state.lng = lng; state.zoom = zoom;
      }
    }
    for (let i = 1; i < parts.length; i++) {
      const p = parts[i];
      const base = p.match(/^base=(.+)$/);
      if (base) { try { state.base = decodeURIComponent(base[1]); } catch (_) {} }
      const density = p.match(/^density=(.+)$/);
      if (density) { try { state.density = decodeURIComponent(density[1]); } catch (_) {} }
      const iso = p.match(/^iso=(\d+(?:\.\d+)?)(?::([a-z]+))?/);
      if (iso) {
        try {
          const n = Number(iso[1]);
          if (Number.isFinite(n) && n > 0) state.isoStep = n;
          if (iso[2]) state.isoColour = iso[2];
        } catch (_) {}
      }
      // `isoSrc=<analysis>` — WHICH analysis the pressure lines are
      // drawn from. The grammar a preset speaks is deliberately the same
      // one a shared URL speaks, so a preset, a pasted link and a saved
      // style can never diverge.
      const isoSrc = p.match(/^isoSrc=([a-z]+)/);
      if (isoSrc) {
        try { state.isoSource = decodeURIComponent(isoSrc[1]); } catch (_) {}
      }
      // `delta=<window>` — the pressure CHANGE map's window. The same
      // grammar, the same reason: the ordinary chart and the change map
      // are different pictures of the same atmosphere.
      const delta = p.match(/^delta=([a-z0-9]+)/);
      if (delta) {
        try { state.deltaWindow = decodeURIComponent(delta[1]); } catch (_) {}
      }
      // `wind=<style>:<colour>:<density>` — how the wind animation is
      // drawn, coloured, and how much of it there is. Part of the
      // style, so it travels with a link and with a preset.
      //
      // THREE fields, anchored exactly as app.js's is. The old
      // two-field form matched NOTHING against
      // `wind=particles:speed:200`, so a preset carrying a density
      // dropped the whole segment and opened in the reader's own
      // rendering. Same grammar, both readers — that is the rule.
      const wind = p.match(/^wind=([^:/]+)(?::([^:/]+))?(?::([^:/]+))?$/);
      if (wind) {
        state.wind = {};
        if (wind[1]) state.wind.style = decodeURIComponent(wind[1]);
        // The same numeric-second-field rule app.js applies, for the
        // same reason: `wind=particles:200` is a density, and two
        // readers calling it different things is the bug this grammar
        // exists to prevent.
        const c2 = wind[2] ? decodeURIComponent(wind[2]) : null;
        const numericSecond = c2 != null && /^\d+$/.test(c2);
        if (c2 != null && !numericSecond) state.wind.colour = c2;
        const raw = wind[3] != null ? wind[3] : (numericSecond ? c2 : null);
        if (raw != null) {
          const d = Number(raw);
          if (Number.isFinite(d)) state.wind.density = d;
        }
      }
      // `rivers=<level>` and `rivers=<level>:<weight>` — the 2026 FAO
      // river network's detail line and line thickness.
      // The grammar a preset speaks is deliberately the same one a
      // shared URL speaks, so a preset, a pasted link and a saved style
      // can never diverge. Everything after the level is OPTIONAL: a
      // preset written before the thickness existed parses and simply
      // leaves the reader's own choice in force.
      // The weight is the WHOLE rest of the field and must be an
      // integer, so `rivers=medium:2.5` keeps its LEVEL and drops
      // only the weight — the same shape the URL parser has (the two
      // grammars must not drift).
      const rivers = p.match(/^rivers=([a-z]+)(?::([^:]+))?/);
      if (rivers) {
        try { state.riversLevel = decodeURIComponent(rivers[1]); } catch (_) {}
        const rawW = rivers[2];
        if (rawW != null && /^\d+$/.test(rawW)) {
          // Only a thickness the layer's own chips offer — read from
          // the LAYER, so there is no second copy of the list to drift.
          // Anything else is dropped rather than applied: a hand-edited
          // `rivers=medium:99` must not force the default over the
          // reader's stored 5x.
          const rwW = Number(rawW);
          const listW = G.FaoRiversLayer && G.FaoRiversLayer.WEIGHT_CHOICES;
          if (Array.isArray(listW) && listW.indexOf(rwW) >= 0) {
            state.riversWeight = rwW;
          }
        }
      }
      // `riverwidth=3` — the Natural Earth rivers' thickness, on its
      // own segment (it has no level to ride with, and `rivers=` is
      // the FAO network's). Same rule: offered values only.
      const riverWidth = p.match(/^riverwidth=(\d+)/);
      if (riverWidth) {
        const list = G.RiverLayer && G.RiverLayer.WEIGHT_CHOICES;
        const rw = Number(riverWidth[1]);
        if (Array.isArray(list) && list.indexOf(rw) >= 0) {
          state.riverWidth = rw;
        }
      }
      // `basins=<level>` — the hydrological basins' detail level. The
      // same grammar, the same reason: "major" and "internal" are
      // different populations of basins, so a preset that names one
      // must carry it.
      //
      // The pattern allows a hyphen because one of the four published
      // ids is "internal-detailed".
      // THREE fields, and the regex is EXTENDED rather than replaced:
      // an older `basins=internal` must keep parsing, while
      // `basins=internal:black:5` carries the scheme and the weight.
      // Everything after the level is optional — a preset that predates
      // them has nothing to say, so the reader's own choice stands.
      const basins = p.match(/^basins=([a-z-]+)(?::([a-z]+))?(?::(\d+))?/);
      if (basins) {
        try { state.basinLevel = decodeURIComponent(basins[1]); } catch (_) {}
        if (basins[2]) state.basinScheme = basins[2];
        if (basins[3]) {
          const bw = Number(basins[3]);
          if (Number.isFinite(bw)) state.basinWeight = bw;
        }
      }
      const overlay = p.match(/^overlay=(.+)$/);
      if (overlay) {
        let list = "";
        try { list = decodeURIComponent(overlay[1]); } catch (_) { list = overlay[1]; }
        state.overlays = list.split(",").map((entry) => {
          const at = entry.lastIndexOf("@");
          if (at <= 0) return { slug: entry };
          const pct = Number(entry.slice(at + 1));
          return {
            slug: entry.slice(0, at),
            pct: Number.isFinite(pct) && pct >= 0 && pct <= 100 ? pct : null,
          };
        }).filter((o) => o.slug);
      }
    }
    return sanitizeState(state);
  }

  // ── the curated presets ────────────────────────────────────────────
  //
  // `tier: "high"` presets are for a machine that can carry several
  // tile pyramids + grid downloads at once; "low" ones are cheap (PNG
  // tiles, no binary grids). COOL picks the one a first visit opens.
  //
  // "🌍 Earth portrait" is the FIRST-VISIT SHOWCASE (COOL_ID.high) —
  // the map xyzo.org opens with when the machine has nothing stored.
  // Changing what a first-time reader sees is a one-line change here:
  // point `hash` at whatever view you want, and `COOL_ID` below picks
  // the preset (by tier). It is NOT the map a returning reader gets —
  // bootPlan() prefers their ⭐ saved default, then their last-used
  // state, and only falls through to this when there is neither.
  //
  // Owner spec 2026-11-03: *"i really like having the wind and also all
  // the other base maps when we first load xyzo.org unless they already
  // have selected something else — use whatever they had for their last
  // view."* That is exactly bootPlan()'s precedence, so all that changed
  // was this hash.
  //
  // HISTORY OF THIS LIST, because it has been rewritten three times
  // and the reasons are the only thing that stops the next rewrite
  // from being a guess:
  //
  //   2026-11-04  the original set — geology, the (2014) ocean
  //               currents, the isobars at 1 hPa.
  //   2026-11-08  the owner's OWN map, pasted verbatim: FOURTEEN
  //               overlays. Geology and the currents out (a 2014
  //               altimetry field has no business in a showcase), the
  //               soil TYPE, the relief and the tectonic faults in,
  //               isobars to 0.25 hPa off GFS, the wind on the
  //               published speed ramp, the heavy washes raised
  //               (Köppen 20 → 100, soil 20 → 65, land cover 15 → 60)
  //               because the map is read as a PORTRAIT OF THE LAND.
  //   2026-12-07  REDUCED TO FIVE on the owner's word that *"we are
  //               adding too many overlays"*, with the usage table
  //               behind it: 57 % of sessions sat at exactly the
  //               shipped count untouched while 19 % had stripped the
  //               map to one or two layers. The five keep what the
  //               NAME promises (wind, pressure, climate, relief,
  //               people); the other nine are what tunePresets() adds
  //               back on evidence. The opacities came down with the
  //               count — they had been tuned for a fourteen-layer
  //               stack, where a Köppen wash at 100 % sat under nine
  //               other things.
  //
  // WHAT DOES NOT CHANGE BETWEEN REWRITES: the centre, the zoom, the
  // density and the four style segments (iso=, isoSrc=, wind=). Those
  // are the owner's VIEW, not their layer stack, and they have been
  // byte-stable since 2026-11-08.
  //
  // ZOOM 3, not a closer one: the guard test requires every cool map to
  // be a GLOBAL view (zoom ≤ 3), and this hash is already zoom 3, so
  // the rule and the owner's link agree. A first load should show the
  // world's wind, not a third of it.
  const PRESETS = [
    {
      // 🌍 EARTH PORTRAIT — the first-visit showcase (COOL_ID.high).
      //
      // REDUCED 2026-12-07 from FOURTEEN overlays to five, on the
      // owner's word: *"i think we are adding too many overlays"*, and
      // on the evidence behind it — 57 % of sessions sat at exactly the
      // shipped count without touching it, while 19 % of sessions had
      // stripped the map down to ONE or TWO layers. A showcase that a
      // fifth of readers immediately dismantle is a showcase with too
      // much in it.
      //
      // The five are what the name promises: the WIND over the world,
      // the PRESSURE beneath it, the CLIMATE and the RELIEF of the
      // land, and where the people are. Everything else — soil type,
      // faults, rain, the second river network, land cover — is what
      // tunePresets() adds back when readers actually reach for it,
      // bounded by the measured budget rather than by this list.
      //
      // The opacities came DOWN with the count. They were tuned for a
      // fourteen-layer stack, where a Köppen wash at 100 % sat under
      // nine other things; over five layers the same 100 % is a flat
      // climate map that hides the satellite underneath it.
      //
      // ZOOM 3 — every Cool map is a GLOBAL view (owner rule,
      // 2026-11-01), and the centre is the owner's own Gulf of Guinea
      // view, where the Congo basin's rivers, the equatorial rain and
      // the continental shelf's faults all show at once.
      id: "portrait", tier: "high", name: "🌍 Earth portrait", icon: "🌍",
      desc: "The wind over the world — climate, relief and the pressure lines beneath it",
      hash: "#2.1967,16.8750,3/density=max/overlay=wind-gfs@100,isobars@100,koppen@55,etopo@45,population-density-worldpop-1-km@25/iso=0.25:pressure/isoSrc=gfs/wind=particles:speed",
    },
    {
      // Reduced 2026-12-07 from nine overlays to three. The nine were
      // the showcase's context layers wearing a different name — eight
      // of them appeared in 🌍 Earth portrait too, which is why the
      // two chips were indistinguishable in the data.
      id: "population", tier: "high", name: "👥 Where people live", icon: "👥",
      desc: "Population density over cropland and soil",
      hash: "#14.0087,14.9414,3/density=max/base=light/overlay=population-density-worldpop-1-km@100,cropland-esa@45,soil-soilgrids@45",
    },
    {
      // Reduced 2026-12-07 from six to three. The three are the whole
      // point of the chip — the animation, the speed field it lies on,
      // and the pressure pattern underneath. Basins, climate and
      // relief were context, and context is what the budget is for.
      //
      // Zoom 3, the owner's own South Atlantic view pulled back to the
      // global zoom the rule asks for.
      id: "wind", tier: "high", name: "🌬️ Wind map", icon: "🌬️",
      desc: "Wind over its own speed field, with the pressure lines beneath",
      hash: "#23.1202,-34.1895,3/density=max/overlay=wind-gfs@100,wind-speed-gfs@35,isobars@100/iso=1/wind=flow:colourful",
    },
    {
      // Reduced 2026-12-07 from five to three: the street base is the
      // preset, so only the layers that change how the streets READ
      // stay — the relief under them and the land on them.
      id: "street", tier: "high", name: "🛣️ Street mode", icon: "🛣️",
      desc: "Street map under relief, cropland and land cover",
      hash: "#30.2211,-22.3242,3/density=max/base=street/overlay=etopo@45,cropland-esa@45,land-cover-esa@20",
    },
    {
      // Reduced 2026-12-07 from eleven to five. The moisture-transport
      // and instability fields were dropped on the evidence: four
      // sessions in thirty days carried either of them, against six
      // for lightning and seven for temperature — nobody was opening
      // them, so they were weight on every storm watch.
      id: "storm", tier: "high", name: "⛈️ Storm watch", icon: "⛈️",
      desc: "Temperature, wind, lightning and rain over the pressure beneath",
      hash: "#3.4257,15.9961,3/density=high/overlay=temperature@30,wind-gfs@100,lightning@60,nasa-rain@100,isobars@90",
    },
    {
      // Four layers, unchanged 2026-12-07 — already the lightest of
      // the themed chips, and each of the four IS the theme.
      id: "ocean", tier: "high", name: "🦠 Living ocean", icon: "🦠",
      desc: "Salinity, currents, waves and the plankton that drift in them",
      hash: "#0,-150,3/density=medium/overlay=salinity@70,ocean@85,waves@60,phytoplankton@85",
    },
    {
      // Reduced 2026-12-07 from five to three, and DIVERGED from
      // 🪨 Geological — the two chips used to differ by a single slug
      // (both carried magnetic, relief, geology, basins and rivers;
      // "geology" and "geology-macrostrat" are the SAME layer, so the
      // real difference was soil). This one is the geophysics: the
      // field, the relief it reads over, the basins it helps carve.
      id: "forces", tier: "high", name: "🧭 Hidden forces", icon: "🧭",
      desc: "The magnetic field over the relief and the basins it carves",
      hash: "#25,10,3/density=medium/overlay=magnetic@100,etopo@55,basins@80",
    },
    {
      // Reduced 2026-12-07 from six to three, and DIVERGED from
      // 🧭 Hidden forces (see that chip). This one is the rock and the
      // water: the geology wash with the basins and rivers that cut
      // through it. Kept the owner's own revised geology opacity (40,
      // from "we might need to go slightly lighter").
      id: "geology", tier: "high", name: "🪨 Geological", icon: "🪨",
      desc: "A light geology wash with the basins and rivers carved into it",
      hash: "#0.1923,15.5896,3/overlay=geology-macrostrat@40,basins@80,rivers@100",
    },
    {
      // Four layers, unchanged 2026-12-07 — each of the four IS the
      // theme (the night side, what moves over it, and who talks to
      // whom).
      id: "lights", tier: "high", name: "🌌 Night lights", icon: "🌌",
      desc: "Night lights, flights, shipping and the friendships between cities",
      hash: "#25,10,3/density=high/overlay=nasa-night@100,transport@45,facebook@70,city-names@100",
    },
    {
      // The SATELLITE view — the base layer and nothing else. (2026-11-14.)
      //
      // This is the LOW TIER's map: the one a machine that cannot carry
      // the showcase opens on its first visit. It was the "🌱 Climate
      // skin" (Köppen + city names), and the owner described what the
      // low tier should be — *"a low rez version without any overlays
      // except the satellite view"* — which is both lighter AND more
      // honest about what "low rez" means.
      //
      // IT WAS NOT LIGHT AFTER ALL: the city-name layer alone pulls the
      // 1.16 MB city index, and the Köppen wash is a tile pyramid of
      // its own. A bare satellite view is the basemap the reader was
      // going to look at anyway.
      //
      // tune: false — this chip PROMISES an empty map, so usage
      // evidence may never grow it. See TUNE.
      //
      // The pin density is MEDIUM, not the default map's max: the pins
      // are the heaviest thing a slow machine fetches (3,000 at max,
      // 1,500 at medium), and the density is a separate axis from the
      // overlays — the two views are the same MAP with a different
      // number of pins on it.
      tune: false,
      id: "plain", tier: "low", name: "🛰️ Satellite", icon: "🛰️",
      desc: "The satellite basemap alone — light enough for any device",
      hash: "#19.9733,0.0000,2/density=medium",
    },
    {
      // Reduced 2026-12-07 from two layers to one. The city-name layer
      // pulls the 1.16 MB city index on its own — it was the reason
      // this chip was called "light enough for any device" while not
      // being light at all — and four sessions in thirty days had it
      // on. The chip's own description never mentioned it.
      //
      // tune: false — TWO reasons, and the second is the interesting
      // one. It is a LOW-TIER chip, so its weight is a promise rather
      // than a preference, exactly like 🛰️ Satellite's. And its seed is
      // a SINGLE slug, so matching by shape calls every session that
      // has the Köppen wash on an "opener" of it — measured: 1,135 of
      // 1,445 sessions. A population that broad is not evidence about
      // this chip, it is evidence about the map.
      tune: false,
      id: "climate", tier: "low", name: "🌱 Climate skin", icon: "🌱",
      desc: "The Köppen climate wash — light enough for any device",
      hash: "#10,20,3/density=medium/overlay=koppen@35",
    },
  ];

  // The FIRST-VISIT map, by device tier: the showcase on a machine that
  // can carry it, the bare satellite view on one that cannot.
  //
  // The low tier used to be the "🌱 Climate skin" (Köppen + city names)
  // — which was NOT light: the city names alone pull a 1.16 MB index.
  // It is the satellite view now, which is what the owner asked for
  // (*"a low rez version without any overlays except the satellite
  // view"*) and what a slow machine can actually carry.
  const COOL_ID = { high: "portrait", low: "plain" };

  // ── THE DEFAULT MAP ─────────────────────────────────────────────────
  //
  // What the "🛰️ Default map" button in the BOTTOM BAR restores.
  //
  // Owner spec 2026-11-13: *"can you have a easy way to 'clear the map
  // to a default satellite only view'"* — and then, with a map of their
  // own: *"maybe this default map is wiser?"*, so the button restored
  // THEIR map (satellite, the wind animation over it, the pressure lines
  // under it).
  //
  // **THAT MAP WAS TOO SLOW ON SOME COMPUTERS** (owner, 2026-11-14:
  // *"its just too slow on some computers"*), and the wind animation is
  // the reason: it is a canvas that repaints every frame, over a field
  // that has to be fetched and contoured first. So the button went back
  // to what the first ask said it was — **"a default satellite only
  // view"** — and the hash below is the owner's own link to it,
  // VERBATIM: the world view, the satellite basemap, the pin density at
  // max, and **no overlays at all**.
  //
  // WHY IT IS A HASH AND NOT A LIST OF LAYERS: the map's vocabulary is
  // the hash (a shared link, a preset and a saved style all speak it),
  // so the button speaks it too and goes through the SAME parse → apply
  // path (`parseHash()` → `applyMapState()` → `applySavedStyle()` →
  // `applyLayersFromParsedHash()`). A button that assembled the view
  // itself would be a SECOND implementation of "what a map is", and the
  // second implementation is the one that drifts.
  //
  // `base` is stated HERE and not in the hash: the hash names no base
  // layer, so a reader who is on the street map and presses the button
  // would keep the street map. "The default map" means the default
  // BASEMAP too — the satellite one.
  //
  // THE HASH NAMES NO `overlay=` SEGMENT, and that is the POINT: the
  // hash-apply path only ADDS, but `applySavedStyle()` REMOVES every
  // overlay the state does not contain first — so a hash with no
  // overlays list is a hash that says "none", and the button clears the
  // map rather than adding to it.
  const DEFAULT_MAP = {
    id: "default",
    name: "🛰️ Default map",
    desc: "Satellite only — no overlays",
    hash: "#19.9733,0.0000,2/density=max",
    base: "satellite",
  };

  /** The default map, as a copy (a caller must not edit the constant). */
  function defaultMap() { return Object.assign({}, DEFAULT_MAP); }

  /**
   * The default map as a STATE (the shape applyMapState() consumes), or
   * null if the hash will not parse. The base layer is filled in here,
   * so the button always lands on the satellite basemap.
   */
  function defaultMapState() {
    const state = parseHash(DEFAULT_MAP.hash);
    if (!state) return null;
    if (!state.base) state.base = DEFAULT_MAP.base;
    return state;
  }


  // ── TUNING — what a preset BECOMES, from what readers actually do ────
  //
  // Owner spec 2026-12-07: "lets redo all the presets to be more
  // dynamic and based on what users actually use and are fast...
  // we just need to keep track of what other overlays people do when
  // they look at each 'primary' preset" — and, on size: "it
  // shouldn't be a fixed value.. but for most users we need it to be
  // minimal".
  //
  // THE SHAPE OF THE ANSWER: a preset is a small SHIPPED seed plus
  // whatever the evidence supports, bounded by a BUDGET THAT IS
  // MEASURED rather than typed (the API returns the 30th percentile
  // of how many overlays real sessions actually carry — see
  // /api/analytics/preset-affinity). Nothing here hard-codes how many
  // layers a map should have.
  //
  // WHY ADDITIONS ARE MEASURED AGAINST THE CHANGERS, NOT EVERYONE.
  // A preset is applied wholesale on boot, so among all of its openers
  // every shipped layer reads ~100% — it arrived that way, nobody
  // chose it. Only the readers who ended on a DIFFERENT map than the
  // one they were handed can say what is wanted. That is why the API
  // reports pct_of_changers beside pct_of_openers, and why this
  // function adds on the former and drops on the latter.
  //
  // NOTHING HERE MUTATES PRESETS. Every result is a copy carrying its
  // own hash and tune note, so a failed or unevidenced tune leaves the
  // curated hash exactly as the owner wrote it.
  const TUNE = {
    // Below this many opener sessions a preset's numbers are noise, so
    // the curated hash stands untouched.
    minOpeners: 12,
    // …and below this many CHANGERS there is nobody to add a layer ON
    // BEHALF OF. Openers tell you what people kept; only changers tell
    // you what they chose, and one reader's map is not a mandate — a
    // preset with forty openers and a single adjuster would otherwise
    // take that one person's whole layer stack.
    minChangers: 10,
    // A NON-seed layer joins when this share of the readers who
    // actually adjusted the map turned it on.
    addAt: 30,
    // A SEED layer leaves when fewer than this share of openers ended
    // up with it — most people who opened this preset took it off.
    dropAt: 50,
    // A median opacity overrides the shipped one only after it has
    // moved this far: a nudge is not a decision.
    opacityShift: 20,
    // Absolute rails on a budget read off the wire. The measured value
    // decides; these only stop a pathological answer from shipping a
    // map with one layer or with forty.
    budgetMin: 4,
    budgetMax: 10,
    // The NOISE FLOOR the trim works above. Retention of 99 % against
    // 100 % is one reader in a hundred, not a preference, and a trim
    // that acted on it would remove the wind animation from the wind
    // portrait to save one layer. A layer may only be trimmed for the
    // budget when it sits at least this far below the best-retained
    // layer still standing.
    trimGap: 8,
  };

  /**
   * The vocabulary a tuned preset may ADD from, or null when there is
   * none.
   *
   * app.js supplies it (a Set of every slug its layer table resolves).
   * With no vocabulary this function still DROPS — a seed slug is by
   * definition a layer the map already knows — but it never ADDS: a
   * slug nobody can resolve is a checkbox that does nothing, which is
   * worse than leaving the preset alone.
   */
  function knownSlugSet(explicit) {
    if (explicit instanceof Set) return explicit;
    if (Array.isArray(explicit)) return new Set(explicit);
    try {
      const fromWindow = G.__xyzoKnownLayerSlugs;
      if (typeof fromWindow === "function") {
        const s = fromWindow();
        if (s instanceof Set) return s;
      }
    } catch (_) { /* no vocabulary, no additions */ }
    return null;
  }

  /** The overlay list a preset ships, as fresh {slug, pct} objects. */
  function presetSeed(preset) {
    const st = presetState(preset);
    if (!st || !Array.isArray(st.overlays)) return [];
    return st.overlays.map((o) => ({ slug: o.slug, pct: o.pct }));
  }

  /**
   * Replace ONLY the overlay= segment of a preset's hash, leaving the
   * coordinates, the base, the density and every style segment (iso=,
   * wind=, basins= ...) exactly as they were.
   *
   * The tuned hash must still be a real app hash — it goes through the
   * same parse/apply path a shared link does, which is the whole reason
   * presets are stored as hashes in the first place.
   */
  function withOverlays(hash, overlays) {
    const parts = String(hash == null ? "" : hash).replace(/^#/, "").split("/");
    const seg = overlays && overlays.length
      ? "overlay=" + overlays.map((o) =>
          Number.isFinite(o.pct) ? o.slug + "@" + o.pct : o.slug).join(",")
      : null;
    for (let i = 1; i < parts.length; i++) {
      if (parts[i].indexOf("overlay=") === 0) {
        if (seg) parts[i] = seg;
        else parts.splice(i, 1);
        return "#" + parts.join("/");
      }
    }
    if (seg) parts.push(seg);
    return "#" + parts.join("/");
  }

  /** The measured budget, or null when the evidence does not support one. */
  function budgetFor(affinity, opts) {
    if (!affinity) return null;
    const budgets = affinity.budgets || null;
    if (budgets) {
      // A device segment with too little evidence answers null, and an
      // unmeasured segment must NOT invent a budget — it falls back to
      // the overall figure, which is always measured.
      const device = opts && opts.device;
      const specific = device && Number.isFinite(budgets[device]) ? budgets[device] : null;
      const v = specific != null ? specific : budgets.overall;
      if (Number.isFinite(v)) {
        return Math.max(TUNE.budgetMin, Math.min(TUNE.budgetMax, Math.round(v)));
      }
    }
    if (Number.isFinite(affinity.budget)) {
      return Math.max(TUNE.budgetMin, Math.min(TUNE.budgetMax, Math.round(affinity.budget)));
    }
    return null;
  }

  /**
   * Apply the usage evidence to every preset.
   *
   * @param {object|null} affinity  the /api/analytics/preset-affinity body
   * @param {object} [opts]  { knownSlugs: Set, device: "phone"|"desktop" }
   * @returns {Array<object>} copies of PRESETS, each with tune set to
   *   null (untouched) or to { openers, added, dropped, shifted, budget }.
   */
  function tunePresets(affinity, opts) {
    const options = opts || {};
    const known = knownSlugSet(options.knownSlugs);
    const list = affinity && Array.isArray(affinity.presets) ? affinity.presets : null;
    const budget = budgetFor(affinity, options);

    return PRESETS.map((p) => {
      const copy = Object.assign({}, p);
      copy.tune = null;

      // A preset that promises an EMPTY map must not grow one. The
      // satellite chip is advertised as "the satellite basemap alone",
      // and tuning it against readers who happen to run nine overlays
      // would quietly break that promise — the absence of layers IS
      // the feature there.
      if (p.tune === false) return copy;

      if (!list || budget == null) return copy;
      const a = list.find((x) => x && x.id === p.id);
      if (!a) return copy;
      if (!Number.isFinite(a.openers) || a.openers < TUNE.minOpeners) return copy;

      const stats = new Map();
      for (const ov of (a.overlays || [])) if (ov && ov.slug) stats.set(ov.slug, ov);

      // Enough people to have actually ADJUSTED this map. Drops and
      // opacity still run off the openers below; only the additions
      // wait for a crowd.
      const canAdd = Number.isFinite(a.changers) && a.changers >= TUNE.minChangers;

      const seed = presetSeed(p);
      const seedSlugs = new Set(seed.map((o) => o.slug));
      const retain = (slug) => {
        const st = stats.get(slug);
        return st && Number.isFinite(st.pct_of_openers) ? st.pct_of_openers : 100;
      };

      // 1. DROP — a seed layer most openers took off again.
      let kept = [];
      const dropped = [];
      for (const o of seed) {
        if (retain(o.slug) < TUNE.dropAt) dropped.push(o.slug);
        else kept.push(o);
      }

      // 2. ADD — what the readers who actually adjusted the map chose,
      //    best-evidenced first, stopping at the measured budget.
      const added = [];
      if (known && canAdd) {
        const candidates = [];
        for (const st of stats.values()) {
          if (st.in_seed || seedSlugs.has(st.slug)) continue;
          if (!known.has(st.slug)) continue;
          // No changers means no opinion: every opener is still on the
          // map they were handed, so nothing has been chosen yet.
          if (!Number.isFinite(st.pct_of_changers)) continue;
          if (st.pct_of_changers < TUNE.addAt) continue;
          candidates.push(st);
        }
        candidates.sort((x, y) =>
          (y.pct_of_changers - x.pct_of_changers) ||
          (y.pct_of_openers - x.pct_of_openers) ||
          String(x.slug).localeCompare(String(y.slug)));
        for (const st of candidates) {
          if (kept.length + added.length >= budget) break;
          // A median at (or near) zero means the readers who had it
          // were looking through it — not a layer to switch on.
          const pct = Number.isFinite(st.median_pct) && st.median_pct >= 5
            ? st.median_pct : null;
          added.push({ slug: st.slug, pct: pct });
        }
      }

      // 3. TRIM to the budget, least-retained seed layer first.
      //
      //    It stops the moment the remaining candidates are all
      //    retained EQUALLY: with no evidence to choose between them,
      //    dropping one would be arbitrary, and an arbitrary removal
      //    is worse than a preset sitting one layer over a guideline.
      while (kept.length + added.length > budget && kept.length > 1) {
        kept.sort((x, y) => retain(x.slug) - retain(y.slug));
        const lowest = kept[0];
        const best = retain(kept[kept.length - 1].slug);
        if (best - retain(lowest.slug) < TUNE.trimGap) break;
        dropped.push(lowest.slug);
        kept = kept.slice(1);
      }

      // 4. OPACITY — inherit the choice somebody actually made.
      const shifted = [];
      const finalList = kept.map((o) => {
        const st = stats.get(o.slug);
        if (st && Number.isFinite(st.median_pct) && Number.isFinite(o.pct) &&
            Math.abs(st.median_pct - o.pct) >= TUNE.opacityShift) {
          shifted.push(o.slug);
          return { slug: o.slug, pct: st.median_pct };
        }
        return o;
      }).concat(added);

      if (!dropped.length && !added.length && !shifted.length) return copy;

      const hash = withOverlays(p.hash, finalList);
      // A tuned hash that will not PARSE is a preset that does not
      // apply — the seed is strictly better than that, so ship it.
      if (!parseHash(hash)) return copy;

      copy.hash = hash;
      copy.tune = {
        openers: a.openers,
        changers: Number.isFinite(a.changers) ? a.changers : 0,
        budget: budget,
        added: added.map((o) => o.slug),
        dropped: dropped,
        shifted: shifted,
      };
      return copy;
    });
  }

  /**
   * The chip's tooltip tail for a tuned preset, or "" when untouched.
   *
   * It reports LAYERS ONLY. An opacity inherited from the evidence is
   * a real change to the picture but not to the map's CONTENTS, and a
   * tooltip that fires for a colour nudge teaches the reader to ignore
   * the tooltip — so a tune whose only effect was opacity says nothing.
   */
  function tuneNote(preset) {
    const t = preset && preset.tune;
    if (!t) return "";
    const bits = [];
    if (t.added.length) bits.push("+" + t.added.length);
    if (t.dropped.length) bits.push("-" + t.dropped.length);
    if (!bits.length) return "";
    // "sessions", not "readers": the number IS sessions (the table
    // holds one row per session per day), and a tooltip that rounds a
    // measurement up to a nicer word is a tooltip lying by one.
    const sessions = t.openers.toLocaleString("en-US");
    return "tuned from " + sessions + " sessions (" + bits.join(" ") + ")";
  }

  function presets() { return PRESETS.slice(); }
  function presetById(id) {
    return PRESETS.find((p) => p.id === id) || null;
  }

  /**
   * Is this machine worth showing the heavy showcase map to?
   *
   * "high" needs: no save-data, no 2G/3G, ≥ 4 cores, and either no RAM
   * info (desktop Safari/Firefox hide it) or ≥ 4 GB. A narrow screen
   * (< 480 px — a phone) is demoted unless it admits ≥ 8 GB: a dozen
   * tile pyramids and four grid downloads thermally throttle a phone
   * into a stuttering first impression.
   */
  function deviceTier(nav) {
    // `nav === null` means "there is no navigator" and must NOT fall
    // back to the ambient one (bun and workers define their own).
    const n = (nav === undefined && typeof navigator !== "undefined")
      ? navigator : nav;
    if (!n) return "low";
    try {
      const c = n.connection || n.webkitConnection || null;
      if (c) {
        if (c.saveData) return "low";
        if (c.effectiveType && /^(slow-2g|2g|3g)$/.test(c.effectiveType)) return "low";
      }
      const mem = typeof n.deviceMemory === "number" ? n.deviceMemory : null;
      if (mem != null && mem < 4) return "low";
      const cores = typeof n.hardwareConcurrency === "number" ? n.hardwareConcurrency : 0;
      if (cores && cores < 4) return "low";
      const w = typeof G.innerWidth === "number" ? G.innerWidth : 0;
      if (w > 0 && w < 480 && (mem == null || mem < 8)) return "low";
      return "high";
    } catch (_) { return "low"; }
  }

  /** The state a preset denotes, or null if it will not parse. */
  function presetState(preset) {
    if (!preset || typeof preset.hash !== "string") return null;
    return parseHash(preset.hash);
  }

  /** The preset a first visit (or "✨ Cool" mode) opens, for this device. */
  function coolPreset(nav) {
    return presetById(COOL_ID[deviceTier(nav)] || COOL_ID.low);
  }

  // ── defaults & last-used ───────────────────────────────────────────
  function saveDefault(state) {
    const clean = sanitizeState(state);
    if (!clean) return false;
    clean.ts = Date.now();
    return saveJson(DEFAULT_KEY, clean);
  }
  function getDefault() { return sanitizeState(loadJson(DEFAULT_KEY)); }
  function clearDefault() {
    const s = store();
    if (!s) return false;
    try { s.removeItem(DEFAULT_KEY); return true; } catch (_) { return false; }
  }

  function autoSave(state) {
    const clean = sanitizeState(state);
    if (!clean) return false;
    clean.ts = Date.now();
    return saveJson(LAST_KEY, clean);
  }
  function lastState() { return sanitizeState(loadJson(LAST_KEY)); }

  function getMode() {
    const s = store();
    let m = null;
    try { m = s ? s.getItem(MODE_KEY) : null; } catch (_) {}
    return MODES.indexOf(m) >= 0 ? m : "auto";
  }
  function setMode(mode) {
    const s = store();
    if (!s) return "auto";
    const m = MODES.indexOf(mode) >= 0 ? mode : "auto";
    try { s.setItem(MODE_KEY, m); } catch (_) {}
    return m;
  }

  /**
   * What the next visit should open with. Called by app.js ONLY when
   * the URL carried no hash and no ?base=/&overlay= — a shared link is
   * an explicit instruction and always wins.
   *
   * @returns {{source: "saved"|"auto"|"cool", state: object}|null}
   */
  function bootPlan(nav) {
    const mode = getMode();
    const def = getDefault();
    const last = lastState();

    // An explicit ⭐ default wins in every mode except "✨ Cool" —
    // there the user asked for the curated map, so that is what opens.
    if (mode !== "cool" && def) return { source: "saved", state: def };
    // No default saved (or it vanished with the storage): whatever they
    // used last time.
    if (mode !== "cool" && last) return { source: "auto", state: last };
    // First visit ever, or "✨ Cool" chosen: the curated map this
    // machine can carry.
    const p = coolPreset(nav);
    const state = p && presetState(p);
    if (state) return { source: "cool", state: state, presetId: p.id };
    return null;
  }

  const api = {
    DEFAULT_KEY, LAST_KEY, MODE_KEY, MODES,
    presets, presetById, presetState, coolPreset, deviceTier, parseHash,
    // What the presets BECOME once the usage evidence is applied.
    tunePresets, tuneNote, presetSeed, withOverlays, TUNE,
    sanitizeState,
    DEFAULT_MAP, defaultMap, defaultMapState,
    saveDefault, getDefault, clearDefault,
    autoSave, lastState,
    getMode, setMode,
    bootPlan,
  };

  if (typeof window !== "undefined") window.MapPresets = api;
  if (typeof globalThis !== "undefined") globalThis.MapPresets = api;
})();
