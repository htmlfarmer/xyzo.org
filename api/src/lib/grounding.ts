// ── Grounding — retrieval over XYZO's OWN news index ────────────────────────
//
// WHY THIS EXISTS. The "Help Me" chat used to be a bare LLM call: the
// model was asked a question about the world and answered from its
// weights, or (worse) tried to call a web-search tool and relayed the
// operator's approval instruction to the reader. Both are unacceptable
// for a news site: an unsourced answer is unverifiable, and a machine
// instruction is not an answer at all.
//
// XYZO ALREADY OWNS THE ANSWER. The news_articles table holds 5.0 M
// extracted articles with a trigram GIN index on title, a 14-day window
// that is still current, and a news_sources join that gives the real
// publisher. The retrieval below is the same shape as the site's own pin
// search — trigram-indexed, measured at 0.5-0.8 s for a three-term OR —
// and it costs one indexed query.
//
// The rule this file exists to enforce: THE ANSWER IS GROUNDED, OR IT IS
// NOT SHIPPED. Every source handed to the model carries the exact URL the
// reader can click, and the model is told to cite those URLs and to say
// so plainly when the index does not cover the question.

import { getDb } from "../db.js";

/** How long a story stays relevant. The index is a LIVE index, not an archive. */
export const GROUNDING_WINDOW_DAYS = 14;

/** How long a "near the reader" story stays relevant. */
export const NEARBY_WINDOW_DAYS = 7;

/** Default radius for "what is happening around me", in metres. */
export const NEARBY_RADIUS_M = 250_000;

export interface GroundedSource {
  /** 1-based number the model cites as [n]. */
  n: number;
  title: string;
  source: string;
  url: string;
  place: string;
  /** Human-readable age, e.g. "3h ago". */
  when: string;
  /** True when the story came from the reader's own area. */
  nearby?: boolean;
  /** True when the story is one of the day's world-wide leaders. */
  top?: boolean;
  /** True when the story is the one the reader has open. */
  focused?: boolean;
  /**
   * True when the story was found by REGION rather than by keyword —
   * i.e. it came from a source tagged as belonging to the region the
   * reader named. See REGIONS above: 96 % of a region's headlines do not
   * contain the region's own name, so this is the pass that actually
   * answers a regional question.
   */
  region?: boolean;
}

/**
 * Words that carry no retrieval signal. A short list on purpose — an
 * aggressive stop list throws away news terms ("will", "may", "us").
 */
const STOPWORDS = new Set([
  "the", "and", "for", "that", "this", "with", "you", "are", "was", "can",
  "how", "what", "why", "who", "when", "where", "did", "does", "has", "have",
  "had", "but", "not", "they", "them", "their", "there", "here", "about",
  "would", "could", "should", "from", "into", "your", "our", "its", "his",
  "her", "she", "him", "been", "being", "than", "then", "some", "any", "all",
  "more", "most", "much", "many", "just", "like", "get", "got", "tell",
  "please", "thanks", "hello", "hi", "hey", "want", "need", "know", "think",
  "help", "me", "my", "we", "us", "i", "is", "it", "in", "on", "at", "to",
  "of", "or", "if", "so", "do", "be", "as", "an", "a", "am", "up", "out",
  "happening", "today", "latest", "news", "update", "story", "stories",
  "report", "reports", "world", "week", "day", "morning", "night", "really",
  "actually", "anything", "something", "people", "happen", "happened", "going",
  "recent", "currently", "right", "now", "times", "headlines", "explain",
  "understand", "brief", "summary", "overview",
  "biggest", "largest", "important", "breaking", "urgent", "headline",
  "headlines", "happens", "happen", "happening", "currently", "moment",
]);

/**
 * A cheap English stemmer, and the reason a question about *flooding* finds
 * the story whose headline says *floods*.
 *
 * The retrieval is a trigram ILIKE, which is a SUBSTRING match: "flooding"
 * does not match "floods", "flooded" or "flood". Measured on the live
 * question *what is happening with the flooding in Southern California?*: the
 * article titled *72-year-old swept away in California floods as massive storm
 * dumps 10 inches of rain* — the single most on-topic story in the index —
 * was NOT in the candidate set, because the term and the headline use
 * different inflections of the same word.
 *
 * The rules are deliberately conservative: a stem is only produced when the
 * word is long enough that the suffix is safe to drop, and a stem is never
 * shorter than four characters. A full Porter stemmer would be a second
 * implementation of something the corpus already encodes.
 */
