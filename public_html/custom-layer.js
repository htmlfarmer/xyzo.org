/**
 * custom-layer.js — let a reader put THEIR OWN data on top of ours.
 *
 * Owner ask (2026-12-07): *"can we make it so people can put overlay maps
 * on top of ours if they want to add additional data."*
 *
 * TWO KINDS, AND THE RISK PROFILE OF EACH IS DIFFERENT:
 *
 *   * A TILE URL (XYZ template or WMS) is an `<img>` source. It needs no
 *     CORS header, and the CSP on this site is only `frame-ancestors`, so
 *     nothing blocks a third host. This is the safe first phase.
 *   * A GeoJSON FILE the reader drops is read by the browser and never
 *     leaves it — no request, no CORS, no SSRF surface at all.
 *
 * DELIBERATELY NOT BUILT: fetching GeoJSON from a URL. That needs either
 * the third party's CORS header or a proxy, and a generic ``?url=``
 * proxy would be a NEW SSRF surface — every existing proxy on this site
 * builds its upstream URL server-side from a whitelist, by design. See
 * README Q-N91.
 *
 * THE LAYER IS REGISTERED WITH `layersControl.addOverlay()` AND NOT IN
 * `WEATHER_OVERLAYS`. That choice is load-bearing:
 *
 *   * addOverlay() appends to the control's own `_layers` array, so it
 *     SURVIVES the rebuild Leaflet does on every layer change — a row
 *     injected into the DOM does not.
 *   * keeping it out of WEATHER_OVERLAYS means `getMapHash()` never tries
 *     to slugify a URL into an `overlay=` segment (it would produce
 *     garbage), and `OverlayOpacity.mount()`'s POSITIONAL key↔label
 *     matching stays aligned, because the extra label is appended after
 *     every key it knows about.
 *   * the cost: "↺ Clear" and saved styles iterate WEATHER_OVERLAYS, so
 *     they do NOT remove a reader's layer. Recorded in README Q-N95.
 *
 * THE PANE IS A LITERAL NAME AND A LITERAL Z so
 * `overlay-contracts.bun.test.js`'s source scan can see it — a pane
 * created as `createPane("user" + i)` with a variable z is invisible to
 * that gate, which is a gap rather than a pass. z 372 is a free slot
 * (372–378), below the pin canvas at 400.
 */
