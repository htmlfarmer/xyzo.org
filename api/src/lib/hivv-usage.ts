// ── DYNAMIC DAILY BUDGET — 30 % OF HIVV.ORG's MEASURED THROUGHPUT ──────────
//
// T0.4 (docs/XYZO_PLAN_2026-12-02.md) originally fixed the ceiling at
// 129 239 tokens/day, being 20 % of ONE measured day. A hard-coded number
// goes stale the moment capacity changes: nodes are being added, the
// gateway's total throughput grows, and a fixed ceiling both starves xyzo
// and stops meaning 20 % of anything at all.
//
// THE RULE IS NOW:  budget = SHARE x (mean daily input tokens across ALL
// consumers over the last N full days),  clamped to [BUDGET_MIN, BUDGET_MAX].
//
// MEASURED, so the constants are not guesses (usage_logs, read 2026-12-03):
//   trailing 7-day mean daily total  749 949  -> 30 % = 224 985
//   trailing 3-day mean              612 076  -> 30 % = 183 623
//   trailing 14-day mean             464 975  -> 30 % = 139 493
// `tokens_per_sec` in hivv_node_stats LOOKS like the honest capacity signal
// and is 0.0 for every one of the 26 rows (unpopulated), so throughput is
// the only measurable proxy for capacity — and it grows with the nodes.
//
// THE TOTAL INCLUDES XYZO's OWN SPEND, deliberately: the rule is a share OF
// the gateway, not of everyone-else. It is self-limiting — with the rest at
// O the ceiling solves to X = SHARE/(1-SHARE) x O, i.e. 0.4286 x O at 30 %
// — so xyzo cannot inflate its own ceiling without bound.
//
// NEVER THROWS, and falls back to the old fixed DEFAULT_BUDGET when the
// gateway DB cannot be read: a budget that cannot be read must neither take
// the chat offline (isOverBudget's contract) nor grant unlimited spend.
import postgres from "postgres";

/** Operator escape hatch — set AI_TOKEN_BUDGET to pin a fixed ceiling. */
export const DEFAULT_BUDGET = 129_239;
export const SHARE = 0.3;
export const BUDGET_MIN = 50_000;
export const BUDGET_MAX = 500_000;
export const WINDOW_DAYS = 7;

const DEFAULT_DSN = "postgresql://hivv@localhost:5432/hivv";
const CACHE_OK_MS = 15 * 60 * 1000; // a mean that answered: reuse it
const CACHE_FAIL_MS = 60 * 1000;     // a mean that did not: retry soon
const CONNECT_TIMEOUT_S = 3;
const STATEMENT_TIMEOUT_MS = 3000;

let sql: postgres.Sql | null = null;
let cached: { at: number; mean: number | null } | null = null;

function log(msg: string): void {
  // The budget must never fail the answer it guards, so it never throws
  // either — and a silent budget is worse than a noisy one.
  try {
    const g = globalThis as { XLog?: { warn?: (m: string) => void } };
    g.XLog?.warn?.(msg);
  } catch { /* logging is best-effort */ }
}

function db(): postgres.Sql | null {
  if (sql) return sql;
  try {
    const url = process.env.HIVV_USAGE_DB_URL || DEFAULT_DSN;
    sql = postgres(url, {
      max: 2,
      idle_timeout: 30,
      connect_timeout: CONNECT_TIMEOUT_S,
      statement_timeout: STATEMENT_TIMEOUT_MS,
      types: { bigint: postgres.BigInt },
    });
    return sql;
  } catch (err) {
    log(`[hivv-usage] cannot open gateway DB: ${(err as Error)?.message ?? err}`);
    return null;
  }
}

/**
 * Mean daily input tokens across ALL consumers for the last `days` full
 * days — i.e. yesterday and everything before it, never today (a partial
 * day would drag the mean down all morning and hand out a tiny budget).
 *
 * Returns null when the gateway cannot be read. Cached: 15 min on success,
 * 60 s on failure, so a dead gateway costs one 3 s attempt a minute rather
 * than one per chat message.
 */
