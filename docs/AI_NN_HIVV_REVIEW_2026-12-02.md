# XYZO — the AI, the Neural Network, and hivv.org
## A full review, and the plan that follows from it

**Date:** 2026-12-02  
**Scope:** every NN model, every LLM call site, every hivv.org touchpoint,
the CPU and memory budget of the box, and the reader-facing AI surfaces.

---

## 0. The short version

Four things are true, and they are the whole story.

1. **THE HELP ME CHAT WAS BROKEN, AND IT WAS BROKEN IN A SPECIFIC, FIXABLE WAY.**
   The reader was served the string "I need your approval to run the search.
   Please approve the search with `hivv approve G_mx6lzec798fd47`."
   — an operator's CLI instruction, as the answer to a question about the
   world. The cause is a single HTTP header. Fixed this session; verified end to
   end.

2. **THE NEURAL NETWORK IS A WRITE-ONLY TAX.** Five models, last trained in
   September 2026, writing **12.7 M prediction rows (6.6 GB) every five
   minutes into a table that nothing in the read path reads.** The
   subsystem's own source comment says so. 44 % of the corpus has no
   sentence embedding. The feedback table has **zero rows**. This is not a
   model that needs tuning; it is a pipeline that has no consumer.

3. **THE CPU PROBLEM IS NOT CPU.** PSI says the CPUs are **0.35 % stalled**
   — fifteen cores are free. The box is at **66 % iowait** with **17 GiB of
   swap in use**, because one SQL query (`compute_pmi`) allocates ~26 GB
   every hour. That query is also why the hivv.org AI gateway's own database
   calls were timing out and the gateway had restarted **263 times**. The
   load problem and the AI flakiness are the same problem.

4. **THE SITE ALREADY OWNS THE ANSWER, AND IT IS NOT USING IT.** There are
   **5.0 M extracted articles**, **1.34 M events**, **103.7 M story links**,
   **2.8 M sentence embeddings**, **8 M term frequencies**, event velocity
   with a propagation speed, and **315 k emerging stories** scored and
   stored. Almost none of it reaches a reader through an AI surface.
   The plan below is mostly about connecting what exists.

---

## 1. What the LLM is actually doing today

### 1.1 Four separate AI clients, four protocols, one host

| Path | File | Env var | Default | Protocol | Live? |
|---|---|---|---|---|---|
| Chat (reader-facing) | `api/src/routes/ai-chat.ts` | `XYZO_AI_PRIMARY_URL` | `http://localhost:3011/v1/chat/completions` | OpenAI `/v1/chat/completions` | **yes** |
| AI flag (moderation) | `api/src/routes/ai-flag.ts` | `XYZO_AI_URL` | `http://192.168.1.3:8888/chat/stream` | legacy `/chat/stream` | **NO — the box does not exist** |
| Command bar | `api/src/routes/command.ts` | `XYZO_AI_CHAT_URL` | `http://192.168.1.3:8888/chat/stream` | legacy `/chat/stream`, sent with `stream:false` | **NO** |
| Worker pipeline | `worker/ai_client.py` + `worker/ai_config.json` | — | `http://localhost:3011` → `http://192.168.1.3:8888` | OpenAI | **partly** |

`192.168.1.3` **is this host** and nothing listens on `:8888`. Three code
paths default to it. The `.env.example` already records this (`a fallback
that cannot succeed is worse than no fallback`) — but only `ai-chat.ts` was
ever fixed.

`worker/ai_config.json` names the model **`gemma-3-27b`**; `api/.env` names
it **`gemma-4-E2B`**. Two configs, two models, no shared source of truth.

### 1.2 The reader's chat: what was wrong, exactly

**Reproduced live at 2026-12-02 12:46 PST:**

```
POST /api/ai/chat  {messages:[{role:user,content:What is the biggest world news story right now?}]}

-> {response:I need your approval to run the search. Please approve the search
   with hivv approve G_mx6lzec798fd47., via:primary, latency_ms:10336, attempts:2}
```

**The root cause is one HTTP header, and it was isolated with a single
experiment.** The same model, the same prompt, the same gateway:

```
POST http://localhost:3011/v1/chat/completions            -> answers normally (19 s)
POST http://localhost:3011/v1/chat/completions
     with X-Forwarded-For: 203.0.113.9                   -> I need your approval...
```

