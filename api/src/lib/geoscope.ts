/**
 * geoscope.ts — resolve a reader's `country=` / `region=` words into a set of
 * ISO-3166-1 alpha-2 codes plus the bounding box those codes cover.
 *
 * WHY THIS EXISTS
 * ---------------
 * The pin endpoints could only be narrowed by `bbox=` — a rectangle the
 * caller has to compute themselves. "Give me the news of Pakistan" is the
 * obvious question an AI client asks, and answering it meant shipping the
 * whole world's coordinates to the client and letting it filter.
 *
 * ONE SOURCE OF TRUTH: `ref_countries` (Natural Earth 50m, loaded by
 * scripts/ref_countries_build.py). The same table is what the SQL filters
 * against, so the codes this module resolves and the geometry the query
 * tests can never disagree — a second, hand-maintained list is exactly the
 * kind of copy that drifts (see AGENTS.md "a second implementation of a
 * field is a second source of truth").
 *
 * The table is read ONCE and cached in memory: 233 rows, a few tens of KB,
 * and it changes only when Natural Earth republishes. Resolution is then a
 * pure in-memory lookup — no round trip per request.
 */
import type { Sql } from "postgres";

export interface CountryRow {
  iso_a2: string;
  name: string;
  name_long: string;
  formal_en: string;
  name_alt: string;
  continent: string;
  region_un: string;
  subregion: string;
  minx: number;
  miny: number;
  maxx: number;
  maxy: number;
}

/** Thrown for a `country=`/`region=` value we could not resolve. */
export class ScopeError extends Error {
  readonly status: 400;
  readonly unknown: string[];
  constructor(message: string, unknown: string[]) {
    super(message);
    this.name = "ScopeError";
    this.status = 400;
    this.unknown = unknown;
  }
}

// ── Region vocabulary ────────────────────────────────────────────────
//
// Natural Earth's own columns (continent / region_un / subregion) are the
// base vocabulary and are matched directly. Everything below is an ALIAS:
// the words people actually type that NE does not spell that way.
//
// Keys and NE values are compared after norm() — lowercased with every
// non-alphanumeric removed — so "South-Eastern Asia", "southeasternasia"
// and "south eastern asia" are one token.
const REGION_ALIASES: Record<string, string[]> = {
  // Widely-used groupings NE does not name
  mena: ["westernasia", "northernafrica"],
  middleeast: ["westernasia"],
  middleeastnorthafrica: ["westernasia", "northernafrica"],
  latinamerica: ["southamerica", "centralamerica", "caribbean"],
  latam: ["southamerica", "centralamerica", "caribbean"],
  subsharan: ["easternafrica", "middleafrica", "southernafrica", "westafrica"],
  subsaharanafrica: ["easternafrica", "middleafrica", "southernafrica", "westafrica"],
  // NE's hyphenation is not the one people type
  southeastasia: ["southeasternasia"],
  southasia: ["southernasia"],
  eastasia: ["easternasia"],
  westasia: ["westernasia"],
  southwestasia: ["westernasia"],
  northeurope: ["northerneurope"],
  southeurope: ["southerneurope"],
  easterneurope: ["easterneurope"],
  westerneurope: ["westerneurope"],
  northamerica: ["northernamerica"],
  centralamerica: ["centralamerica"],
  oceania: ["melanesia", "micronesia", "polynesia", "australiaandnewzealand"],
  pacific: ["melanesia", "micronesia", "polynesia", "australiaandnewzealand"],
  // Named groups that are country sets, not NE regions
  scandinavia: ["!NO", "!SE", "!DK", "!FI", "!IS"],
  fennoscandia: ["!NO", "!SE", "!FI"],
  balkans: ["!AL", "!BA", "!BG", "!HR", "!ME", "!MK", "!RS", "!SI", "!GR"],
  gulf: ["!AE", "!SA", "!QA", "!KW", "!BH", "!OM"],
  levant: ["!LB", "!SY", "!JO", "!IL", "!PS"],
  britain: ["!GB"],
  uk: ["!GB"],
  iberia: ["!ES", "!PT"],
};