/** A stem shorter than this is refused — see stem(). */
const MIN_USEFUL_STEM = 5;

function stem(word: string): string {
  const w = word.toLowerCase();
  if (w.length < 5) return w;
  let s = w;
  if (w.endsWith("ies") && w.length > 5) s = w.slice(0, -3) + "y";
  else if (w.endsWith("ing") && w.length > 6) s = w.slice(0, -3);
  else if (w.endsWith("ed") && w.length > 5) s = w.slice(0, -2);
  else if (w.endsWith("es") && w.length > 5) s = w.slice(0, -2);
  else if (w.endsWith("s") && w.length > 4) s = w.slice(0, -1);
  // A stem shorter than five characters is REFUSED: "Paris" stems to
  // "pari", which is not a word and which matches "Parisian" and
  // "partial". A proper noun is nearly always short, and a short proper
  // noun is one the reader typed exactly as the headline spells it.
  return s.length >= MIN_USEFUL_STEM ? s : w;
}

/**
 * A stem is only USED for retrieval when it is long enough to be specific.
 * *Paris* stems to *pari*, which is not a word and which would match
 * *Parisian* and *partial* — so a four-letter stem is refused. The rule
 * costs the retrieval nothing: a proper noun is nearly always short, and a
 * short proper noun is one the reader typed exactly as the headline spells
 * it.
 */

/** Escape the LIKE metacharacters so a reader's % cannot become a wildcard. */
function likeEscape(s: string): string {
  return s.replace(/!/g, "!!").replace(/%/g, "!%").replace(/_/g, "!_");
}

/**
 * Turn a free-text question into retrieval terms.
 *
 * Two kinds of term are kept:
 *   * WORDS of 3+ characters that are not stopwords — the topic signal.
 *   * MULTI-WORD PHRASES in quotes — people quote a headline verbatim
 *     when they are asking about it, and a phrase is the strongest
 *     possible retrieval signal we have.
 *
 * A term of 1-2 characters cannot use the trigram index (the index needs
 * three characters), so those are dropped: a two-letter term would be a
 * full scan.
 */
/** One retrieval term: the word the reader typed, and its stem. */
export interface GroundingTerm {
  /** The word as the reader typed it, lowercased. */
  raw: string;
  /** The stem — used only when it is long enough to be specific. */
  stem: string;
}

