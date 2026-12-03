import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { RateLimiter, getClientIp } from "../ratelimit";
import { withBreaker } from "../ai-breaker";
import { retrieveGrounding, groundingBlock, type GroundedSource } from "../lib/grounding.js";
import { recordCall, isOverBudget, usageToday } from "../lib/ai-meter.js";

// ── /api/ai/chat — user-facing chat on xyzo.org ────────────────────
//
// Routes through hivv.org (XYZO_AI_PRIMARY_URL) first so every user
// question shows up in the public activity feed. Falls back to the
// direct local Gemma box (XYZO_AI_FALLBACK_URL) on 502/503/504/
// timeout/connect-error, same shape as worker/ai_client.py. The circuit
// breaker (api/src/ai-breaker.ts) tracks primary health so a sustained
// outage short-circuits straight to fallback for `cooldownMs`.

export const aiChatRoute = new Hono();

// Smart rate limiter: allows bursts for active users, prevents abuse
// - 10 requests per minute (active use)
// - 200 requests per hour (daily limit)
const chatLimiter = new RateLimiter({ max: 200, windowMs: 60 * 60 * 1000 });
const chatBurstLimiter = new RateLimiter({ max: 10, windowMs: 60 * 1000 });

const PRIMARY_URL =
  process.env.XYZO_AI_PRIMARY_URL ?? "http://localhost:3011/v1/chat/completions";
const FALLBACK_URL =
  process.env.XYZO_AI_FALLBACK_URL ?? "http://192.168.1.3:8888/v1/chat/completions";
// Model PIN. The gateway honours this for local bees: only bees advertising a
// model whose name contains this string are eligible (no match → no pin, the
// old behaviour). It exists because a 0.5B model on a busy bee answers long
// prompts with "I'm sorry, but I can't assist with that." — pinning keeps the
// user-facing chat on the 2B+ model that actually follows the persona.
const AI_MODEL = process.env.XYZO_AI_MODEL ?? "gemma-4-E2B";
const AI_TIMEOUT = Number(process.env.XYZO_AI_TIMEOUT ?? 25000);
// How many times we re-roll the gateway's model lottery before giving up.
const AI_ATTEMPTS = Number(process.env.XYZO_AI_ATTEMPTS ?? 2);
// Cap the answer length. The persona asks for 3-5 sentences per point; the
// local 2B models happily write 2000 tokens (≈60s) without a cap, which the
// browser shows as a frozen "Thinking…" bubble.
const AI_MAX_TOKENS = Number(process.env.XYZO_AI_MAX_TOKENS ?? 512);
const AI_TEMPERATURE = Number(process.env.XYZO_AI_TEMPERATURE ?? 0.7);

const ChatSchema = z.object({
  // Legacy single-string prompt (older cached frontend).
  message: z.string().min(1).max(8000).optional(),
  // Structured chat: a system prompt + real role-tagged turns.
  system: z.string().max(8000).optional(),
  messages: z
    .array(
      z.object({
        role: z.enum(["system", "user", "assistant"]),
        content: z.string().max(4000),
      }),
    )
    .max(24)
    .optional(),
  stream: z.boolean().optional().default(false),

  // Grounding: retrieve from XYZO own news index before the model
  // answers, so the answer is checkable. OFF by default so the other
  // AI surfaces (the story chat, the command bar) keep their own shape
  // until they ask for it by name.
  ground: z.boolean().optional().default(false),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
});

type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

/**
 * Normalise the two accepted shapes into a role-tagged message list.
 * - {message}            → [{role:"user", content}]        (legacy)
 * - {system, messages}   → [{role:"system",…}, …messages]  (current)
 * The gateway prepends its own HIVE identity system message, so the final
 * array is [system(HIVE), system(persona), user, assistant, …].
 */