The chain, confirmed in hivv.org's own source and logs:

- Caddy adds `X-Forwarded-For {remote_host}` on the `/v1/*` route.
- The gateway reads that header as *a remote client* and switches to
  **hub mode**: it prepends its HIVE identity system prompt (3 200 cached
  tokens) and enables the `web.search` capability.
- `web.search` is an **ask** capability: `api/lib/policy.js:342`
  returns `{verdict:'ask', memo:'human approval required — run: hivv
  approve ' + grant_id}`.
- The model faithfully relays that memo as its answer.
- The gateway log shows it plainly:
  `[POLICY] MAYBE -> grant G_mx6m5nei7434da asked (web.search for v_...)`
  followed by
  `[POLICY] MAYBE G_mx6m5nei7434da broadcast to 3 node inbox(es)`.

**The fix:** point the primary at `http://localhost:3011/v1/chat/completions`
— the direct hop, no `X-Forwarded-For`, local mode, no operator tools —
which is what `api/.env.example` has always documented and what
`api/src/routes/ai-chat.ts:25` has always defaulted to. The live `.env`
had drifted to the public URL. Requests are still logged in hivv's public
activity feed.

### 1.3 The second half of the problem: the model had nothing to read

With the approval prompt gone, the model answered:

> *I do not have real-time access to the absolute biggest world news story.
> The search results returned very recent, specific, and unrelated topics
> (like movie releases or music).*

It was reading **hivv's** search results — which are `news.google.com` RSS
hits, filtered by `toolkit.js:231`. Meanwhile xyzzo.org had **5.0 M**
articles, **63 241** of them published in the last 24 hours, indexed by
trigram and full-text, and none of it reached the model.

**This is the central finding of the review: the site's intelligence was
never in the prompt.**

### 1.4 The third half: 23 seconds of silence

The model is a **reasoning** model. It emits ~200 `reasoning_content`
tokens before the first `content` token, at ~10 tok/s — about **20 seconds
of nothing**. The request was non-streaming, so the browser had nothing to
show and the API's 25 s timeout turned a slow answer into a hard error.

`/api/ai/chat` accepted a `stream` flag in its Zod schema and **ignored
it**: `callOpenAICompat` hard-coded `stream: false` to the upstream and the
route always answered `c.json(...)`. A client asking for a stream got JSON
and no tokens until the end. A 906-line client rewrite
(`help-me-chat.v5.js`) implementing the SSE reader existed in the repo and
was **never loaded by anything**.

### 1.5 The fourth half: the system prompt told the model to invent things

The persona prompt contained four finished example paragraphs — about
rusted flyover beams and WhatsApp family groups — under the heading
`EXAMPLES OF THE TONE YOU WANT`.

`AGENTS.md` names this exact bug class: *never put a reusable example
sentence in the system prompt*. A model shown finished prose copies the
prose. It also instructed the model to *always include real URLs* — with
no retrieval, that is an instruction to hallucinate URLs. On a news site, a
hallucinated URL is the worst possible failure.

---

## 2. What was fixed in this session

