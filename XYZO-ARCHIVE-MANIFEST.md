# XYZO — code archive

**Created:** 2026-12-02 · **Refreshed:** 2026-12-03
**Source:** /var/www/vhosts/xyzo.org (working tree, branch `publish`)

**This refresh (2026-12-03):** 3 365 files, 317 MB, `testzip` clean.
Added since the first archive — T6.9 the placement explainer, T6.5 the
spreading badge off `news_event_velocity`, `unit_score()` (the helper
nine tests had imported for nineteen days without it existing), the load
guard's io channel, `deploy/xyzo-nn-infer.{service,timer}` plus four
other units that had no version-controlled copy, `worker/model_paths.py`
and the `compute_pmi` staleness guard. Removed: the root-level
`xyzo-nn-infer.service` / `.timer`, which had drifted from the repo and
carried the database password in plaintext — `deploy/` is the copy now.

Regenerate with the file list `git ls-files -co --exclude-standard` plus
`data/nn_models/` and `data/weather_archive/` (gitignored but part of the
artefact), `.git` excluded.

**NOT in here, deliberately:** `worker/data/models/` — the two vendored
encoding encoders from T3.1 (88 MB MiniLM + 254 MB distilbert). They are
a *dependency*, not the artefact: `.gitignore` carries the one-line
`cp -rL ~/.cache/huggingface/...` command that populates them, and
`worker/model_paths.py` RAISES if they are absent rather than falling back
to a hash encoder that changes every run. Shipping 342 MB of third-party
weights inside a code archive would bury the code they exist to serve.

## What is in here

- Every source file the repository tracks, PLUS every untracked file that
  is not ignored by `.gitignore` — so this is the **working tree**, not a
  snapshot of the last commit. Uncommitted work from earlier sessions is
  included.
- `data/nn_models/` — the trained neural-network artifacts (the `article_understanding`
  DistilBERT checkpoint is 127 MB). They are gitignored, but they are the
  subject of the review, so they travel with it.
- `data/weather_archive/` — the time-machine weather fields (42 MB), also
  gitignored.
- `.git/` is **excluded** (3.3 GB) — this is a code archive, not a clone.
- The generated tile pyramids, the Postgres backups, the logs and
  `node_modules` are excluded.

## READ THIS FIRST

**`docs/AI_NN_HIVV_REVIEW_2026-12-02.md`** — the full review and the plan:

1. The **Help Me** chat was answering with the operator's CLI instruction
   (`hivv approve G_…`) because Caddy's `X-Forwarded-For` flipped the
   hivv.org gateway into hub mode and the policy engine parked the model's
   web search as an operator approval. One header; fixed and verified.
2. The **neural network is a write-only tax** — 12 676 845 prediction rows
   (6.6 GB) every five minutes into a table nothing in the read path reads,
   a feedback table with zero rows, 44 % of the corpus with no embedding,
   and nothing retrained since 2026-09-25.
3. The **CPU problem is not CPU** — PSI cpu is 0.35 % stalled and the box
   is at 66 % iowait with 17 GiB of swap, because one SQL query allocated
   ~26 GB every hour. The same thrash is why the hivv.org AI gateway had
   restarted 263 times.
4. The site **already owns the answer** — 5.0 M articles, 1.34 M events,
   103.7 M story links, 2.8 M embeddings, 315 k emerging stories — and the
   AI surfaces were not using any of it.

## What was changed in the same session

| Area | Change |
|---|---|
| Help Me | Grounded in the site's own news index (`api/src/lib/grounding.ts`), streamed end to end, with a clickable source strip. |
| AI routing | `XYZO_AI_PRIMARY_URL` → the direct localhost hop (no `X-Forwarded-For`, no operator tools). |
| Weather | Five overlays that had been dead for 3.5 days (a 3-tuple returned and five callers unpacking 2). |
| Memory | `compute_pmi` and `compute_tfidf` given a session budget (1 worker, 96 MB `work_mem`, no JIT). |
| Housekeeping | The dead `help-me-chat.v5.js` deleted; the system prompt's copyable examples replaced with a tone description; `/api/ai-status` told to tell the truth. |

## Tests at the time of archiving

- `bun test public_html/tests/*.bun.test.js` — **2037 pass, 0 fail**
- `bun test api/tests/ai-grounding.test.ts api/tests/ai-chat.test.ts` — **14 pass, 0 fail**
- `pytest worker/tests/ -k 'pmi or tfidf or isobar or tempmap or windmap'` — **151 pass**

## THE PLAN (read this second)

`docs/XYZO_PLAN_2026-12-02.md` — seven phases, a task per item with an
acceptance criterion, the measured 20 % hivv.org budget, and an explicit
list of what is NOT being done and why.

- **Phase 0 — Guardrails** (one day): drop our operator privileges on the
  gateway, pin the model to one node, one AI client instead of four, a daily
  token meter that enforces the 20 % ceiling, and trim the duplicated
  client-side story block.
- **Phase 1 — Make the NN trainable**: write the ranking label (23 features,
  no label — the trainer skips every time), schedule the trainer (nothing
  runs it), build a frozen eval set with a baseline.
- **Phase 2 — Give the NN a consumer**: rerank the search with the model
  whose predictions already sit in a 6.6 GB table nobody reads.
- **Phase 3 — Close the embedding gap**: vendor MiniLM (no HF cache on this
  host, so it silently falls back to a hash encoder), backfill 3.0 M
  articles, make the grounding semantic.
- **Phase 4 — The feedback loop**: the labels are already computed and thrown
  away; dwell and reformulation are free labels.
- **Phase 5 — The hivv protocol, trimmed**: the 14 832-line plan set names
  four tables, twelve columns and three Postgres roles that do not exist,
  and Plan A would duplicate the two tier classifiers that already agree.
  Ship the shared facts log, the two humanity metrics that are ALREADY
  computable, and the parts of the control plane we actually lack.
- **Phase 6 — The reader features**: five of the ten need **zero** model
  calls; the other five are cached per story or batched per day.

Total: ~12–15 days, inside the 20 % budget.