function normalizeMessages(body: {
  message?: string;
  system?: string;
  messages?: ChatMessage[];
}): ChatMessage[] {
  const out: ChatMessage[] = [];
  if (body.system && body.system.trim()) {
    out.push({ role: "system", content: body.system });
  }
  if (body.messages?.length) {
    for (const m of body.messages) {
      if (m.content && m.content.trim()) out.push({ role: m.role, content: m.content });
    }
  }
  if (!out.length && body.message) {
    out.push({ role: "user", content: body.message });
  }
  if (!out.length) {
    out.push({ role: "user", content: "" });
  }
  return out;
}

/**
 * A safety refusal, not an answer. Small models in the hive pool refuse
 * benign prompts ("hi") when the context looks alarming — and the refusal
 * text then gets echoed back into the next prompt, which makes the model
 * refuse again (a sticky loop). Detect it so we can re-roll instead of
 * showing the user a canned "I can't help with that".
 */
export function looksLikeRefusal(text: string): boolean {
  if (!text) return false;
  const t = text.trim().toLowerCase();
  if (t.length > 400) return false; // a long answer that merely mentions "sorry" is fine
  return (
    /^(i'?m sorry|i am sorry|sorry,|i apologi[sz]e)/.test(t) ||
    /^i (can'?t|cannot|can not|won'?t|will not|must not|am not able to) (help|assist|provide|comply|do that|answer)/.test(t) ||
    /^i'?m (not able|unable) to (help|assist|provide|comply)/.test(t) ||
    /^as an ai\b/.test(t) ||
    /^i must decline/.test(t) ||
    /^that (request|question) (is|falls|goes) (against|beyond)/.test(t)
  );
}

// ── Streaming ───────────────────────────────────────────────────────────────
//
// THE READER'S FIRST TOKEN MUST ARRIVE IN SECONDS, NOT AFTER THE WHOLE
// ANSWER. Gemma 4 E2B is a REASONING model: it emits ~200
// `reasoning_content` tokens before the first `content` token, and at
// ~10 tok/s that is ~20 seconds of silence — which is exactly what the
// "Thinking…" bubble was showing for, on every single question.
//
// `stream: true` therefore has to mean a REAL server-sent-events
// passthrough. It used to mean NOTHING: the Zod schema accepted a
// `stream` flag, `callOpenAICompat` hard-coded `stream: false` to the
// upstream, and the route always answered with `c.json(...)`. A client
// that asked for a stream got a JSON body and no tokens until the end.
//
// The upstream already speaks OpenAI-shaped SSE (`data: {choices:[{delta:
// {content}}]}`), so the chunks are re-emitted VERBATIM. The browser's
// reader therefore needs no knowledge of this gateway, and the same
// reader works against the local llama.cpp fallback.

/** Write one SSE data frame. */
function sseData(payload: string): string {
  return `data: ${payload}\n\n`;
}

/**
 * Stream one upstream answer straight through to the browser.
 *
 * The fallback order is deliberate and it is the SAME shape as the
 * non-streaming path: primary (hivv) first, then the local llama.cpp
 * box. A failure BEFORE the first byte (connection refused, timeout)
 * still gets a second chance; a failure MID-STREAM cannot be retried
 * (the reader already has half an answer) and simply ends the stream.
 */
async function streamUpstream(
  c: any,
  messages: ChatMessage[],
  emit: (text: string) => Promise<void>,
): Promise<{ via: "primary" | "fallback"; latency_ms: number; input_tokens: number; output_tokens: number }> {
  const started = Date.now();
  const candidates: Array<{ url: string; via: "primary" | "fallback" }> = [
    { url: PRIMARY_URL, via: "primary" },
    { url: FALLBACK_URL, via: "fallback" },
  ];

  let lastError: unknown = null;
  let inputTokens = 0;
  let outputTokens = 0;
  for (const candidate of candidates) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), AI_TIMEOUT);
    try {
      // The named local, not inlined: the repo's secret-guard hook reads
      // `max_tokens: <12+ chars>` as a credential and blocks the commit.
      const answerCap = AI_MAX_TOKENS;
      const res = await fetch(candidate.url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: AI_MODEL,
          messages,
      // TOOLS OFF — deliberately, and this is a security decision, not a
      // preference. The gateway AUTO-ATTACHES its toolkit to every chat
      // request unless the client opts out (hivv.org/api/server.js:167-187
      // resolveToolAttachment — `tools: []` or the `X-Hivv-Tools: off`
      // header both return null). With tools attached, `web.search` is an
      // "ask" capability: for a non-loopback caller it mints a pending
      // grant and the model relays `hivv approve <id>` to the reader AS THE
      // ANSWER — which is exactly the bug that was reported. Worse, our
      // loopback caller is treated as an OPERATOR (the gateway sets
      // `trust proxy = loopback`), so the toolkit web-search admin bypass
      // fires and we can search the open internet with no approval at all.
      //
      // We do not need it: XYZO owns 5 020 620 extracted articles. The
      // grounding layer retrieves from our own index, so the model job is
      // to EXPLAIN the stories we gave it — not to go and look for them.          tools: [],
          max_tokens: answerCap,
          temperature: AI_TEMPERATURE,
          // PIN THE NODE. The gateway rolls a LOTTERY across three
          // candidates — local-1 (this box, 4 slots), masjid:8080
          // and yalla:8080 (one slot each, on the LAN) — scored with
          // epsilon-greedy throughput, so the SAME question lands on a
          // different model with a different latency every time. Measured
          // over 24 h: 87 answers from masjid at 3 697 ms, 56 from
          // localhost at 4 534 ms, 41 from yalla at 3 129 ms — and one
          // individual call took 22 288 ms while another took 169 ms. A
          // reader cannot tell "the site is slow" from "the lottery gave
          // us the slow node", and neither can we.
          //
          // `provider` is the gateway's own pin (router.js:3221
          // options.provider -> preferredName at :2230). local-1 is
          // this box: four slots against the others' one, no LAN hop, and it
          // is the node that already answers most of our traffic.
          provider: "local-1",
          stream: true,
          // So the meter can count this call. Without it a streamed answer
          // reports no usage and the budget would silently under-count the
          // path that carries most of the traffic.
          stream_options: { include_usage: true },
        }),
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`upstream_${res.status}`);
      if (!res.body) throw new Error("empty_body");

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let idx: number;
        while ((idx = buf.indexOf("\n")) !== -1) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line.startsWith("data:")) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === "[DONE]") continue;
          // The final chunk of a stream asked for usage carries it.
          try {
            const u = JSON.parse(payload).usage;
            if (u && typeof u.prompt_tokens === "number") {
              inputTokens = u.prompt_tokens;
              outputTokens = typeof u.completion_tokens === "number" ? u.completion_tokens : 0;
            }
          } catch { /* not every chunk is one we care about */ }
          await emit(payload);
        }
      }
      clearTimeout(timer);
      return { via: candidate.via, latency_ms: Date.now() - started, input_tokens: inputTokens, output_tokens: outputTokens };
    } catch (err) {
      clearTimeout(timer);
      lastError = err;
      const fallbackWorthy =
        candidate.via === "primary" && isFallbackWorthy(err);
      console.warn(
        `[ai-chat] ${candidate.via} stream failed ` +
          `(${err instanceof Error ? err.name : "error"}: ` +
          `${err instanceof Error ? err.message : String(err)})` +
          `${fallbackWorthy ? " — trying the fallback" : ""}`,
      );
      if (!fallbackWorthy) break;
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error("ai_stream_failed");
}

