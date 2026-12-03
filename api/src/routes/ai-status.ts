import { Hono } from "hono";
import { aiBreaker } from "../ai-breaker";
import { usageToday } from "../lib/ai-meter.js";

export const aiStatusRoute = new Hono();

const startedAt = Date.now();

// ── GET /api/ai-status ───────────────────────────────────────────────
// Full AI diagnostics: breaker state, endpoint config, uptime, call stats.
// async because it now awaits the daily token meter (T0.4).
aiStatusRoute.get("/ai-status", async (c) => {
  const snap = aiBreaker.snapshot();
  const uptimeMs = Date.now() - startedAt;
  const uptimeH = Math.floor(uptimeMs / 3_600_000);
  const uptimeM = Math.floor((uptimeMs % 3_600_000) / 60_000);

  return c.json({
    healthy: !snap.open,
    retry_after_ms: snap.open_for_ms,
    recent_failures: snap.recent_failures,
    last_error: snap.last_error || null,

    // Breaker details
    breaker: {
      open: snap.open,
      open_for_ms: snap.open_for_ms,
      fail_window_ms: snap.fail_window_ms,
      fail_threshold: snap.fail_threshold,
      cooldown_ms: snap.cooldown_ms,
      recent_failures: snap.recent_failures,
    },

    // Call statistics
    stats: {
      total_calls: snap.total_calls,
      total_failures: snap.total_failures,
      total_short_circuits: snap.total_short_circuits,
      success_rate_pct: snap.success_rate,
      last_success_at: snap.last_success_at,
      last_failure_at: snap.last_failure_at,
    },

    // Recent error history (last 10)
    recent_errors: snap.recent_errors,

    // Endpoint configuration
    // FIX_NOTES 2.4: this leaked the internal AI host/port to every
    // anonymous visitor (and the default embedded a LAN address).
    endpoint: {
      // The chat route reads XYZO_AI_PRIMARY_URL (and XYZO_AI_FALLBACK_URL).
      // This panel read XYZO_AI_URL — a DIFFERENT variable, which no chat
      // route sets — so it always reported configured:false and made the
      // panel look broken when it was working. And the timeout was read as
      // SECONDS and multiplied by 1000, so a 25 000 ms timeout was reported
      // as 25 000 000 ms (seven hours). Both are now the truth.
      configured: Boolean(
        process.env.XYZO_AI_PRIMARY_URL || process.env.XYZO_AI_URL,
      ),
      timeout_ms: Number(process.env.XYZO_AI_TIMEOUT ?? 25000),
    },

    // T0.4 — the 20 % hivv.org ceiling, made visible. The plan sets the
    // budget at 129 239 input tokens a day; the reader of this endpoint
    // should see how much of it today has spent, and what happened when it
    // ran out (the route answers from the index instead of the model and
    // sets degraded_calls).
    budget: await usageToday(),

    // Process info
    process: {
      uptime_ms: uptimeMs,
      uptime_human: `${uptimeH}h ${uptimeM}m`,
      pid: process.pid,
      memory_mb: Math.round(process.memoryUsage().heapUsed / 1_048_576),
    },
  });
});