export async function trailingDailyMean(days: number = WINDOW_DAYS): Promise<number | null> {
  const n = Number.isFinite(days) && days > 0 ? Math.floor(days) : WINDOW_DAYS;
  const now = Date.now();
  if (cached) {
    const ttl = cached.mean === null ? CACHE_FAIL_MS : CACHE_OK_MS;
    if (now - cached.at < ttl) return cached.mean;
  }
  let mean: number | null = null;
  try {
    const c = db();
    if (c) {
      const rows = await c<{ mean: number | string | null }[]>`
        SELECT avg(daily)::float8 AS mean
        FROM (
          SELECT date_trunc('day', created_at)::date AS d,
                 sum(input_tokens)::float8 AS daily
          FROM usage_logs
          WHERE created_at >= current_date - ${n}::int
            AND created_at <  current_date
          GROUP BY 1
        ) t`;
      const v = rows?.[0]?.mean;
      const num = Number(v);
      if (v !== null && v !== undefined && Number.isFinite(num) && num > 0) {
        mean = num;
      } else {
        log('[hivv-usage] gateway reported no usage rows — using the fixed fallback');
      }
    }
  } catch (err) {
    log(`[hivv-usage] read failed: ${(err as Error)?.message ?? err} — using the fixed fallback`);
    mean = null;
  }
  cached = { at: now, mean };
  return mean;
}

/**
 * The ceiling implied by a measured mean. Pure so the policy is testable
 * without a database: null/0/NaN mean falls all the way back to the fixed
 * budget, and every real mean is clamped into [BUDGET_MIN, BUDGET_MAX].
 */
export function budgetFromMean(
  mean: number | null | undefined,
  share: number = SHARE,
): number {
  const m = Number(mean);
  if (!Number.isFinite(m) || m <= 0) return DEFAULT_BUDGET;
  const s = Number.isFinite(share) && share > 0 ? share : SHARE;
  const raw = m * s;
  if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_BUDGET;
  return Math.round(Math.min(BUDGET_MAX, Math.max(BUDGET_MIN, raw)));
}

/** The share to apply, honouring AI_TOKEN_SHARE for tuning without a deploy. */
export function share(): number {
  const raw = Number(process.env.AI_TOKEN_SHARE ?? "");
  return Number.isFinite(raw) && raw > 0 && raw < 1 ? raw : SHARE;
}

export type BudgetSource = "env" | "dynamic" | "fallback";

/**
 * Resolve today's ceiling. Order matters: an explicit AI_TOKEN_BUDGET is an
 * operator pin and wins (it is the only way to hard-cap below the floor or
 * disable the dynamic rule without a code change); then the dynamic rule;
 * then the fixed fallback. Never throws.
 */
export async function resolveBudget(): Promise<{ budget: number; source: BudgetSource }> {
  try {
    const raw = Number(process.env.AI_TOKEN_BUDGET ?? "");
    if (Number.isFinite(raw) && raw > 0) {
      return { budget: Math.round(raw), source: "env" };
    }
    const mean = await trailingDailyMean(WINDOW_DAYS);
    if (mean === null) return { budget: DEFAULT_BUDGET, source: "fallback" };
    return { budget: budgetFromMean(mean, share()), source: "dynamic" };
  } catch (err) {
    log(`[hivv-usage] resolve failed: ${(err as Error)?.message ?? err} — using the fixed fallback`);
    return { budget: DEFAULT_BUDGET, source: "fallback" };
  }
}

/**
 * Test hook: drop the cached mean AND the pooled client.
 *
 * The client has to go too — `db()` memoises it, so a test that points
 * HIVV_USAGE_DB_URL at a dead port would otherwise poison every later
 * test in the file: the dynamic path silently reported "fallback" and
 * the suite passed while asserting nothing about the real rule.
 */
export function _resetCache(): void {
  cached = null;
  const c = sql;
  sql = null;
  if (c) {
    try {
      void c.end({ timeout: 1 }).catch(() => {});
    } catch {
      /* best-effort */
    }
  }
}