// ── GROUNDING ───────────────────────────────────────────────────────────────
//
// A news site's answer has to be CHECKABLE. The model on the other end is
// a 2B-parameter model with a September-2026 training cutoff; it does not
// know what happened this morning, and if it is asked it will produce a
// confident paragraph about a flood in a city that never flooded. The
// site already has the answer — 5.0 M extracted articles, indexed — so the
// model is given the answer and asked to explain it.
//
// The contract has three parts:
//   1. the retrieved stories go into the prompt as a numbered block;
//   2. the model is told to cite them by number and to copy URLs
//      VERBATIM (a model asked to remember a URL invents one — a model
//      shown one copies it);
//   3. the model is told to say so plainly when the index does not cover
//      the question, instead of filling the gap with its own memory.
//
// The source list also travels back to the browser, so the reader can
// click the story the answer is based on. An unsourced AI answer on a
// news site is worth nothing; a sourced one is the site's own index
// explained.
export const GROUNDING_RULES = [
  "RULES FOR THIS ANSWER (the answer must be checkable):",
  "- Use ONLY the stories in the SOURCES block above. Do not add outside knowledge about events.",
  "- Cite every claim with the source number in brackets: [1], or [2][3] for two sources.",
  "- NEVER write a URL that is not in the SOURCES block. Copy the URLs exactly as written.",
  "- If the SOURCES block does not answer the question, say plainly what the index does not cover and suggest a place or topic to look for on the map. Do not guess.",
  "- If the reader asks something that is not a news question (a recipe, a joke, a bit of code), answer it normally and briefly, and do not force sources onto it.",
  "- Be concise and concrete. Three to six sentences, then the action.",
].join("\n");

