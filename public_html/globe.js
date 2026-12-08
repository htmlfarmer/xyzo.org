/* ═══════════════════════════════════════════════════════════════════════
   3D globe view for Xyzo.

   The main map is Leaflet and stays Leaflet — the canvas pin renderer,
   the isobar layer, the basins probe and the layers dropdown are all
   deeply Leaflet-coupled, and a full engine swap would be a rewrite.

   This is a SEPARATE view (globe.html) built on MapLibre GL JS, which
   has a native globe projection. It renders the same data and the same
   overlays:

     basemap    Esri World Imagery (Web Mercator raster, reprojected)
     overlays  Köppen, Soil, Cropland, Land Cover, Geology  (tile pyramids)
                NASA Satellite / Rain / Night                (GIBS XYZ)
                Rivers, Basins, Magnetic lines, Isobars      (GeoJSON)
                Temperature                                  (baked image)
      pins       the story pins from /api/pins/map

   Two flat-map overlays deliberately do NOT port:
     · Wind streamlines — the animation is a screen-space canvas tied
       to Leaflet's 2D projection; particles behind the globe have no
       meaningful screen position.
     · Geologic contacts — the USGS layer is WMS (BBOX/GetMap), and
       MapLibre raster sources need an XYZ {z}/{x}/{y} template.

   A globe is a different projection, not a different world: a shared
   pin links back to the flat map at the same place, and the flat map
   links here.
   ═══════════════════════════════════════════════════════════════════════ */