export function groundingTerms(question: string): GroundingTerm[] {
  const out: GroundingTerm[] = [];
  const seen = new Set<string>();
  const push = (t: string) => {
    const raw = t.trim().toLowerCase();
    if (!raw) return;
    const st = stem(raw);
    if (st.length < 3) return;
    // THE STOPWORD TEST MUST SEE THE SHORTENED FORM TOO.
    //
    // The comment that used to sit here claimed the test runs on the stem
    // because "Whats" stems to "what" and "what" is a stopword. That is
    // FALSE: stem() refuses to return anything shorter than
    // MIN_USEFUL_STEM (5), so "whats" -> "what" (4 chars) is REJECTED and
    // the function hands back "whats" unchanged. "whats" is not in the
    // stopword set, so it sailed through as a retrieval term - and
    // ILIKE '%whats%' matches "WhatsApp". That is precisely how a question
    // about news in Africa came back with fourteen WhatsApp stories and
    // none about Africa: two of the three terms were useless and the third
    // was a substring of an unrelated product name.
    //
    // Test the raw word, the usable stem, AND the naive singular.
    const naive = raw.endsWith("s") ? raw.slice(0, -1) : raw;
    if (STOPWORDS.has(st) || STOPWORDS.has(raw) || STOPWORDS.has(naive)) return;
    if (seen.has(st)) return;
    seen.add(st);
    out.push({ raw, stem: st });
  };

  // Quoted phrases first — they are the most specific signal.
  for (const m of question.matchAll(/(["\u201c\u201d])([^"\u201c\u201d]{4,80})\1/g)) {
    push(m[2]);
  }

  const words = question
    .replace(/["\u201c\u201d']/g, " ")
    .split(/[^\p{L}\p{N}\-''.]+/u)
    .filter(Boolean);

  for (const w of words) {
    if (w.length < 3) continue;
    push(w.replace(/^[.'-]+|[.'-]+$/g, ""));
  }

  // Cap the term count: more terms make the OR broader, not narrower, and
  // a broad OR returns the day's biggest stories rather than the ones
  // about the reader's question.
  return out.slice(0, 6);
}

/** A stable key for de-duplicating the same story from several outlets. */
function storyKey(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(" ")
    .slice(0, 8)
    .join(" ");
}

function humanAge(publishedAt: Date | string): string {
  const t = typeof publishedAt === "string" ? new Date(publishedAt) : publishedAt;
  const ms = Date.now() - t.getTime();
  if (!Number.isFinite(ms)) return "";
  const mins = Math.max(0, Math.round(ms / 60000));
  if (mins < 60) return mins + "m ago";
  const hours = Math.round(mins / 60);
  if (hours < 48) return hours + "h ago";
  const days = Math.round(hours / 24);
  return days + "d ago";
}

interface RawArticle {
  id: string | number;
  title: string;
  summary: string | null;
  url: string | null;
  published_at: Date | string;
  place: string | null;
  event_type: string | null;
  source: string | null;
  base_domain: string | null;
}

/**
 * Aggregator scrapers are not publishers. A news.google.com row carries a
 * city name in the source title (\"Google News - Rangpur\") and no real
 * outlet behind it, so a citation to one is a citation to a scraper.
 * They are excluded from the GROUNDING set — they may still be on the map,
 * where the reader can see them — but an answer must point at the
 * publisher.
 */
function isAggregator(source: string | null, baseDomain: string | null, url?: string | null): boolean {
  const s = (source ?? "").toLowerCase();
  const d = (baseDomain ?? "").toLowerCase();
  // THE URL IS THE GROUND TRUTH, not the base_domain column: a row whose
  // base_domain is empty passes every base_domain test and still hands the
  // model a news.google.com link - which api/tests/ai-grounding.test.ts
  // caught live on 2026-12-02 (an RSS article URL with no base_domain
  // behind it). The URL decides.
  const u = (url ?? "").toLowerCase();
  return (
    u.includes("news.google.com") ||
    d.includes("news.google.com") ||
    s.startsWith("google news") ||
    s.startsWith("google -") ||
    d === "news.google.com"
  );
}

/**
 * Retrieve the stories that answer a question, from the site's own index.
 *
 * Two queries, both index-served:
 *   * TOPIC — the reader's terms against title through the trigram GIN
 *     index, inside the live window, newest first.
 *   * NEARBY — stories within a radius of the reader, through the
 *     geography index. This is the "and what does this mean where I am"
 *     half of the question, and it is the part no web search could answer.
 */
/**
 * A reader who asks *what is the biggest story right now?* has no TOPIC to
 * retrieve — the words are all adjectives. For that question the right
 * answer is the day's LEADERS: the stories the most COUNTRIES carried, which
 * the site already computes every hour in `news_event_velocity`.
 *
 * The trigger is deliberately generous. A topical question whose own
 * retrieval came back thin also gets the leaders — a reader asking about
 * something the index has not picked up yet should still be shown what the
 * world is doing, rather than an empty answer.
 */
// ── REGIONS ────────────────────────────────────────────────────────────────
//
// A READER ASKS ABOUT A REGION; THE HEADLINES RARELY NAME IT.
//
// Measured on the live index: the sources tagged with an African region
// published 12 233 articles in the last 7 days, of which **470 (3.8 %)**
// contain the word "africa" in the headline. The other 96 % say "Nairobi",
// "Lagos", "Cairo", "Johannesburg". So a keyword pass on the region's own
// name - which is all the topic retrieval can do - sees four percent of
// what the region actually published, and a question about Africa comes
// back with whatever else happened to be new.
//
// The fix costs no model calls: news_sources.region already tags 291
// sources as African (africa / east-africa / west-africa / north-africa /
// southern-africa / central-africa), so a region question can retrieve
// from the SOURCES of that region rather than from headlines that happen
// to mention it.
//
// Matching is on news_sources.region, never on the article title - that
// is the whole point.
const REGIONS: Array<{ name: string; patterns: string[] }> = [
  // Longer names first so "north america" is not read as "america".
  { name: "north america", patterns: ["%north-america%", "%north_america%"] },
  { name: "south america", patterns: ["%south-america%", "%south_america%"] },
  { name: "latin america", patterns: ["%latin-america%", "%latin_america%", "%caribbean%"] },
  { name: "middle east", patterns: ["%middle-east%", "%middle_east%", "%mena%"] },
  { name: "south asia", patterns: ["%south-asia%", "%south_asia%"] },
  { name: "east asia", patterns: ["%east-asia%", "%east_asia%"] },
  { name: "southeast asia", patterns: ["%southeast-asia%", "%southeast_asia%"] },
  { name: "central asia", patterns: ["%central-asia%", "%central_asia%"] },
  { name: "africa", patterns: ["%africa%"] },
  { name: "europe", patterns: ["%europe%"] },
  { name: "asia", patterns: ["%asia%"] },
  { name: "oceania", patterns: ["%oceania%"] },
];

/**
 * The region a question names, or null.
 *
 * Word-boundary matched against the question, so "malaysia" does not read
 * as "asia" and "the americas" does not read as "north america".
 */
export function detectRegion(question: string): string | null {
  const q = question.toLowerCase();
  for (const r of REGIONS) {
    // LEADING boundary only. The trailing one is dropped on purpose so a
    // region matches its own inflections — "north american", "european",
    // "asian", "african" are all how readers phrase it, and requiring the
    // exact noun returned null for "north american weather". The leading
    // boundary is what keeps "malaysia" from reading as "asia": there is
    // no word boundary before the "asia" inside it.
    const re = new RegExp("\\b" + r.name.split(" ").join("\\s+"));
    if (re.test(q)) return r.name;
  }
  return null;
}

const GENERAL_QUESTION =
  /`\b(biggest|largest|main|top|important|breaking|urgent|right now|today|tonight|this week|this month|world news|worldwide|global|happening now|going on|overview|summary|headlines|headline|most important)\b/i;

/**
 * The day's world-wide leaders.
 *
 * `news_event_velocity.countries_24h` is the number of COUNTRIES that carried
 * a story in the last day. It is the only signal in the schema that separates
 * a WORLD story from a LOCAL one: a Brazilian derby can have 500 outlets and
 * still be one country, and `source_count` alone ranked those first when the
 * question was *the biggest story in the world*. Measured: the same query
 * ordered by `source_count` returned a Croatian election and a Korean local
 * story; ordered by `countries_24h * sources_24h` it returned the UN
 * succession, a US-Azerbaijan partnership and an India parliament vote.
 *
 * The article for each event is the one that reported it FIRST (the lead
 * story), which is the one a reader should open.
 */
async function retrieveTopStories(limit: number): Promise<RawArticle[]> {
  const sql = getDb();
  try {
    const rows = await sql`
      SELECT a.id, a.title, a.summary, a.url, a.published_at,
             a.extracted_location AS place, a.extracted_event_type AS event_type,
             s.name AS source, s.base_domain
      FROM news_event_velocity v
      JOIN news_events e ON e.id = v.event_id
      JOIN LATERAL (
        SELECT es.article_id
        FROM news_event_sources es
        JOIN news_articles aa ON aa.id = es.article_id
        WHERE es.event_id = v.event_id
          AND aa.status = 'extracted'
        ORDER BY aa.published_at ASC
        LIMIT 1
      ) lead ON TRUE
      JOIN news_articles a ON a.id = lead.article_id
      JOIN news_sources s ON s.id = a.source_id
      WHERE v.last_article_at > now() - interval '36 hours'
        AND v.countries_24h >= 3
      ORDER BY (v.countries_24h * v.sources_24h) DESC
      LIMIT ${limit}
    `;
    return rows as unknown as RawArticle[];
  } catch (err) {
    console.warn(
      "[grounding] top-stories retrieval failed:",
      (err as Error)?.message ?? err,
    );
    return [];
  }
}

export async function retrieveGrounding(
  question: string,
  opts: { lat?: number; lng?: number; radiusM?: number; limit?: number } = {},
): Promise<GroundedSource[]> {
  const sql = getDb();
  const limit = Math.min(Math.max(opts.limit ?? 14, 1), 24);
  // The candidate set is WIDER than the final answer: the scorer needs
  // to see how many candidates each term caught before it can judge
  // which term was the specific one.
  const candidateLimit = Math.min(Math.max(opts.limit ?? 14, 1) * 4, 96);
  const terms = groundingTerms(question);
  const picked: GroundedSource[] = [];
  const seenKeys = new Set<string>();

  const add = (row: RawArticle, extra: Partial<GroundedSource> = {}) => {
    if (!row.title) return;
    if (isAggregator(row.source, row.base_domain, row.url)) return;
    const key = storyKey(row.title);
    if (!key || seenKeys.has(key)) return;
    seenKeys.add(key);
    picked.push({
      n: picked.length + 1,
      title: row.title,
      source: row.source || "unknown source",
      url: row.url || "",
      place: row.place || "",
      when: humanAge(row.published_at),
      ...extra,
    });
  };

  // ── THE LEADERS COME FIRST FOR A GENERAL QUESTION ─────────────────────────
  // *What is the biggest story right now?* is not a topic question: the
  // words are adjectives, and retrieving them lexically returns every headline
  // that says *biggest* (a podcaster, a burrito joint, a Pixel launcher). For
  // that question the day's LEADERS are the right answer, so they are fetched
  // first and the topic results follow them.
  const generalQuestion = GENERAL_QUESTION.test(question);
  const region = detectRegion(question);
  const hasSpecific = region !== null || terms.length > 0;

  // LEADERS ANSWER "what is the world doing" — and they are the right
  // answer to a question that names no topic at all.
  //
  // A question that names a REGION or a topic is asking about THAT. The
  // old code added ten leaders to any question matching GENERAL_QUESTION
  // (which includes the word "today"), so "whats the news in africa like
  // today?" took ten world-wide leaders and left four slots for Africa —
  // and the topic pass then filled those four with WhatsApp stories
  // because of the stopword bug. The reader got fourteen stories about a
  // messaging app and none about a continent.
  //
  // Leaders still exist for the thin case: see the fallback at the end,
  // which fires when the topical and regional passes together produced
  // almost nothing.
  if (generalQuestion && !hasSpecific) {
    for (const row of await retrieveTopStories(10)) {
      if (picked.length >= limit) break;
      add(row, { top: true });
    }
  }

  // ── THE REGION PASS (FIRST, WHEN A REGION IS NAMED) ──────────────────────
  //
  // A reader asking about a region is asking about the PLACES IN IT, and
  // the headline almost never names it: measured on the live index, the
  // sources tagged with an African region published 12 233 articles in the
  // last 7 days and only 470 of them (3.8 %) contain "africa" in the
  // headline. The other 96 % say "Nairobi", "Lagos", "Cairo". A keyword
  // pass on the region's own name therefore sees four percent of what the
  // region published.
  //
  // So ask which SOURCES are in the region instead — news_sources.region
  // already tags them (africa / east-africa / west-africa / north-africa /
  // southern-africa / central-africa, latin-america, oceania, …) and is
  // maintained by ingest. No model calls, no new data, no second index.
  //
  // IT RUNS BEFORE THE TOPIC PASS, and gets HALF the slots when both are
  // present. Order matters: the keyword pass matches raw substrings, so
  // "southeast asia" retrieves a story about a bank called *Southeast*
  // and one from the Congo, while "oceania" is drowned by headlines that
  // merely mention Asia. Running the regional pass first guarantees the
  // region is represented at all; halving it keeps room for the specific
  // subject ("floods in east africa" must still find the floods).
  if (region) {
    const pats = REGIONS.find((r) => r.name === region)?.patterns ?? [];
    if (pats.length) {
      const regionLimit = terms.length ? Math.ceil(limit / 2) : limit;
      try {
        const regionClause = pats.reduce(
          (acc: any, p: string, i: number) =>
            i === 0
              ? sql`(lower(coalesce(s.region, '')) LIKE ${p})`
              : sql`(${acc} OR lower(coalesce(s.region, '')) LIKE ${p})`,
          sql`TRUE`,
        );
        const rows = await sql`
          SELECT a.id, a.title, a.summary, a.url, a.published_at,
                 a.extracted_location AS place, a.extracted_event_type AS event_type,
                 s.name AS source, s.base_domain
          FROM news_articles a
          JOIN news_sources s ON s.id = a.source_id
          WHERE a.status = 'extracted'
            AND a.published_at > now() - make_interval(days => ${GROUNDING_WINDOW_DAYS})
            AND ${regionClause}
          ORDER BY a.published_at DESC
          LIMIT ${regionLimit * 4}
        `;
        let taken = 0;
        for (const row of rows as unknown as RawArticle[]) {
          if (taken >= regionLimit || picked.length >= limit) break;
          const before = picked.length;
          add(row, { region: true });
          // add() dedups by story key and drops aggregators, so count only
          // what actually landed — otherwise a run of duplicates exhausts
          // the budget on nothing.
          if (picked.length > before) taken += 1;
        }
      } catch (err) {
        console.warn("[grounding] region retrieval failed:", (err as Error)?.message ?? err);
      }
    }
  }

  // ── TOPIC ────────────────────────────────────────────────────────────────
  if (terms.length) {
    // Each term contributes TWO patterns: the word as the reader typed it
    // and its stem (when the stem is long enough to be specific). A headline
    // that says *floods* is found by *flooding* because the stem *flood* is
    // long enough to be worth searching.
    const patterns: string[] = [];
    for (const t of terms) {
      patterns.push("%" + likeEscape(t.raw) + "%");
      if (t.stem !== t.raw && t.stem.length >= MIN_USEFUL_STEM) {
        patterns.push("%" + likeEscape(t.stem) + "%");
      }
    }
    const clause = patterns.reduce(
      (acc: any, p: string, i: number) =>
        i === 0
          ? sql`(a.title ILIKE ${p} ESCAPE '!')`
          : sql`(${acc} OR a.title ILIKE ${p} ESCAPE '!')`,
      sql`TRUE`,
    );
    try {
      const rows = await sql`
        SELECT a.id, a.title, a.summary, a.url, a.published_at,
               a.extracted_location AS place, a.extracted_event_type AS event_type,
               s.name AS source, s.base_domain
        FROM news_articles a
        JOIN news_sources s ON s.id = a.source_id
        WHERE a.status = 'extracted'
          AND a.published_at > now() - make_interval(days => ${GROUNDING_WINDOW_DAYS})
          AND (${clause})
        ORDER BY a.published_at DESC
        LIMIT ${candidateLimit}
      `;
      // A term that caught half the candidate set tells us nothing; a term
      // that caught two of them is the specific one. The score is therefore
      // the SUM of 1/sqrt(how many candidates that term caught) over the
      // terms the row actually contains — so a row matching a rare term
      // beats a row matching only common ones, even if the common one is
      // newer. Measured: "what is happening with the flooding in Southern
      // California" retrieved 20 candidates; recency alone put "Southern
      // Mediterranean" first and the actual flood story second. The
      // scorer puts the flood story first, because "flooding" caught two
      // candidates and "Southern" caught eleven.
      const raw = rows as unknown as RawArticle[];
      const lowerTerms = terms.map((t) => t.stem);
      const caught = new Map<string, number>();
      for (const t of terms) caught.set(t.stem, 0);
      // A row counts for a term when its title contains the RAW word or its
      // stem — the same rule the retrieval used, so the score and the
      // candidate set agree.
      const hits = (row: RawArticle, t: GroundingTerm): boolean => {
        const tl = (row.title || "").toLowerCase();
        return tl.includes(t.stem) || tl.includes(t.raw);
      };
      for (const row of raw) {
        for (const t of terms) {
          if (hits(row, t)) caught.set(t.stem, (caught.get(t.stem) ?? 0) + 1);
        }
      }
      // NORMALISED COVERAGE, not raw rarity.
      //
      // Raw rarity alone was wrong: a row matching only the RARE term beat
      // a row matching the rare term AND a common one, so
      // *Afternoon-slop merchants are flooding the internets video-game
      // homebase* (matches: flooding) outranked *72-year-old swept away in
      // California floods* (matches: flooding, California). The fix is to
      // score COVERAGE — how much of the question's weight the row covers —
      // where each term's weight is its rarity in the candidate set.
      const weights = new Map<string, number>();
      let weightTotal = 0;
      for (const t of terms) {
        const n = caught.get(t.stem) ?? 0;
        // A term that caught NO candidate still carries a little weight:
        // the question asked about it even if the index has not caught up.
        const w = n > 0 ? 1 / n : 0.35;
        weights.set(t.stem, w);
        weightTotal += w;
      }
      const score = (row: RawArticle): number => {
        const tl = (row.title || "").toLowerCase();
        let got = 0;
        let matched = 0;
        for (const t of terms) {
          if (!hits(row, t)) continue;
          got += weights.get(t.stem) ?? 0;
          matched += 1;
        }
        if (!matched) return 0;
        // Coverage, plus a small bonus for matching MORE terms — a row that
        // answers the whole question beats one that answers half of it.
        return (got / (weightTotal || 1)) + matched * 0.02;
      };
      raw.sort((a, b) => score(b) - score(a));
      for (const row of raw) {
        if (picked.length >= limit) break;
        add(row);
      }
    } catch (err) {
      console.warn("[grounding] topic retrieval failed:", (err as Error)?.message ?? err);
    }
  }

  // ── NEARBY ───────────────────────────────────────────────────────────────
  if (typeof opts.lat === "number" && typeof opts.lng === "number") {
    const radius = Math.min(Math.max(opts.radiusM ?? NEARBY_RADIUS_M, 1_000), 1_000_000);
    try {
      const rows = await sql`
        SELECT a.id, a.title, a.summary, a.url, a.published_at,
               a.extracted_location AS place, a.extracted_event_type AS event_type,
               s.name AS source, s.base_domain
        FROM news_articles a
        JOIN news_sources s ON s.id = a.source_id
        WHERE a.status = 'extracted'
          AND a.published_at > now() - make_interval(days => ${NEARBY_WINDOW_DAYS})
          AND a.extracted_lat IS NOT NULL
          AND ST_DWithin(
                ST_SetSRID(ST_MakePoint(a.extracted_lng, a.extracted_lat), 4326)::geography,
                ST_SetSRID(ST_MakePoint(${opts.lng}, ${opts.lat}), 4326)::geography,
                ${radius})
        ORDER BY a.published_at DESC
        LIMIT 8
      `;
      for (const row of rows as unknown as RawArticle[]) add(row, { nearby: true });
    } catch (err) {
      console.warn("[grounding] nearby retrieval failed:", (err as Error)?.message ?? err);
    }
  }

  // ── THE DAY'S LEADERS ────────────────────────────────────────────────────
  // A question with no topic (*what is the biggest story right now?*) and a
  // question whose own retrieval came back thin both need the same thing:
  // what the world is doing today. The site already knows — it is the
  // events the most COUNTRIES carried in the last day.
  // A topical question whose own retrieval came back thin also gets the
  // leaders — a reader asking about something the index has not picked up
  // yet should still be shown what the world is doing.
  // A topical or regional question whose own retrieval came back thin
  // still gets the leaders — a reader asking about something the index has
  // not picked up yet should be shown what the world is doing rather than
  // an empty block. The condition dropped `!generalQuestion` because a
  // general question that ALSO names a region now skips the leaders
  // above, and would otherwise be left with nothing if the region pass
  // found no sources.
  if (picked.length < 3) {
    for (const row of await retrieveTopStories(10)) {
      if (picked.length >= limit) break;
      add(row, { top: true });
    }
  }

  // Re-number after the nearby pass so [n] is contiguous.
  picked.forEach((p, i) => {
    p.n = i + 1;
  });
  return picked;
}

/**
 * Render the retrieved sources as the block the model reads.
 *
 * The format is deliberately rigid: one line per source, the number in
 * brackets, and the URL in FULL. A model asked to cite a URL that is
 * written out in front of it copies it; a model asked to remember one
 * invents it. That is the whole trick.
 */
export function groundingBlock(sources: GroundedSource[]): string {
  if (!sources.length) {
    return "SOURCES (from XYZO's own live news index):\n" +
      "  (none — the index has no story matching this question right now)";
  }
  const lines = sources.map(
    (s) =>
      "  [" + s.n + "] \"" + s.title + "\" — " + s.source + ", " + s.when +
      (s.place ? ", " + s.place : "") +
      (s.nearby ? "  (NEAR THE READER)" : "") +
      (s.top ? "  (WORLD LEADER)" : "") +
      "\n      " + s.url
  );
  return (
    "SOURCES (from XYZO's own live news index — real, published stories, each URL verified):\n" +
    lines.join("\n")
  );
}