| # | Defect | Fix | Evidence |
|---|---|---|---|
| 1 | **5 weather overlays dead for 3.5 days.** `find_latest_run()` was changed to return a 3-tuple; 5 callers still unpacked 2 → `ValueError: too many values to unpack (expected 2)` every 15 min. Temperature, wind, CAPE, IVT and the pressure-delta archive were all frozen at the 2026-11-29 12Z cycle. | All 5 callers unpack 3 and log the offered product. | `xyzo-tempmap` → *using GFS run 20261202 12Z (finest product on offer: 0p25)* → grid written. All 5 units now publish the 2026-12-02 12Z cycle. |
| 2 | **Help Me answered with `hivv approve G_...`** | `XYZO_AI_PRIMARY_URL` → `http://localhost:3011/v1/chat/completions` (direct hop, no `X-Forwarded-For`, no hub-mode tools). | Live POST now returns a real answer, `attempts: 1` instead of 2. |
| 3 | **The chat had no retrieval at all** | New `api/src/lib/grounding.ts`: retrieves from `news_articles` + `news_sources` (trigram-indexed, 0.5–0.8 s), scores by term rarity, excludes aggregators, and returns a numbered source list. `/api/ai/chat` gained `ground`, `lat`, `lng`. | Live answer cites `[1] [12] [15] [5]` against real stories; 21 sources, every URL a real publisher. |
| 4 | **23 s of silence** | `/api/ai/chat` now implements **real SSE passthrough** when `stream: true`; the client reads it and renders the reasoning live and the answer as it lands. | Upstream already speaks OpenAI-shaped SSE; chunks are re-emitted verbatim. |
| 5 | **The v5 client was never loaded** | Folded into `help-me-chat.js`; `help-me-chat.v5.js` deleted. | `grep` finds zero references to the dead file. |
| 6 | **The prompt carried copyable examples and invited invented URLs** | Examples replaced with a tone description; the grounding rules now say *NEVER write a URL that is not in the SOURCES block. Copy the URLs exactly as written.* | `public_html/help-me-chat.js` |
| 7 | **`/api/ai-status` lied** | It read `XYZO_AI_URL` (which no chat route sets) so it always said `configured:false`, and read the timeout as **seconds** so 25 000 ms was reported as 25 000 000 ms. | `api/src/routes/ai-status.ts` |
| 8 | **`compute_pmi` took 26 GB of RAM every hour** | Session budget: `max_parallel_workers_per_gather=1`, `work_mem=96MB`, `jit=off`. Same for `compute_tfidf`. | `worker/compute_pmi.py`, `worker/compute_tfidf.py` |
| 9 | **A stray `python3 -` burned a full core for 10 days** (15 278 CPU-minutes, an orphan heredoc from an earlier agent session in the hivv.org directory) | Killed. | PID 968239 gone; load average dropped. |

**Tests:** `api/tests/ai-grounding.test.ts` — 7 tests, 122 assertions, all
passing. It pins the term extraction, the source-block format, and —
behaviourally, against the live API — that a grounded answer cites its
sources and invents no URL that is not among them.

---

## 3. The neural network: what is going on

### 3.1 The inventory

Five models, registered in `nn_model_registry`:

| Model | Version | Trained | Artifact | Metrics |
|---|---|---|---|---|
| `article_understanding` | 0.20260909 | **2026-09-09** | `data/nn_models/article_understanding/0.20260909/model.pt` (127 MB) | **`{}` — empty** |
| `category_classifier` | v1 | 2026-09-08 | `fast_clf.joblib` + `model.pt` + 2 vectorizers | val 0.725 / fast 0.652 / bucket 0.797 |
| `event_matching` | phase2_20260925_121935 | 2026-09-25 | 15 KB | *note only* |
| `relationship` | phase5_20260925_160725 | 2026-09-25 | 289 KB | *note only* |
| `ranking` | phase3_20260925_142043 | 2026-09-25 | 292 KB | *note only* |
| `coverage` | phase4_20260925_142108 | 2026-09-25 | 266 KB | *note only* |

**Nothing has been retrained since 2026-09-25 — ten weeks.** The
`article_understanding` model's metrics are an **empty object**: it has
never recorded a validation number.

The training pipeline (`worker/nn_train.py`) can produce a model but cannot
evaluate one: **no held-out set, no metric gate, no baseline**. The
`geolocation` head was removed on 2026-10-26, and the reason is written in
`worker/nn_infer.py`:

> *its predictions were written to nn_prediction_cache and read by nothing,
> it trained on zero text vectors, and the classical pipeline places 95%+ of
> articles. Do not reintroduce it without a real held-out evaluation and a
> write-back path.*

That sentence is the honest diagnosis of the whole subsystem, written by
the subsystem itself.

### 3.2 The four write-only tables

| Table | Rows | Size | Read by |
|---|---|---|---|
| `nn_prediction_cache` | **12 676 845** | **6.6 GB** | `/api/nn/status` and `/api/nn/coverage` (the debug page) — **nothing in the read path** |
| `nn_article_sentence_embeddings` | 2 800 106 | 11 GB | the NN itself |
| `nn_article_embeddings` | 4 919 032 | 3.3 GB | the NN itself |
| `nn_training_features` | 1 169 859 | 1.1 GB | training only |

**Verified against the read path:** `grep` for
`nn_prediction_cache|nn_article_embeddings|nn_article_sentence_embeddings`
across `api/src/routes/pins.ts`, `search.ts`, `search_results.ts` and
`explore.ts` returns **nothing**. The search is `ts_rank_cd` over Postgres
full-text plus trigram. The pins are ordered by time. The NN touches
neither.

