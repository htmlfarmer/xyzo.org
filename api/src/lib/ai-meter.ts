// T0.4 — THE DAILY TOKEN METER.
//
// docs/XYZO_PLAN_2026-12-02.md sets the budget: the new AI work may not
// consume more than ~20 % of hivv.org's total use. Measured on 2026-12-02
// the gateway serves 649 154 input tokens a day across all consumers; 20 %
// of that is 129 239, and xyzo already takes 76 % of the whole thing.
//
// TOKENS bind, not throughput — the serving pool is six slots and sits idle,
// but one grounded answer costs ~5 227 input tokens, so the budget buys about
// twenty-four calls a day. A number that small has to be enforced in code,
// not hoped for in a plan.
//
// The table holds ONE ROW PER DAY (api/migrations/2026-12-02-ai-token-meter.sql).
// One row per call would grow without bound for a counter nobody reads.

import { getDb } from "../db.js";
import { resolveBudget, DEFAULT_BUDGET, type BudgetSource } from "./hivv-usage.js";

export { DEFAULT_BUDGET };

export interface MeterRow {
  day: string;
  input_tokens: number;
  output_tokens: number;
  calls: number;
  grounded_calls: number;
  degraded_calls: number;
}

function today(): string {
  // UTC, not local: the budget is a global ceiling, so the day must not
  // roll over in the middle of a reader's evening because of a timezone.
  return new Date().toISOString().slice(0, 10);
}

/**
 * Record one completed call. Never throws — a meter that can break the
 * answer it is metering is worse than no meter.
 */
export async function recordCall(
  inputTokens: number,
  outputTokens: number,
  opts: { grounded?: boolean; degraded?: boolean } = {},
): Promise<void> {
  try {
    const sql = getDb();
    await sql`
      INSERT INTO ai_token_meter
        (day, input_tokens, output_tokens, calls, grounded_calls, degraded_calls, updated_at)
      VALUES (${today()}, ${inputTokens | 0}, ${outputTokens | 0}, 1,
              ${opts.grounded ? 1 : 0}, ${opts.degraded ? 1 : 0}, now())
      ON CONFLICT (day) DO UPDATE SET
        input_tokens  = ai_token_meter.input_tokens  + EXCLUDED.input_tokens,
        output_tokens = ai_token_meter.output_tokens + EXCLUDED.output_tokens,
        calls         = ai_token_meter.calls         + EXCLUDED.calls,
        grounded_calls = ai_token_meter.grounded_calls + EXCLUDED.grounded_calls,
        degraded_calls = ai_token_meter.degraded_calls + EXCLUDED.degraded_calls,
        updated_at = now()
    `;
  } catch (err) {
    console.warn("[ai-meter] record failed:", (err as Error)?.message ?? err);
  }
}

/** Today's spend, plus the ceiling and the percentage against it. */
export async function usageToday(): Promise<{
  day: string;
  input_tokens: number;
  output_tokens: number;
  calls: number;
  grounded_calls: number;
  degraded_calls: number;
  budget: number;
  // WHERE the ceiling came from. A number with no provenance is exactly
  // the thing this file exists to avoid: "129 239" and "224 985" mean
  // different things and an operator staring at pct_used needs to know
  // which rule produced it.
  budget_source: BudgetSource;
  pct_used: number;
  over_budget: boolean;
}> {
  // Resolved BEFORE the try: resolveBudget never throws, and computing it
  // inside would mean a meter read failure silently reported a stale ceiling.
  const { budget, source } = await resolveBudget();
  const day = today();
  const empty = {
    day,
    input_tokens: 0,
    output_tokens: 0,
    calls: 0,
    grounded_calls: 0,
    degraded_calls: 0,
  };
  try {
    const sql = getDb();
    const rows = await sql<MeterRow[]>`
      SELECT day, input_tokens, output_tokens, calls, grounded_calls, degraded_calls
      FROM ai_token_meter WHERE day = ${day}
    `;
    // POSTGRES.JS RETURNS BigInt FOR bigint COLUMNS, AND BigInt DOES NOT
    // MIX WITH NUMBER: `row.input_tokens / budget` throws a TypeError,
    // the catch below swallows it, and every read came back as the empty
    // fallback — pct_used 0, over_budget false — so the ceiling was never
    // enforced while looking perfectly healthy on /api/ai-status. Caught
    // because the debug read printed the row fine and the status did not.
    // Coerce here rather than changing the column type: a meter that
    // silently under-reports is worse than no meter.
    const raw = rows[0];
    const row: MeterRow = raw
      ? {
          day: raw.day,
          input_tokens: Number(raw.input_tokens),
          output_tokens: Number(raw.output_tokens),
          calls: Number(raw.calls),
          grounded_calls: Number(raw.grounded_calls),
          degraded_calls: Number(raw.degraded_calls),
        }
      : empty;
    const pct = budget > 0 ? (row.input_tokens / budget) * 100 : 0;
    return {
      ...row,
      budget,
      budget_source: source,
      pct_used: Math.round(pct * 100) / 100,
      over_budget: row.input_tokens >= budget,
    };
  } catch (err) {
    console.warn("[ai-meter] read failed:", (err as Error)?.message ?? err);
    return { ...empty, budget, budget_source: source, pct_used: 0, over_budget: false };
  }
}

/**
 * Has the day's budget been spent?
 *
 * A meter that cannot be read must NOT block the answer: a broken counter
 * would silently take the chat offline, which is a worse failure than a
 * budget that is briefly exceeded. The catch returns false.
 */
export async function isOverBudget(): Promise<boolean> {
  const u = await usageToday();
  return u.over_budget;
}
