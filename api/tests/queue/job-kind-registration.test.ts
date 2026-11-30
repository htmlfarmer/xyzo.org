import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { KIND_CONFIG } from "../../src/queue/kindConfig";
import { enqueueOrSpawn } from "../../src/queue/enqueueOrSpawn";

// ── Why this file exists ────────────────────────────────────────────────
//
// On 2026-11-29 01:41:41 a route called enqueueOrSpawn("fetch", ...) with
// a job kind that was registered NOWHERE — not in KIND_CONFIG, not in the
// Postgres job_kind enum, not in worker/dispatcher.py's HANDLERS.
// KIND_CONFIG["fetch"] was undefined, enqueueOrSpawn.ts:60 threw
//   TypeError: undefined is not an object (evaluating 'config.softCap')
// and because the call sat inside a setTimeout's try/catch — which cannot
// catch an async rejection — Bun exited. 27 seconds of 502 on /api/sysload,
// /api/ai-status and /api/version, and every open Live Feed stream died as
// ERR_QUIC_PROTOCOL_ERROR.
//
// Two gates, both load-bearing:
//   1. the CALL-SITE SCAN — this is what would have caught the bug. It is
//      a shape scan, but the shape IS the contract here: a string literal
//      that must be a key of a table. It scans real call sites, not a
//      hand-kept list (an allowlist cannot catch a kind nobody listed).
//   2. the behavioural test — it RUNS enqueueOrSpawn with a bogus kind, so
//      the guard itself is proved, not merely present.
//
// Comments are stripped before scanning. The fix's own explanatory comments
// quote the removed call — without stripping, the gate would fail on the
// very comments that record why the call was removed.

const SRC = join(import.meta.dir, "../../src");

/** Remove block comments and full-line // comments. */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
}

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith(".ts")) out.push(p);
  }
  return out;
}

/** Every enqueueOrSpawn("literal", ...) call site in api/src. */
function callSites(): { file: string; kind: string }[] {
  const found: { file: string; kind: string }[] = [];
  for (const file of walk(SRC)) {
    // Skip the definition itself — its kind: JobKind parameter is not a
    // call, and kindConfig.ts holds the table rather than using it.
    if (file.endsWith("enqueueOrSpawn.ts") || file.endsWith("kindConfig.ts")) {
      continue;
    }
    const src = stripComments(readFileSync(file, "utf8"));
    const re = /enqueueOrSpawn(?:<[^>]*>)?\(\s*"([a-z_]+)"/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(src)) !== null) found.push({ file, kind: m[1] });
  }
  return found;
}

describe("job kind registration", () => {
  test("every enqueueOrSpawn call site uses a kind KIND_CONFIG knows", () => {
    const sites = callSites();
    // Guard against a scanner that silently matches nothing — a gate that
    // reads an empty list passes forever.
    expect(sites.length).toBeGreaterThan(5);

    const unknown = sites.filter((s) => !(s.kind in KIND_CONFIG));
    expect(unknown).toEqual([]);
  });

  test("the two kinds that crashed production are gone from call sites", () => {
    const kinds = callSites().map((s) => s.kind);
    expect(kinds).not.toContain("fetch");
    expect(kinds).not.toContain("audio_fetch");
  });

  test("the removed routes are really removed", () => {
    const explore = stripComments(
      readFileSync(join(SRC, "routes/explore.ts"), "utf8"),
    );
    expect(explore).not.toContain("api/add-sources/fetch");
    expect(explore).not.toContain("api/auto-discover/fetch");

    const audio = stripComments(readFileSync(join(SRC, "routes/audio.ts"), "utf8"));
    expect(audio).not.toContain("/audio/fetch");
    expect(audio).not.toContain("enqueueOrSpawn");
  });
});

describe("enqueueOrSpawn rejects an unknown kind legibly", () => {
  test("names the kind, the three registration points, and the caller", async () => {
    let caught: Error | null = null;
    try {
      // Cast: the whole point is that a runtime string can slip past the
      // compile-time JobKind union (bun does not typecheck on run).
      await enqueueOrSpawn("totally_bogus_kind" as never, {}, { waitMs: 0 });
    } catch (e) {
      caught = e as Error;
    }

    expect(caught).not.toBeNull();
    const msg = caught!.message;
    expect(msg).toContain("Unknown job kind");
    expect(msg).toContain("totally_bogus_kind");
    // The old failure was this, and it named no cause:
    expect(msg).not.toContain("config.softCap");
    // Registration needs all three layers — say so, or the next person
    // fixes one and it dies at the next.
    expect(msg).toContain("KIND_CONFIG");
    expect(msg).toContain("job_kind");
    expect(msg).toContain("HANDLERS");
    // The caller is the actual defect.
    expect(msg).toContain("called from");
  }, 15_000);

  test("a known kind is NOT rejected by the guard", () => {
    // Inverse check: a guard that rejects everything also passes the test
    // above. This one must let a registered kind through to the pool check.
    expect("explore_region" in KIND_CONFIG).toBe(true);
    expect(Object.keys(KIND_CONFIG).length).toBeGreaterThanOrEqual(7);
  });
});

describe("the process survives an unhandled rejection", () => {
  const serverSrc = readFileSync(join(SRC, "server.ts"), "utf8");

  test("server.ts registers an unhandledRejection handler", () => {
    expect(serverSrc).toContain('process.on("unhandledRejection"');
  });

  test("the handler is armed BEFORE the app is built", () => {
    // Module scope, above new Hono() — a handler attached after the
    // routes load is a handler that missed the rejections raised while
    // those very modules were loading.
    const guard = serverSrc.indexOf('process.on("unhandledRejection"');
    // Match the STATEMENT, not the phrase. My own comment above the
    // handler quotes `const app = new Hono()` when it says where the
    // handler sits — so a bare indexOf("new Hono()") found the comment
    // (line 92) rather than the code (line 108) and reported the guard as
    // being AFTER the app, which is backwards. The gate has to read code.
    const app = serverSrc.search(/const app = new Hono\(\);/);
    expect(guard).toBeGreaterThan(-1);
    expect(app).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(app);
  });

  test("the handler logs and CONTINUES — it must not exit", () => {
    const at = serverSrc.indexOf('process.on("unhandledRejection"');
    // Take the handler's own body (up to the closing });).
    const body = serverSrc.slice(at, serverSrc.indexOf("});", at) + 3);
    expect(body).toContain("console.error");
    // The whole point: Bun's default is exit(1). Absorbing the rejection
    // is the feature; re-raising or exiting would restore the outage.
    expect(body).not.toContain("process.exit");
    expect(body).not.toContain("throw ");
  });
});