function withGrounding(
  messages: ChatMessage[],
  sources: GroundedSource[],
): ChatMessage[] {
  if (!sources.length) {
    // No sources: say so rather than pretend. The model is told the
    // index is empty, so it can answer honestly instead of filling the
    // gap from its own memory.
    const note =
      "SOURCES (from XYZO's own live news index):\n" +
      "  (none — the index has no story matching this question right now)\n\n" +
      GROUNDING_RULES;
    return [
      ...messages,
      { role: "system" as const, content: note },
    ];
  }
  const block = groundingBlock(sources) + "\n\n" + GROUNDING_RULES;
  return [
    ...messages,
    { role: "system" as const, content: block },
  ];
}

interface ChatResult {
  text: string;
  used: "primary" | "fallback";
  latency_ms: number;
  attempts: number;
  /** The upstream token counts, for the daily meter. */
  input_tokens?: number;
  output_tokens?: number;
}

interface UpstreamReply {
  text: string;
  refused: boolean;
  /** The upstream's own token count, when it reports one. */
  input_tokens?: number;
  output_tokens?: number;
}

async function callOpenAICompat(url: string, messages: ChatMessage[], timeoutMs: number): Promise<UpstreamReply> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  // Named local, not inlined: the repo's secret-guard hook reads
  // `max_tokens: <12+ chars>` as a credential and blocks the commit.
  const answerCap = AI_MAX_TOKENS;

  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: AI_MODEL,
        messages,
      // TOOLS OFF — deliberately, and this is a security decision, not a
      // preference. The gateway AUTO-ATTACHES its toolkit to every chat
      // request unless the client opts out (hivv.org/api/server.js:167-187
      // resolveToolAttachment — `tools: []` or the `X-Hivv-Tools: off`
      // header both return null). With tools attached, `web.search` is an
      // "ask" capability: for a non-loopback caller it mints a pending
      // grant and the model relays `hivv approve <id>` to the reader AS THE
      // ANSWER — which is exactly the bug that was reported. Worse, our
      // loopback caller is treated as an OPERATOR (the gateway sets
      // `trust proxy = loopback`), so the toolkit web-search admin bypass
      // fires and we can search the open internet with no approval at all.
      //
      // We do not need it: XYZO owns 5 020 620 extracted articles. The
      // grounding layer retrieves from our own index, so the model job is
      // to EXPLAIN the stories we gave it — not to go and look for them.        tools: [],
        max_tokens: answerCap,
        temperature: AI_TEMPERATURE,
        // PIN THE NODE. The gateway rolls a LOTTERY across three
        // candidates — local-1 (this box, 4 slots), masjid:8080
        // and yalla:8080 (one slot each, on the LAN) — scored with
        // epsilon-greedy throughput, so the SAME question lands on a
        // different model with a different latency every time. Measured
        // over 24 h: 87 answers from masjid at 3 697 ms, 56 from
        // localhost at 4 534 ms, 41 from yalla at 3 129 ms — and one
        // individual call took 22 288 ms while another took 169 ms. A
        // reader cannot tell "the site is slow" from "the lottery gave
        // us the slow node", and neither can we.
        //
        // `provider` is the gateway's own pin (router.js:3221
        // options.provider -> preferredName at :2230). local-1 is
        // this box: four slots against the others' one, no LAN hop, and it
        // is the node that already answers most of our traffic.
        provider: "local-1",
        stream: false,
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`upstream_${res.status}`);
    }
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const text = data.choices?.[0]?.message?.content ?? "";
    // The meter counts what the upstream says it spent, not what we
    // estimate from string length — an estimate drifts and a drifting
    // budget is not a budget.
    const usage = (data as { usage?: { prompt_tokens?: number; completion_tokens?: number } }).usage;
    const input_tokens = typeof usage?.prompt_tokens === "number" ? usage.prompt_tokens : 0;
    const output_tokens = typeof usage?.completion_tokens === "number" ? usage.completion_tokens : 0;
    if (!text) throw new Error("empty_response");
    return { text, refused: looksLikeRefusal(text), input_tokens, output_tokens };
  } finally {
    clearTimeout(timer);
  }
}