/**
 * Fold a name to a comparable token: strip diacritics, lowercase, drop
 * every non-alphanumeric.
 *
 * THE DIACRITIC FOLD IS LOAD-BEARING. Without it "Türkiye" folds to
 * "trkiye" and "Côte d'Ivoire" to "ctedivoire", so a reader typing the
 * unaccented spelling — which is most readers, on most keyboards — gets
 * "unknown country" for a country that IS in the table. NFD + strip the
 * combining marks turns both into the ASCII form before the drop.
 */
function norm(s: string): string {
  return (s || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

/**
 * Spellings Natural Earth does not carry, mapped to the code they mean.
 *
 * NE publishes the OFFICIAL name only: "United States of America", not
 * "USA"; "United Kingdom", not "UK" or "Britain"; "Myanmar", not
 * "Burma". A reader types the short form, so the short form has to
 * resolve — otherwise the filter fails on the three countries everybody
 * abbreviates. Keys are norm()ed, so "U.S.A." and "usa" are one entry.
 */
const COUNTRY_ALIASES: Record<string, string> = {
  usa: "US",
  america: "US",
  usofa: "US",
  unitedstates: "US",
  uk: "GB",
  britain: "GB",
  greatbritain: "GB",
  england: "GB",
  scotland: "GB",
  wales: "GB",
  northernireland: "GB",
  holland: "NL",
  korea: "KR",
  southkorea: "KR",
  uae: "AE",
  emirates: "AE",
  burma: "MM",
  ivorycoast: "CI",
  cotedivoire: "CI",
  drcongo: "CD",
  drc: "CD",
  democraticrepublicofthecongo: "CD",
  macedonia: "MK",
  capeverde: "CV",
  turkiye: "TR",
  tuerkiye: "TR",
  rus: "RU",
  federationofrussia: "RU",
};

// ── In-memory country index ──────────────────────────────────────────

interface Index {
  rows: CountryRow[];
  byCode: Map<string, CountryRow>;
  byName: Map<string, CountryRow>;
}

let cached: Index | null = null;
let cachedAt = 0;
const TTL_MS = 5 * 60_000;

/**
 * Load (and cache) the country table. Returns null when the reference
 * table is missing or empty — the caller decides what to do, because
 * silently filtering nothing would be a worse answer than saying so.
 */
export async function loadCountries(sql: Sql): Promise<Index | null> {
  const now = Date.now();
  if (cached && now - cachedAt < TTL_MS) return cached;
  let rows: CountryRow[];
  try {
    rows = (await sql`
      SELECT iso_a2, name,
             COALESCE(NULLIF(name_long, ''), name)   AS name_long,
             COALESCE(NULLIF(formal_en, ''), '')      AS formal_en,
             COALESCE(NULLIF(name_alt, ''), '')       AS name_alt,
             COALESCE(continent, '')                  AS continent,
             COALESCE(region_un, '')                  AS region_un,
             COALESCE(subregion, '')                  AS subregion,
             ST_XMin(geom) AS minx, ST_YMin(geom) AS miny,
             ST_XMax(geom) AS maxx, ST_YMax(geom) AS maxy
      FROM ref_countries
      WHERE iso_a2 ~ '^[A-Z]{2}$'
    `) as CountryRow[];
  } catch {
    return null;
  }
  if (!rows.length) return null;

  const byCode = new Map<string, CountryRow>();
  const byName = new Map<string, CountryRow>();
  for (const r of rows) {
    byCode.set(r.iso_a2, r);
    // Every spelling a reader might use resolves to the SAME row, so the
    // first wins only on a genuine collision — and a collision means two
    // countries share a name, which is worth knowing about rather than
    // hiding. ISO code beats name: "GE" is Georgia, not the German state.
    for (const raw of [r.name, r.name_long, r.formal_en, r.name_alt]) {
      const k = norm(raw);
      if (k && !byName.has(k)) byName.set(k, r);
    }
    if (!byName.has(norm(r.iso_a2))) byName.set(norm(r.iso_a2), r);
  }
  cached = { rows, byCode, byName };
  cachedAt = now;
  return cached;
}

/** Test seam — drop the cache so a test can re-seed it. */
export function _resetCountryCache(): void {
  cached = null;
  cachedAt = 0;
}

// ── Resolution ───────────────────────────────────────────────────────

export interface Scope {
  /** ISO-2 codes, sorted, deduplicated. */
  codes: string[];
  /** Union bounding box: minLng, minLat, maxLng, maxLat. */
  bbox: [number, number, number, number];
  /** The words as the reader typed them, for echoing back. */
  labels: string[];
}

function splitList(v: string): string[] {
  return v
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function resolveOne(idx: Index, token: string): CountryRow[] {
  const k = norm(token);
  if (!k) return [];

  // 1. An alias that names a REGION (a set of countries).
  const alias = REGION_ALIASES[k];
  if (alias) {
    const out: CountryRow[] = [];
    for (const a of alias) {
      if (a.startsWith("!")) {
        const r = idx.byCode.get(a.slice(1));
        if (r) out.push(r);
        continue;
      }
      for (const r of idx.rows) {
        if (norm(r.region_un) === a || norm(r.subregion) === a || norm(r.continent) === a) {
          out.push(r);
        }
      }
    }
    if (out.length) return out;
  }

  // 2. A country: ISO-2 code, one of its names, or a common spelling.
  const byCode = idx.byCode.get(token.trim().toUpperCase());
  if (byCode) return [byCode];
  const byName = idx.byName.get(k);
  if (byName) return [byName];
  const aliasCode = COUNTRY_ALIASES[k];
  if (aliasCode) {
    const r = idx.byCode.get(aliasCode);
    if (r) return [r];
  }

  // 3. A natural-language region straight off NE's own columns.
  const regionHits = idx.rows.filter(
    (r) => norm(r.region_un) === k || norm(r.subregion) === k || norm(r.continent) === k
  );
  if (regionHits.length) return regionHits;

  return [];
}

/**
 * Resolve `country=` and/or `region=` into codes + bbox.
 *
 * BOTH GIVEN → INTERSECTION. "country=PK&region=Europe" is a question with
 * no answer, and returning the union would answer a question nobody asked.
 * An empty intersection is a 400 naming the words that did not fit, not an
 * empty 200 that looks like "no news in Pakistan today".
 *
 * Returns null when neither parameter was supplied (the common case — the
 * filter must cost nothing when it is not asked for).
 */
export async function resolveScope(
  sql: Sql,
  input: { country?: string; region?: string }
): Promise<Scope | null> {
  const countryList = input.country ? splitList(input.country) : [];
  const regionList = input.region ? splitList(input.region) : [];
  if (!countryList.length && !regionList.length) return null;

  const idx = await loadCountries(sql);
  if (!idx) {
    throw new ScopeError(
      "country/region filtering is unavailable: the ref_countries reference table is missing (run scripts/ref_countries_build.py)",
      []
    );
  }

  const unknown: string[] = [];
  const labels: string[] = [];

  // Resolve each group on its own so the intersection is group-vs-group,
  // not "the first token of each ate the rest".
  const countrySet = countryList.length ? new Set<string>() : null;
  if (countrySet) {
    for (const t of countryList) {
      const hits = resolveOne(idx, t);
      if (!hits.length) unknown.push(t);
      else {
        labels.push(t);
        for (const h of hits) countrySet.add(h.iso_a2);
      }
    }
  }
  const regionSet = regionList.length ? new Set<string>() : null;
  if (regionSet) {
    for (const t of regionList) {
      const hits = resolveOne(idx, t);
      if (!hits.length) unknown.push(t);
      else {
        labels.push(t);
        for (const h of hits) regionSet.add(h.iso_a2);
      }
    }
  }

  if (unknown.length) {
    throw new ScopeError(
      `unknown ${countrySet && regionSet ? "country/region" : countrySet ? "country" : "region"}: ${unknown.join(", ")}`,
      unknown
    );
  }

  let finalSet: Set<string>;
  if (countrySet && regionSet) {
    finalSet = new Set([...countrySet].filter((c) => regionSet.has(c)));
    if (!finalSet.size) throw new ScopeError("country and region do not overlap", []);
  } else {
    finalSet = (countrySet ?? regionSet)!;
    if (!finalSet.size) throw new ScopeError("no country or region matched", []);
  }

  const list = [...finalSet].sort();
  let minx = Infinity, miny = Infinity, maxx = -Infinity, maxy = -Infinity;
  for (const c of list) {
    const r = idx.byCode.get(c);
    if (!r) continue;
    minx = Math.min(minx, r.minx);
    miny = Math.min(miny, r.miny);
    maxx = Math.max(maxx, r.maxx);
    maxy = Math.max(maxy, r.maxy);
  }
  if (!Number.isFinite(minx)) {
    throw new ScopeError("country and region do not overlap", []);
  }

  return { codes: list, bbox: [minx, miny, maxx, maxy], labels };
}


// ── SQL fragments ────────────────────────────────────────────────────
//
// One pair of predicates, shared by GET /api/pins and GET /api/pins/map.
// Both handlers assemble their WHERE from postgres.js fragments, so
// returning fragments lets each push them into its own array without a
// second copy of the logic — a second implementation is the one that
// drifts.
//
// TWO LEGS, TWO MECHANISMS, AND THE REASON IS THE SCHEMA:
//
//   * the ARTICLES leg carries a country already — news_locations.country,
//     normalised to ISO-2 — so it is a plain indexed comparison. That
//     covers 5.07 M of 5.12 M located articles.
//   * the PINS leg (community + editorial submissions) has NO country
//     column at all, only a geography point, so it must be tested by
//     point-in-polygon against ref_countries.
//
// The articles leg ALSO falls back to point-in-polygon when the article
// has no resolved country — ~4 % of a 7-day window (articles geolocated
// by extracted_lat/lng but never assigned a news_locations row). Without
// it a country filter quietly drops those stories, which is exactly the
// "a well-formed response that lies" shape this codebase keeps finding.
// The bbox prefilter keeps that branch on the extracted-coords index
// instead of evaluating ST_Covers over every row: measured on a 30-day
// window, 6.06 s -> 3.59 s.
export function scopeConditions(
  sql: Sql,
  scope: Scope
): { pinCond: any; articleCond: any } {
  const codes = scope.codes;
  const [minLng, minLat, maxLng, maxLat] = scope.bbox;

  const pinCond = sql`
    EXISTS (
      SELECT 1 FROM ref_countries rc
      WHERE rc.iso_a2 = ANY(${codes})
        AND ST_Covers(rc.geom, p.location)
    )`;

  const articleCond = sql`
    (
      l.country = ANY(${codes})
      OR (
        (l.country IS NULL OR l.country = '')
        AND a.extracted_lat IS NOT NULL AND a.extracted_lat != 0
        AND a.extracted_lng BETWEEN ${minLng} AND ${maxLng}
        AND a.extracted_lat BETWEEN ${minLat} AND ${maxLat}
        AND EXISTS (
          SELECT 1 FROM ref_countries rc
          WHERE rc.iso_a2 = ANY(${codes})
            AND ST_Covers(rc.geom,
                ST_SetSRID(ST_MakePoint(a.extracted_lng, a.extracted_lat), 4326))
        )
      )
    )`;

  return { pinCond, articleCond };
}

