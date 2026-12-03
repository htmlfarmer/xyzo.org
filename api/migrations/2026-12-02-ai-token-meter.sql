-- T0.4 - THE DAILY TOKEN METER
-- docs/XYZO_PLAN_2026-12-02.md
--
-- The owner's constraint: the new AI work may not consume more than
-- about 20 % of hivv.org's total use. Measured 2026-12-02 the gateway
-- serves 649 154 input tokens a day across all consumers, of which
-- xyzo already takes 494 180 (76 %). 20 % of the total is 129 239.
--
-- TOKENS bind, not throughput: the serving pool is 6 slots and sits
-- idle, but a grounded answer costs about 5 227 input tokens (of which
-- about 3 200 is the node's own identity prefix and about 1 200 is our
-- grounding block), so the budget buys roughly 24 calls a day. Without
-- a meter that number is a hope; with it, it is a rule.

CREATE TABLE IF NOT EXISTS ai_token_meter (
    day                 date PRIMARY KEY,
    input_tokens        bigint NOT NULL DEFAULT 0,
    output_tokens       bigint NOT NULL DEFAULT 0,
    calls               bigint NOT NULL DEFAULT 0,
    grounded_calls      bigint NOT NULL DEFAULT 0,
    degraded_calls      bigint NOT NULL DEFAULT 0,
    updated_at          timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE ai_token_meter IS
  'Daily AI token spend against the 20 percent hivv.org budget. One row'
  'per day, upserted by /api/ai/chat. See docs/XYZO_PLAN_2026-12-02.md T0.4.';

-- The budget itself is a constant here and overridable by the env var
-- AI_TOKEN_BUDGET in the route, so raising the ceiling needs no migration.
CREATE OR REPLACE FUNCTION ai_token_budget_daily() RETURNS bigint
LANGUAGE sql IMMUTABLE AS $$ SELECT 129239::bigint $$;

GRANT SELECT ON ai_token_meter TO xyzo_app;
GRANT INSERT, UPDATE ON ai_token_meter TO xyzo_app;