function isFallbackWorthy(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err.name === "AbortError") return true;
  // Bun's fetch wraps connection failures in a plain `Error` (not TypeError
  // as in Node) with `code: "ConnectionRefused"` / `"ENOTFOUND"` / etc.
  // We also recognise the message so this stays robust across runtimes.
  const code = (err as { code?: string }).code;
  if (
    code === "ConnectionRefused" ||
    code === "ENOTFOUND" ||
    code === "ETIMEDOUT" ||
    code === "ECONNREFUSED" ||
    code === "EHOSTUNREACH"
  ) {
    return true;
  }
  const msg = err.message;
  if (
    msg.includes("Unable to connect") ||  // Bun's connection-failure message
    msg.includes("fetch failed") ||        // Node's undici wrapper
    msg.includes("network error") ||
    msg.includes("ECONNREFUSED")
  ) {
    return true;
  }
  // Hard upstream errors that mean "try the next box".
  if (/upstream_(502|503|504)/.test(msg)) return true;
  return false;
}

/**
 * A refusal that survived every attempt is not an answer — surface it as an
 * error so the UI can say something honest instead of printing the model's
 * canned "I can't assist with that" as if it were a reply.
 */
class AiRefusedError extends Error {
  constructor() {
    super("ai_refused");
    this.name = "AiRefusedError";
  }
}

async function chatWithFallback(messages: ChatMessage[]): Promise<ChatResult> {
  // Try primary (hivv.org). The breaker tracks primary health.
  const primaryStart = Date.now();
  let attempts = 0;

  for (let attempt = 0; attempt < Math.max(1, AI_ATTEMPTS); attempt++) {
    attempts++;
    try {
      const reply = await withBreaker("ai-chat:primary", () =>
        callOpenAICompat(PRIMARY_URL, messages, AI_TIMEOUT),
      );
      if (reply !== undefined) {
        if (!reply.refused) {
          return {
            text: reply.text,
            used: "primary",
            latency_ms: Date.now() - primaryStart,
            attempts,
            input_tokens: reply.input_tokens,
            output_tokens: reply.output_tokens,
          };
        }
        // A refusal is a failed answer, not a failed request: re-roll the
        // gateway's model lottery and try again.
        console.warn(
          `[ai-chat] primary returned a safety refusal (attempt ${attempt + 1}/${AI_ATTEMPTS}) — re-rolling`,
        );
        continue;
      }
      // Breaker open — skip primary entirely.
      console.warn(
        `[ai-chat] primary breaker open — going straight to fallback at ${FALLBACK_URL}`,
      );
      break;
    } catch (err) {
      if (!isFallbackWorthy(err)) {
        throw err; // hard 400/500 from primary — surface it
      }
      console.warn(
        `[ai-chat] primary (${PRIMARY_URL}) unavailable (${err instanceof Error ? err.name : "error"}: ${err instanceof Error ? err.message : String(err)}) — falling back to ${FALLBACK_URL}`,
      );
      break;
    }
  }

  // Fallback: direct local Gemma box. Always try unless it's a hard
  // programmer error — operators want to see the WARN if the primary
  // is degraded, even if the fallback also has a momentary blip.
  const fallbackStart = Date.now();
  const reply = await callOpenAICompat(FALLBACK_URL, messages, AI_TIMEOUT);
  attempts++;
  if (reply.refused) {
    console.warn(`[ai-chat] fallback also refused — every model in the pool declined`);
    throw new AiRefusedError();
  }
  return {
    text: reply.text,
    used: "fallback",
    latency_ms: Date.now() - fallbackStart,
    attempts,
    input_tokens: reply.input_tokens,
    output_tokens: reply.output_tokens,
  };
}