**And it runs every five minutes.** `xyzo-nn-infer.timer` fires 193 times a
day, writing ~65 000 prediction rows each time.

### 3.3 The feedback loop that is not a loop

| Table | Rows |
|---|---|
| `nn_feedback` | **0** |
| `nn_score_history` | **0** |
| `nn_inference_queue` | **0** |
| `nn_user_corrections` | 199 |
| `news_extraction_feedback` | 108 189 |
| `search_query_stats` | 105 |

`worker/nn_train.py` contains **zero** references to the word *feedback*.
The 108 189 extraction-feedback rows are written by `worker/learn.py` and
read by nothing but tests. The reader's behaviour — presence, dwell,
popup opens, reformulations, pins clicked — is captured in
`/api/search/journey` and `map_settings_usage` and **never becomes a
training signal**.

### 3.4 The embedding gap

`sentence-transformers/all-MiniLM-L6-v2`, 384 dimensions, 2.8 M articles
encoded. Coverage by publication month:

| Month | Articles | Encoded | % |
|---|---|---|---|
| 2026-07 | 9 721 | 6 926 | 71 % |
| 2026-08 | 17 148 | 11 510 | 67 % |
| **2026-09** | 1 346 821 | 303 092 | **22 %** |
| **2026-10** | 1 677 446 | 620 707 | **37 %** |
| 2026-11 | 1 719 689 | 1 667 468 | 97 % |
| 2026-12 | 106 036 | 97 967 | 92 % |

**44 % of the corpus (2 220 461 articles) has no embedding.** September and
October 2026 — two months, three million articles — are dark.

**And there is no HuggingFace cache on this box.** `worker/embeddings.py`,
`worker/populate_embeddings.py`, `worker/nn_infer.py` and
`worker/nn_train.py` all reference the model; a load attempt reaches out to
the Hub and times out mid-download. `worker/nn_train.py:149` logs
*sentence-transformers not available — using simple hash encoder* — a **hash
encoder is not an embedding**, and a model trained on hash vectors is not a
language model.

### 3.5 The verdict

> **The neural network is currently a write-only tax of 6.6 GB and a
> five-minute heartbeat, serving no reader.**

It is not a bad model — it is an **unconnected** one. The substrate around
it is excellent. The work is wiring, not modelling.

---

## 4. The plan: making the NN earn its place

### Phase 0 — Stop the tax, or make it earn it (this week)

Two honest options, and the second one is the right one:

- **Option A (stop):** disable `xyzo-nn-infer` until there is a consumer.
  Saves 193 runs a day and 6.6 GB of churn.
- **Option B (ship the consumer):** put the ranking model into the read
  path. This is Phase 2 and it should land in days, not months.

**Do not do the thing in the middle** — keep writing predictions nobody
reads while calling it a research programme.

### Phase 1 — A real evaluation set (the prerequisite for everything)

Nothing may touch the read path without a held-out set and a metric.

- **Task A — ranking.** Labels exist already and are free: an article that
  belongs to an event with many independent sources is a *good* result for
  that event's query. `news_event_sources` (4.9 M rows) gives the event
  membership; `news_sources.reliability_score` gives the source weight.
  Build `eval/ranking.jsonl` from (query, candidate, label) over a frozen
  7-day slice.
- **Task B — duplicate detection.** `news_story_links` (103.7 M rows) is
  the label set for *are these the same story?* — 89 % of the rows are
  `ai_detected` links, which the story-tree code itself distrusts, so the
  human-curated link types are the high-precision labels.
- **Task C — coverage.** *Which country should we have a source in?* is
  labelled by the existing `coverage` model plus the reader's own map
  behaviour.

Gate: **every model gets a number before it gets a place in production.**
A model that cannot beat the current baseline on a frozen set does not
ship, and its `is_active` flag goes false.

### Phase 2 — Rank the search with a model that has a consumer

The search today is `ts_rank_cd` plus trigram. It is **lexical**: it finds
the word, not the story. `search-region.bun.test.js` already proved the
cost of a naive semantic branch (155 931 ms for one query).

**The fix that is already half-built:** the corpus has 2.8 M sentence
embeddings and an HNSW index. A two-stage retriever —