(function () {
  "use strict";

  const STORE_KEY = "xyzo.customLayers";
  // A GeoJSON drop is kept in localStorage so it survives a reload.
  // localStorage is ~5 MB per origin and shared with every other key on
  // the site, so the cap is generous but real — past it the write throws
  // QuotaExceededError and the layer would silently vanish on reload.
  const MAX_GEOJSON_BYTES = 1_500_000;
  const MAX_LAYERS = 12;

  let map = null;
  let control = null;
  /** name -> { layer, spec } — spec is what gets persisted. */
  const layers = new Map();

  // ── validation ──────────────────────────────────────────────────────

  /** A tile URL must be http(s) and address a real tile grid. */
  function classifyTileUrl(raw) {
    const url = (raw || "").trim();
    if (!/^https?:\/\//i.test(url)) return { ok: false, reason: "must start with http:// or https://" };

    const hasXYZ = /\{[zxy]\}/.test(url) && /\{z\}/.test(url) && /\{x\}/.test(url) && /\{y\}/.test(url);
    const isWMS = /[?&](service=WMS|request=GetMap)/i.test(url) || /\/wms/i.test(url);

    if (hasXYZ) return { ok: true, kind: "xyz", url };
    if (isWMS) {
      // L.tileLayer.wms takes the BASE url plus the params as options.
      // Everything except the tile-grid keywords becomes an option.
      const qIndex = url.indexOf("?");
      const base = qIndex === -1 ? url : url.slice(0, qIndex);
      const params = {};
      if (qIndex !== -1) {
        for (const [k, v] of new URLSearchParams(url.slice(qIndex + 1))) {
          if (["service", "request", "version", "layers", "styles", "srs", "crs",
               "format", "transparent", "width", "height", "bbox"].includes(k.toLowerCase())) {
            params[k.toLowerCase()] = v;
          }
        }
      }
      if (!params.layers) return { ok: false, reason: "a WMS URL must carry a layers= parameter" };
      params.service = "WMS";
      params.request = "GetMap";
      return { ok: true, kind: "wms", url: base, params };
    }
    return { ok: false, reason: "not a tile template — it needs {z}/{x}/{y}, or to be a WMS URL" };
  }

  // ── adding / removing ───────────────────────────────────────────────

  function ensurePane() {
    // Literal arguments on purpose — see the header.
    if (!map.getPane("userOverlayPane")) map.createPane("userOverlayPane");
    map.getPane("userOverlayPane").style.zIndex = "372";
    // A reader's own layer must never swallow the map's pointer events:
    // an interactive polygon captures the click and breaks the
    // double-click-to-submit flow, and a full-pane element would kill
    // story-pin hover entirely.
    map.getPane("userOverlayPane").style.pointerEvents = "none";
  }

  function attributionFor(url) {
    try {
      return new URL(url).host;
    } catch (_) {
      return "";
    }
  }

  function addTile(rawUrl, name) {
    const v = classifyTileUrl(rawUrl);
    if (!v.ok) return { ok: false, reason: v.reason };
    if (layers.size >= MAX_LAYERS) return { ok: false, reason: "layer limit reached (" + MAX_LAYERS + ")" };

    ensurePane();
    const layer = v.kind === "wms"
      ? L.tileLayer.wms(v.url, Object.assign({}, v.params, {
          pane: "userOverlayPane",
          attribution: attributionFor(v.url),
          maxZoom: 19,
        }))
      : L.tileLayer(v.url, {
          pane: "userOverlayPane",
          attribution: attributionFor(v.url),
          maxZoom: 19,
          // A template with {-y} is TMS (y counted from the south);
          // Leaflet needs that told explicitly or every tile is
          // vertically mirrored — a plausible-looking wrong map.
          tms: /\{-y\}/.test(v.url),
        });

    // Default the NAME to the host: every caller otherwise has to know
    // to do it, and a layer registered under an empty name cannot be
    // found in the list to remove it.
    const spec = { type: "tile", name: name || attributionFor(v.url), url: rawUrl.trim() };
    return register(spec.name, layer, spec);
  }

  function addGeoJsonText(text, name) {
    if (layers.size >= MAX_LAYERS) return { ok: false, reason: "layer limit reached (" + MAX_LAYERS + ")" };
    if (text.length > MAX_GEOJSON_BYTES) {
      return { ok: false, reason: "file is too large (limit " + Math.round(MAX_GEOJSON_BYTES / 1000) + " KB)" };
    }
    let data;
    try {
      data = JSON.parse(text);
    } catch (e) {
      return { ok: false, reason: "not valid JSON" };
    }
    const kind = data && data.type;
    if (kind !== "FeatureCollection" && kind !== "Feature" &&
        kind !== "GeometryCollection" && !(data && data.coordinates)) {
      return { ok: false, reason: "not a GeoJSON geometry, feature or feature collection" };
    }

    ensurePane();
    let layer;
    try {
      layer = L.geoJSON(data, {
        pane: "userOverlayPane",
        // interactive: false — see ensurePane(). The reader's data is
        // for LOOKING at; clicking it must still reach the map.
        interactive: false,
        style: { color: "#38bdf8", weight: 2, fillOpacity: 0.25 },
        pointToLayer: function (_f, latlng) {
          return L.circleMarker(latlng, { radius: 5, pane: "userOverlayPane", interactive: false });
        },
      });
    } catch (e) {
      return { ok: false, reason: "could not be drawn: " + (e && e.message ? e.message : "bad geometry") };
    }

    const spec = { type: "geojson", name, data: text };
    return register(name, layer, spec);
  }

  function register(name, layer, spec) {
    const clean = String(name || "").trim().slice(0, 60);
    if (!clean) return { ok: false, reason: "needs a name" };
    if (layers.has(clean)) remove(clean);

    layers.set(clean, { layer, spec });
    // addOverlay appends to the control's _layers, which SURVIVES the
    // rebuild Leaflet does on every layer change — a DOM row would not.
    if (control && typeof control.addOverlay === "function") {
      try { control.addOverlay(layer, "\u{1F4CB} " + clean); } catch (_) {}
    } else {
      layer.addTo(map);
    }
    persist();
    return { ok: true, name: clean };
  }

  function remove(name) {
    const entry = layers.get(name);
    if (!entry) return false;
    try { if (map && map.hasLayer(entry.layer)) map.removeLayer(entry.layer); } catch (_) {}
    // Leaflet's own remove path: drop it from the control too, or the
    // checkbox stays ticked for a layer that is gone.
    try {
      if (control && typeof control.removeOverlay === "function") control.removeOverlay(entry.layer);
    } catch (_) {}
    layers.delete(name);
    persist();
    return true;
  }

  function clear() {
    for (const name of [...layers.keys()]) remove(name);
  }

  // ── persistence ─────────────────────────────────────────────────────

  function persist() {
    try {
      const specs = [...layers.values()].map((e) => e.spec);
      localStorage.setItem(STORE_KEY, JSON.stringify(specs));
    } catch (_) {
      // Quota or private mode: the layers stay for this session and say
      // nothing about it, which is the honest outcome — a toast about
      // storage would be noise on a map.
    }
  }

  function restore() {
    let specs;
    try { specs = JSON.parse(localStorage.getItem(STORE_KEY) || "[]"); } catch (_) { return; }
    if (!Array.isArray(specs)) return;
    for (const s of specs.slice(0, MAX_LAYERS)) {
      if (!s || typeof s !== "object") continue;
      if (s.type === "tile") addTile(s.url, s.name);
      else if (s.type === "geojson" && typeof s.data === "string") addGeoJsonText(s.data, s.name);
    }
  }

  // ── the dropdown row ────────────────────────────────────────────────

  function mountRow() {
    const list = document.querySelector(".leaflet-control-layers-list");
    if (!list) return;
    if (document.querySelector(".leaflet-custom-layer-row")) return;

    const row = document.createElement("div");
    row.className = "leaflet-overlay-row leaflet-custom-layer-row";
    row.style.display = "block";
    row.style.padding = "4px 8px 6px";
    row.innerHTML =
      '<div style="font-weight:600;margin-bottom:4px;">\u{1F4CB} Your layers</div>' +
      '<input type="url" class="xyzo-custom-url" placeholder="Tile URL with {z}/{x}/{y}, or a WMS URL" ' +
      'style="width:100%;box-sizing:border-box;margin-bottom:3px;padding:3px 5px;font-size:12px;">' +
      '<div style="display:flex;gap:4px;">' +
      '<button type="button" class="xyzo-custom-add" style="flex:1;padding:3px 6px;font-size:12px;cursor:pointer;">Add</button>' +
      '<label style="flex:1;padding:3px 6px;font-size:12px;cursor:pointer;text-align:center;' +
      'border:1px solid #888;border-radius:3px;background:#f4f4f4;color:#111;">' +
      'GeoJSON file<input type="file" accept=".geojson,.json,application/geo+json,application/json" ' +
      'class="xyzo-custom-file" style="display:none;"></label>' +
      '</div>' +
      '<div class="xyzo-custom-msg" style="font-size:11px;margin-top:3px;min-height:13px;"></div>' +
      '<div class="xyzo-custom-list" style="font-size:11px;margin-top:2px;"></div>';

    // Sibling of the overlays list, CHILD of .leaflet-control-layers-list:
    // the overlays list is emptied on every layer change (a row inside it
    // dies), while a sibling of the list escapes the scroll box and the
    // collapse toggle. See app.js mountIsobarRow for the same rule.
    const overlays = list.querySelector(".leaflet-control-layers-overlays");
    if (overlays) overlays.insertAdjacentElement("afterend", row);
    else list.appendChild(row);

    const msg = row.querySelector(".xyzo-custom-msg");
    const urlInput = row.querySelector(".xyzo-custom-url");
    const fileInput = row.querySelector(".xyzo-custom-file");

    function say(text, isError) {
      if (!msg) return;
      msg.textContent = text || "";
      msg.style.color = isError ? "#b00020" : "#333";
    }

    row.querySelector(".xyzo-custom-add").addEventListener("click", function () {
      const url = urlInput.value;
      if (!url) { say("paste a tile URL first", true); return; }
      const r = addTile(url, hostNameOf(url));
      if (!r.ok) { say(r.reason, true); return; }
      urlInput.value = "";
      say("added \u2713", false);
      renderList();
    });

    fileInput.addEventListener("change", function () {
      const file = fileInput.files && fileInput.files[0];
      if (!file) return;
      if (file.size > MAX_GEOJSON_BYTES) {
        say("file is too large (limit " + Math.round(MAX_GEOJSON_BYTES / 1000) + " KB)", true);
        fileInput.value = "";
        return;
      }
      const reader = new FileReader();
      reader.onload = function () {
        const r = addGeoJsonText(String(reader.result || ""), file.name.replace(/\.[^.]+$/, ""));
        if (!r.ok) { say(r.reason, true); return; }
        say("added \u2713", false);
        renderList();
      };
      reader.onerror = function () { say("could not read that file", true); };
      reader.readAsText(file);
      fileInput.value = "";
    });

    function renderList() {
      const host = row.querySelector(".xyzo-custom-list");
      if (!host) return;
      host.textContent = "";
      for (const name of layers.keys()) {
        const line = document.createElement("div");
        line.style.display = "flex";
        line.style.justifyContent = "space-between";
        line.style.alignItems = "center";
        const label = document.createElement("span");
        label.textContent = "\u{1F4CB} " + name;
        label.style.overflow = "hidden";
        label.style.textOverflow = "ellipsis";
        label.style.whiteSpace = "nowrap";
        const x = document.createElement("button");
        x.type = "button";
        x.textContent = "\u2715";
        x.title = "Remove this layer";
        x.style.cssText = "cursor:pointer;border:none;background:none;font-size:13px;padding:0 4px;";
        x.addEventListener("click", function () { remove(name); renderList(); });
        line.appendChild(label);
        line.appendChild(x);
        host.appendChild(line);
      }
    }

    renderList();
    // Expose so app.js's remount can re-render after a Leaflet rebuild.
    window.__xyzoRenderCustomLayers = renderList;
  }

  function hostNameOf(url) {
    try { return new URL(url).host; } catch (_) { return "custom layer"; }
  }

  // ── public surface ──────────────────────────────────────────────────

  window.CustomLayer = {
    init: function (m, layersControl) {
      map = m;
      control = layersControl || null;
      if (!map) return;
      ensurePane();
      restore();
      try { mountRow(); } catch (e) { if (window.XLog) XLog.warn("custom layer row", e); }
    },
    /** app.js creates the control AFTER init, so hand it over when ready. */
    setControl: function (c) { control = c; },
    mountRow: mountRow,
    addTile: addTile,
    addGeoJsonText: addGeoJsonText,
    remove: remove,
    clear: clear,
    list: function () { return [...layers.keys()]; },
    count: function () { return layers.size; },
    classifyTileUrl: classifyTileUrl,
    /** Not a probe: it never arms a click handler. */
    blocksClick: function () { return false; },
    _test: { STORE_KEY, MAX_GEOJSON_BYTES, MAX_LAYERS },
  };
})();