(function () {
  "use strict";

  const V = "202612081849";
  const q = (p) => p + (p.includes("?") ? "&" : "?") + "v=" + V;

  // The hash AS IT ARRIVED, captured before MapLibre can touch it.
  //
  // It is read by two boot decisions that must be known SYNCHRONOUSLY:
  // the markers state (the first "load" handler decides whether to
  // fetch the pins at all) and the magnetic field (the hash writer must
  // not publish the DEFAULT field before the link's field has been
  // read). Both are pure string reads of the URL, so they happen here
  // — at module scope — rather than after an await.
  const RAW_HASH = location.hash || "";

  // field-bake.js owns the canonical Web-Mercator bake and the ramp.
  // It is loaded by globe.html BEFORE this file. Without it the three
  // gridded field overlays (temperature, lightning, the magnetic wash)
  // cannot be painted at all — and a half-painted field is worse than
  // an absent one, so say so loudly rather than silently.
  if (!window.XYZO_FIELD_BAKE) {
    const msg = "globe.js: field-bake.js did not load — the temperature, " +
      "lightning and magnetic-wash overlays are unavailable";
    if (window.XLog && window.XLog.error) window.XLog.error(msg);
    else if (window.console && window.console.warn) window.console.warn(msg);
  }

  // ── persisted settings ───────────────────────────────────────────────
  // Overlay on/off + opacity and the projection survive a reload, same
  // contract as the flat map's layerPrefs. Stored under xyzo.globe.* so
  // the two views never clobber each other.
  const SETTINGS_KEY = "xyzo.globe.settings";
  function loadSettings() {
    try { return JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}"); }
    catch (_) { return {}; }
  }
  function saveSettings(s) {
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch (_) {}
  }
  const settings = loadSettings();

  // NASA GIBS uses a date segment in the URL; bake it once at load,
  // same convention as the flat map's nasaDate().
  function nasaDate(daysAgo) {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() - (daysAgo || 0));
    return d.getUTCFullYear() + "-" +
      String(d.getUTCMonth() + 1).padStart(2, "0") + "-" +
      String(d.getUTCDate()).padStart(2, "0");
  }

  // ── the basins' COLOUR and OUTLINE STRENGTH ──────────────────────────
  //
  // Both were wrong, and the second is why the owner reported "I don't
  // see the black outlines":
  //
  //   1. THE OUTLINE WAS PAINTED AT THE FILL'S BASE. `line-opacity`
  //      inherited `baseOpacity(o, "fill-opacity")` = 0.16, where the
  //      flat map draws the same hairline at 0.85 — a 5.3x difference
  //      on a 0.8 px stroke. MEASURED on the live globe against a
  //      fill-only baseline (animations hidden, baseline noise 0 px):
  //      shipped = 5,119 px changed but only **2** above delta 40;
  //      at the flat map's 0.85 = 11,558 px and **4,179** strong.
  //      It was being drawn — invisibly.
  //
  //   2. ONE COLOUR, IGNORED BY THE READER'S SCHEME. The flat map
  //      offers blue/red/black in its legend (localStorage
  //      "xyzo.basinScheme") and colours each feature by its KIND
  //      (river / coast / interior). The globe hardcoded a single
  //      #38bdf8 for every feature, so a reader on "black" got sky-blue
  //      here — verified by storing black and reading the paint back.
  //
  // `SCHEMES.blue` is `null` in basin-layer.js, meaning "use the
  // published kind_colors"; those published values are what this falls
  // back to, so the two views agree without a network round trip before
  // the first paint. The parity test asserts these equal the flat map's
  // FALLBACK_KIND_COLORS and the published meta.json.
  //
  // DECLARED ABOVE the `const OVERLAYS` that calls it: a const below
  // its use is in the temporal dead zone and the WHOLE module fails to
  // evaluate (the isobar colour lesson — the layer is dead and nothing
  // says so).
  const BASIN_SCHEMES = {
    blue: null,                                    // -> published kind_colors
    red: { river: "#ef4444", coast: "#f87171", interior: "#7f1d1d" },
    black: { river: "#0a0a0a", coast: "#1c1c1c", interior: "#333333" },
  };
  const BASIN_KIND_COLORS = { river: "#38bdf8", coast: "#22d3ee", interior: "#a78bfa" };
  // The OUTLINE's own base. It shares the scheme's colour with the fill
  // but NOT its opacity: a wash at 0.16 and a hairline that has to read
  // over it are two different jobs.
  const BASIN_LINE_OPACITY = 0.85;

  // ── the OUTLINE'S WIDTH — the same four choices as the flat map ────
  //
  // basin-layer.js ships WEIGHT_CHOICES = [1, 3, 5, 10] px with
  // DEFAULT_WEIGHT = 1, persisted in "xyzo.basinWeight". The globe had
  // NONE of it: the stroke was hardcoded to 0.8 px in the fill branch,
  // the store was never read, and there was no chip to change it — so a
  // reader who thickened the basins in 2D came back to a 0.8 px hairline
  // in 3D, and could not fix it from here.
  //
  // The list and the default are MIRRORED from basin-layer.js rather
  // than imported (the flat module needs a Leaflet map to load), so a
  // test asserts the two stay identical — a second source of truth that
  // nothing checks is how they drift.
  const BASIN_WEIGHTS = [1, 3, 5, 10];
  const BASIN_DEFAULT_WEIGHT = 1;

  // Set from a SHARED LINK at boot, and never from localStorage: a
  // link is a VIEW, so opening someone else's map must not overwrite
  // the reader's own stored choice (the same rule every layer
  // preference follows). null means "no link said anything" and the
  // stored choice stands.
  let linkBasinScheme = null;
  let linkBasinWeight = null;

  function basinWeight() {
    // A link that named a weight wins for this view; otherwise the
    // reader's own stored weight.
    if (linkBasinWeight != null) return linkBasinWeight;
    let raw = null;
    try { raw = localStorage.getItem("xyzo.basinWeight"); } catch (_) { /* private mode */ }
    const n = Number(raw);
    // Same validation setWeight() uses on the flat side: an unknown
    // value (hand-edited storage, a future caller) falls back rather
    // than painting a 0 px outline that vanishes silently.
    return BASIN_WEIGHTS.indexOf(n) >= 0 ? n : BASIN_DEFAULT_WEIGHT;
  }

  // The scheme NAME (not its colours) — the hash writer needs the
  // token, because the link must carry `blue`/`red`/`black`, not the
  // hex values they resolve to. basinColors() is built on it so the
  // two can never disagree about which scheme is in effect.
  function basinSchemeName() {
    // A link that named a scheme wins for this view (see
    // linkBasinWeight above for why it does not touch storage).
    if (linkBasinScheme && Object.prototype.hasOwnProperty.call(BASIN_SCHEMES, linkBasinScheme)) {
      return linkBasinScheme;
    }
    let name = "blue";
    try {
      const v = localStorage.getItem("xyzo.basinScheme");
      if (v && Object.prototype.hasOwnProperty.call(BASIN_SCHEMES, v)) name = v;
    } catch (_) { /* private mode: the default stands */ }
    return name;
  }

  function basinColors() {
    return BASIN_SCHEMES[basinSchemeName()] || BASIN_KIND_COLORS;
  }

  // A MapLibre `match` on the feature's own `kind`, so one toggle still
  // shows three basins the way the flat map does (river / coastal /
  // interior) rather than flattening them to a single hue.
  function basinKindColor(c) {
    return ["match", ["get", "kind"],
      "river", c.river, "coast", c.coast, "interior", c.interior,
      c.river];
  }

  function basinPaint() {
    const c = basinColors();
    const rgb = basinKindColor(c);
    return {
      "fill-color": rgb,
      "fill-opacity": 0.16,
      "fill-outline-color": rgb,
      "line-opacity": BASIN_LINE_OPACITY,
      // The reader's chosen stroke, from the SAME store the flat map
      // writes. The fill branch below used to hardcode 0.8 here, which
      // is neither the flat map's default (1) nor any of its choices.
      "line-width": basinWeight(),
    };
  }

  // ── the RIVERS' WIDTH — the same four choices as the flat map ────────
  //
  // river-layer.js ships WEIGHT_CHOICES = [1, 2, 3, 5] with
  // DEFAULT_WEIGHT = 1, persisted in "xyzo.rivers.weight". The globe
  // had NONE of it: the stroke was a hardcoded 1.1 px, the store was
  // never read and there was no chip to change it — so a reader who
  // thickened the rivers in 2D came back to a hairline in 3D and could
  // not fix it from here.
  //
  // MIRRORED from river-layer.js rather than imported (the flat module
  // needs a Leaflet map to load), and a test asserts the two lists stay
  // identical — a second source of truth nothing checks is how they
  // drift.
  const RIVER_WEIGHTS = [1, 2, 3, 5];
  const RIVER_DEFAULT_WEIGHT = 1;
  // The globe's own published width for this layer — the flat map's
  // multiplier scales it, so 1x is exactly what always shipped.
  const RIVER_BASE_WIDTH = 1.1;

  // A SHARED LINK's thickness, captured HERE — at module load, before
  // the map exists and therefore before any paint is built. Capturing
  // it later (the way the basin level is read, inside loadBasins())
  // would be too late: paint: is evaluated when this file runs, so a
  // link's width has to be known by then or the layer is added at the
  // reader's stored width and only a chip click corrects it.
  // location.hash is still the INCOMING one at this point — nothing in
  // this file rewrites it until the style's load HANDLER runs, which is
  // async (the gate in globe.bun.test.js finds that handler by its
  // first occurrence, so this comment must not spell it out).
  //
  // A link is a VIEW: it wins for this view and never touches the
  // reader's own stored choice (null means "no link said anything").
  let linkRiverWidth = null;
  (function captureRiverWidthFromLink() {
    try {
      const part = (location.hash || "").replace(/^#/, "").split("/")
        .find((p) => p.indexOf("riverwidth=") === 0);
      if (!part) return;
      const w = Number(part.slice("riverwidth=".length));
      // The flat map's own choice set, so the two views agree about
      // what a legal thickness is.
      if (RIVER_WEIGHTS.indexOf(w) >= 0) linkRiverWidth = w;
    } catch (_) { /* no link, or storage refused */ }
  })();

  function riverWeight() {
    // A link that named a thickness wins for this view; otherwise the
    // reader's own stored thickness.
    if (linkRiverWidth != null) return linkRiverWidth;
    let raw = null;
    try { raw = localStorage.getItem("xyzo.rivers.weight"); } catch (_) { /* private mode */ }
    const n = Number(raw);
    // Same validation setWeight() uses on the flat side: an unknown
    // value (hand-edited storage, a future caller) falls back rather
    // than painting a line that vanishes or a wall.
    return RIVER_WEIGHTS.indexOf(n) >= 0 ? n : RIVER_DEFAULT_WEIGHT;
  }

  // ── overlays ──────────────────────────────────────────────────────────
  // The same assets the flat map uses, so the two views agree.
  // ── WHAT EACH OVERLAY IS FROM ─────────────────────────────────────
  //
  // MapLibre's attribution control prints `source.attribution`, and
  // ONLY for a source whose layer is currently visible — so a credit
  // appears and disappears with its checkbox, exactly as Leaflet's
  // control does. That is the whole mechanism; there is nothing else
  // to keep in sync.
  //
  // Attribution is assigned to the source object AFTER addSource,
  // never passed in the spec: the IMAGE source schema has no
  // `attribution` property, so passing one is a validation ERROR that
  // refuses to create the source at all (measured: `sources.c: unknown
  // property "attribution"`, and no layer). Raster and GeoJSON accept
  // it in the spec, but one path for all three is worth more than two
  // paths that agree today — see creditSource().
  //
  // The strings are the FLAT MAP'S OWN, so the two views credit the
  // same source in the same words. Two of them cannot be a flat
  // string and are resolved instead: SOIL follows the property in
  // effect (ISRIC vs OpenLandMap) and ISOBARS follows the analysis
  // the API actually answered with — which is not always the one
  // asked for (source=hrrr outside CONUS falls back to gfs).
  const OVERLAY_ATTRIBUTION = {
    koppen: "Köppen-Geiger: Beck et al. (2018), CC BY 4.0",
    cropland: "ESA WorldCover 10 m v200 (2021) — CC BY 4.0",
    landcover: "ESA WorldCover 10 m v200 (2021) — CC BY 4.0",
    geology: "Macrostrat (CC BY 4.0, UW Macrostrat Lab)",
    "nasa-sat": "© NASA GIBS / Suomi NPP VIIRS",
    "nasa-rain": "© NASA GIBS / GPM IMERG",
    "nasa-night": "© NASA GIBS / Black Marble",
    facebook: "© NOAA SOS Explorer — Facebook Friendships",
    population:
      "Population density: WorldPop, University of Southampton — CC BY 4.0",
    rivers: "Natural Earth (public domain)",
    basins: "FAO — Major hydrological basins of the world (CC BY-SA 4.0)",
    mag: "NOAA NCEI / BGS — World Magnetic Model 2025",
    temp: "NOAA NCEP GFS — 2 m air temperature",
    lightning: "WWLLN / ARVE Research — Global Lightning Climatology v2",
    "wind-speed": "NOAA NCEP GFS",
    wind: "NOAA NCEP GFS — 10 m wind",
    "ocean-current":
      "OSCAR Sea Surface Velocity (ESR / NASA PO.DAAC) via NOAA CoastWatch",
    earthquakes:
      "U.S. Geological Survey, Earthquake Hazards Program (public domain)",
    faults:
      "USGS Earthquake Hazards Program (public domain) · GEM GAF-DB (CC BY-SA 4.0)",
    "language-regions":
      "Glottolog (CC BY-SA 4.0) · Natural Earth (public domain)",
  };

  // ISOBAR credits, verbatim from isobar-layer.js's SOURCE_ATTRIBUTIONS
  // — the two copies are pinned equal by tests/isobar-credit.bun.test.js,
  // because ECMWF's Terms of Use require THEIR wording, prominently.
  const ISO_ATTRIBUTION = {
    ecmwf:
      "Pressure lines based on data and products of the European Centre for " +
      "Medium-Range Weather Forecasts (ECMWF) — CC BY 4.0",
    gfs: "Pressure lines: NOAA NCEP GFS analysis — public domain",
    hrrr: "Pressure lines: NOAA HRRR 3 km analysis — public domain",
  };

  // The SOIL credit, mirroring soil-layer.js's PROP_ATTRIBUTION +
  // default: nine properties are ISRIC's, the USDA orders are
  // OpenLandMap's, and a credit that names the wrong publisher is a
  // licence breach in the most visible place on the page.
  function soilAttribution(prop) {
    return prop === "usda"
      ? "OpenLandMap-soildb (OpenGeoHub Foundation) — CC BY 4.0"
      : "SoilGrids 2.0 (ISRIC) — CC BY 4.0";
  }

  // The credit an overlay should carry RIGHT NOW. Dynamic for the two
  // overlays whose source is not one publisher: SOIL follows the
  // property in effect (pass `saved` so a globe-only reader's choice
  // counts, exactly as the tiles do) and ISOBARS follows the analysis
  // in use.
  function attributionFor(o, saved) {
    if (!o) return null;
    if (o.key === "soil") {
      return soilAttribution(soilPropFor(o, saved && saved.prop));
    }
    if (o.key === "isobars") {
      return ISO_ATTRIBUTION[isoSourceInUse] || ISO_ATTRIBUTION.gfs;
    }
    return OVERLAY_ATTRIBUTION[o.key] || null;
  }

  // ONE way onto a source, for every source type. Sets the credit and
  // returns silently when there is nothing to credit or the source is
  // not there yet (loaders create theirs later).
  function creditSource(id, text) {
    if (!text) return;
    const s = map.getSource(id);
    if (s) s.attribution = text;
  }

  const OVERLAYS = [
    {
      key: "koppen",
      label: "🌍 Köppen Climate",
      type: "raster",
      tiles: [q("/data/koppen/tiles/{z}/{x}/{y}.png")],
      maxzoom: 6,
      opacity: 0.5,
    },
    {
      key: "soil",
      label: "🟫 Soil",
      type: "raster",
      // wrb, NOT texture. The flat map's defaultProp() is "wrb"
      // (soil-layer.js), and the globe used to hardcode the texture
      // pyramid here — so the SAME link opened on two different soil
      // maps, and a fresh profile saw "Soil texture" in 3D and
      // "Soil groups (WRB)" in 2D. See soilPropFor().
      tiles: [q("/data/soil/wrb/tiles/{z}/{x}/{y}.png")],
      maxzoom: 6,
      opacity: 0.55,
      // TEN property pyramids; the switcher below swaps which one the
      // single "soil" checkbox controls. The ORDER IS THE FLAT MAP'S
      // PROP_ORDER verbatim, because props[0] is the fallback default —
      // with texture first, this array was the second of the two places
      // the wrong default was written.
      props: ["wrb", "usda", "texture", "clay", "sand", "silt", "phh2o", "soc", "bdod", "cec"],
    },
    {
      key: "cropland",
      label: "🌾 Cropland (ESA)",
      type: "raster",
      tiles: [q("/data/cropland/cropland/tiles/{z}/{x}/{y}.png")],
      maxzoom: 6,
      opacity: 0.55,
    },
    {
      key: "landcover",
      label: "🗺️ Land Cover (ESA)",
      type: "raster",
      tiles: [q("/data/cropland/landcover/tiles/{z}/{x}/{y}.png")],
      maxzoom: 6,
      opacity: 0.55,
    },
    {
      key: "geology",
      label: "🪨 Geology (Macrostrat)",
      type: "raster",
      tiles: ["/api/tile/mirror/macrostrat/{z}/{x}/{y}"],
      tileSize: 512,
      maxzoom: 14,
      opacity: 0.7,
    },
    {
      key: "nasa-sat",
      label: "🛰️ NASA Satellite (True Color)",
      type: "raster",
      tiles: [q("/api/tile/satellite/" + nasaDate(1) + "/{z}/{y}/{x}")],
      maxzoom: 9,
      opacity: 0.85,
    },
    {
      key: "nasa-rain",
      label: "🌧️ NASA Rain Rate (IMERG)",
      type: "raster",
      tiles: [q("/api/tile/rain/" + nasaDate(2) + "/{z}/{y}/{x}")],
      // Level6 supports zoom 0..6 — asking for 7+ returns HTTP 400 from GIBS.
      maxzoom: 6,
      opacity: 0.65,
    },
    {
      key: "nasa-night",
      label: "🌌 NASA Earth at Night",
      type: "raster",
      tiles: [q("/api/tile/night/2016-01-01/{z}/{y}/{x}")],
      maxzoom: 8,
      opacity: 0.8,
    },
    {
      key: "facebook",
      label: "🤝 Facebook Friendships",
      type: "raster",
      tiles: [q("/data/facebook/tiles/{z}/{x}/{y}.png")],
      maxzoom: 5,
      opacity: 0.6,
    },
    {
      key: "population",
      label: "🧍 Population density (WorldPop, 1 km)",
      type: "raster",
      // Served through OUR OWN mirror, exactly as the flat map does —
      // so the two views fetch the same bytes from the same cache.
      // No `q()` token: an /api/ route is not a static asset, and the
      // geology entry beside it omits it for the same reason.
      tiles: ["/api/tile/mirror/worldpop/{z}/{x}/{y}"],
      // The mirror serves to z15 (see tileMirror.ts) and the flat
      // layer's MAX_NATIVE_ZOOM is 15 — one ceiling, declared once
      // per file, pinned apart by tile-mirror.test.ts. Past it
      // MapLibre overzooms the z15 tile rather than asking for a
      // placeholder, so the picture never goes blank.
      maxzoom: 15,
      // 1.0 is the flat map's own default (population-layer.js's
      // state.opacity, measured at 100% on the slider) — the two
      // views must open on the same strength.
      opacity: 1,
    },
    {
      key: "rivers",
      label: "💧 Rivers",
      type: "line",
      url: q("/data/rivers/rivers.geojson"),
      opacity: 0.85,
      // `line-opacity` here is the paint's INTRINSIC base, and the slider
      // multiplies it (see baseOpacity). It used to be 0.85 — which
      // equalled the slider default, so the old replace-don't-multiply
      // bug was invisible on rivers while it buried the basins. Now that
      // the two multiply, 1.0 keeps rivers at exactly the strength it has
      // always shipped at. (The flat map's river-layer uses 0.9 *
      // state.opacity, so drop this to 0.9 if you want the two views to
      // match rather than to stay put.)
      // The reader's chosen THICKNESS, from the SAME store the flat
      // map writes — the old literal 1.1 was neither the flat map's
      // default nor any of its choices, so a 5x set in 2D changed
      // nothing here. Scaled, not replaced: 1x is exactly what has
      // always shipped.
      paint: { "line-color": "#3b82f6",
               "line-width": RIVER_BASE_WIDTH * riverWeight(),
               "line-opacity": 1.0 },
    },
    {
      key: "basins",
      label: "🌊 Hydrological Basins",
      type: "fill",
      // NOT a URL. The single basins.geojson stopped being built when
      // the layer split into two detail levels (0.05° major / 0.01°
      // detailed) — pointing at the old filename404'd, so the globe's
      // basins overlay rendered nothing while every other layer worked.
      // The source starts empty and loadBasins() fills it from
      // meta.levels[].file, exactly as the flat map's levelUrl() does.
      url: { type: "FeatureCollection", features: [] },
      opacity: 0.7,
      // basinPaint() — the reader's stored scheme (blue/red/black),
      // coloured per kind, with the OUTLINE at its own 0.85 base rather
      // than the fill's 0.16. See the block above OVERLAYS.
      paint: basinPaint(),
    },
    {
      // Magnetic field as ONE toggle, matching the flat map's single
      // entry: whichever component × value the switcher below picks
      // (D / F / H / I, main field or change-per-year) is drawn as that
      // field's contour family PLUS a colour wash, both under this one
      // opacity slider. Only the index contours are drawn here — the
      // globe's fixed world view would turn the intermediate mesh into
      // a hairball, which is why the family names live in meta.json and
      // never in this file.
      key: "mag",
      label: "🧭 Magnetic Field (WMM)",
      type: "mag",
      // 0.9 = mag-layer.js's own default. The two views' defaults are
      // pinned equal by tests/panel-parity.bun.test.js.
      opacity: 0.9,
    },
    {
      // Isobars arrive from the API as {items:[{level_hpa,coordinates}]}
      // — a fetch-and-convert, not a static file, so they get their
      // own type and are loaded once at boot.
      key: "isobars",
      label: "⛅ Pressure lines (isobars)",
      type: "isobars",
      opacity: 0.85,
    },
    {
      // Temperature: the GFS 2 m grid painted once into an equirectangular
      // canvas and draped as a MapLibre image source. The flat map uses a
      // Mercator GridLayer; an image source with world coordinates is the
      // MapLibre-native equivalent and warps onto the globe correctly.
      key: "temp",
      label: "🌡️ Temperature (GFS)",
      type: "temp",
      // 0.9 = temp-layer.js's own default (was 0.55 here, so the same
      // overlay opened visibly fainter in 3D than on the flat map).
      opacity: 0.9,
    },
    {
      // Lightning density: the WWLLN 5 arc-minute global climatology,
      // painted once into a MERCATOR canvas and draped as a MapLibre
      // image source — the same trick as the temperature field. Only
      // the ANNUAL mean is carried to the globe: the globe is a fixed
      // world view, and the month switcher is a flat-map affordance.
      key: "lightning",
      label: "⚡ Lightning density (WWLLN)",
      type: "lightning",
      // 0.9 = lightning-layer.js's own default (was 0.85 here).
      opacity: 0.9,
    },
    {
      // The GFS 10 m wind SPEED field — the MAGNITUDE of the same u/v
      // pair the animation draws. On the globe it is a Mercator-baked
      // picture, exactly like the temperature field, so the two views
      // show the same numbers.
      key: "wind-speed",
      label: "🌬️ Wind speed (GFS)",
      type: "wind-speed",
      // 0.4 = wind-speed-layer.js's own default (a wash, not a wall).
      opacity: 0.4,
    },
    {
      // The GFS 10 m wind ANIMATION. The globe has no Leaflet pane and
      // no Leaflet CRS, so this is its own renderer: the particles live
      // in geographic space, are projected with map.project() each
      // frame, and are culled by a back-face test — a particle on the
      // far side of the sphere has no meaningful screen position.
      key: "wind",
      label: "💨 Wind (GFS)",
      type: "wind",
      // 0.95 = wind-layer.js's own default.
      opacity: 0.95,
    },
    {
      // The OSCAR ocean currents — the surface-current u/v pair,
      // animated with the same engine as the wind (globe-wind.js) over
      // the same physics. The particles live in geographic space and
      // are culled on the far side of the sphere, so the flow reads
      // correctly on a globe and not only on a flat map.
      key: "ocean-current",
      label: "🌊 Ocean currents (OSCAR)",
      type: "wind",
      // 0.85 = ocean-current-layer.js's own default.
      opacity: 0.85,
      source: "ocean",
    },
    {
      // The USGS earthquake catalogue, saved on our own disk by
      // scripts/earthquake_build.py. A GeoJSON source, so MapLibre
      // reprojects it onto the sphere for us — the same picture as the
      // flat map, with no second renderer.
      key: "earthquakes",
      label: "🌐 Earthquakes (USGS)",
      type: "quake",
      // 0.9 = earthquake-layer.js's own default.
      opacity: 0.9,
    },
    {
      // The USGS Quaternary Fault and Fold Database's traces plus the
      // global plate boundaries — lines, so they reproject natively.
      key: "faults",
      label: "🪨 Tectonic faults (USGS)",
      type: "faults",
      // 0.85 = fault-layer.js's own default.
      opacity: 0.85,
    },
    {
      // The Glottolog language REGIONS — one polygon per country, with
      // the languages spoken there. A fill, so it reprojects natively.
      key: "language-regions",
      label: "🌍 Language regions",
      type: "langregions",
      // 0.8 = languages-regions-layer.js's own default.
      opacity: 0.8,
    },
  ];

  // Tell the handoff WHAT THIS VIEW CAN DRAW. Anything in an incoming
  // link that is not one of these keys cannot be shown here and cannot
  // be switched off here either — so view-handoff.js puts it back in the
  // "Back to the map" link. Without this a single visit to 3D amputates
  // the overlays the globe has no way to render (the owner's link lost
  // population, HWSD soil and the FAO rivers that way).
  if (window.XYZO_HANDOFF && typeof window.XYZO_HANDOFF.registerGlobeKeys === "function") {
    window.XYZO_HANDOFF.registerGlobeKeys(OVERLAYS.map((o) => o.key));
  }

  // ── map ───────────────────────────────────────────────────────────────
  const map = new maplibregl.Map({
    container: "globe",
    style: {
      version: 8,
      glyphs: "https://fonts.openmaptiles.org/{fontstack}/{range}.pbf",
      sources: {
        basemap: {
          type: "raster",
          tiles: ["/api/tile/mirror/esri-imagery/{z}/{x}/{y}"],
          tileSize: 256,
          maxzoom: 13,
          attribution: "Source: Esri, Maxar, Earthstar Geographics",
        },
      },
      layers: [{ id: "basemap", type: "raster", source: "basemap" }],
    },
    center: [10, 22],
    zoom: 2.1,
    attributionControl: true,
    // The globe IS the point — but the projection can be switched.
    // NOTE: MapLibre 5.6 IGNORES the constructor's `projection` option
    // (getProjection() stays null), so it is set in the load handler.
    maxPitch: 85,
  });

  map.addControl(new maplibregl.NavigationControl({ showCompass: true }), "top-right");
  map.addControl(new maplibregl.ScaleControl({ maxWidth: 120 }), "bottom-right");

  // ── overlay sources + layers ──────────────────────────────────────────
  // MapLibre refuses addSource()/addLayer() before the style is loaded
  // ("Style is not done loading"), so everything is built in the load
  // handler below.
  const overlayState = {};
  // The wind ANIMATION is a canvas over the map, not a MapLibre layer,
  // so it needs its own handle: applyVisibility()/applyOpacity() reach
  // it through here.
  // The ANIMATIONS (the wind and the ocean currents) are canvases over
  // the map, not MapLibre layers, so each needs its own controller —
  // and it needs to be KEYED. There used to be ONE variable, and the
  // second animation created (the ocean currents) overwrote the first
  // (the wind): switching the wind on switched the OCEAN CURRENTS on
  // instead, and the wind never animated at all. A map, not a variable.
  const windControllers = {};
  // Which earthquake window the globe is showing (1 h / 24 h / 7 d /
  // 30 d). The chip row under the earthquake row switches it.
  let quakeWindow = "week";

  // Isobar colour ramp — same stops as the flat map's isobar-layer.js.
  const ISOBAR_STOPS = [
    { hpa: 960, color: "#4c1d95" },
    { hpa: 980, color: "#2563eb" },
    { hpa: 1000, color: "#06b6d4" },
    { hpa: 1012, color: "#22c55e" },
    { hpa: 1020, color: "#eab308" },
    { hpa: 1035, color: "#ea580c" },
    { hpa: 1055, color: "#b91c1c" },
  ];
  // The isobar COLOUR scheme a shared link asked for.
  //
  // The flat map offers these six choices and writes the choice into
  // `iso=<step>:<colour>`; the globe has to mean the same thing by it,
  // or a link is exact in one view and different in the other. The
  // schemes come from the SHARED ramp-styles.js (loaded by both pages)
  // so there is one `recolor`; the three inks are listed here as three
  // hex values because they are colours, not schemes — a change in
  // isobar-layer.js's COLOUR_CHOICES must be mirrored here.
  const ISO_INKS = { red: "#ef4444", white: "#f9fafb", black: "#111827" };
  let isoColourInUse = "pressure";
  let isoStops = ISOBAR_STOPS;

  function resolveIsoStops(colour) {
    isoColourInUse = colour || "pressure";
    if (ISO_INKS[isoColourInUse]) { isoStops = null; return null; }
    const R = window.RampStyles;
    if (isoColourInUse === "pressure" || !R || typeof R.recolor !== "function") {
      isoStops = ISOBAR_STOPS;
      return isoStops;
    }
    const out = R.recolor(
      ISOBAR_STOPS.map((s) => ({ c: s.hpa, rgb: s.color })), isoColourInUse);
    isoStops = ISOBAR_STOPS.map((s, i) => ({
      hpa: s.hpa, color: (out[i] && out[i].rgb) || s.color,
    }));
    return isoStops;
  }

  // A single ink: every line the same colour, whatever the pressure.
  function isobarInk() {
    return ISO_INKS[isoColourInUse] || null;
  }

  function isobarColor(hpa) {
    const stops = isoStops;
    if (hpa <= stops[0].hpa) return stops[0].color;
    const last = stops[stops.length - 1];
    if (hpa >= last.hpa) return last.color;
    for (let i = 0; i < stops.length - 1; i++) {
      const a = stops[i], b = stops[i + 1];
      if (hpa >= a.hpa && hpa <= b.hpa) {
        const t = (hpa - a.hpa) / (b.hpa - a.hpa);
        const pa = parseInt(a.color.slice(1), 16), pb = parseInt(b.color.slice(1), 16);
        const r = Math.round(((pa >> 16) & 255) + ((((pb >> 16) & 255) - ((pa >> 16) & 255)) * t));
        const g = Math.round(((pa >> 8) & 255) + ((((pb >> 8) & 255) - ((pa >> 8) & 255)) * t));
        const bl = Math.round((pa & 255) + (((pb & 255) - (pa & 255)) * t));
        return "rgb(" + r + "," + g + "," + bl + ")";
      }
    }
    return last.color;
  }

  // The intrinsic translucency written into an overlay's own `paint`,
  // as distinct from the user's slider. The two are MULTIPLIED, not
  // substituted — the flat map has always done it this way
  // (basin-layer: `fillOpacity: 0.16 * state.opacity`,
  //  river-layer: `opacity: 0.9 * state.opacity`).
  //
  // The globe used to REPLACE the base with the slider, so an overlay
  // whose paint carries a deliberate low opacity lost it: basins is the
  // one that showed, because its base is 0.16 and the slider default is
  // 0.7. Measured at runtime, `basins@100` applied fill-opacity 1.0 —
  // fully opaque — and the whole globe became a flat cyan sheet with the
  // satellite, Köppen, soil and every other layer underneath buried.
  // At `basins@35` it applied 0.35, still 2.2x the intended wash.
  function baseOpacity(o, prop) {
    const v = o.paint && o.paint[prop];
    return typeof v === "number" && v >= 0 && v <= 1 ? v : 1;
  }

  function layerIdsFor(o) {
    if (o.type === "fill") return [o.key, o.key + "-line"];
    // Mag is ONE line layer for the SELECTED field plus ONE colour wash
    // (added the first time a field is baked, so it may not exist yet —
    // applyVisibility/applyOpacity both skip ids with no layer). Both
    // ids are STATIC, so a field switch swaps data through them and
    // visibility/opacity have nowhere to lag behind. Listing the three
    // per-family line ids instead is how a fourth family shipped
    // invisible: the list and the adder are two places to forget.
    if (o.type === "mag") return [o.key + "-lines", o.key + "-wash"];
    return [o.key];
  }

  // ── which SOIL PROPERTY is in effect ────────────────────────────────
  //
  // THE TWO VIEWS MUST AGREE, and they did not. The flat map persists
  // the property in "xyzo.soilProp" (soil-layer.js::defaultProp, default
  // "wrb"); the globe persisted it ONLY in its own
  // xyzo.globe.settings.overlays.soil.prop, so the two stores could
  // never see each other — a reader who set WRB in 2D opened 3D on
  // texture, and the globe's hardcoded default tiles were texture too.
  //
  // "xyzo.soilProp" is the source of truth: it is the key the flat map
  // writes, so reading it here is what makes a property chosen in
  // either view the property BOTH draw. The globe's own copy is the
  // fallback for a reader who has only ever used 3D, and "wrb" is the
  // flat map's own default — one number, declared in one place.
  function soilPropFor(o, savedGlobeProp) {
    if (!o || !o.props || !o.props.length) return null;
    let stored = null;
    try { stored = localStorage.getItem("xyzo.soilProp"); } catch (_) { /* private mode */ }
    const order = [stored, savedGlobeProp, o.props[0]];
    for (let i = 0; i < order.length; i++) {
      if (order[i] && o.props.indexOf(order[i]) >= 0) return order[i];
    }
    return o.props[0];
  }

  function addOverlay(o) {
    const saved = (settings.overlays && settings.overlays[o.key]) || {};
    const startOpacity = typeof saved.opacity === "number" ? saved.opacity : o.opacity;
    const startEnabled = typeof saved.enabled === "boolean" ? saved.enabled : false;
    overlayState[o.key] = { enabled: startEnabled, opacity: startOpacity, def: o };

    if (o.type === "raster") {
      // A multi-property overlay (soil) restores the property the
      // READER'S STORE NAMES — the flat map's xyzo.soilProp first —
      // not the hardcoded default.
      let tiles = o.tiles;
      const prop = soilPropFor(o, saved.prop);
      if (o.props && prop) {
        tiles = [q("/data/soil/" + prop + "/tiles/{z}/{x}/{y}.png")];
      }
      map.addSource(o.key, {
        type: "raster",
        tiles: tiles,
        tileSize: o.tileSize || 256,
        maxzoom: o.maxzoom,
      });
      map.addLayer({
        id: o.key,
        type: "raster",
        source: o.key,
        layout: { visibility: startEnabled ? "visible" : "none" },
        paint: { "raster-opacity": startOpacity },
      });
    } else if (o.type === "line") {
      map.addSource(o.key, { type: "geojson", data: o.url });
      map.addLayer({
        id: o.key,
        type: "line",
        source: o.key,
        layout: { visibility: startEnabled ? "visible" : "none" },
        paint: { ...o.paint, "line-opacity": baseOpacity(o, "line-opacity") * startOpacity },
      });
    } else if (o.type === "fill") {
      map.addSource(o.key, { type: "geojson", data: o.url });
      map.addLayer({
        id: o.key,
        type: "fill",
        source: o.key,
        layout: { visibility: startEnabled ? "visible" : "none" },
        paint: {
          "fill-color": o.paint["fill-color"],
          "fill-opacity": baseOpacity(o, "fill-opacity") * startOpacity,
          "fill-outline-color": o.paint["fill-outline-color"],
        },
      });
      map.addLayer({
        id: o.key + "-line",
        type: "line",
        source: o.key,
        layout: { visibility: startEnabled ? "visible" : "none" },
        paint: {
          // The scheme's colour, per kind — the same expression the
          // fill above gets, so the hairline outlines the shape it
          // belongs to instead of one flat hue.
          "line-color": o.paint["fill-outline-color"] || "#38bdf8",
          // The overlay's OWN declared width (the basins carry the
          // reader's chosen 1/3/5/10 px). An overlay that declares
          // none — language regions — keeps the old hairline.
          "line-width": typeof o.paint["line-width"] === "number"
            ? o.paint["line-width"] : 0.8,
          // The OUTLINE's own base, not the fill's. It was reading
          // baseOpacity(o, "fill-opacity") = 0.16, so a 0.8 px hairline
          // was painted at a sixth of the flat map's 0.85 and the owner
          // saw no outlines at all. It still scales with the slider —
          // the two just no longer share one number.
          "line-opacity": baseOpacity(o, "line-opacity") * startOpacity,
        },
      });
    } else if (o.type === "mag") {
      // ONE source + line layer, carrying whichever field is selected —
      // the globe shows one component at a time, the same rule the flat
      // map's selector implies, and loadMag() swaps the source's data
      // when the chips change. Only the INDEX (major) contours are
      // drawn: `!= false` keeps the intermediate 2° mesh out of the
      // globe's fixed world view (the rank the flat map hides below
      // zoom 4), and is written `!= false` rather than `== true` so a
      // GeoJSON from before the major flag existed (every feature was an
      // index line then) still renders instead of blanking on a stale
      // browser cache.
      //
      // The WASH source/layer are added by loadMag() once the field has
      // been baked: an empty-url image source makes MapLibre throw.
      map.addSource(o.key + "-lines", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      map.addLayer({
        id: o.key + "-lines",
        type: "line",
        source: o.key + "-lines",
        filter: ["!=", ["get", "major"], false],
        layout: { visibility: startEnabled ? "visible" : "none" },
        paint: {
          "line-color": "#111827",
          "line-width": ["case", ["has", "special"], 2.2, 1.1],
          "line-opacity": startOpacity,
        },
      });
    } else if (o.type === "isobars") {
      // The source starts empty; loadIsobars() fills it once the API
      // answers. The layer exists immediately so the checkbox works.
      map.addSource(o.key, {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      map.addLayer({
        id: o.key,
        type: "line",
        source: o.key,
        layout: { visibility: startEnabled ? "visible" : "none" },
        paint: {
          "line-color": ["get", "color"],
          "line-width": 0.8,
          "line-opacity": startOpacity,
        },
      });
    } else if (o.type === "temp") {
      // No source/layer yet — loadTemp() adds both once the grid has
      // been baked. An empty-url image source makes MapLibre throw.
      // The checkbox still works: applyVisibility() is a no-op until
      // the layer exists, and loadTemp() reads st.enabled on arrival.
    } else if (o.type === "lightning") {
      // Same as the temperature field: loadLightning() adds the source
      // and the layer once the grid has been baked and draped.
    } else if (o.type === "wind-speed") {
      // The speed field is a Mercator-baked picture, like the
      // temperature: addWindSpeed() adds the source and the layer once
      // the grid has arrived. An empty-url image source makes MapLibre
      // throw, so nothing is added here.
    } else if (o.type === "wind") {
      // The ANIMATION is not a MapLibre layer at all — it is a canvas
      // over the map, driven by globe-wind.js. Its controller is
      // created here and toggled by applyVisibility().
      const ctrl = window.XYZO_GLOBE_WIND
        ? window.XYZO_GLOBE_WIND.createAnimation(map, o.key, startOpacity, o.source)
        : null;
      windControllers[o.key] = ctrl;
      if (ctrl && startEnabled) ctrl.setEnabled(true);
      //
      // …and because it has no MapLibre source, it has nowhere for a
      // credit to live. MapLibre shows a source's attribution only
      // while a layer USING it is visible, so an empty GeoJSON source
      // plus a zero-feature line layer gives the credit exactly the
      // checkbox-tracking behaviour every other overlay has — the
      // layer draws nothing, it exists purely to be visible or not.
      // applyVisibility() toggles it alongside the canvas.
      map.addSource(o.key + "-credit", {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      creditSource(o.key + "-credit", attributionFor(o, saved));
      map.addLayer({
        id: o.key + "-credit",
        type: "line",
        source: o.key + "-credit",
        layout: { visibility: startEnabled ? "visible" : "none" },
        paint: { "line-color": "#ffffff", "line-width": 0 },
      });
    } else if (o.type === "quake") {
      // The earthquake catalogue: circles whose radius grows with the
      // magnitude and whose colour cools with the age — the same
      // encoding the flat map uses, so the two views agree.
      map.addSource(o.key, {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      map.addLayer({
        id: o.key,
        type: "circle",
        source: o.key,
        layout: { visibility: startEnabled ? "visible" : "none" },
        paint: {
          "circle-radius": [
            "interpolate", ["linear"], ["coalesce", ["get", "mag"], 0],
            0, 2, 2, 3, 4, 6, 6, 11, 8, 18,
          ],
          "circle-color": [
            "match", ["get", "ageClass"],
            "hour", "#ff2d2d",
            "day", "#ff7a1a",
            "week", "#ffd21f",
            "month", "#4aa3ff",
            "#8b9bb4",
          ],
          "circle-opacity": 0.85,
          "circle-stroke-color": "#0b1220",
          "circle-stroke-width": 0.6,
        },
      });
    } else if (o.type === "faults") {
      // The fault traces and the plate boundaries — lines, so MapLibre
      // reprojects them onto the sphere for us.
      map.addSource(o.key, {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      map.addLayer({
        id: o.key,
        type: "line",
        source: o.key,
        layout: { visibility: startEnabled ? "visible" : "none" },
        paint: {
          "line-color": [
            "match", ["get", "kind"],
            "plate-boundary", "#f97316",
            "#e879f9",
          ],
          "line-width": ["interpolate", ["linear"], ["zoom"], 0, 0.6, 4, 1.4],
          "line-opacity": startOpacity,
        },
      });
    } else if (o.type === "langregions") {
      // The language regions — one polygon per country, coloured by how
      // many languages are spoken there.
      map.addSource(o.key, {
        type: "geojson",
        data: { type: "FeatureCollection", features: [] },
      });
      map.addLayer({
        id: o.key,
        type: "fill",
        source: o.key,
        layout: { visibility: startEnabled ? "visible" : "none" },
        paint: {
          "fill-color": "#38bdf8",
          "fill-opacity": 0.16 * startOpacity,
          "fill-outline-color": "#38bdf8",
        },
      });
    }

    // Credit every source this overlay owns, whichever branch made it.
    // MapLibre prints a source's attribution only while one of its
    // layers is VISIBLE, so the credit appears and disappears with the
    // checkbox — the same behaviour Leaflet's control has, and the
    // reason a hidden layer must not leave its credit behind.
    //
    // Sources created LATER — the baked image fields, the wind-speed
    // grid, the isobars' real analysis — credit themselves when they
    // arrive, because they do not exist yet on this line.
    const credit = attributionFor(o, saved);
    creditSource(o.key, credit);
    creditSource(o.key + "-lines", credit);   // the mag contours
  }

  // The three GeoJSON overlays: fetch the published file and hand it to
  // the source. The source starts empty, so the checkbox works from the
  // first paint.
  async function loadGeoOverlay(key, url, onDone) {
    try {
      const fc = await fetch(url, { cache: "default" })
        .then((r) => {
          if (!r.ok) throw new Error(key + " " + r.status);
          return r.json();
        });
      const src = map.getSource(key);
      if (src) src.setData(fc);
      if (onDone) onDone(fc);
    } catch (_) { /* offline — the layer stays empty, never broken */ }
  }

  // ── async overlay data (isobars + temperature) ───────────────────────
  // Both fetch at boot regardless of the checkbox state, so the first
  // toggle is instant. Failures leave the layer empty, never broken.

  // The GFS 10 m wind SPEED field. Same construction as the
  // temperature: the magnitude of the published u/v pair, baked in
  // MERCATOR and draped as an image source. The u/v bytes are the ones
  // the wind animation uses too — one download, two overlays.
  let windSpeedReady = false;
  async function loadWindSpeed() {
    if (windSpeedReady) return;
    if (!window.XYZO_GLOBE_WIND) return;
    try {
      // The state is read WHEN THE LAYER IS CREATED, not now: the bake
      // takes a fetch, and by the time it lands a shared link may have
      // switched the layer on and moved its slider. Reading it early
      // left the layer hidden at the wrong opacity.
      await window.XYZO_GLOBE_WIND.addSpeedLayer(map, "wind-speed", () => {
        const st = overlayState["wind-speed"];
        return { opacity: st ? st.opacity : 0.4, enabled: !!(st && st.enabled) };
      });
      // The source lives in globe-wind.js, so the credit is applied
      // here — after it exists, before anything else reads it.
      creditSource("wind-speed",
                   attributionFor(overlayState["wind-speed"] &&
                                  overlayState["wind-speed"].def));
      windSpeedReady = true;
    } catch (_) { /* offline or bad grid — the layer stays absent */ }
  }

  // The globe's own default isobar density — see loadIsobars() for why
  // it is a default rather than a fixed value.
  const GLOBE_ISO_STEP = 2;
  // The detail actually in use, so the globe can write it back into the
  // hash it owns.
  let isoStepInUse = GLOBE_ISO_STEP;
  // The ANALYSIS actually in use, the same reason.
  let isoSourceInUse = "auto";

  // The detail a SHARED LINK asked for, if any. The flat map writes it
  // as `iso=<hPa>` or `iso=<hPa>:<colour>` and the handoff passes the
  // segment through untouched, so a link that says `iso=1:red` must
  // open at 1 hPa, in red, here too.
  //
  // It is read with a REGEX, not with `Number(part.slice(4))`: the
  // colour suffix makes a bare Number() return NaN, which the validity
  // check then rejects — the whole segment would be silently dropped.
  function globeIso() {
    try {
      const raw = (typeof INCOMING_HASH === "string" ? INCOMING_HASH : location.hash) || "";
      const part = raw.replace(/^#/, "").split("/").find((p) => p.indexOf("iso=") === 0);
      if (!part) return null;
      const m = part.slice(4).match(/^(\d+(?:\.\d+)?)(?::([a-z]+))?/);
      if (!m) return null;
      const n = Number(m[1]);
      if (!Number.isFinite(n) || n <= 0) return null;
      return { step: n, colour: m[2] || null };
    } catch (_) {
      return null;
    }
  }
  function globeIsoStep() {
    const iso = globeIso();
    return iso ? iso.step : null;
  }
  function globeIsoColour() {
    const iso = globeIso();
    return iso ? iso.colour : null;
  }
  // WHICH analysis the pressure lines are drawn from: `isoSrc=ecmwf`.
  //
  // The flat map writes it into the link (the three analyses are
  // different pictures of the same atmosphere), and the handoff passes
  // the segment through untouched — so the globe has to read it, or a
  // link that asked for ECMWF opens here on whichever analysis the API
  // picks.
  function globeIsoSource() {
    try {
      var raw = (typeof INCOMING_HASH === "string" ? INCOMING_HASH : location.hash) || "";
      var part = raw.replace(/^#/, "").split("/").find(function (p) { return p.indexOf("isoSrc=") === 0; });
      if (!part) return null;
      var id = part.slice(7).trim();
      if (["auto", "ecmwf", "gfs", "hrrr"].indexOf(id) === -1) return null;
      return id;
    } catch (_) {
      return null;
    }
  }

  // The hydrological basins' DETAIL LEVEL, from a shared link:
  // `basins=internal`.
  //
  // The flat map writes it into the link and the handoff passes the
  // segment through untouched, so a link that asked for the 281
  // internally drained basins must open HERE on those basins too — the
  // same rule the isobar step follows. The two are DIFFERENT
  // POPULATIONS (235 named drainage regions against 281 endorheic
  // ones), so this is not a detail: it is a different map.
  //
  // THREE fields now — basins=<level>:<scheme>:<weight> — and the
  // scheme and weight are CAPTURED HERE, at boot, into the link*
  // overrides. That is what makes a shared link mean the same thing in
  // both views: without it the globe drew the sender's LEVEL with the
  // reader's own stored colour and thickness, which is a different map
  // under a link that promised an exact one.
  //
  // Everything after the level is optional, so a link written before
  // this change (basins=internal) still parses and simply leaves the
  // reader's own scheme and weight in force.
  function globeBasinLevel() {
    try {
      const raw = (typeof INCOMING_HASH === "string" ? INCOMING_HASH : location.hash) || "";
      const part = raw.replace(/^#/, "").split("/").find((p) => p.indexOf("basins=") === 0);
      if (!part) return null;
      const m = part.slice(7).match(/^([a-z][a-z-]*)(?::([a-z]+))?(?::(\d+))?/);
      if (!m) return null;
      if (m[2] && Object.prototype.hasOwnProperty.call(BASIN_SCHEMES, m[2])) {
        linkBasinScheme = m[2];
      }
      if (m[3]) {
        const w = Number(m[3]);
        // The flat map's own choice set, so the two views agree about
        // what a legal weight is.
        if (BASIN_WEIGHTS.indexOf(w) >= 0) linkBasinWeight = w;
      }
      return m[1];
    } catch (_) {
      return null;
    }
  }
  // The level actually in use, so the globe can write it back into the
  // hash it owns.
  let basinLevelInUse = null;

  async function loadBasins() {
    // The detail level: the one a SHARED LINK asked for, else the
    // PUBLISHED default — never a hardcoded filename (that is how the
    // old basins.geojson 404'd).
    try {
      const meta = await fetch(q("/data/basins/meta.json"), { cache: "no-cache" })
        .then((r) => {
          if (!r.ok) throw new Error("basins meta " + r.status);
          return r.json();
        });
      const levels = Array.isArray(meta.levels) ? meta.levels : [];
      const want = globeBasinLevel();
      // A level this build does not publish falls back to the default,
      // so a hand-edited link cannot ask for a file that does not exist.
      const def = (want && levels.find((l) => l.id === want)) ||
        levels.find((l) => l.id === meta.default_level) || levels[0];
      if (!def || !def.file) return;
      // Recorded BEFORE the fetch, for the same reason the isobar step
      // is: the globe's own hash writer runs on the first moveend, which
      // can beat this fetch, and it must write the level the globe is
      // actually drawing.
      basinLevelInUse = def.id;
      const fc = await fetch(q("/data/basins/" + def.file), { cache: "no-cache" })
        .then((r) => {
          if (!r.ok) throw new Error(def.file + " " + r.status);
          return r.json();
        });
      const src = map.getSource("basins");
      if (src) src.setData(fc);
    } catch (_) { /* offline or no data — the layer stays empty */ }
  }

  async function loadIsobars() {
    try {
      // The globe's own default density, and the reason for it.
      //
      // The globe has NO detail control — it is one fixed world view, so
      // it must pick a density rather than offer one. Without a `step`
      // the API returns EVERY published level, and the published set is
      // the finest one (1 hPa), so the globe would silently double in
      // density AND in payload the moment the worker published a finer
      // interval — a hairball at ~1,100 lines and ~626 KB for a view
      // that is not zoomable. 2 hPa is the globe's default.
      //
      // A SHARED LINK overrides it. The flat map writes the detail into
      // the URL as `iso=1`, and the handoff passes that segment through
      // untouched, so a link that asked for 1 hPa should open at 1 hPa
      // here too — otherwise "share the exact map" is exact in one view
      // and a different map in the other.
      const step = globeIsoStep() || GLOBE_ISO_STEP;
      // The COLOUR too — the whole of `iso=<step>:<colour>`. Resolved
      // BEFORE the features are built, because that is where the colour
      // of each line is decided.
      resolveIsoStops(globeIsoColour());
      // Record it BEFORE the fetch, not after. The globe's own hash
      // writer runs on the first moveend, which can beat this fetch
      // completing — and it must write the step the globe is actually
      // drawing. With the assignment after the await, a shared link's
      // `iso=1` was rewritten to `iso=2` and the detail was lost on the
      // way back to the flat map.
      isoStepInUse = step;
      // WHICH analysis, the same rule: recorded before the fetch, and
      // passed to the API so a link that asked for ECMWF's pressure
      // field opens here on ECMWF's pressure field.
      const isoSrc = globeIsoSource() || "auto";
      isoSourceInUse = isoSrc;
      const ink = isobarInk();
      // THE LIMIT IS FOR THE WHOLE WORLD, so it must clear the finest
      // step's whole-world line count with room to spare — the same
      // headroom trap the flat map's own 12,000 default had (11,152
      // lines at step 0.1: 7 % of headroom, so one extra line anywhere
      // and the response is TRUNCATED with no error, silently dropping
      // lines). At step 0.1 this fetch wants ~11,100 lines (the polar
      // rows are dropped), and 30,000 is the API's own ceiling.
      const res = await fetch(
        `/api/weather/isobars?bbox=-180,-85,180,85&limit=30000&step=${step}` +
          `&source=${encodeURIComponent(isoSrc)}`,
        { cache: "default" });
      if (!res.ok) return;
      const data = await res.json();
      // CREDIT THE ANALYSIS THAT ACTUALLY ANSWERED, not the one asked
      // for: `source=hrrr` outside CONUS falls back to gfs, so naming
      // HRRR on a GFS chart would credit the wrong publisher — and
      // ECMWF's Terms of Use require THEIR wording, prominently.
      // data.source is the server's own verdict (weather.ts sends it).
      creditSource("isobars", ISO_ATTRIBUTION[data.source] ||
                              ISO_ATTRIBUTION.gfs);
      const features = [];
      for (const item of data.items || []) {
        const coords = item.coordinates;
        if (!Array.isArray(coords) || coords.length < 2) continue;
        // The API returns a single LineString's coordinate array per
        // item; defend against a MultiLineString slipping through.
        const geomType = typeof coords[0][0] === "number" ? "LineString" : "MultiLineString";
        features.push({
          type: "Feature",
          geometry: { type: geomType, coordinates: coords },
          properties: {
            level: item.level_hpa,
            color: ink || isobarColor(item.level_hpa),
          },
        });
      }
      const src = map.getSource("isobars");
      if (src) src.setData({ type: "FeatureCollection", features });
    } catch (_) { /* offline or slow — the layer stays empty */ }
  }

  async function loadTemp() {
    try {
      // The COARSE pair: the globe bakes the temperature into an
      // equirectangular picture, so a 1° lattice is right there — and it
      // keeps the 0.7 MB off every globe visit.
      // `meta-1deg.json` describes `grid-1deg.bin` — the SAME analysis,
      // the SAME run, subsampled to 1° by the worker, so the two cannot
      // disagree.
      const [meta, buf] = await Promise.all([
        fetch(q("/data/temp/meta-1deg.json"), { cache: "no-cache" }).then((r) => r.json()),
        fetch(q("/data/temp/grid-1deg.bin"), { cache: "no-cache" }).then((r) => r.arrayBuffer()),
      ]);
      const grid = new Int16Array(buf);
      const g = meta.grid;
      if (grid.length !== g.rows * g.cols) return;

      // The ramp and the bake arithmetic live in field-bake.js, which
      // the flat map's temp-layer.js reads too — ONE ramp, ONE mapping,
      // two views.
      //
      // THE BAKE IS MERCATOR, NOT LATITUDE. MapLibre's image source
      // turns its four corners into mercator coordinates and stretches
      // the texture across that mercator rectangle, so the texture's V
      // axis is mercator. The globe used to bake rows linear in
      // latitude and drape that as if it were mercator: the picture was
      // sampled with the wrong row for every latitude except the
      // equator, so 45°N showed the Sahara's 38 °C instead of the Bay
      // of Biscay's 11 °C and the poles came out HOT. Measured on the
      // 2026-11-03 cycle, the value painted at 45°N was 27 °C too
      // warm. Baking in mercator also makes the globe show the same
      // picture as the flat map, whose tile grid is mercator too.
      const ramp = meta.ramp || [];
      const invScale = 1 / g.scale;
      const colorAt = (raw) => {
        const c = raw * invScale;
        const rgb = XYZO_FIELD_BAKE.rampColor(ramp, c);
        return [rgb[0], rgb[1], rgb[2], 255];
      };
      const canvas = XYZO_FIELD_BAKE.bakeMercator({
        grid: g, data: grid, width: 1024, height: 1024, colorAt: colorAt,
      });

      // Add the baked canvas as an image source draped over the world.
      // MapLibre accepts a data URL as an image source's url.
      // The corners stop at the MERCATOR LIMIT, not at ±90: the picture
      // IS mercator, so its quad has to be the mercator world too, and
      // projecting ±90° yields y=Infinity ("x=0, y=Infinity, z=0
      // outside of bounds") and the source silently never renders.
      map.addSource("temp", {
        type: "image",
        url: canvas.toDataURL("image/png"),
        coordinates: XYZO_FIELD_BAKE.mercatorQuad(),
      });
      creditSource("temp", attributionFor(overlayState.temp && overlayState.temp.def));
      const st = overlayState.temp;
      map.addLayer({
        id: "temp",
        type: "raster",
        source: "temp",
        layout: { visibility: st && st.enabled ? "visible" : "none" },
        paint: { "raster-opacity": st ? st.opacity : 0.55 },
      });
    } catch (_) { /* offline or bad grid — the layer stays empty */ }
  }

  // The lightning climatology is a POWER LAW ramp over the stored value,
  // and the alpha is separate from the colour so the places with no
  // lightning stay transparent. The flat map's lightning-layer.js builds
  // the same table; here it is built once and the whole field is baked
  // into an equirectangular canvas, because a globe has no tiles.
  async function loadLightning() {
    try {
      const [meta, buf] = await Promise.all([
        fetch(q("/data/lightning/meta.json"), { cache: "no-cache" }).then((r) => r.json()),
        fetch(q("/data/lightning/grid_annual.bin"), { cache: "no-cache" }).then((r) => r.arrayBuffer()),
      ]);
      const g = meta.grid;
      const grid = new Uint16Array(buf);
      if (grid.length !== g.rows * g.cols) return;

      const ramp = meta.ramp || [];
      const alphaStops = meta.alpha || [];
      const hexToRgb = (hex) => {
        const v = parseInt(hex.slice(1), 16);
        return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
      };
      const rampAt = (t) => {
        if (!ramp.length) return [128, 128, 128];
        if (t <= ramp[0].t) return hexToRgb(ramp[0].rgb);
        const last = ramp[ramp.length - 1];
        if (t >= last.t) return hexToRgb(last.rgb);
        for (let i = 0; i < ramp.length - 1; i++) {
          const a = ramp[i], b = ramp[i + 1];
          if (t >= a.t && t <= b.t) {
            const f = (t - a.t) / (b.t - a.t);
            const ca = hexToRgb(a.rgb), cb = hexToRgb(b.rgb);
            return [
              Math.round(ca[0] + (cb[0] - ca[0]) * f),
              Math.round(ca[1] + (cb[1] - ca[1]) * f),
              Math.round(ca[2] + (cb[2] - ca[2]) * f),
            ];
          }
        }
        return hexToRgb(last.rgb);
      };
      const alphaAt = (t) => {
        if (!alphaStops.length) return 255;
        if (t <= alphaStops[0].t) return alphaStops[0].a;
        const last = alphaStops[alphaStops.length - 1];
        if (t >= last.t) return last.a;
        for (let i = 0; i < alphaStops.length - 1; i++) {
          const a = alphaStops[i], b = alphaStops[i + 1];
          if (t >= a.t && t <= b.t) {
            const f = (t - a.t) / (b.t - a.t);
            return Math.round(a.a + (b.a - a.a) * f);
          }
        }
        return last.a;
      };

      // One table, indexed by the stored value, exactly like the flat
      // map: painting a pixel is an array read, not a pow().
      const LUT_SIZE = 8192;
      const lut = new Uint8Array(LUT_SIZE * 4);
      for (let i = 0; i < LUT_SIZE; i++) {
        const v = i * g.scale;
        let t = 0;
        if (v > 0) {
          t = Math.pow(v / meta.v_max, meta.power);
          if (t > 1) t = 1;
        }
        const rgb = rampAt(t);
        lut[i * 4] = rgb[0];
        lut[i * 4 + 1] = rgb[1];
        lut[i * 4 + 2] = rgb[2];
        lut[i * 4 + 3] = alphaAt(t);
      }

      // Row 0 = the TOP of the MERCATOR world, not lat +90. An image
      // source is a quad in MERCATOR space, so the picture has to be
      // mercator too — the same reason the flat map's tiles are. See
      // loadTemp() for the whole story; the short version is that a
      // latitude bake sampled with the wrong row for every latitude
      // except the equator, and the globe showed the Sahara's heat at
      // 45°N.
      const W = 2048, H = 1024;
      const canvas = XYZO_FIELD_BAKE.bakeMercator({
        grid: g,
        data: grid,
        width: W,
        height: H,
        colorAt: (raw) => {
          let li = ((raw + 0.5) | 0) * 4;
          if (li < 0) li = 0;
          else if (li >= lut.length) li = lut.length - 4;
          return [lut[li], lut[li + 1], lut[li + 2], lut[li + 3]];
        },
      });

      // The corners stop at the MERCATOR LIMIT: the picture IS
      // mercator, so its quad is the mercator world. At ±90° the
      // projection is y=Infinity and the source silently never renders.
      map.addSource("lightning", {
        type: "image",
        url: canvas.toDataURL("image/png"),
        coordinates: XYZO_FIELD_BAKE.mercatorQuad(),
      });
      creditSource("lightning", attributionFor(overlayState.lightning && overlayState.lightning.def));
      const st = overlayState.lightning;
      map.addLayer({
        id: "lightning",
        type: "raster",
        source: "lightning",
        layout: { visibility: st && st.enabled ? "visible" : "none" },
        paint: { "raster-opacity": st ? st.opacity : 0.85 },
      });
    } catch (_) { /* offline or bad grid — the layer stays empty */ }
  }

  // ── magnetic field (WMM) ─────────────────────────────────────────────
  // meta.json is the ENTIRE contract here: which components exist, which
  // file holds each plane, its Int16 scale, its ramp and range, whether
  // the blackout zone blanks it, and which contour family belongs to it.
  // globe.html loads only maplibre + globe.js — it has no Leaflet, so
  // mag-layer.js cannot come along — and reading the published table
  // instead of keeping a second one is the only way the two views can
  // never disagree about what a field IS.
  //
  // The magnetic chart's COMPONENT and MODE, from a shared link:
  // magfield=d:main.
  //
  // The flat map persists its choice in "xyzo.magComponent" /
  // "xyzo.magMode"; the globe persisted its own copy inside
  // "xyzo.globe.settings". The two stores could never see each other,
  // so a reader who set "Total force" in 2D opened the globe on
  // DECLINATION — a different chart on the same map — and a reader who
  // set a field in 3D found the 2D map drawing something else.
  //
  // The link carries it, like the isobar step and the basin level: a
  // shared link must mean the same thing in both views.
  //
  // It is read HERE, at module scope, because the hash writer runs on
  // the first moveend and it must publish the field the globe is
  // DRAWING — not the default one it happened to start with. Reading
  // it after the meta.json fetch (as the loader used to) meant the
  // writer could win the race and stamp "d:main" into a link that had
  // asked for "f:sv".
  function magFieldFromHash(raw) {
    try {
      const h = String(raw || "").replace(/^#/, "");
      const part = h.split("/").find((p) => p.indexOf("magfield=") === 0);
      if (!part) return null;
      const m = part.slice(9).match(/^([a-z]+):([a-z]+)$/);
      if (!m) return null;
      return { component: m[1], mode: m[2] };
    } catch (_) {
      return null;
    }
  }
  const LINK_MAG_FIELD = magFieldFromHash(RAW_HASH);

  // The FLAT MAP'S OWN store keys — the shared source of truth, the
  // same pattern the soil property follows ("xyzo.soilProp"). The globe
  // WRITES these back when the reader picks a field in 3D, so a choice
  // made in either view is the choice BOTH draw.
  //
  // The keys are mag-layer.js's own (COMP_STORE_KEY / MODE_STORE_KEY),
  // mirrored by name here because mag-layer.js needs a Leaflet map to
  // load and the globe is a separate page. The names are pinned by a
  // test so the two copies cannot drift.
  const MAG_COMP_STORE_KEY = "xyzo.magComponent";
  const MAG_MODE_STORE_KEY = "xyzo.magMode";
  function magSharedStore() {
    try {
      const c = localStorage.getItem(MAG_COMP_STORE_KEY);
      const m = localStorage.getItem(MAG_MODE_STORE_KEY);
      if (!c || !m) return null;
      return { component: c, mode: m };
    } catch (_) {
      return null;
    }
  }

  const magState = {
    meta: null,
    view: LINK_MAG_FIELD
      ? { component: LINK_MAG_FIELD.component, mode: LINK_MAG_FIELD.mode }
      : { component: "d", mode: "main" },
    planes: {},        // field key -> Int16Array
    planePromises: {},
    mask: null,
    maskPromise: null,
    gen: 0,            // a field switch mid-flight must not paint the old one
  };
  const MAG_MODE_LABELS = { main: "Main field", sv: "Change per year" };

  function magEsc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  // component + mode -> the one field key that holds it. Scanned from
  // meta rather than reconstructed, so a field added to the worker
  // appears on the globe without touching this file.
  function magFieldKey(view) {
    const m = magState.meta;
    if (!m || !m.fields) return null;
    const v = view || magState.view;
    for (const k of Object.keys(m.fields)) {
      const f = m.fields[k];
      if (f.component === v.component && f.mode === v.mode) return k;
    }
    return null;
  }

  // Validate the view against what is actually published, falling back
  // to the first component — a remembered view from an older build must
  // render SOMETHING, not nothing.
  function magFieldKeyOrDefault() {
    let key = magFieldKey();
    if (key) return key;
    const comps = (magState.meta && magState.meta.components) || ["d"];
    magState.view = { component: comps[0], mode: "main" };
    key = magFieldKey();
    if (!key) {
      // Last resort: the first field of any kind.
      const any = magState.meta && magState.meta.fields && Object.keys(magState.meta.fields)[0];
      if (any) magState.view = {
        component: magState.meta.fields[any].component,
        mode: magState.meta.fields[any].mode,
      };
      key = magFieldKey();
    }
    return key;
  }

  function magComponents() {
    const m = magState.meta;
    return (m && m.components) || [];
  }

  function magModes() {
    const m = magState.meta;
    return (m && m.modes && Object.keys(m.modes)) || ["main"];
  }

  // Component chips are labelled by their MAIN-FIELD entry's own label
  // out of meta ("Declination", "Total force", ...) — no second list of
  // names to keep in step with the worker. The `|| uppercase` fallback is
  // for a meta.json published before the label existed: without it
  // magEsc(undefined) renders four EMPTY chips, and a user cannot tell
  // which button picks what (found by Playwright, 2026-10-30).
  function magComponentLabel(c) {
    const m = magState.meta;
    if (m && m.fields) {
      for (const k of Object.keys(m.fields)) {
        const f = m.fields[k];
        if (f.component === c && f.mode === "main" && f.label) return f.label;
      }
    }
    return String(c).toUpperCase();
  }

  async function magMask() {
    if (magState.mask) return magState.mask;
    if (!magState.maskPromise) {
      magState.maskPromise = fetch(q("/data/mag/mask.bin"), { cache: "no-cache" })
        .then((r) => r.arrayBuffer())
        .then((buf) => {
          magState.mask = new Uint8Array(buf);
          magState.maskPromise = null;
          return magState.mask;
        })
        .catch((e) => {
          magState.maskPromise = null;
          throw e;
        });
    }
    return magState.maskPromise;
  }

  async function magPlane(key) {
    if (magState.planes[key]) return magState.planes[key];
    if (!magState.planePromises[key]) {
      const m = magState.meta;
      const f = m.fields[key];
      magState.planePromises[key] = Promise.all([
        fetch(q("/data/mag/" + f.file), { cache: "no-cache" }).then((r) => {
          if (!r.ok) throw new Error(f.file + " " + r.status);
          return r.arrayBuffer();
        }),
        // Only D and ΔD blank, so the mask is a nice-to-have: losing it
        // must cost the blackout transparency, not the whole field.
        magMask().catch(() => null),
      ])
        .then(([buf]) => {
          const arr = new Int16Array(buf);
          const g = m.grid;
          if (g && arr.length !== g.rows * g.cols) {
            throw new Error(f.file + " is " + arr.length + " values, expected " + g.rows * g.cols);
          }
          magState.planes[key] = arr;
          magState.planePromises[key] = null;
          return arr;
        })
        .catch((e) => {
          magState.planePromises[key] = null;
          throw e;
        });
    }
    return magState.planePromises[key];
  }

  // The flat map's rampColor(), re-implemented. NO ramp in meta.json is
  // evenly spaced in value — the diverging ones carry a flat plateau
  // around zero, and even the temperature ramp runs gaps of 4.2, 4.9,
  // 3.5, 2.1 °C. So a stop is always found by scanning for the
  // BRACKETING PAIR, never by indexing stops by value.
  //
  // An earlier version of this comment asserted that loadTemp()'s rgbOf
  // was safe because the temperature ramp had even spacing. meta.json
  // says otherwise, and that false reassurance shipped the bug: rgbOf
  // indexed the stops evenly, landed up to +4.9 °C too warm, and painted
  // 0 °C lime-yellow where the flat map paints green (114 RGB units
  // apart). rgbOf now scans for the bracketing pair too. Keep every ramp
  // lookup in this codebase the same way — one ramp, two renderers, and
  // segment interpolation is the only method they can share without
  // disagreeing.
  function magRampColor(ramp, v) {
    if (!ramp || !ramp.length) return [128, 128, 128];
    const hex = (h) => {
      const n = parseInt(h.slice(1), 16);
      return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    };
    if (v <= ramp[0].c) return hex(ramp[0].rgb);
    const last = ramp[ramp.length - 1];
    if (v >= last.c) return hex(last.rgb);
    for (let i = 0; i < ramp.length - 1; i++) {
      const a = ramp[i];
      const b = ramp[i + 1];
      if (v >= a.c && v <= b.c) {
        const t = b.c === a.c ? 0 : (v - a.c) / (b.c - a.c);
        const ca = hex(a.rgb);
        const cb = hex(b.rgb);
        return [
          Math.round(ca[0] + (cb[0] - ca[0]) * t),
          Math.round(ca[1] + (cb[1] - ca[1]) * t),
          Math.round(ca[2] + (cb[2] - ca[2]) * t),
        ];
      }
    }
    return hex(last.rgb);
  }

  // One MERCATOR canvas for the field, draped as an image source (the
  // temperature / lightning pattern). An image source is a quad in
  // MERCATOR space — MapLibre turns its four corners into mercator
  // coordinates and stretches the texture across that rectangle — so
  // the picture has to be mercator as well. A latitude bake put the
  // field in the wrong place on the sphere.
  //
  // The corners stop at the MERCATOR LIMIT: the picture IS mercator,
  // so its quad is the mercator world. Projecting the exact pole yields
  // y=Infinity and the source silently never renders.
  function bakeMag(key, plane) {
    const m = magState.meta;
    const field = m.fields[key];
    const g = m.grid;
    const scale = field.scale || g.scale || 100;
    const lo = (field.range && field.range[0]) || 0;
    const hi = (field.range && field.range[1]) || 1;
    const ramp = field.ramp || [];
    // The ALPHA table ({t, a} stops, t = ramp position) is what stops
    // the wash painting over the globe: near zero it is ~40/255 so the
    // earth underneath shows through the "nothing happening" zone. A
    // meta.json from before the table existed gets a fully opaque wash
    // (255 everywhere) — the old look, not a broken one.
    const alphaStops = field.alpha || [];
    const alphaAt = (t) => {
      if (!alphaStops.length) return 255;
      if (t <= alphaStops[0].t) return alphaStops[0].a;
      const last = alphaStops[alphaStops.length - 1];
      if (t >= last.t) return last.a;
      for (let i = 0; i < alphaStops.length - 1; i++) {
        const a = alphaStops[i], b = alphaStops[i + 1];
        if (t >= a.t && t <= b.t) {
          const f = b.t === a.t ? 0 : (t - a.t) / (b.t - a.t);
          return Math.round(a.a + (b.a - a.a) * f);
        }
      }
      return last.a;
    };
    // One LUT entry per 1/1024 of the RANGE, so the table is
    // unit-agnostic — a fixed 0.25° step (the old flat-map value) would
    // have needed 180,001 entries for F's 45,000 nT span.
    const lutStep = (hi - lo) / 1024 || 1;
    const lut = new Uint8Array(1025 * 4);
    for (let i = 0; i <= 1024; i++) {
      const rgb = magRampColor(ramp, lo + i * lutStep);
      lut[i * 4] = rgb[0];
      lut[i * 4 + 1] = rgb[1];
      lut[i * 4 + 2] = rgb[2];
      lut[i * 4 + 3] = alphaAt(i / 1024);
    }
    const mask = field.boz ? magState.mask : null;

    // MERCATOR, for the same reason as the temperature and the
    // lightning: an image source is a quad in mercator space, so the
    // picture has to be mercator too. A latitude bake put the whole
    // magnetic field in the wrong place on the sphere — the declination
    // pattern is unmistakably wrong when the field is sampled with the
    // wrong row.
    const canvas = XYZO_FIELD_BAKE.bakeMercator({
      grid: g,
      data: plane,
      width: 1024,
      height: 1024,
      mask: mask,
      maskValue: 1,
      colorAt: (raw) => {
        const v = raw / scale;
        const k = Math.max(0, Math.min(1024, Math.round((v - lo) / lutStep)));
        return [lut[k * 4], lut[k * 4 + 1], lut[k * 4 + 2], lut[k * 4 + 3]];
      },
    });
    return canvas;
  }

  // Swap BOTH halves of the overlay to the selected field: the contour
  // family into the one GeoJSON source, and the wash as a fresh image
  // source. `gen` makes a fast second click win — without it a slow
  // first fetch can land last and repaint the field the user just left.
  async function renderMagField() {
    const key = magFieldKeyOrDefault();
    if (!key) return;
    const gen = ++magState.gen;
    const field = magState.meta.fields[key];

    try {
      const fc = await fetch(q("/data/mag/" + field.lines), { cache: "no-cache" }).then((r) => {
        if (!r.ok) throw new Error(field.lines + " " + r.status);
        return r.json();
      });
      if (gen !== magState.gen) return;
      const src = map.getSource("mag-lines");
      if (src) src.setData(fc);
    } catch (_) { /* offline — the layer keeps whatever it had */ }

    // The lines take the FIELD's ramp colour at their own level (the
    // flat map does the same): ink-black #111827 was invisible on the
    // dark globe, and a line at level L sat on a wash of the same
    // hue — so the special landmarks (agonic / aclinic / no-change,
    // all at level 0) stay the saturated cyan glow while everything
    // else is lifted 30 % toward white to read over its own band.
    // The gen guard: a FAILED fetch for a stale field must not repaint
    // the lines with the field the user just left.
    if (gen === magState.gen) {
      const rampExpr = ["interpolate", ["linear"], ["get", "level"]];
      for (const st of (field.ramp || [])) {
        const hex = parseInt(st.rgb.slice(1), 16);
        const r = Math.round(((hex >> 16) & 255) + (255 - ((hex >> 16) & 255)) * 0.3);
        const g = Math.round(((hex >> 8) & 255) + (255 - ((hex >> 8) & 255)) * 0.3);
        const b = Math.round((hex & 255) + (255 - (hex & 255)) * 0.3);
        rampExpr.push(st.c, "rgb(" + r + "," + g + "," + b + ")");
      }
      if (map.getLayer("mag-lines") && (field.ramp || []).length) {
        // The AGONIC line — magnetic DECLINATION zero — wears an INK,
        // not a ramp colour, for the reason NOAA's own historical
        // declination chart uses neon green there: it is the ONE line a
        // reader is hunting for, and a landmark must be findable at a
        // glance among hundreds of contours.
        //
        // It is an ink and NOT a ramp stop: the WASH ramp has to stay
        // green-free (a neon-green PLATEAU reads as "green on both
        // sides of zero", and the ΔD wash — whose plateau covers half
        // the globe — made the map look like a green ball). A ramp is a
        // FIELD; one stroke can carry a landmark.
        //
        // The ink comes from ramp-styles.js, the same place the flat
        // map's mag-layer.js reads it, so the two views cannot answer
        // "what colour is the agonic line?" differently.
        //
        // ONLY the agonic line is green. The aclinic line (inclination
        // zero) and the no-change line (declination-rate zero) are
        // landmarks of DIFFERENT fields, and green on this chart means
        // one thing: "declination is zero here". The other two keep the
        // zero glow they always had.
        const R = window.RampStyles;
        const agonicInk = (R && R.MAG_AGONIC_INK) || null;
        const colourExpr = agonicInk
          ? ["case",
             ["==", ["get", "special"], "agonic"], agonicInk,
             ["==", ["get", "level"], 0], "rgb(102,242,255)",
             rampExpr]
          : ["case", ["==", ["get", "level"], 0], "rgb(102,242,255)", rampExpr];
        map.setPaintProperty("mag-lines", "line-color", colourExpr);
      }
    }

    try {
      const plane = await magPlane(key);
      if (gen !== magState.gen) return;
      const canvas = bakeMag(key, plane);
      // Image sources have no setData, so remove + re-add — the same
      // thing the soil property switcher does to its tiles.
      if (map.getLayer("mag-wash")) map.removeLayer("mag-wash");
      if (map.getSource("mag-wash")) map.removeSource("mag-wash");
      map.addSource("mag-wash", {
        type: "image",
        url: canvas.toDataURL("image/png"),
        coordinates: XYZO_FIELD_BAKE.mercatorQuad(),
      });
      creditSource("mag-wash", attributionFor(overlayState.mag && overlayState.mag.def));
      const st = overlayState.mag;
      map.addLayer({
        id: "mag-wash",
        type: "raster",
        source: "mag-wash",
        layout: { visibility: st && st.enabled ? "visible" : "none" },
        paint: { "raster-opacity": st ? st.opacity : 0.8 },
      });
    } catch (_) { /* bad grid — the contours still draw */ }
  }

  async function loadMag() {
    try {
      const meta = await fetch(q("/data/mag/meta.json"), { cache: "no-cache" }).then((r) => {
        if (!r.ok) throw new Error("mag meta " + r.status);
        return r.json();
      });
      if (!meta || !meta.fields) return;
      magState.meta = meta;
      // The LINK wins over this globe's own stored view — the same
      // order the basin level and the isobar step follow. The globe's
      // own copy is the fallback for a reader who has only ever used
      // 3D.
      //
      // LINK_MAG_FIELD was read at module scope, so magState.view is
      // ALREADY the link's field by the time the hash writer first
      // runs; this assignment is the fallback for a reader with no
      // link (their own stored view).
      // The LINK wins, then the FLAT MAP'S OWN store, then this globe's
      // own copy.
      //
      // The flat map's keys ("xyzo.magComponent" / "xyzo.magMode") are
      // the shared source of truth — the same pattern the soil property
      // follows ("xyzo.soilProp"), and the same reason: two stores
      // cannot see each other, so a reader who set "Total force" in 2D
      // opened the globe on DECLINATION — a different chart on the
      // same map.
      const shared = magSharedStore();
      const saved = LINK_MAG_FIELD || shared || settings.magView;
      if (saved && typeof saved.component === "string" && typeof saved.mode === "string") {
        magState.view = { component: saved.component, mode: saved.mode };
      }
      magFieldKeyOrDefault();
      renderMagSelector();
      await renderMagField();
    } catch (_) { /* offline or no data — the toggle paints nothing */ }
  }

  // The two chip rows. Rebuilds its own innerHTML and reassigns its
  // own onclick, so calling it again can never stack a second handler.
  function renderMagSelector() {
    const host = document.getElementById("mag-field-switch");
    if (!host || !magState.meta) return;
    const comps = magComponents();
    const modes = magModes();
    const rowOf = (aria, buttons) =>
      '<div class="globe-ov-props" role="group" aria-label="' + magEsc(aria) + '">' +
      buttons.join("") + "</div>";

    host.innerHTML =
      rowOf("Magnetic component",
        comps.map((c) =>
          '<button type="button" data-mag-comp="' + magEsc(c) + '" class="' +
          (magState.view.component === c ? "active" : "") + '" title="' +
          magEsc(magComponentLabel(c)) + '">' + magEsc(magComponentLabel(c)) + "</button>")) +
      rowOf("Field value",
        modes.map((mv) =>
          '<button type="button" data-mag-mode="' + magEsc(mv) + '" class="' +
          (magState.view.mode === mv ? "active" : "") + '">' +
          magEsc(MAG_MODE_LABELS[mv] || mv) + "</button>"));

    host.onclick = (e) => {
      const b = e.target.closest("button[data-mag-comp],button[data-mag-mode]");
      if (!b) return;
      const comp = b.getAttribute("data-mag-comp");
      const mode = b.getAttribute("data-mag-mode");
      magState.view = {
        component: comp || magState.view.component,
        mode: mode || magState.view.mode,
      };
      if (!magFieldKey()) return;
      settings.magView = { component: magState.view.component, mode: magState.view.mode };
      saveSettings(settings);
      // A field chosen in 3D becomes the 2D choice — the same rule the
      // soil property follows (globe.js writes "xyzo.soilProp" back so
      // the flat map picks it up). The keys are the flat map's own
      // ("xyzo.magComponent" / "xyzo.magMode", mag-layer.js), so the
      // two views share ONE store instead of two that cannot see each
      // other.
      //
      // The link carries the field too (magfield=), so this is what
      // makes a 3D choice survive a trip to 2D and BACK — the link
      // carries it, and the store carries it between visits.
      try {
        localStorage.setItem(MAG_COMP_STORE_KEY, magState.view.component);
        localStorage.setItem(MAG_MODE_STORE_KEY, magState.view.mode);
      } catch (_) { /* private mode */ }
      renderMagSelector();
      renderMagField();
    };
  }

  // ── pins ──────────────────────────────────────────────────────────────
  function addPins() {
  map.addSource("pins", {
    type: "geojson",
    data: { type: "FeatureCollection", features: [] },
  });
  // The HOVER RING. The flat map has one (hover-ring.js) and the globe
  // needs the same affordance: without it, pointing at a story on the
  // globe changed the cursor and nothing else, and a reader could not
  // tell which of two overlapping pins the click would open.
  map.addSource("pin-hover-ring", {
    type: "geojson",
    data: { type: "FeatureCollection", features: [] },
  });
  map.addLayer({
    id: "pins-halo",
    type: "circle",
    source: "pins",
    paint: {
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 0, 3, 8, 10],
      "circle-color": "#5eead4",
      "circle-opacity": 0.25,
      "circle-stroke-width": 0,
    },
  });
  map.addLayer({
    id: "pin-hover-ring",
    type: "circle",
    source: "pin-hover-ring",
    filter: ["==", ["get", "hover"], true],
    paint: {
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 0, 4, 8, 11],
      "circle-color": "#5eead4",
      "circle-opacity": 0.25,
      "circle-stroke-color": "#5eead4",
      "circle-stroke-width": 2,
    },
  });
  map.addLayer({
    id: "pins",
    type: "circle",
    source: "pins",
    paint: {
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 0, 1.6, 8, 5.5],
      "circle-color": [
        "match",
        ["get", "category"],
        "conflict", "#ef4444",
        "disaster", "#f97316",
        "politics", "#a78bfa",
        "business", "#22d3ee",
        "health", "#4ade80",
        "sports", "#facc15",
        "science", "#c084fc",
        "#5eead4",
      ],
      "circle-stroke-color": "#0b1220",
      "circle-stroke-width": 0.6,
    },
  });

  }

  // ── markers on/off (the owner: "a way to turn off markers in 3d
  // view… would be nice to have a clean map") ──────────────────────────
  // The globe's three pin layers move TOGETHER: the dots, the halo
  // behind them and the hover ring. The ring source is also CLEARED
  // when hiding — a ring left floating with no pins to justify it is
  // a ghost of a story the reader asked not to see — and the cursor
  // is reset (mouseleave never fires for a layer that is already
  // hidden, so the pointer would keep its hand shape).
  function applyPinsVisibility(on) {
    for (const id of ["pins", "pins-halo", "pin-hover-ring"]) {
      if (map.getLayer(id)) {
        map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
      }
    }
    if (!on) {
      const ring = map.getSource("pin-hover-ring");
      if (ring) ring.setData({ type: "FeatureCollection", features: [] });
      try { map.getCanvas().style.cursor = ""; } catch (_) {}
    }
  }

  // What the map is ACTUALLY drawing — the hash writer reads this, so
  // the link says what is on screen, not what the store wishes it were
  // (the isobar step's rule). Falls back to the boot decision while
  // the layers do not exist yet.
  function markersOn() {
    try {
      if (map.getLayer("pins")) {
        return map.getLayoutProperty("pins", "visibility") !== "none";
      }
    } catch (_) { /* no style yet */ }
    return markersOnAtBoot;
  }

  function pinCoords(p) {
    const lat = p.lat != null ? p.lat : (p.location && p.location.lat);
    const lng = p.lng != null ? p.lng : (p.location && p.location.lng);
    if (typeof lat !== "number" || typeof lng !== "number") return null;
    if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
    return [lng, lat];
  }

  let pinsLoaded = false;
  async function loadPins() {
    // The whole-world pin query is the heaviest one the API runs, and
    // under load it can fail. Retry once before giving up: a globe with
    // no pins is a broken globe, and the failure is transient.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetch(
          "/api/pins/map?bbox=-180,-85,180,85&limit=2000&light=1", { cache: "default" });
        if (!res.ok) {
          if (attempt === 0) {
            await new Promise((r) => setTimeout(r, 2000));
            continue;
          }
          return;
        }
        const data = await res.json();
        const pins = data.pins || [];
        const features = [];
        for (const p of pins) {
          const c = pinCoords(p);
          if (!c) continue;
          features.push({
            type: "Feature",
            geometry: { type: "Point", coordinates: c },
            properties: {
              id: String(p.id),
              title: p.title || "(untitled)",
              place: p.place_name || "",
              category: p.category || "other",
              published_at: p.published_at || "",
            },
          });
        }
        map.getSource("pins").setData({ type: "FeatureCollection", features });
        pinsLoaded = true;
        document.getElementById("globe-status").textContent =
          features.length.toLocaleString() + " stories on the globe";
        return;
      } catch (e) {
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 2000));
          continue;
        }
        document.getElementById("globe-status").textContent = "pins unavailable";
        return;
      }
    }
  }

  map.on("load", () => {
    try { map.setProjection({ type: "globe" }); } catch (_) {}
    for (const o of OVERLAYS) addOverlay(o);
    addPins();
    wirePinPopup();
    wireSatelliteOffer();
    // Applied BEFORE the fetch decides — a markers=off link draws an
    // empty globe without paying for the pins.
    applyPinsVisibility(markersOnAtBoot);
    if (markersOnAtBoot) loadPins();
    loadIsobars();
    loadBasins();
    loadTemp();
    loadLightning();
    loadWindSpeed();
    loadGeoOverlay("earthquakes", q("/data/earthquakes/week.geojson"));
    loadGeoOverlay("faults", q("/data/faults/faults.geojson"));
    loadGeoOverlay("language-regions", q("/data/languages/regions.geojson"));
    // Mag is NOT awaited: the panel must not wait on meta.json. loadMag
    // suspends at its first await, so renderControls() below has already
    // created #mag-field-switch by the time it resumes and repaints the
    // chip rows with the real component list.
    loadMag();
    renderControls();
  });

  // ── pin popup ─────────────────────────────────────────────────────────
  //
  // The link to the flat map must carry the VIEW, not just the pin's
  // coordinates. It used to be a hard-coded
  // "https://xyzo.org/#lat,lng,8/pin=id" — so a reader who set up a
  // magnetic chart in 3D and clicked a story arrived at a bare flat map
  // with every overlay gone.
  //
  // It goes through the SAME bridge the "Back to the map" button uses
  // (XYZO_HANDOFF.flatHref), so the two ways home cannot disagree: the
  // overlays are translated to the flat map's own vocabulary, the
  // overlays the globe could not draw are carried home, and the pin's
  // own coordinates and id are put on top.
  function flatPinHref(lng, lat, pinId) {
    const fallback =
      "https://xyzo.org/#" +
      Number(lat).toFixed(4) + "," + Number(lng).toFixed(4) + ",8/pin=" +
      encodeURIComponent(pinId);
    try {
      if (!window.XYZO_HANDOFF || typeof window.XYZO_HANDOFF.flatHref !== "function") {
        return fallback;
      }
      // FLUSH first: writeGlobeHash() is debounced by 250 ms, so a
      // reader who toggled a layer and immediately clicked a story
      // would otherwise be handed the PREVIOUS view.
      applyGlobeHash();
      const href = window.XYZO_HANDOFF.flatHref(location.hash, INCOMING_HASH);
      // href looks like "/#lat,lng,zoom/part/part" — replace the head
      // with the PIN's position and add the pin segment.
      const hashAt = String(href).indexOf("#");
      if (hashAt < 0) return fallback;
      const head = String(href).slice(0, hashAt);
      const parts = String(href).slice(hashAt + 1).split("/");
      parts[0] = Number(lat).toFixed(4) + "," + Number(lng).toFixed(4) + ",8";
      // A pin= segment may already be there (the carried hash may have
      // carried one); exactly one must survive.
      const kept = parts.filter((x, i) => i === 0 || x.indexOf("pin=") !== 0);
      kept.push("pin=" + encodeURIComponent(pinId));
      return head + "#" + kept.join("/");
    } catch (_) {
      return fallback;
    }
  }

  function wirePinPopup() {
  map.on("click", "pins", (e) => {
    const f = e.features && e.features[0];
    if (!f) return;
    const p = f.properties || {};
    const esc = (s) => String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
    const link = flatPinHref(
      f.geometry.coordinates[0],
      f.geometry.coordinates[1],
      p.id);
    const popup = new maplibregl.Popup({ offset: 10, closeButton: true })
      .setLngLat(f.geometry.coordinates)
      .setHTML(
        '<div class="globe-popup">' +
        '<div class="globe-popup-title">' + esc(p.title) + "</div>" +
        '<div class="globe-popup-meta">' + esc(p.place) + " · " + esc(p.category) + "</div>" +
        '<div class="globe-popup-actions">' +
        '<a class="globe-popup-link" href="' + link + '">Open on the flat map →</a>' +
        '<button type="button" class="globe-sat-btn">🛰️ Satellite</button>' +
        "</div>" +
        "</div>")
      .addTo(map);
    // The satellite button: delegated from the POPUP element (the flat
    // map's rule — content can be rebuilt, the element outlives it).
    const pel = popup.getElement();
    if (pel) {
      pel.addEventListener("click", (ev) => {
        const btn = ev.target.closest && ev.target.closest(".globe-sat-btn");
        if (!btn) return;
        ev.stopPropagation();
        const c = f.geometry.coordinates; // [lng, lat]
        popup.remove(); // one popup at a time — they share an anchor
        openSatellitePopup({ lat: c[1], lng: c[0] });
      });
    }
  });
  map.on("mouseenter", "pins", () => { map.getCanvas().style.cursor = "pointer"; });
  map.on("mouseleave", "pins", () => { map.getCanvas().style.cursor = ""; });

  // The ring follows the hovered pin. It is ONE circle, moved to the
  // feature under the cursor — never a second circle next to the
  // first.
  let hoverFeature = null;
  function setHoverRing(f) {
    if (hoverFeature === f) return;
    hoverFeature = f;
    const src = map.getSource("pin-hover-ring");
    if (!src) return;
    if (!f) {
      src.setData({ type: "FeatureCollection", features: [] });
      return;
    }
    const c = f.geometry && f.geometry.coordinates;
    if (!c) return;
    src.setData({
      type: "FeatureCollection",
      features: [{
        type: "Feature",
        geometry: { type: "Point", coordinates: c },
        properties: { hover: true },
      }],
    });
  }
  // The LAYER's own mouse event, not a map-wide query: on the globe a
  // map-wide `queryRenderedFeatures(point)` does not report the features
  // under the cursor (the projection is a sphere, not a plane), so the
  // ring never appeared. MapLibre's per-layer `mousemove` fires only
  // when the pointer is actually over the layer, which is exactly the
  // signal wanted.
  map.on("mousemove", "pins", (e) => {
    setHoverRing(e.features && e.features.length ? e.features[0] : null);
  });
  map.on("mouseout", "pins", () => setHoverRing(null));
  map.on("mouseleave", "pins", () => setHoverRing(null));
  }

  // ── satellite view of a clicked point (the flat map's satellite popup, ported) ──
  // globe.html does NOT load app.js — or styles.css — so this file carries
  // its own copy of the two deep-link builders and its own popup markup.
  // The builders are pure functions of two numbers, so the test
  // public_html/tests/globe-satellite.bun.test.js EXECUTES both copies
  // (app.js's and this file's) against the same inputs and demands
  // identical output — the same parity arrangement the fault/isobar
  // wrapLine pair uses. The styles live in globe.css for the same reason
  // the console-guard does: the globe page never loads styles.css.

  function googleSatelliteUrl(latlng) {
    const lat = latlng.lat.toFixed(5);
    const lng = ((((latlng.lng + 180) % 360) + 360) % 360 - 180).toFixed(5);
    return `https://www.google.com/maps/@${lat},${lng},16z/data=!3m1!1e3`;
  }

  function bingAerialUrl(latlng) {
    const lat = latlng.lat.toFixed(5);
    const lng = ((((latlng.lng + 180) % 360) + 360) % 360 - 180).toFixed(5);
    return `https://www.bing.com/maps?cp=${lat}~${lng}&lvl=16&style=a`;
  }

  // ONE satellite popup at a time — and one mini map, which the popup owns.
  // Each mini map is its own WebGL context, so a stale popup would leak one.
  let _satPopup = null;
  let _satMiniMap = null;
  let _satMiniTimer = 0;

  function dropSatMini() {
    clearTimeout(_satMiniTimer);
    _satMiniTimer = 0;
    if (_satMiniMap) {
      try { _satMiniMap.remove(); } catch (_) { /* already gone */ }
      _satMiniMap = null;
    }
  }

  function buildSatMini(host, lat, lng) {
    if (!host) return;
    dropSatMini();
    try {
      _satMiniMap = new maplibregl.Map({
        container: host,
        style: {
          version: 8,
          sources: {
            sat: {
              type: "raster",
              tiles: ["/api/tile/mirror/esri-imagery/{z}/{x}/{y}"],
              tileSize: 256,
              maxzoom: 19,
              attribution: "Source: Esri, Maxar, Earthstar Geographics",
            },
          },
          layers: [{ id: "sat", type: "raster", source: "sat" }],
        },
        center: [lng, lat],
        zoom: 12,
        attributionControl: true,
        dragRotate: false,
        pitch: 0,
        bearing: 0,
        keyboard: false,
        // scrollZoom stays ON, unlike the flat map's mini map
        // (scrollWheelZoom: false). The flat map disables it because the
        // popup sits INSIDE Leaflet's map container, so the wheel has to
        // keep reaching the OUTER map. MapLibre binds every map event on
        // the CANVAS container — a SIBLING of the popup — so a wheel over
        // this popup can never reach the globe; disabling it here would
        // only leave a dead zone.
      });
    } catch (err) {
      _satMiniMap = null;
      // A device at the browser's WebGL-context limit fails HERE — the
      // popup still shows its Google/Bing links, which are the escape
      // hatch anyway. Logged, never thrown: a red line the reader can
      // neither silence nor act on.
      if (window.XLog && window.XLog.warn) window.XLog.warn("[globe-satellite] mini map failed:", err);
    }
  }

  function openSatellitePopup(latlng) {
    if (!latlng || typeof maplibregl === "undefined") return;
    hideSatelliteChip();
    // ONE at a time: a second popup would be a second WebGL context.
    if (_satPopup) { try { _satPopup.remove(); } catch (_) {} _satPopup = null; }
    dropSatMini(); // belt: the close handler should already have done it

    const lat = Number(latlng.lat), lng = Number(latlng.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
    const lat5 = lat.toFixed(5);
    const lng5 = ((((lng + 180) % 360) + 360) % 360 - 180).toFixed(5);
    const gUrl = googleSatelliteUrl({ lat, lng });
    const bUrl = bingAerialUrl({ lat, lng });

    const content =
      '<div class="sat-popup">' +
        '<div class="sat-popup-head">' +
          '<span class="sat-popup-title">🛰️ Satellite · ' + lat5 + ", " + lng5 + "</span>" +
        "</div>" +
        '<div class="sat-popup-map"></div>' +
        '<div class="sat-popup-links">' +
          '<a href="' + gUrl + '" target="_blank" rel="noopener noreferrer">Google Satellite ↗</a>' +
          '<a href="' + bUrl + '" target="_blank" rel="noopener noreferrer">Bing Aerial ↗</a>' +
          '<button type="button" class="sat-popup-copy">Copy coords</button>' +
        "</div>" +
      "</div>";

    // maxWidth: the flat map clamps to the viewport (popupMaxWidthForViewport);
    // MapLibre's default is 240px — far too narrow for a mini map.
    const popup = new maplibregl.Popup({
      maxWidth: Math.min(420, Math.max(240, window.innerWidth - 24)) + "px",
      closeButton: true,   // house rule: every popup renders a close button
      closeOnClick: true,  // clicking the globe dismisses it (MapLibre default, stated for the test)
    })
      .setLngLat([lng, lat])
      .setHTML(content)
      .addTo(map);
    _satPopup = popup;

    // The mini map's host is found THROUGH THE POPUP — the flat map's
    // "already initialized" rule, same reason: never a document-wide id
    // lookup, because more than one popup can be in the DOM at once.
    const host = popup.getElement() && popup.getElement().querySelector(".sat-popup-map");
    // One tick for layout (the flat map waits 60 ms for Leaflet's open
    // animation; MapLibre has none, but the build is still CANCELLED if
    // the popup closes first — a closed popup's timer must not initialise
    // a map in a container on its way out).
    _satMiniTimer = setTimeout(() => {
      _satMiniTimer = 0;
      if (_satPopup !== popup) return; // closed before the build ran
      buildSatMini(host, lat, lng);
    }, 60);

    popup.on("close", () => {
      if (_satPopup === popup) _satPopup = null;
      dropSatMini();
    });

    // Copy-coords, delegated from the popup element (the flat map's rule).
    if (host) {
      const root = popup.getElement();
      root.addEventListener("click", (ev) => {
        const copy = ev.target.closest && ev.target.closest(".sat-popup-copy");
        if (!copy) return;
        ev.stopPropagation();
        const text = lat5 + ", " + lng5;
        const done = () => {
          copy.textContent = "✓ Copied";
          setTimeout(() => { copy.textContent = "Copy coords"; }, 1500);
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(done).catch(() => {});
        }
      });
    }
  }

  // ── the lone-click offer (the flat map's chip, ported) ──────────────────
  // Same two-phase shape as the flat map's: the chip is NOT clickable for
  // the first 520 ms — the double-click-zoom window — so the second click
  // of a double-click reaches the map through it and zooms.
  let _satChip = null;
  let _satChipAt = null;    // {lat, lng} the chip points at
  let _satChipGate = 0;     // 520 ms → becomes clickable
  let _satChipHide = 0;     // 3200 ms after that → gone

  function hideSatelliteChip() {
    clearTimeout(_satChipGate);
    clearTimeout(_satChipHide);
    _satChipGate = 0;
    _satChipHide = 0;
    if (_satChip) { _satChip.remove(); _satChip = null; }
    _satChipAt = null;
  }

  function showSatelliteChip(point, lngLat) {
    const host = map.getContainer();
    if (!host || !point || !lngLat) return;
    hideSatelliteChip();
    const chip = document.createElement("div");
    chip.className = "globe-sat-chip visible";
    chip.setAttribute("role", "status");
    chip.textContent = "🛰️ View satellite of this spot";
    chip.style.left = point.x + "px";
    chip.style.top = Math.max(8, point.y - 36) + "px";
    chip.addEventListener("click", (ev) => {
      // The chip lives inside the map container — a bubbling click must
      // never be seen as a map tap (the flat map's rule, kept here).
      if (!chip.classList.contains("is-satellite")) return;
      ev.stopPropagation();
      ev.preventDefault();
      const at = _satChipAt;
      hideSatelliteChip();
      if (at) openSatellitePopup(at);
    });
    host.appendChild(chip);
    _satChip = chip;
    _satChipAt = { lat: Number(lngLat.lat), lng: Number(lngLat.lng) };
    _satChipGate = setTimeout(() => {
      _satChipGate = 0;
      if (!_satChip) return;
      _satChip.classList.add("is-satellite");
      _satChipHide = setTimeout(hideSatelliteChip, 3200);
    }, 520);
  }

  function wireSatelliteOffer() {
    map.on("click", (e) => {
      // A click on a PIN fires this handler too — MapLibre fires one
      // "click" event and every listener sees it. Ask the same question
      // the pins listener asks (the delegated listener runs the identical
      // point query, which is exactly how the pin popup opened), and
      // stand down when the answer is a pin: the story popup carries its
      // own satellite button.
      try {
        const layers = ["pins"].filter((l) => map.getLayer(l));
        if (layers.length) {
          const hits = map.queryRenderedFeatures(e.point, { layers });
          if (hits && hits.length) return;
        }
      } catch (_) { /* no style yet — treat as an empty click */ }
      showSatelliteChip(e.point, e.lngLat);
    });
    // The chip is pinned in CONTAINER pixels — any camera move makes its
    // position a lie, and a double-click zoom is a camera move.
    map.on("movestart", hideSatelliteChip);
    map.on("zoomstart", hideSatelliteChip);
    map.on("dblclick", hideSatelliteChip);
    // A projection switch re-renders the geography under the same pixel.
    map.on("projectiontransition", hideSatelliteChip);
  }

  // ── controls ──────────────────────────────────────────────────────────
  function persistOverlay(key) {
    const st = overlayState[key];
    if (!settings.overlays) settings.overlays = {};
    settings.overlays[key] = { enabled: st.enabled, opacity: st.opacity };
    saveSettings(settings);
  }

  function applyVisibility(o, on) {
    if (o.type === "wind") {
      // The animation is a canvas, not a MapLibre layer — and EACH
      // animation has its own controller.
      const ctrl = windControllers[o.key];
      if (ctrl) ctrl.setEnabled(on);
      // The credit layer exists only so the attribution has something
      // visible to hang on (see addOverlay). Toggle it with the
      // canvas, or the credit would stay on screen after the reader
      // switched the overlay off — the exact thing MapLibre's
      // visible-source rule exists to prevent.
      if (map.getLayer(o.key + "-credit")) {
        map.setLayoutProperty(o.key + "-credit", "visibility",
                              on ? "visible" : "none");
      }
      return;
    }
    for (const id of layerIdsFor(o)) {
      if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
    }
  }

  function applyOpacity(o, v) {
    if (o.type === "wind") {
      // The canvas carries the opacity in its own alpha.
      const ctrl = windControllers[o.key];
      if (ctrl) ctrl.setOpacity(v);
      return;
    }
    if (o.type === "raster" || o.type === "temp" || o.type === "lightning" || o.type === "wind-speed") {
      if (map.getLayer(o.key)) map.setPaintProperty(o.key, "raster-opacity", v);
    } else if (o.type === "quake") {
      if (map.getLayer(o.key)) map.setPaintProperty(o.key, "circle-opacity", 0.85 * v);
    } else if (o.type === "langregions") {
      // The fill's own base (0.16, a hairline wash) is MULTIPLIED by
      // the slider, never replaced by it — the same product the flat
      // map uses.
      if (map.getLayer(o.key)) map.setPaintProperty(o.key, "fill-opacity", 0.16 * v);
    } else if (o.type === "mag") {
      // One opacity knob for both halves of the overlay: the contours
      // are stroked lines, the field colours are a raster.
      for (const id of [o.key + "-lines", o.key + "-wash"]) {
        if (!map.getLayer(id)) continue;
        map.setPaintProperty(
          id,
          id === o.key + "-wash" ? "raster-opacity" : "line-opacity",
          v
        );
      }
    } else if (o.type === "fill") {
      // Same product as at build time — the slider scales the paint's own
      // base, it does not replace it. Keeping the two paths identical is
      // what stops a freshly-loaded layer and a slider-dragged one from
      // disagreeing.
      //
      // THE FILL AND THE OUTLINE HAVE SEPARATE BASES, and they must be
      // read separately for the same reason: the wash is 0.16 and the
      // hairline is 0.85. Reading the fill's base for both was what made
      // the outlines invisible, and a build path that fixed it while the
      // slider path did not would put the bug back on the first drag.
      const base = baseOpacity(o, "fill-opacity");
      if (map.getLayer(o.key)) map.setPaintProperty(o.key, "fill-opacity", base * v);
      if (map.getLayer(o.key + "-line")) {
        map.setPaintProperty(o.key + "-line", "line-opacity",
                             baseOpacity(o, "line-opacity") * v);
      }
    } else {
      const base = baseOpacity(o, "line-opacity");
      if (map.getLayer(o.key)) map.setPaintProperty(o.key, "line-opacity", base * v);
    }
  }

  function renderControls() {
    const host = document.getElementById("globe-overlays");
    host.innerHTML = "";

    // THE MARKERS ROW — owner: "is there a way to turn off markers in
    // 3d view?? would be nice to have a clean map." Pins are not an
    // overlay (a source + three layers), so the row carries no opacity
    // slider — just the switch — and sits at the TOP of the list,
    // where the first thing he asked to switch off is findable. The
    // checked state is read LIVE (renderControls can run a second
    // time; a rebuild must not roll the reader's choice back to the
    // boot value).
    const pinsRow = document.createElement("div");
    pinsRow.className = "globe-ov-row";
    pinsRow.innerHTML =
      '<label><input type="checkbox" data-markers' +
      (markersOn() ? " checked" : "") +
      '> <span>📍 Markers</span></label>';
    host.appendChild(pinsRow);
    pinsRow.querySelector("input").addEventListener("change", (ev) => {
      const on = ev.target.checked;
      settings.markers = on;
      saveSettings(settings);
      applyPinsVisibility(on);
      // Lazy fetch: a reader who keeps markers off never buys the
      // whole-world pin query, and one who turns them on gets them on
      // the spot (loadPins sets its own status line when it lands).
      if (on && !pinsLoaded) loadPins();
      writeGlobeHash();   // the URL must say so — debounced 250 ms
    });

    for (const o of OVERLAYS) {
      const st = overlayState[o.key];
      const row = document.createElement("div");
      row.className = "globe-ov-row";
      row.innerHTML =
        '<label><input type="checkbox" data-key="' + o.key + '"' + (st.enabled ? " checked" : "") + '> <span>' + o.label + "</span></label>" +
        '<input type="range" class="globe-ov-opacity" data-key="' + o.key +
        '" min="0" max="100" step="5" value="' + Math.round(st.opacity * 100) +
        '" aria-label="Opacity of ' + o.label + '">' +
        '<span class="globe-ov-val" data-key="' + o.key + '">' +
        Math.round(st.opacity * 100) + "%</span>";
      host.appendChild(row);

      const cb = row.querySelector("input[type=checkbox]");
      const slider = row.querySelector("input[type=range]");
      const val = row.querySelector(".globe-ov-val");

      cb.addEventListener("change", () => {
        st.enabled = cb.checked;
        applyVisibility(o, cb.checked);
        persistOverlay(o.key);
      });

      slider.addEventListener("input", () => {
        const v = Number(slider.value) / 100;
        st.opacity = v;
        val.textContent = slider.value + "%";
        applyOpacity(o, v);
        persistOverlay(o.key);
      });

      // Soil gets a property switcher under its row — one checkbox
      // controls whichever property is selected, same as the flat map.
      if (o.props) {
        const chips = document.createElement("div");
        chips.className = "globe-ov-props";
        chips.setAttribute("role", "group");
        chips.setAttribute("aria-label", "Soil property");
        // The SAME resolver addOverlay() used, so the pressed chip is
        // the property the map is actually drawing — reading only the
        // globe's own store here highlighted "texture" while the tiles
        // below came from the flat map's xyzo.soilProp.
        const activeProp = soilPropFor(o, settings.overlays && settings.overlays[o.key] &&
          settings.overlays[o.key].prop);
        for (const p of o.props) {
          const b = document.createElement("button");
          b.type = "button";
          b.textContent = p;
          b.dataset.prop = p;
          b.className = p === activeProp ? "active" : "";
          b.addEventListener("click", () => {
            // Swap the raster source's tiles in place. MapLibre has no
            // setTiles, so remove + re-add the source and layer.
            const wasEnabled = st.enabled;
            const curOpacity = st.opacity;
            if (map.getLayer(o.key)) map.removeLayer(o.key);
            if (map.getSource(o.key)) map.removeSource(o.key);
            map.addSource(o.key, {
              type: "raster",
              tiles: [q("/data/soil/" + p + "/tiles/{z}/{x}/{y}.png")],
              tileSize: 256,
              maxzoom: o.maxzoom,
            });
            // Re-credit with the NEW property's publisher: nine
            // properties are ISRIC's, the USDA orders are
            // OpenLandMap's, and a source re-added without its
            // attribution would take the credit off the map with it.
            creditSource(o.key, soilAttribution(p));
            map.addLayer({
              id: o.key,
              type: "raster",
              source: o.key,
              layout: { visibility: wasEnabled ? "visible" : "none" },
              paint: { "raster-opacity": curOpacity },
            });
            for (const btn of chips.querySelectorAll("button")) {
              btn.classList.toggle("active", btn === b);
            }
            if (!settings.overlays) settings.overlays = {};
            if (!settings.overlays[o.key]) settings.overlays[o.key] = {};
            settings.overlays[o.key].prop = p;
            saveSettings(settings);
            // AND the flat map's key. xyzo.soilProp is what soil-layer.js
            // reads, so a property chosen in 3D is the property 2D draws
            // on the way back — the setting is shared, only the STYLE
            // changes between the views. Writing only the globe's own
            // store is what let the two views drift in the first place.
            try { localStorage.setItem("xyzo.soilProp", p); } catch (_) {}
          });
          chips.appendChild(b);
        }
        row.insertAdjacentElement("afterend", chips);
      }

      // Mag gets a FIELD switcher under its row — one checkbox and one
      // opacity slider control whichever component and value are
      // selected, the same arrangement the flat map's legend uses. The
      // chips themselves are painted by renderMagSelector() once
      // meta.json has arrived (it may already have).
      if (o.key === "mag") {
        const wrap = document.createElement("div");
        wrap.id = "mag-field-switch";
        wrap.setAttribute("role", "group");
        wrap.setAttribute("aria-label", "Magnetic field shown");
        row.insertAdjacentElement("afterend", wrap);
      }

      // Earthquakes get a WINDOW switcher: 1 h / 24 h / 7 d / 30 d.
      // The globe fetches the same published files the flat map reads,
      // so the two views show the same catalogue.
      if (o.key === "earthquakes") {
        const wrap = document.createElement("div");
        wrap.className = "globe-ov-props";
        wrap.setAttribute("role", "group");
        wrap.setAttribute("aria-label", "Earthquake window");
        const windows = [
          ["hour", "1 h"], ["day", "24 h"], ["week", "7 d"], ["month", "30 d"],
        ];
        for (const [id, label] of windows) {
          const b = document.createElement("button");
          b.type = "button";
          b.textContent = label;
          b.dataset.eqWindow = id;
          b.className = id === quakeWindow ? "active" : "";
          b.addEventListener("click", () => {
            quakeWindow = id;
            for (const other of wrap.querySelectorAll("button")) {
              other.classList.toggle("active", other === b);
            }
            loadGeoOverlay("earthquakes", q("/data/earthquakes/" + id + ".geojson"));
          });
          wrap.appendChild(b);
        }
        row.insertAdjacentElement("afterend", wrap);
      }

      // Basins get a COLOUR and a WIDTH switcher — the two settings
      // the flat map's legend offers (basin-layer.js), under the same
      // single checkbox. Both write the FLAT MAP's own store keys, so
      // a choice made in 3D is the map 2D draws on the way back: the
      // setting is shared, only the STYLE differs between the views.
      if (o.key === "basins") {
        const wrap = document.createElement("div");
        wrap.className = "globe-ov-props";
        wrap.setAttribute("role", "group");
        wrap.setAttribute("aria-label", "Basin colour and outline");

        // Repaint what is already on the globe. The paint is built ONCE
        // in basinPaint() at module load, so a chip click has to push
        // the new values onto the live layers itself.
        const repaintBasins = () => {
          const rgb = basinKindColor(basinColors());
          if (map.getLayer("basins")) {
            map.setPaintProperty("basins", "fill-color", rgb);
            map.setPaintProperty("basins", "fill-outline-color", rgb);
          }
          if (map.getLayer("basins-line")) {
            map.setPaintProperty("basins-line", "line-color", rgb);
            map.setPaintProperty("basins-line", "line-width", basinWeight());
          }
        };

        let storedScheme = "blue";
        try {
          const v = localStorage.getItem("xyzo.basinScheme");
          if (v && Object.prototype.hasOwnProperty.call(BASIN_SCHEMES, v)) storedScheme = v;
        } catch (_) { /* private mode */ }
        const storedWeight = basinWeight();

        // Colour dots first, then the four widths — in the flat map's
        // own order, so the two legends read the same way.
        for (const name of Object.keys(BASIN_SCHEMES)) {
          const b = document.createElement("button");
          b.type = "button";
          b.dataset.basinScheme = name;
          b.title = name.charAt(0).toUpperCase() + name.slice(1);
          b.setAttribute("aria-label", "Basin colour " + b.title);
          b.setAttribute("aria-pressed", String(name === storedScheme));
          b.className = name === storedScheme ? "active" : "";
          const dot = document.createElement("span");
          dot.className = "basin-scheme-dot";
          const swatch = BASIN_SCHEMES[name] || BASIN_KIND_COLORS;
          dot.style.background = swatch.river;
          b.appendChild(dot);
          b.addEventListener("click", () => {
            try { localStorage.setItem("xyzo.basinScheme", name); } catch (_) {}
            // A LINK'S SCHEME IS A VIEW — but the moment the reader
            // picks one themselves, the choice is theirs and the link
            // must stop overriding it, or this chip would repaint and
            // then read back the sender's colour on the next frame.
            linkBasinScheme = name;
            for (const other of wrap.querySelectorAll("[data-basin-scheme]")) {
              const on = other === b;
              other.classList.toggle("active", on);
              other.setAttribute("aria-pressed", String(on));
            }
            repaintBasins();
          });
          wrap.appendChild(b);
        }

        for (const w of BASIN_WEIGHTS) {
          const b = document.createElement("button");
          b.type = "button";
          b.dataset.basinWeight = String(w);
          b.title = "Outline " + w + " px";
          b.textContent = w + " px";
          b.setAttribute("aria-pressed", String(w === storedWeight));
          b.className = w === storedWeight ? "active" : "";
          b.addEventListener("click", () => {
            // The SAME validation setWeight() uses on the flat side, so
            // the two views can never disagree about what is legal.
            const n = Number(w);
            const valid = BASIN_WEIGHTS.indexOf(n) >= 0 ? n : BASIN_DEFAULT_WEIGHT;
            try { localStorage.setItem("xyzo.basinWeight", String(valid)); } catch (_) {}
            // Same rule as the colour dots above: the reader's own
            // click ends the link's override for this view.
            linkBasinWeight = valid;
            for (const other of wrap.querySelectorAll("[data-basin-weight]")) {
              const on = other === b;
              other.classList.toggle("active", on);
              other.setAttribute("aria-pressed", String(on));
            }
            repaintBasins();
          });
          wrap.appendChild(b);
        }
        row.insertAdjacentElement("afterend", wrap);
      }

      // The rivers get a THICKNESS switcher — the one setting the flat
      // map's legend offers (river-layer.js), under the same single
      // checkbox. It writes the FLAT MAP's own store key, so a choice
      // made in 3D is the map 2D draws on the way back: the setting is
      // shared, only the STYLE differs between the views — the exact
      // contract the basin chips above follow.
      if (o.key === "rivers") {
        const wrap = document.createElement("div");
        wrap.className = "globe-ov-props";
        wrap.setAttribute("role", "group");
        wrap.setAttribute("aria-label", "River line thickness");

        // The paint was built ONCE when this file ran, so a chip click
        // has to push the new width onto the live layer itself.
        const repaintRivers = () => {
          if (map.getLayer("rivers")) {
            map.setPaintProperty("rivers", "line-width",
              RIVER_BASE_WIDTH * riverWeight());
          }
        };

        const current = riverWeight();
        for (const w of RIVER_WEIGHTS) {
          const b = document.createElement("button");
          b.type = "button";
          b.dataset.riverWeight = String(w);
          b.title = w + "\u00d7 as thick";
          b.textContent = w + "\u00d7";
          b.setAttribute("aria-pressed", String(w === current));
          b.className = w === current ? "active" : "";
          b.addEventListener("click", () => {
            // The SAME validation setWeight() uses on the flat side, so
            // the two views can never disagree about what is legal.
            const n = Number(w);
            const valid = RIVER_WEIGHTS.indexOf(n) >= 0 ? n : RIVER_DEFAULT_WEIGHT;
            try { localStorage.setItem("xyzo.rivers.weight", String(valid)); } catch (_) {}
            // The reader's own click ends the link's override for this
            // view, or the chip would repaint and then read the
            // sender's thickness straight back on the next frame.
            linkRiverWidth = valid;
            for (const other of wrap.querySelectorAll("[data-river-weight]")) {
              const on = other === b;
              other.classList.toggle("active", on);
              other.setAttribute("aria-pressed", String(on));
            }
            repaintRivers();
          });
          wrap.appendChild(b);
        }
        row.insertAdjacentElement("afterend", wrap);
      }
    }

    // Fill the mag chips if meta.json beat us here; loadMag() calls it
    // again when it lands, so the order does not matter.
    renderMagSelector();

    // Projection switcher — globe, vertical perspective, plain mercator.
    const proj = document.getElementById("globe-projection");
    const savedProj = settings.projection || "globe";
    proj.innerHTML = ["globe", "vertical-perspective", "mercator"]
      .map((t) => '<button type="button" data-proj="' + t + '"' + (t === savedProj ? ' class="active"' : "") + ">" + t + "</button>")
      .join("");
    // Wired ONCE. renderControls() can run a second time (loadMag calls
    // it after meta.json arrives) and `proj` survives that rebuild — a
    // listener added each round would fire N times per click.
    if (!proj._xyzoWired) {
      proj._xyzoWired = true;
      proj.addEventListener("click", (e) => {
        const b = e.target.closest("button[data-proj]");
        if (!b) return;
        const type = b.getAttribute("data-proj");
        try {
          map.setProjection({ type });
        } catch (_) {
          map.setProjection(type === "mercator" ? { type: "mercator" } : { type });
        }
        for (const btn of proj.querySelectorAll("button")) {
          btn.classList.toggle("active", btn === b);
        }
        settings.projection = type;
        saveSettings(settings);
      });
    }
    // Apply the saved projection on load.
    if (savedProj !== "globe") {
      try { map.setProjection({ type: savedProj }); } catch (_) {}
    }
  }

  // ── panel hide / show ─────────────────────────────────────────────────
  //
  // The panel had no close affordance at all. On a phone (393×660) it is
  // 298×606 — 76 % of the width and 92 % of the height — so the globe was
  // a sliver down the right-hand edge with no way to get rid of the panel.
  // The ✕ collapses it; the ☰ button brings it back, so it can never
  // become a one-way door. The choice is remembered alongside the rest of
  // the view state, and a phone starts collapsed because the globe is the
  // point of the page and the panel is settings.
  (function wireGlobePanel() {
    const panel = document.getElementById("globe-panel");
    const closeBtn = document.getElementById("globe-panel-close");
    const openBtn = document.getElementById("globe-panel-open");
    if (!panel || !closeBtn || !openBtn) return;

    const setPanelOpen = (open, persist) => {
      document.body.classList.toggle("globe-panel-hidden", !open);
      openBtn.hidden = open;
      if (persist !== false) {
        settings.panelOpen = open;
        saveSettings(settings);
      }
      // The canvas is offset on wide screens to clear the panel.
      setTimeout(() => { try { map.resize(); } catch (_) {} }, 0);
    };

    closeBtn.addEventListener("click", () => setPanelOpen(false));
    openBtn.addEventListener("click", () => setPanelOpen(true));

    let startOpen;
    if (settings.panelOpen === true || settings.panelOpen === false) {
      startOpen = settings.panelOpen;      // a remembered choice wins
    } else {
      startOpen = window.innerWidth > 640;
    }
    setPanelOpen(startOpen, false);
  })();

  // ── keyboard: escape the globe back to mercator ──────────────────────
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      try { map.setProjection({ type: "mercator" }); } catch (_) {}
    }
  });

  // ── URL hash: a shared globe link carries the whole view ────────────
  //
  // Same shape as the flat map, plus a projection token:
  //   #lat,lng,zoom/overlay=koppen@50,soil@55/proj=globe
  //
  // Without this a shared link opens the globe at its default view with
  // every overlay off — the map state is the whole point of a shareable
  // address.
  // Accepts an explicit hash so the reader can use the CAPTURED string
  // rather than location.hash, which the initial moveend may already
  // have rewritten (see INCOMING_HASH above).
  function parseGlobeHash(incoming) {
    const h = (incoming != null ? incoming : location.hash).replace(/^#/, "");
    if (!h) return null;
    const parts = h.split("/");
    const res = { overlays: [], proj: "globe" };
    const coord = parts[0];
    if (coord) {
      const n = coord.split(",").map(Number);
      if (n.length >= 3 && n.every(Number.isFinite)) {
        res.lat = n[0]; res.lng = n[1]; res.zoom = n[2];
      }
    }
    for (let i = 1; i < parts.length; i++) {
      const p = parts[i];
      if (p.startsWith("overlay=")) {
        res.overlays = decodeURIComponent(p.slice(8)).split(",").map((e) => {
          const at = e.lastIndexOf("@");
          if (at <= 0) return { key: e, opacity: null };
          const pct = Number(e.slice(at + 1));
          return {
            key: e.slice(0, at),
            opacity: Number.isFinite(pct) && pct >= 0 && pct <= 100 ? pct / 100 : null,
          };
        });
      } else if (p.startsWith("proj=")) {
        res.proj = decodeURIComponent(p.slice(5));
      } else if (p.startsWith("iso=")) {
        // The isobar detail AND colour, in hPa and scheme — the same
        // segment the flat map writes. A shared link has to mean the
        // same thing in both views, so the colour suffix must not make
        // a bare Number() return NaN and drop the whole segment.
        //
        // The digits group takes an optional decimal ON PURPOSE: the
        // step is fractional (0.1 / 0.25 / 0.5), and bare `\d+` matched
        // only the "0" of "0.1", giving n = 0, which the `n > 0` check
        // then threw away — every fractional step was dropped here while
        // globeIso() below accepted it. Same grammar, both parsers.
        const m = p.slice(4).match(/^(\d+(?:\.\d+)?)(?::([a-z]+))?/);
        if (m) {
          const n = Number(m[1]);
          if (Number.isFinite(n) && n > 0) res.isoStep = n;
          if (m[2]) res.isoColour = m[2];
        }
      } else if (p.startsWith("markers=")) {
        // Story markers on/off. The GLOBE's own segment — the flat map
        // keeps markers in localStorage only — and it is parsed
        // STRICTLY: an unrecognised value is null (ignored), never
        // guessed, so a hand-edited link cannot switch the reader's
        // markers by accident.
        const v = p.slice(8);
        res.markers = v === "on" ? true : v === "off" ? false : null;
      }
    }
    return res;
  }

  // CAPTURED before MapLibre can touch it, and the writer below refuses
  // to run until it has been consumed.
  //
  // The map's initial `moveend` fires early, and writeGlobeHash() ->
  // applyGlobeHash() REPLACES location.hash computed from the DEFAULT
  // overlay state. On a shared link that ran BEFORE the `load` handler
  // got to read the incoming hash, so the position and every overlay were
  // silently overwritten with the boot view — measured: a link asking for
  // 12.35,76.54 with two layers on came up at 22,10 zoom 2.1 with every
  // layer off. Capturing the string up front closes the read side;
  // `hashConsumed` closes the write side. Without the gate, capturing
  // alone would still lose: the writer fires first and the reader then
  // sees its own overwritten value.
  const INCOMING_HASH = RAW_HASH;
  let hashConsumed = false;

  // The MARKERS state must be known BEFORE loadPins() runs: the first
  // `load` handler calls it, and this is module scope — evaluated at
  // parse time, long before the load event. A link (or a stored
  // choice) that says markers=off must not even fetch the 2,000 pins
  // it will not draw — the flat map's rule: don't pay for what the
  // reader asked not to see. The link wins over the store, exactly
  // like every other view segment.
  const INCOMING_MARKERS = (() => {
    const parsed = parseGlobeHash(INCOMING_HASH);
    return parsed && parsed.markers != null ? parsed.markers : null;
  })();
  const markersOnAtBoot =
    INCOMING_MARKERS != null ? INCOMING_MARKERS : settings.markers !== false;

  // ── the flat map's own settings ──────────────────────────────────────
  // pin density, wind style, river detail, time window, base layer,
  // search, open pin. The globe has NO control for any of them and
  // cannot honour them — but `syncFlatHref()` builds "Back to the map"
  // from location.hash, and applyGlobeHash() rebuilds that hash from
  // scratch out of the layers the globe drew. A rebuild that dropped
  // them therefore handed the reader their OWN link back with the style
  // stripped: measured on the owner's link, `density=max`,
  // `wind=particles:speed` and `rivers=medium` were all gone after one
  // visit to the globe.
  //
  // Everything the globe's own writer emits is excluded, so a carried
  // part can never fight a live one: overlay=/proj=/iso=/isoSrc= are the
  // globe's, and the head is its position.
  // "riverwidth=" joined this list when the globe gained its own
  // thickness chips: the globe draws these rivers, so its writer owns
  // the segment and the carried copy must not fight the live one (the
  // same reason "basins=" is here).
  // "magfield=" joins this list on 2026-12-07: the globe writes the
  // magnetic chart's component and mode itself (it reads the link's
  // value and then writes its LIVE one), so the carried copy from the
  // incoming hash must not fight it — and without the exemption the
  // globe's own hash would carry BOTH, the segment twice.
  const GLOBE_OWNED_PREFIXES = ["overlay=", "proj=", "iso=", "isoSrc=", "basins=", "markers=", "riverwidth=", "magfield="];
  function flatOnlyParts(raw) {
    const parts = String(raw || "").replace(/^#/, "").split("/").slice(1);
    const out = [];
    for (const p of parts) {
      if (!p || GLOBE_OWNED_PREFIXES.some((g) => p.indexOf(g) === 0)) continue;
      if (out.indexOf(p) < 0) out.push(p);
    }
    return out.length ? "/" + out.join("/") : "";
  }

  let hashTimer = null;
  function applyGlobeHash() {
    if (!hashConsumed) return;   // never clobber a link we have not read
    try {
      const c = map.getCenter();
      let h = `#${c.lat.toFixed(4)},${c.lng.toFixed(4)},${map.getZoom().toFixed(1)}`;
      const proj = (() => { try { return map.getProjection().type; } catch (_) { return "globe"; } })();
      if (proj && proj !== "globe") h += `/proj=${proj}`;
      // MARKERS, ALWAYS — omitting it would hand the READER's stored
      // choice to the sender's receiver: a sender with markers ON
      // would share a link that opens for a reader who stored OFF as
      // an empty globe. Same reasoning as the isobar step being
      // written even at the default.
      h += `/markers=${markersOn() ? "on" : "off"}`;
      const on = [];
      for (const o of OVERLAYS) {
        const st = overlayState[o.key];
        if (st && st.enabled) {
          const pct = Math.round(st.opacity * 100);
          on.push(o.key + "@" + pct);
        }
      }
      if (on.length) h += `/overlay=${on.join(",")}`;
      // The isobar detail AND its colour, so the globe's own link says
      // what it is drawing and a round trip back to the flat map keeps
      // both halves. Writing only the step would strip the colour.
      const isoState = overlayState["isobars"];
      if (isoState && isoState.enabled) {
        // ALWAYS, not only when it differs from the default — the flat
        // map writes it always too, and a segment that changes shape
        // between the two views is a segment that loses something on
        // the way home.
        h += `/iso=${isoStepInUse}:${isoColourInUse || "pressure"}`;
        // And WHICH analysis — the same rule, the same reason.
        h += `/isoSrc=${encodeURIComponent(isoSourceInUse || "auto")}`;
      }
      // …and the settings this view has no control over, so going home
      // does not cost the reader their own choices.
      //
      // The hydrological basins' DETAIL LEVEL is written here too,
      // because the globe DOES draw basins and the level decides WHICH
      // POPULATION it draws. The flat map writes `basins=<level>`; this
      // is the same segment, and "basins=" is in GLOBE_OWNED_PREFIXES
      // so the carried copy cannot fight the live one.
      // The magnetic chart's COMPONENT and MODE — the same segment
      // the flat map writes, so a link means the same chart in both
      // views. It decides WHICH FIELD is drawn (D/F/H/I × main field /
      // change per year), so a reader who set "Total force" in 2D
      // opened the globe on Declination without it.
      //
      // Written only when the magnetic overlay is ON — a setting that
      // describes something not on screen says nothing.
      const magStateHere = overlayState["mag"];
      if (magStateHere && magStateHere.enabled && magState.view) {
        h += `/magfield=${encodeURIComponent(magState.view.component)}:` +
             `${encodeURIComponent(magState.view.mode)}`;
      }
      const basinState = overlayState["basins"];
      if (basinState && basinState.enabled && basinLevelInUse) {
        // The SCHEME and the WEIGHT ride the same segment as on the
        // flat map (basins=<level>:<scheme>:<weight>), so going home
        // does not cost the reader them. Both are read back through
        // the same accessors the paint uses, so the link says what
        // this view is actually drawing — not what it wishes it were.
        //
        // Written only when BOTH are known, because a half-filled
        // segment (`basins=internal:5`) would make the third field
        // parse as the scheme. The flat map always has both, so this
        // is not a restriction in practice.
        let seg = `/basins=${encodeURIComponent(basinLevelInUse)}`;
        const sch = basinSchemeName();
        const wt = basinWeight();
        if (sch && wt != null) {
          seg += `:${encodeURIComponent(sch)}:${wt}`;
        }
        h += seg;
      }
      // The Natural Earth rivers' THICKNESS, written whenever that
      // overlay is on — this view draws those rivers, so its own link
      // has to say how thick they are, and going home must not lose
      // it. Read through the same accessor the paint uses, so the link
      // says what this view is actually drawing.
      const riverState = overlayState["rivers"];
      if (riverState && riverState.enabled) {
        h += `/riverwidth=${riverWeight()}`;
      }
      h += flatOnlyParts(INCOMING_HASH);
      if (location.hash !== h) history.replaceState(null, "", h);
    } catch (_) {}
  }
  function writeGlobeHash() {
    if (hashTimer) clearTimeout(hashTimer);
    hashTimer = setTimeout(() => {
      hashTimer = null;
      applyGlobeHash();
      syncFlatHref();
    }, 250);
  }

  // "Back to the map" must carry the view BACK — position, every overlay
  // and its opacity — not a bare "/" (there was no bridge either way
  // before this, so returning threw the globe's state away).
  //
  // The hash is FLUSHED first: writeGlobeHash() is debounced by 250 ms,
  // and a user who toggles a layer and immediately clicks back would
  // otherwise be handed the previous view.
  function syncFlatHref() {
    const el = document.querySelector(".globe-back");
    if (!el) return;
    if (!window.XYZO_HANDOFF || typeof window.XYZO_HANDOFF.flatHref !== "function") return;
    try {
      applyGlobeHash();
      // The SECOND argument is the link the globe was opened with: it is
      // what carries home the overlays this view could not draw (see
      // view-handoff.js::unrenderableOverlays).
      el.href = window.XYZO_HANDOFF.flatHref(location.hash, INCOMING_HASH);
    } catch (_) {}
  }

  // Read the hash once the map is ready — from the CAPTURED string, not
  // location.hash: the initial moveend may already have rewritten that.
  map.on("load", () => {
    const parsed = parseGlobeHash(INCOMING_HASH);
    // Consume it unconditionally, even when there is nothing to apply.
    // Until this line the writer refuses to run; after it, normal hash
    // writing resumes.
    hashConsumed = true;
    if (!parsed) return;
    if (parsed.lat != null && parsed.lng != null && parsed.zoom != null) {
      map.jumpTo({ center: [parsed.lng, parsed.lat], zoom: parsed.zoom });
    }
    if (parsed.proj && parsed.proj !== "globe") {
      try { map.setProjection({ type: parsed.proj }); } catch (_) {}
    }
    for (const ov of parsed.overlays) {
      const st = overlayState[ov.key];
      if (!st) continue;
      st.enabled = true;
      if (ov.opacity != null) st.opacity = ov.opacity;
      // Apply to the UI + the layer.
      const cb = document.querySelector(`.globe-ov-row input[data-key="${ov.key}"]`);
      if (cb) { cb.checked = true; cb.dispatchEvent(new Event("change")); }
      if (ov.opacity != null) {
        const slider = document.querySelector(`.globe-ov-opacity[data-key="${ov.key}"]`);
        if (slider) { slider.value = String(Math.round(ov.opacity * 100)); slider.dispatchEvent(new Event("input")); }
      }
    }
  });

  // Give the back link a state-carrying href from the very first paint,
  // so even before the user touches anything the URL they came in with
  // (and its overlays) travels home again.
  syncFlatHref();

  // Write the hash on every state change.
  map.on("moveend", writeGlobeHash);
  document.addEventListener("click", (e) => {
    const cb = e.target.closest && e.target.closest(".globe-ov-row input[type=checkbox]");
    if (cb) writeGlobeHash();
    const sl = e.target.closest && e.target.closest(".globe-ov-opacity");
    if (sl) writeGlobeHash();
    const pr = e.target.closest && e.target.closest("#globe-projection button");
    if (pr) writeGlobeHash();
    // ALSO sync immediately: the hash write is debounced, and a user who
    // toggles a layer and hits "Back to the map" inside 250 ms would
    // otherwise take the previous view home with them.
    if (cb || sl || pr) syncFlatHref();
  }, true);

  window.__globeMap = map;
  window.__globePinsLoaded = () => pinsLoaded;
  // Test hooks: the satellite popup owns a nested map (a WebGL context),
  // so the audit needs to see whether closing it really destroyed that
  // map — a DOM count cannot, the content is detached with the popup.
  window.__globeSatellite = () => ({
    popupOpen: !!_satPopup,
    miniOpen: !!_satMiniMap,
  });
  // Test hooks: the animation controllers are keyed by overlay, and a
  // test needs to see WHICH one a switch reaches.
  window.__globeAnimations = windControllers;
})();