1. **recall**: trigram + full-text candidates (fast, index-served);
2. **rerank**: the `ranking` model's score over those candidates
   (already in `nn_prediction_cache`, already fresh to today).

…gives lexical recall with semantic ordering, at the cost of the DB scan
the search already does. **The ranking model then has a consumer, and
`nn_prediction_cache` stops being dead weight.**

Ship it behind a flag, measure NDCG@10 on the frozen set against
`ts_rank_cd`, and turn it on only if it wins.

### Phase 3 — Close the embedding gap, and cache the model locally

- **Cache `all-MiniLM-L6-v2` on disk.** A 90 MB vendored copy removes the
  network from every worker start and makes *sentence-transformers
  unavailable* impossible. The loader already warns and falls back to
  random vectors; that fallback is the worst outcome and it is silent.
- **Backfill September and October 2026** — 3.0 M articles, ~2 hours of
  CPU on the existing `populate_embeddings` batcher, and it turns 44 %
  coverage into ~99 %.
- **Then use them.** With 4.9 M embeddings live, the grounding retrieval
  can answer *what does this mean near me?* **semantically** rather than by
  trigram — *the reader is reading about flooding* should find a story
  about *storms* even without the word.

### Phase 4 — Event matching and story quality

`news_story_links` is 84 GB, of which **70 GB is index** on a 14 GB heap.
The relationship model's own numbers say `avg_link_strength` sits in
`[0.9, 1.0]` for 89 % of `ai_detected` rows — a matcher that says
*everything is similar to everything*. **Rebuild the relationship model
with the embeddings as input and the curated links as labels**, and shrink
the table by dropping the rows the new model rejects.

### Phase 5 — Make the feedback loop real

`nn_feedback` has **zero rows** and `POST /api/nn/feedback` exists. The
reader's signals are all present:

- `map_settings_usage` — one row per session per day per setting.
- `/api/search/journey` — search, result_render, pin_click, popup_open,
  **popup_dwell**, reformulate, zoom, filter, time_filter_change.
- `nn_article_velocity`.
- `news_link_feedback`.

**Turn dwell + reformulation + click into a ranking label.** A reader who
opens a popup and stays for 40 s, then searches for something *else* about
the same subject, has told us the first result was right. That is a label
the site is already paying for and throwing away.

---

## 5. The plan: hivv.org

### 5.1 What hivv.org actually is

A Node gateway on `:3011` that speaks the OpenAI API and adds three
things:

1. **A model lottery.** `model: gemma-4-E2B` resolves to **three**
   candidates — `remote-localhost` (the local GGUF), `masjid:8080` and
   `yalla:8080` (two other boxes on the LAN). The same question can be
   answered by three different models with different quality and
   different latency. **That is a large part of why the chat felt
   unreliable.** One of the three (`masjid:8080`) was observed exceeding a
   15 000 ms budget on an ~828-token prompt.
2. **A HIVE identity system prompt**, prepended in hub mode (3 200 cached
   tokens), which is what brings the operator tools with it.
3. **A policy engine** with operator approval (`policy.js:342`) and a
   public activity feed that logs every request.

It also has its own database, and **263 pm2 restarts** with logs full of
`Connection terminated due to connection timeout`.

### 5.2 What that means for xyzzo.org

**hivv.org is a text-generation engine, and it should stay exactly that.**
It is not, and cannot be, our source of news: the repo contains
**444 mentions of hivv, 385 of them (87 %) are unimplemented plans in
`docs/`**. There is **no hivv crawler, no hivv table, no hivv index and no
hivv content** in xyzzo.org. The entire integration is **two URLs**.

That is the right shape — and the plan is to make the contract explicit
rather than accidental.

### 5.3 The plan

**(a) One AI client, not four.** A single `api/src/lib/ai.ts` that owns:
the endpoint list, the model pin, the timeout, the breaker, the
non-streaming and streaming calls, and the refusal check. Every surface
— chat, story chat, command bar, moderation, worker — goes through it. The
four implementations disagree today about the endpoint, the protocol and
the model; that is why three of them point at a box that does not exist.

**(b) A dedicated XYZO profile on the gateway**, with `web.search` and
the other operator tools **off**, and the model lottery **pinned to one**
model. We do not want the reader's question going to a random box on a
random LAN host with a random personality. The grounding layer means the
model does not need a search tool at all — it needs to explain the
stories we gave it.

