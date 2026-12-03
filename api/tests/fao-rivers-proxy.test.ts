import { afterAll, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { existsSync, promises as fs, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

// The cache directory is pointed at a temporary one, so the test never
// writes into the service's own cache.
const CACHE = path.join(os.tmpdir(), `xyzo-rivers-test-${process.pid}`);
process.env.XYZO_RIVERS_TILE_CACHE = CACHE;

const { faoRiversProxyRoute, scaleSld, weightOf } =
  await import("../src/routes/faoRiversProxy");

const app = new Hono();
app.route("/api", faoRiversProxyRoute);

afterAll(async () => {
  await fs.rm(CACHE, { recursive: true, force: true });
});

describe("GET /api/tile/fao-rivers/:level/:z/:y/:x", () => {
  test("an unknown level is a 400 — the request is wrong, not the tile", async () => {
    const res = await app.request("/api/tile/fao-rivers/not-a-level/4/8/8");
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("unknown_level");
  });

  test("a malformed tile number is a 400", async () => {
    const res = await app.request("/api/tile/fao-rivers/medium/4/abc/8");
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("bad_tile");
  });

  test("a zoom the network does not have is a 400", async () => {
    const res = await app.request("/api/tile/fao-rivers/medium/99/1/1");
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("bad_zoom");
  });

  test("a tile outside the zoom's range is a 400", async () => {
    // At zoom 2 the grid is 4x4, so x=9 is not a tile.
    const res = await app.request("/api/tile/fao-rivers/medium/2/9/9");
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("bad_tile");
  });

  test("the disk cache is SWEPT — an expired tile is removed, a fresh one is kept", async () => {
    // Nothing used to delete the expired entries: `readCache()` simply
    // ignored them, so the directory grew without bound (a z5 screen is
    // ~35 tiles, ~5 MB, and every new area a reader visits added to it).
    // On a site with real traffic that is a slow disk-full.
    //
    // The sweeper must honour EXACTLY the age `readCache()` honours, or
    // it could take a tile that would still have been served.
    const day = 24 * 60 * 60 * 1000;
    const dir = path.join(CACHE, "2026", "medium", "6");
    await fs.mkdir(dir, { recursive: true });
    const old = path.join(dir, "1.png");
    const fresh = path.join(dir, "2.png");
    await fs.writeFile(old, "x");
    await fs.writeFile(fresh, "x");
    const past = new Date(Date.now() - 30 * day);
    await fs.utimes(old, past, past);
    // One request runs the sweeper (it is rate-limited to once an hour).
    const res = await app.request("/api/tile/fao-rivers/medium/6/1/1");
    expect([200, 400]).toContain(res.status);
    // The old one is gone; the fresh one is still there.
    expect(await fs.exists(old)).toBe(false);
    expect(await fs.exists(fresh)).toBe(true);
  });

  test("there is NO way to make the proxy fetch an arbitrary URL", async () => {
    // THE RULE (the same one the NASA tile proxy follows): the upstream
    // URL is assembled from a whitelist — the level's own filter and the
    // PUBLISHED SLD — and there is no parameter a caller can add to
    // change it. So the route has no SSRF surface at all.
    const res = await app.request(
      "/api/tile/fao-rivers/medium/4/8/8?url=https://evil.example/x&sld_body=xx",
    );
    // Whatever the upstream does, the answer is a PNG or a 400 — never
    // the body of somebody else's URL.
    expect([200, 400]).toContain(res.status);
    if (res.status === 200) {
      expect(res.headers.get("content-type")).toBe("image/png");
    }
    // The timeout is the PUBLISHER's, not ours: this request really
    // does fetch a tile upstream, and the publisher answers in 2-25 s.
  }, 60_000);

  test("a real tile answers 200 with a PNG, and it is written to the disk cache", async () => {
    // THE RULE. A tile that cannot be produced is not an error: the
    // proxy answers 200 with a 1x1 transparent PNG rather than a 404,
    // because a 404 on a tile is a browser-logged console error that no
    // JavaScript can suppress.
    //
    // This is a CHEAP tile (zoom 4 over central Africa) — the whole
    // world in one tile (zoom 0) takes the publisher 48 seconds, which
    // is a fact about the publisher, not about the proxy.
    const res = await app.request("/api/tile/fao-rivers/medium/8/8/8");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    const buf = new Uint8Array(await res.arrayBuffer());
    expect(buf[0]).toBe(0x89);
    expect(buf[1]).toBe(0x50);
    if (res.headers.get("x-proxy-placeholder") !== "1") {
      // A real tile — and it must be ON DISK, because the second reader
      // of a view is a local file and not a two-second round trip to a
      // busy public server. The cache key carries the EDITION, so a new
      // edition of the network is a new picture and not a stale one.
      const meta = JSON.parse(
        await fs.readFile(
          path.join(import.meta.dir, "..", "..", "public_html", "data", "rivers", "fao", "meta.json"),
          "utf8"),
      );
      const edition = meta.edition || meta.published || "unknown";
      const file = path.join(CACHE, edition, "medium", "8", "8", "8.png");
      expect(await fs.stat(file)).toBeTruthy();
    }
  }, 60_000);

  test("the placeholder is marked, so the client can tell it from a tile", async () => {
    const res = await app.request("/api/tile/fao-rivers/medium/4/8/8");
    if (res.headers.get("x-proxy-placeholder") === "1") {
      expect(res.headers.get("x-proxy-reason")).toBeTruthy();
    }
  }, 60_000);
});

// ── LINE THICKNESS (w=) ────────────────────────────────────────────────
//
// The map offers 1x / 2x / 3x / 5x on this layer (the control the
// hydrological basins have). The lines are drawn INTO the PNG by the
// publisher's WMS, so a thicker picture is a different render: the
// stroke widths in the published SLD are multiplied here, and the tile
// gets its own cache entry.
describe("the thickness parameter", () => {
  const SLD =
    '<?xml version="1.0"?><StyledLayerDescriptor><NamedLayer>' +
    "<Name>river_network</Name><UserStyle><FeatureTypeStyle>" +
    "<Rule><Name>great</Name>" +
    "<ogc:Filter><ogc:PropertyIsEqualTo>" +
    "<ogc:PropertyName>ord_flow</ogc:PropertyName>" +
    "<ogc:Literal>1</ogc:Literal></ogc:PropertyIsEqualTo></ogc:Filter>" +
    '<LineSymbolizer><Stroke><CssParameter name="stroke">#ffffff</CssParameter>' +
    '<CssParameter name="stroke-width">1.25</CssParameter>' +
    "</Stroke></LineSymbolizer></Rule>" +
    "<Rule><Name>intermittent</Name>" +
    '<LineSymbolizer><Stroke><CssParameter name="stroke">#fbbf24</CssParameter>' +
    '<CssParameter name="stroke-width">0.45</CssParameter>' +
    '<CssParameter name="stroke-dasharray">4 4</CssParameter>' +
    "</Stroke></LineSymbolizer></Rule>" +
    "</FeatureTypeStyle></UserStyle></NamedLayer></StyledLayerDescriptor>";

  test("it thickens the strokes — and the dash grows with them", () => {
    const out = scaleSld(SLD, 3);
    expect(out).toContain('stroke-width">3.75<');
    expect(out).toContain('stroke-width">1.35<');
    // The dash has to grow too: a 3x stroke under 4 px dashes is beads
    // on a wire, not a dashed river.
    expect(out).toContain('stroke-dasharray">12 12<');
  });

  test("it moves NOTHING ELSE — this is a transform, not a second stylesheet", () => {
    const out = scaleSld(SLD, 5);
    // No rule added or dropped…
    expect(out.match(/<Rule>/g)?.length).toBe(SLD.match(/<Rule>/g)?.length);
    // …no colour touched…
    expect(out).toContain("#ffffff");
    expect(out).toContain("#fbbf24");
    // …no filter rewritten.
    expect(out.match(/ogc:Filter/g)?.length)
      .toBe(SLD.match(/ogc:Filter/g)?.length);
    expect(out).toContain("<ogc:Literal>1</ogc:Literal>");
  });

  test("1x is the identity, and an empty SLD stays empty", () => {
    expect(scaleSld(SLD, 1)).toBe(SLD);
    expect(scaleSld("", 5)).toBe("");
  });

  test("it agrees with the PUBLISHED SLD the map is drawn from", () => {
    // The proxy reads its SLD from meta.json — the same file the
    // legend and the static pyramid are built from. If the transform
    // ever mishandles the real document (a width it does not recognise,
    // a dash written differently), this is where it shows.
    const metaPath = path.join(import.meta.dir, "..", "..",
      "public_html", "data", "rivers", "fao", "meta.json");
    if (!existsSync(metaPath)) return;
    const meta = JSON.parse(readFileSync(metaPath, "utf8"));
    const body: string = meta?.sld?.body;
    if (!body) return;

    const widths = (s: string) =>
      (s.match(/stroke-width">([\d.]+)</g) || [])
        .map((m) => Number(m.match(/([\d.]+)/)![1]));
    const before = widths(body);
    expect(before.length).toBeGreaterThan(0);

    const out = scaleSld(body, 5);
    expect(widths(out)).toEqual(
      before.map((w) => Number((w * 5).toFixed(3))));
    expect(out.match(/<Rule>/g)?.length)
      .toBe(body.match(/<Rule>/g)?.length);
    expect(scaleSld(body, 1)).toBe(body);
  });

  test("an unknown weight is the PUBLISHED width, never a broken tile", () => {
    // A hand-edited URL must not be able to ask for a weight nobody
    // built — and it must NOT be a 400 either: five tile errors push
    // the client onto the degraded direct-WMS path, so a wrong
    // thickness could break the whole layer.
    expect(weightOf("2")).toBe(2);
    expect(weightOf("5")).toBe(5);
    expect(weightOf(undefined)).toBe(1);
    expect(weightOf("")).toBe(1);
    expect(weightOf("99")).toBe(1);
    expect(weightOf("abc")).toBe(1);
    expect(weightOf("2.5")).toBe(1);
  });

  test("each thickness has its OWN cache file; the default keeps its old path", async () => {
    // THE CONTRACT: the default URL (no w=) must resolve to the SAME
    // file it always did, so every tile already on disk stays valid and
    // a reader who never touches the control writes nothing new. A
    // thicker tile is a different picture, so it is a different file —
    // writing them into one path would serve one thickness as another.
    //
    // Offline by construction: a cache HIT answers before the publisher
    // is ever asked.
    const metaPath = path.join(import.meta.dir, "..", "..",
      "public_html", "data", "rivers", "fao", "meta.json");
    const meta = JSON.parse(readFileSync(metaPath, "utf8"));
    const edition = meta.edition || meta.published || "unknown";
    const put = async (parts: string[], body: string) => {
      const file = path.join(CACHE, edition, ...parts);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, body);
    };
    await put(["medium", "6", "1", "1.png"], "BASE");
    await put(["medium", "w2", "6", "1", "1.png"], "W2");
    await put(["medium", "w3", "6", "1", "1.png"], "W3");

    const get = async (q: string) => {
      const res = await app.request("/api/tile/fao-rivers/medium/6/1/1" + q);
      return { status: res.status, body: await res.text(),
               cache: res.headers.get("x-proxy-cache") };
    };

    expect(await get("")).toEqual(
      { status: 200, body: "BASE", cache: "HIT" });
    expect(await get("?w=2")).toEqual(
      { status: 200, body: "W2", cache: "HIT" });
    expect(await get("?w=3")).toEqual(
      { status: 200, body: "W3", cache: "HIT" });
    // An unknown weight falls back to the published width — the tile
    // the URL meant before this parameter existed.
    expect((await get("?w=99")).body).toBe("BASE");
    expect((await get("?w=abc")).body).toBe("BASE");
  });

  test("the scaled SLD is what goes upstream", () => {
    // Source shape, because the alternative (a live upstream fetch)
    // costs 2-48 s and cannot tell WHICH SLD was sent.
    const src = readFileSync(path.join(import.meta.dir, "..", "src",
      "routes", "faoRiversProxy.ts"), "utf8");
    expect(src).toMatch(/sld_body:\s*scaleSld\(meta\.sld\.body, weight\)/);
    // …and the weight reaches the cache key.
    expect(src).toMatch(/cachePath\(level\.id, editionOf\(meta\), z, y, x, weight\)/);
  });
});
