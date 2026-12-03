/**
 * The DYNAMIC DAILY BUDGET (api/src/lib/hivv-usage.ts).
 *
 * WHAT THIS PINS.
 *
 * The ceiling used to be a literal (129 239) in two places. It is now
 * SHARE x trailing-7-day-mean-daily-total, clamped, with two escape
 * hatches and a fallback. The policy itself is a PURE function so it is
 * tested against numbers rather than against whatever the gateway DB
 * happens to hold on the day the suite runs.
 *
 * Run: cd api && bun test tests/ai-budget.test.ts
 */
import { describe, test, expect, afterEach } from "bun:test";
import {
  budgetFromMean,
  resolveBudget,
  share,
  _resetCache,
  DEFAULT_BUDGET,
  SHARE,
  BUDGET_MIN,
  BUDGET_MAX,
} from "../src/lib/hivv-usage";

const MEASURED_7D = 749_949; // trailing 7-day mean, usage_logs, 2026-12-03

afterEach(() => {
  delete process.env.AI_TOKEN_BUDGET;
  delete process.env.AI_TOKEN_SHARE;
  delete process.env.HIVV_USAGE_DB_URL;
  _resetCache();
});

describe("budgetFromMean — the policy", () => {
  test("the measured 7-day mean yields exactly 30 %", () => {
    expect(budgetFromMean(MEASURED_7D)).toBe(224_985);
    expect(budgetFromMean(MEASURED_7D, 0.3)).toBe(Math.round(MEASURED_7D * 0.3));
  });

  test("an unreadable mean falls back to the old fixed budget", () => {
    // null is what trailingDailyMean returns when the gateway is down.
    expect(budgetFromMean(null)).toBe(DEFAULT_BUDGET);
    expect(budgetFromMean(undefined)).toBe(DEFAULT_BUDGET);
    expect(budgetFromMean(0)).toBe(DEFAULT_BUDGET);
    expect(budgetFromMean(-5)).toBe(DEFAULT_BUDGET);
    expect(budgetFromMean(Number.NaN)).toBe(DEFAULT_BUDGET);
    expect(budgetFromMean(Number.POSITIVE_INFINITY)).toBe(DEFAULT_BUDGET);
  });

  test("the ceiling binds before an unbounded gateway can inflate it", () => {
    // 10 billion tokens/day of gateway traffic must not hand xyzo 3 billion.
    expect(budgetFromMean(10_000_000_000)).toBe(BUDGET_MAX);
    expect(BUDGET_MAX).toBe(500_000);
  });

  test("the floor keeps chat alive through a quiet week", () => {
    // A mean of 100 000 would imply 30 000 — below the floor, so the floor wins.
    expect(budgetFromMean(100_000)).toBe(BUDGET_MIN);
    expect(budgetFromMean(166_666)).toBe(BUDGET_MIN); // 30 % = 49 999.8, floored
    expect(budgetFromMean(200_000)).toBe(60_000);      // 30 % clears the floor
    expect(budgetFromMean(200_000)).toBeGreaterThan(BUDGET_MIN);
    expect(BUDGET_MIN).toBe(50_000);
  });

  test("a bad share never divides the budget into nonsense", () => {
    expect(budgetFromMean(MEASURED_7D, 0)).toBe(Math.round(MEASURED_7D * SHARE));
    expect(budgetFromMean(MEASURED_7D, Number.NaN)).toBe(
      Math.round(MEASURED_7D * SHARE),
    );
  });
});

describe("share() — the tuning knob", () => {
  test("defaults to 30 %", () => {
    expect(share()).toBe(0.3);
    expect(SHARE).toBe(0.3);
  });

  test("AI_TOKEN_SHARE retunes it without a deploy", () => {
    process.env.AI_TOKEN_SHARE = "0.5";
    expect(share()).toBe(0.5);
  });

  test("an out-of-range share is ignored rather than trusted", () => {
    // 0 would zero the budget; 5 would allow five times the gateway total.
    process.env.AI_TOKEN_SHARE = "0";
    expect(share()).toBe(SHARE);
    process.env.AI_TOKEN_SHARE = "5";
    expect(share()).toBe(SHARE);
    process.env.AI_TOKEN_SHARE = "not-a-number";
    expect(share()).toBe(SHARE);
  });
});

describe("resolveBudget — which rule answered", () => {
  test("an explicit AI_TOKEN_BUDGET pins the ceiling and says so", async () => {
    process.env.AI_TOKEN_BUDGET = "4242";
    const r = await resolveBudget();
    expect(r).toEqual({ budget: 4242, source: "env" });
  });

  test("an unreadable gateway falls back to the fixed budget, never to zero or unlimited", async () => {
    // Port 1 refuses instantly — this is the "gateway DB is down" path,
    // and it is the path that must NOT take the chat offline.
    process.env.HIVV_USAGE_DB_URL = "postgresql://hivv@127.0.0.1:1/hivv";
    _resetCache();
    const r = await resolveBudget();
    expect(r.source).toBe("fallback");
    expect(r.budget).toBe(DEFAULT_BUDGET);
    expect(r.budget).toBeGreaterThan(0);
  }, 20_000);

  test("with the gateway reachable the budget is dynamic", async () => {
    delete process.env.AI_TOKEN_BUDGET;
    delete process.env.HIVV_USAGE_DB_URL;
    _resetCache();
    const r = await resolveBudget();
    if (r.source === "fallback") {
      // Gateway not present in this environment — the fallback path is
      // already asserted above, so do not pretend this one passed.
      console.warn("[ai-budget] gateway unreachable here — dynamic path skipped");
      expect(r.budget).toBe(DEFAULT_BUDGET);
      return;
    }
    expect(r.source).toBe("dynamic");
    expect(r.budget).toBeGreaterThanOrEqual(BUDGET_MIN);
    expect(r.budget).toBeLessThanOrEqual(BUDGET_MAX);
  }, 20_000);
});