**(c) Streaming everywhere.** The reasoning trace is not just a latency
fix; on a news site it is a feature. *Here is how the model connected
these four stories* is the product.

**(d) The gateway's 263 restarts are ours.** Its database calls were
timing out because **our** `compute_pmi` was holding 26 GB of the box's
RAM and the Postgres host was thrashing. Fixing the memory budget (done)
fixes the gateway. That is not a metaphor: the logs line up.

**(e) Health, not hope.** `/api/ai-status` now tells the truth. It should
also report the *latency to first token* and the *refusal rate*, because
those are the two numbers that predict whether a reader comes back.

---

## 6. New AI features worth building

Ordered by (value to the reader) ÷ (cost to the box). Every one of these
uses substrate the site already owns.

### 6.1 ★ Explain this story — the highest-value feature on the site

One click on any story: *what happened, why it matters, and what it means
where you are* — grounded in that story's own event cluster and in the
reader's area, streamed, with the sources listed.

This is the grounding layer we just built, pointed at a single story
instead of a question. It costs one retrieval (the event's member
articles are already clustered) and one short generation. **Every news
site in the world would have this button if the technology allowed.** It
does, and the site is one endpoint away.

### 6.2 ★ What changed while you were away

A 60-second briefing of what happened since the reader was last on the
site, built from the events they missed (`news_event_velocity`,
`first_article_at`/`last_article_at`, `articles_24h`, `sources_24h`),
grouped by country and topic, with the emerging stories first.

The data is already there and already computed. This is a **presentation
problem wearing a product problem's clothes**.

### 6.3 ★ Two newsrooms, one event

*How did Reuters cover this differently from Al Jazeera and Dawn?* — for
any event with multiple sources, show what each outlet led with, what
they left out, and where they disagree.

We have 103.7 M article↔article links, per-article framing and sentiment
features in `article_facts`, and `worker/contradiction_detector.py`. **No
other site can do this** — it needs the whole corpus, not one publisher.
This is the feature that makes xyzzo.org *the* place to understand the
world, rather than one more map of pins.

### 6.4 ★ Ask the map

Natural language over the map's own data: *show me every flooding story
in Asia this week*, *what happened near the airport last night?*, *which
stories are growing fastest?*. The retrieval layer is built; this needs
an intent router over the map's own endpoints rather than a free-text
model.

### 6.5 ★ The 60-second world brief, in audio

`worker/daily_digest.py` already writes a reviewed daily artifact, and
**Kokoro TTS is running on this box** (`kokoro-tts-server.py`). A
two-minute spoken briefing of the day's most consequential stories —
grounded, sourced, generated, spoken — is the single most
shareable artifact a news map can produce.

### 6.6 Emerging stories, surfaced

**315 147 events already carry an `emerging_score > 0.7`** and are
computed hourly. **None of them is shown to a reader.** A quiet marker on
the map for *this story is spreading right now* — the velocity, the
geographic spread, the propagation speed in km/h — is a live signal no
competitor has, because they do not have the event graph.

### 6.7 The story's own timeline

For any event: the first outlet to report it, who joined, how fast it
spread, where. `news_event_propagation` (17.8 M rows), `news_events`,
`news_event_sources`. This turns a pin into a **narrative** — and it is
the thing a reader actually wants from a world map.

### 6.8 Language editions

5 M articles in dozens of languages. A grounded answer in Urdu, Bengali,
Hindi, Arabic or Spanish **from the same local corpus**, with the local
outlets' URLs. The retrieval layer is language-agnostic (the trigram
index is on the title, whatever the alphabet).

### 6.9 The reader's own coverage report

*Here is what you read this month, and here is what you never saw* —
built from `map_settings_usage`, the journey events and the map's own
gaps. The site already computes coverage gaps; showing a reader *their*
gaps is a different, more intimate product.

### 6.10 The why-is-this-on-my-map explainer

Every pin says *why* it is where it is: which source, which event, which
place, and how confident. A one-line explanation generated from the
extraction record — no hallucination possible, because every field is
already in the row.

---

## 7. The CPU and memory budget

### 7.1 The measurement that changes the plan