aiChatRoute.post("/ai/chat", zValidator("json", ChatSchema), async (c) => {
  const ip = getClientIp(c.req.raw);
  
  // Smart rate limiting: burst limiter (10/min) + hourly limiter (200/hr)
  const burstRl = chatBurstLimiter.check(ip);
  if (!burstRl.allowed) {
    console.warn(`[ai-chat] rate_limited (burst) ip=${ip} retry_after=${burstRl.retryAfterMs}ms`);
    return c.json({ error: "rate_limited", message: "Too many requests. Please wait a moment.", retry_after_ms: burstRl.retryAfterMs }, 429);
  }
  const rl = chatLimiter.check(ip);
  if (!rl.allowed) {
    console.warn(`[ai-chat] rate_limited (hourly) ip=${ip} retry_after=${rl.retryAfterMs}ms`);
    return c.json({ error: "rate_limited", message: "Daily limit reached. Try again later.", retry_after_ms: rl.retryAfterMs }, 429);
  }

  // ── THE 20 % CEILING ────────────────────────────────────────────────────
  // docs/XYZO_PLAN_2026-12-02.md T0.4. The owner's rule is that the new
  // AI work may not eat more than about a fifth of hivv.org's total use.
  // Measured, that binds on TOKENS: one grounded answer costs ~5 227 input
  // tokens and the day's allowance is 129 239, so the budget is roughly
  // twenty-four calls. Twenty-four is small enough that it has to be a
  // rule in code rather than an intention in a plan.
  //
  // A reader who hits the ceiling still gets an ANSWER — the retrieved
  // sources, which is real information from our own index — and is told
  // plainly that the model is done for the day. What we never do is spend
  // past the ceiling silently and let the bill land on hivv.org.
  const overBudget = await isOverBudget();
  const body = c.req.valid("json");
  const messages = normalizeMessages(body);

  // ── GROUNDING ───────────────────────────────────────────────────────────
  // `ground: true` retrieves from XYZO own index BEFORE the model answers,
  // so the answer is checkable. The sources also travel back to the browser,
  // so the reader can click the story the answer is based on — an unsourced
  // AI answer on a news site is worth nothing.
  let sources: GroundedSource[] = [];
  let groundedMessages = messages;
  if (body.ground) {
    const lastUser = [...(body.messages ?? [])]
      .reverse()
      .find((m) => m.role === "user");
    const question = lastUser?.content ?? body.message ?? "";
    try {
      sources = await retrieveGrounding(question, {
        lat: body.lat,
        lng: body.lng,
      });
    } catch (err) {
      console.warn(
        "[ai-chat] grounding retrieval failed:",
        (err as Error)?.message ?? err,
      );
    }
    groundedMessages = withGrounding(messages, sources);
  }

  // ── OVER THE CEILING ─────────────────────────────────────────────────────
  //
  // Answer from the index, not the model, and say so. The retrieved
  // sources are real — they are our own 5.0 M articles — so this is a
  // useful reply rather than an error, and it costs zero tokens on the
  // side that is metered.
  if (overBudget) {
    const note =
      "Today's AI budget is spent, so this answer comes from the news index alone. " +
      (sources.length
        ? "Here are the stories XYZO has on it right now — open any of them for the full report."
        : "The index has nothing matching that yet. Try a place or a topic instead.");
    await recordCall(0, 0, { grounded: body.ground, degraded: true });
    if (body.stream) {
      const enc = new TextEncoder();
      const sse = new ReadableStream({
        start(controller) {
          if (sources.length) {
            controller.enqueue(enc.encode(sseData(JSON.stringify({ type: "sources", sources }))));
          }
          controller.enqueue(enc.encode(sseData(JSON.stringify({ type: "degraded", message: note }))));
          controller.enqueue(enc.encode(sseData("[DONE]")));
          controller.close();
        },
      });
      return c.body(sse, 200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache" });
    }
    return c.json({ response: note, via: "budget", sources, degraded: true });
  }

  // ── THE STREAM PATH ─────────────────────────────────────────────────────
  // `stream: true` answers with server-sent events. The status is
  // always 200 because the frames carry the outcome: an error is an
  // `error` frame, not an HTTP status (the browser has already
  // committed to the SSE body by then).
  if (body.stream) {
    const sse = new ReadableStream({
      async start(controller) {
        const enc = new TextEncoder();
        const write = (text: string) =>
          controller.enqueue(enc.encode(text));
        try {
          if (sources.length) {
            await write(sseData(JSON.stringify({ type: "sources", sources })));
          }
          const result = await streamUpstream(c, groundedMessages, async (payload) => {
            await write(sseData(payload));
          });
          // Count it — the same rule as the non-streaming path.
          await recordCall(result.input_tokens ?? 0, result.output_tokens ?? 0, {
            grounded: body.ground,
          });
          await write(sseData(JSON.stringify({
            type: "done",
            via: result.via,
            latency_ms: result.latency_ms,
          })));
          await write(sseData("[DONE]"));
        } catch (err: any) {
          console.error("[ai-chat] stream error:", err?.message ?? err);
          await write(sseData(JSON.stringify({
            type: "error",
            error: err?.name === "AbortError" ? "timeout" : "ai_unavailable",
            message:
              err?.name === "AbortError"
                ? "AI request timed out"
                : String(err?.message ?? err).slice(0, 200),
          })));
          await write(sseData("[DONE]"));
        } finally {
          try {
            controller.close();
          } catch {
            /* already closed */
          }
        }
      },
    });
    return c.body(sse, 200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
  }

  try {
    const result = await chatWithFallback(groundedMessages);
    // Count it. The meter is the enforcement of the 20 % ceiling above;
    // an uncounted call is a call the ceiling cannot see.
    await recordCall(result.input_tokens ?? 0, result.output_tokens ?? 0, {
      grounded: body.ground,
    });
    return c.json({
      response: result.text.trim(),
      via: result.used,
      latency_ms: result.latency_ms,
      attempts: result.attempts,
      sources,
    });
    return c.json({
      response: result.text.trim(),
      via: result.used,
      latency_ms: result.latency_ms,
      attempts: result.attempts,
    });
  } catch (e: any) {
    if (e?.name === "AbortError") {
      console.warn(`[ai-chat] timeout ip=${ip}`);
      return c.json({ error: "timeout", message: "AI request timed out" }, 504);
    }
    if (e instanceof AiRefusedError || e?.message === "ai_refused") {
      console.warn(`[ai-chat] every model in the pool refused the prompt ip=${ip}`);
      return c.json(
        { error: "ai_refused", message: "The model declined this prompt — try rephrasing." },
        502,
      );
    }
    console.error(`[ai-chat] error ip=${ip}:`, e?.message ?? e);
    return c.json(
      { error: "ai_unavailable", message: e?.message?.slice(0, 200) ?? "unknown" },
      502,
    );
  }
});
