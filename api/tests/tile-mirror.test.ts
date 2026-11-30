import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Hono } from "hono";
import {
  tileMirrorRoute,
  mirrorIds,
  mirrorSources,
  mirrorUpstream,
  MIRROR_MAX_AGE_MS,
} from "../src/routes/tileMirror";

const app = new Hono();
app.route("/api", tileMirrorRoute);

/**
 * Every host the mirror is ALLOWED to talk to.
 *
 * This list is deliberately NOT read out of tileMirror.ts: it is the
 * second opinion. Adding a source with a new host has to fail here
 * first, so somebody has to decide that the origin belongs on both
 * sides rather than quietly appearing in one table.
 *
 * (There is no client-supplied URL anywhere in the route, so this is a
 * belt-and-braces check on a whitelist rather than the SSRF guard
 * itself — that is `safeFetch`, on every upstream request.)
 */
const ALLOWED_HOSTS = [
  "server.arcgisonline.com",
  "tile.openstreetmap.org",
  "a.tile.opentopomap.org",
  "tiles.macrostrat.org",
  "data.apps.fao.org",
];

describe("the whitelist", () => {
  test("every source builds a URL on a host we put there on purpose", () => {
    expect(mirrorIds().length).toBe(11);
    for (const id of mirrorIds()) {
      const url = mirrorUpstream(id, 3, 2, 1);
      expect(url, `${id} built no URL`).toBeTruthy();
      const host = new URL(url as string).hostname;
      expect(ALLOWED_HOSTS, `${id} talks to ${host}`).toContain(host);
      // The coordinates have to reach the origin: a builder that
      // ignored them would serve one tile for every point on Earth,
      // which looks exactly like a working map of the wrong places.
      for (const n of ["3", "2", "1"]) {
        expect(url as string, `${id} ignored a coordinate`).toContain(n);
      }
    }
  });

  test("the twelve sources are all specified", () => {
    expect(mirrorIds().sort()).toEqual(
      [
        "esri-dark",
        "esri-imagery",
        "esri-light",
        "esri-natgeo",
        "esri-street",
        "esri-terrain",
        "hwsd",
        "macrostrat",
        "opentopo",
        "osm",
        "worldpop",
      ].sort()
    );
    for (const s of mirrorSources()) {
      expect(s.label.length, `${s.id} has no label`).toBeGreaterThan(3);
      expect(s.ttlMs, `${s.id} has no TTL`).toBeGreaterThan(0);
      expect(s.maxZoom, `${s.id} has no maxZoom`).toBeGreaterThan(0);
    }
  });

  test("nothing can be evicted before it is ever revalidated", () => {
    // The freshness contract in one line: a copy must survive long
    // enough to be ASKED ABOUT. A TTL at or beyond MAX_AGE would mean
    // the sweeper deleted a tile first, and revalidation would never
    // run for that source at all.
    for (const s of mirrorSources()) {
      expect(
        MIRROR_MAX_AGE_MS,
        `${s.id}: TTL ${s.ttlMs}ms is not under the ${MIRROR_MAX_AGE_MS}ms ceiling`
      ).toBeGreaterThan(s.ttlMs);
    }
  });

  test("the route carries NO file extension", () => {
    // Caddy's `@staticAssets` block matches `path *.png *.jpg …` with no
    // `/api/` exclusion and stamps it `max-age=31536000, immutable` — a
    // mirrored `/…/5/3/2.png` would be pinned in the browser for a YEAR,
    // which is the exact opposite of the revalidation this route exists
    // to provide. Extension-less is load-bearing (the NASA and FAO-river
    // proxies already are).
    const paths = tileMirrorRoute.routes.map((r) => r.path).join(" ");
    expect(paths).toMatch(/:mapId/);
    expect(paths).toMatch(/:z/);
    expect(paths).not.toMatch(/\.(png|jpe?g|webp|gif|avif)/i);
  });
});

describe("GET /api/tile/mirror/:mapId/:z/:x/:y", () => {
  test("an unknown source is a 404 — the request is wrong, not the tile", async () => {
    const res = await app.request("/api/tile/mirror/not-a-source/3/2/1");
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe("unknown_mirror");
  });

  test("a non-integer coordinate is a 400", async () => {
    for (const bad of ["/a/1/1", "/3/x/1", "/3/1/1.5"]) {
      const res = await app.request(`/api/tile/mirror/osm${bad}`);
      expect(res.status, bad).toBe(400);
      expect((await res.json()).error).toBe("bad_tile_request");
    }
  });

  test("a coordinate outside the grid is a 400", async () => {
    // z=3 has 8 columns; x=99 and x=-1 are both impossible, and a
    // 400 is about the request rather than about a missing tile.
    expect((await app.request("/api/tile/mirror/osm/3/99/1")).status).toBe(400);
    expect((await app.request("/api/tile/mirror/osm/3/-1/1")).status).toBe(400);
    expect((await app.request("/api/tile/mirror/osm/-1/1/1")).status).toBe(400);
  });

  test("past a source's own maxZoom the answer is a placeholder, not a 404", async () => {
    // NatGeo stops at z12; asking for z18 would have the origin 404, and
    // a 404 on an <img> is a console line the reader can neither read
    // nor act on. The house answer is HTTP 200 + a transparent pixel.
    const res = await app.request("/api/tile/mirror/esri-natgeo/18/1/1");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("x-tile-mirror")).toMatch(/placeholder/);
    expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(0);
  });
});

/**
 * A mirror ceiling BELOW the layer's own native zoom is a silent,
 * invisible failure: the layer asks for z14, the mirror answers 200 with
 * a transparent placeholder, the checkbox stays ticked and the overlay
 * is simply not there. Nothing errors — the map just has a hole in it.
 *
 * That is exactly what shipped: population-layer.js declared
 * MAX_NATIVE_ZOOM = 15 while this file said 13, so the layer went blank
 * from z14 up (measured 2026-11-29). The two numbers live in different
 * files, in different packages, so nothing could see them disagree.
 *
 * This test is the sightline. It reads the LAYER's declaration rather
 * than restating 15, because a copied constant is the second source of
 * truth that drifts — the number has to come from the file that uses it.
 */
describe("a mirror ceiling can never sit below the layer that reads it", () => {
  const layerSrc = readFileSync(
    path.join(import.meta.dir, "..", "..", "public_html", "population-layer.js"),
    "utf8"
  );

  function nativeZoomOf(src: string, name: string): number {
    const m = src.match(new RegExp(name + "\\s*=\\s*(\\d+)"));
    if (!m) throw new Error(name + " not found in population-layer.js");
    return Number(m[1]);
  }

  test("worldpop serves at least as deep as the population layer asks", () => {
    const wants = nativeZoomOf(layerSrc, "MAX_NATIVE_ZOOM");
    const serves = mirrorSources().find((s) => s.id === "worldpop");
    expect(serves, "worldpop is not in the mirror").toBeTruthy();
    expect(
      serves!.maxZoom,
      "population-layer.js asks to z" + wants +
        " but the mirror stops at z" + serves!.maxZoom
    ).toBeGreaterThanOrEqual(wants);
  });

  test("the layer ceiling is within what the origin was probed to serve", () => {
    // FAO was probed at z13-z16 over three dense cities: real varied
    // colour through z16, a single flat colour from z17 up. If someone
    // raises MAX_NATIVE_ZOOM past what the origin serves, the mirror
    // forwards the request and gets flat tiles back.
    expect(nativeZoomOf(layerSrc, "MAX_NATIVE_ZOOM")).toBeLessThanOrEqual(16);
  });
});