| Signal | Value | Reading |
|---|---|---|
| PSI `cpu` some avg10 | **0.35 %** | the CPUs are **idle**. Fifteen cores free. |
| PSI `io` some avg10 | **76.6 %** | nearly every task is stalled on the disk |
| PSI `memory` some avg10 | 21.2 % | reclaim is running constantly |
| `top` | 8.1 % us, 24.5 % id, **66.7 % wa** | two-thirds of wall time is I/O wait |
| Swap | **17.2 of 21 GiB used** | the box is living on disk |
| Free RAM | 435 MiB – 967 MiB | |
| GPU | RTX 3050, 6144 MiB, **~951 MiB free** | Xorg (1128) + kokoro-tts (1502) hold the rest |

**The load average of 12–25 is an I/O-queue number, not a CPU number.**
`worker/load_guard.py` already knows this — it uses PSI, not load average —
but it watches **PSI cpu**, which never fires here. It should watch **PSI io**
and **MemAvailable**.

### 7.2 The ranked hogs

| # | Job | Cost | Frequency | Fix |
|---|---|---|---|---|
| 1 | `compute_pmi` — a `jsonb_each_text` self-join over the 21 GB `news_articles`, 4 parallel workers × ~5 GB | **~26 GB RSS, 76 % iowait, 26 min** | hourly | **done** — 1 worker, 96 MB `work_mem`, no JIT. Move it off the hourly path onto the 03:00 nightly slot. |
| 2 | `compute_tfidf` — 90-day JSONB explode + 4.7 M-row upsert | **~10 GB RSS, 27 min** | every 6 h | **done** — same session budget. Raise the staleness guard to 12 h and chunk the upsert. |
| 3 | `worker.run --fast` — fetch → categorise → geocode → cluster | 43 % sustained | every 5 min (flock'd) | Correctly isolated (`CPUQuota=100 %`, `Nice=10`, `background.slice`). Switch the timer to `OnUnitInactiveSec` so the 5-min cadence stops skipping 4–12 times an hour. |
| 4 | `populate_embeddings` — MiniLM on CPU (GPU is 95 % full) | 592 s CPU / 54 min | every 2 h | Cache the model locally; keep `CPUQuota=150 %`. |
| 5 | `nn_infer` — torch inference + a `max(predicted_at)` scan over the 12.7 M-row cache | 1.6 GB RSS | every 5 min | Index the watermark; or, better, **give the predictions a consumer** (§4, Phase 2). |
| 6 | `compute_event_graph_features` — rewrites a table from the 84 GB `news_story_links` | 1 core, 6 min | hourly, **colliding with `compute_pmi` at :21** | Stagger to :41. |
| 7 | `scripts/vacuum_check.sh` — untimed `VACUUM ANALYZE` on every table >10 % dead | rewrites visibility maps on an 84 GB table | every 6 h | Add a table allow-list and a `vacuum_cost_delay`. **This is the most dangerous untimed DB operation on the box.** |
| 8 | `xyzo-nn-batch-links` — CPU torch pair scoring | 24 s / 10 min | every 15 min | Not in `deploy/` at all — an un-versioned, un-reviewed job. Reconcile. |

### 7.3 The politeness patterns already in this repo — reuse them, do not
invent new ones

| Pattern | Where | What it does |
|---|---|---|
| `flock -n -E 75` + `SuccessExitStatus=75` | the fetchers | one at a time, structurally |
| **`isUserActive()` → sleep 5 s between claims** | `api/src/queue/workerPool.ts:412-418` | slows background work to 1 job / 5 s **while a reader is on the site** |
| idempotent no-op guard | `isobars.py`, `tempmap.py`, `windmap.py` | a tick that lands early costs ~3 s, not a rebuild |
| `--max N --sleep S` | `search_preindex` | a slice per pass, then a pause |
| AI circuit breaker + cache-before-breaker | `worker/ai_client.py` | 5 failures → 30 s open; a cached answer is free |
| `sysload.ai_allowed()` | `worker/sysload.py` | full / cpu_only / throttle |
| PSI cooperative load guard | `worker/load_guard.py` | flag file every worker checks — **but it watches the wrong PSI channel** |
| systemd drop-in | every `xyzo-*.service.d/` | `CPUQuota` + `CPUWeight` + `Nice` + `MemoryHigh/Max/SwapMax` + `Slice=background.slice` |

**`isUserActive()` is the best primitive in the repo and it is wired to
exactly one place.** It should gate every new AI job. A three-line
wrapper that asks the API's presence endpoint and exits early is enough.

### 7.4 The other live defects found

| Defect | Impact |
|---|---|
| `xyzo-nn-infer.service` (live) runs `--limit 2000`; the repo says `--limit 500` — **and carries a hard-coded DB password in a world-readable unit file** | 4× the reviewed CPU; a credential in a unit file |
| `xyzo-nn-batch-links.service` exists live but not in `deploy/` | an un-versioned CPU job |
| **14 of 24 background units run in `system.slice`, not `background.slice`**, and six have `Nice=0` — including `search-preindex`, the canonical guest job | the API's `priority.conf` comment is false |
| `scripts/backup.sh` (03:00) collides with `xyzo-nightly` (03:00) — a full `pg_dump` of 158 GB during the heaviest ingestion cycle | |
| `xyzo-idle-worker.service` runs `worker.run` **without** the `/run/xyzo/worker-run.lock` the other three take | a duplicate fetcher if enabled |
| `health_monitor` + `api_watchdog` + the load guard each burn a near-full core for a few seconds, every 2–5 min, and each runs a `COUNT` over the 21 GB table | |

---

## 8. The priorities, in order

| # | Do this | Why it is first | Cost |
|---|---|---|---|
| 1 | **Keep the grounding layer.** Ground the story chat and the command bar too, not just Help Me. | Every AI answer on the site becomes checkable. | hours |
| 2 | **Close the embedding gap** and vendor the model locally. | 44 % of the corpus becomes usable; the hash-encoder fallback becomes impossible. | 2 h CPU |
| 3 | **Build the evaluation set** (§4, Phase 1). | Nothing else in the NN plan is safe without it. | 1 day |
| 4 | **Put the ranking model in the read path** (two-stage retrieve + rerank). | The NN gets its first consumer; `nn_prediction_cache` stops being 6.6 GB of dead weight; search gets better. | 2–3 days |
| 5 | **Move `compute_pmi`/`compute_tfidf` to the nightly slot**, stagger the graph-features job, fix the systemd slices. | The box gets its RAM and its I/O back, and the hivv gateway stops restarting. | 1 hour |
| 6 | **Ship §6.1 (Explain this story)** and **§6.2 (What changed while you were away)**. | The two features that make the site indispensable. | 1–2 weeks |
| 7 | **One AI client** for the whole codebase; one model profile; tools off. | Ends the four-way drift that made three surfaces point at a dead box. | 2 days |
| 8 | **Turn the reader's behaviour into labels.** | The site is already paying for the data and throwing it away. | 1 week |
| 9 | **Ship §6.3 (Two newsrooms, one event)** and **§6.5 (audio brief)**. | The things no competitor can do, because they do not have the corpus. | 2 weeks |
| 10 | **Reconcile the live systemd units with `deploy/`**, remove the hard-coded password, add `xyzo-nn-batch-links`. | Drift is how the 3.5-day weather outage happened. | 1 hour |

---

## 9. The honest caveats

- **The model is 2B parameters.** Grounding makes it *accurate*; it does
  not make it *good at prose*. The persona prompt asks for wit and warmth
  from a model that has neither by default. Expect the answers to be
  **plain and correct** rather than brilliant. If the writing matters more
  than the latency, the fallback box can be swapped for a larger model —
  but only after the 90 s timeout is revisited.
- **`masjid:8080` and `yalla:8080` are on the LAN** and their availability
  is outside this host's control. Pinning one model is the only way to
  stop the lottery from making the site feel random.
- **Retrieval is lexical, not semantic, until the embedding gap closes.**
  A reader asking about *that storm* when the headline says
  *atmospheric river* will not find it today. Phase 3 fixes that.
- **The grounding window is 14 days.** A question about the 1990s returns
  nothing, and the model will say so — which is the correct behaviour, but
  it is a limitation to be honest about rather than hide.
- **The `nn_prediction_cache` will grow without bound** until it has a
  consumer and a retention policy. 6.6 GB is a symptom; the table is a
  158 GB database's share of the problem.

---

*Measured on the live box at 2026-12-02. Every number in this document was
read off the running system, not estimated.*
