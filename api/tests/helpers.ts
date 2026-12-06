import { getDb, closeDb } from "../src/db";

export { closeDb };

export async function truncateAll(): Promise<void> {
  const url = process.env.XYZO_DB_URL ?? process.env.NEWSIUM_DB_URL ?? "";
  const isTestEnv = process.env.NODE_ENV === "test";
  const isTestDb = /test/i.test(url) || url.endsWith("/test") || url.includes("_test");
  if (!isTestEnv || !isTestDb) {
    throw new Error(
      `SAFETY ERROR: Refusing to truncate database! NODE_ENV must be 'test' and database URL must contain 'test'. Current URL: ${url.replace(/:[^:@]+@/, ":***@")}`
    );
  }
  const sql = getDb();

  // RETRY THE TRUNCATE — the suite runs FILES IN PARALLEL and every file
  // begins with truncateAll(), so two of them collide on the CASCADE lock.
  // Measured 2026-12-05: running pins + ai-chat + ai-grounding together
  // produced 868 `ExecuteTruncateGuts` errors and 15 failures, while each
  // file run alone was 14/0, 7/0 and 7/0 — ZERO assertion failures among
  // them. The suite read as broken when nothing under test was.
  //
  // A lock conflict is transient by definition: the other file's truncate
  // finishes and the next attempt wins. Bounded, because a truncate that
  // genuinely cannot run should fail loudly rather than burn the timeout.
  // FAIL FAST PER ATTEMPT, NOT ONCE AT THE END.
  //
  // A blocked TRUNCATE waits on the other file's ACCESS EXCLUSIVE lock for
  // as long as Postgres lets it - which is longer than bun's 5s HOOK
  // timeout, so the retry loop never got to finish a single cycle before
  // beforeEach was declared dead. Measured: four tests failing at exactly
  // "5001ms / a beforeEach hook timed out" while the same file passed
  // 14/0 on a quiet box.
  //
  // 600ms is generous for a test database (the truncate itself is
  // milliseconds when uncontended) and short enough that five attempts
  // plus backoff land under 3.9s - inside the hook's budget.
  //
  // NOTE bunfig's testTimeout = 20000 does NOT cover hooks; that setting
  // is kept for ordinary tests but it is not what fixes this.
  let lastErr: unknown;
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      // THE SET AND THE TRUNCATE MUST SHARE A CONNECTION. postgres.js
      // checks a connection out per statement outside a transaction, so
      // an SET followed by a separate TRUNCATE can land on two different
      // pooled connections - the timeout is set on one and enforced on
      // another, and the truncate still blocks for as long as Postgres
      // likes. That is why the first fast-fail attempt changed nothing
      // and the hooks still died at exactly 5000ms.
      //
      // sql.begin pins both to one connection, and SET LOCAL expires with
      // the transaction, so nothing leaks onto the pool afterwards.
      await sql.begin(async (tx) => {
        await tx`SET LOCAL statement_timeout = '600ms'`;
        await tx`TRUNCATE pins, editorial_details, community_details, rss_details, admin_keys, news_articles, news_locations
                  RESTART IDENTITY CASCADE`;
      });
      return;
    } catch (e: any) {
      lastErr = e;
      const transient =
        String(e?.routine ?? "") === "ExecuteTruncateGuts" ||
        String(e?.message ?? "").includes("ExecuteTruncateGuts") ||
        String(e?.message ?? "").toLowerCase().includes("canceling statement") ||
        String(e?.code ?? "") === "55P03"; // lock_not_available
      if (!transient) throw e;
      await new Promise((r) => setTimeout(r, 60 * attempt));
    }
  }
  throw lastErr;
}

export async function seedAdminKey(name: string, role: "editorial" | "rss_ingest" | "super" = "editorial"): Promise<string> {
  const sql = getDb();
  const keyId = `nk_test_${Math.random().toString(36).slice(2, 11)}`;
  const secret = Math.random().toString(36).slice(2, 34);
  const fullSecret = `${keyId}.${secret}`;
  const hash = await Bun.password.hash(fullSecret, { algorithm: "bcrypt", cost: 4 });
  await sql`
    INSERT INTO admin_keys (key_id, name, key_hash, role)
    VALUES (${keyId}, ${name}, ${hash}, ${role})
  `;
  return fullSecret;
}

export async function withCleanup<T>(body: () => Promise<T>): Promise<T> {
  await truncateAll();
  try {
    return await body();
  } finally {
    await truncateAll();
    await closeDb();
  }
}
