/**
 * Tests for api/src/lib/geoscope.ts — the country/region scope resolver.
 *
 * WHAT THIS GUARDS
 * ----------------
 * A filter that silently resolves to NOTHING is worse than no filter: the
 * caller asked for Pakistan and got the whole world, labelled as Pakistan.
 * Every failure path here therefore has to be LOUD — a ScopeError naming
 * the word that did not fit, never an empty set and never "no filter".
 *
 * The resolver reads ref_countries (loaded by scripts/ref_countries_build.py
 * into both xyzo and xyzo_test), so these tests are integration tests
 * against real Natural Earth data rather than a fixture table — the codes
 * and the polygons have to agree, and a fixture can only prove that a
 * fixture agrees with itself.
 */
import { describe, test, expect, beforeAll } from "bun:test";
import { getDb } from "../src/db";
import {
  resolveScope,
  scopeConditions,
  ScopeError,
  loadCountries,
  _resetCountryCache,
} from "../src/lib/geoscope";
import { ListPinsQuerySchema, MapPinsQuerySchema } from "../src/validate";

const sql = getDb();

beforeAll(async () => {
  _resetCountryCache();
  const idx = await loadCountries(sql);
  if (!idx) {
    throw new Error(
      "ref_countries is empty in this database — run scripts/ref_countries_build.py"
    );
  }
});

describe("resolveScope — a country word becomes codes", () => {
  test("ISO-2 code resolves", async () => {
    const s = await resolveScope(sql, { country: "PK" });
    expect(s).not.toBeNull();
    expect(s!.codes).toEqual(["PK"]);
    // Pakistan's Natural Earth envelope, to 3 decimals
    expect(s!.bbox[0]).toBeCloseTo(60.84, 1);
    expect(s!.bbox[1]).toBeCloseTo(23.75, 1);
    expect(s!.bbox[2]).toBeCloseTo(77.05, 1);
    expect(s!.bbox[3]).toBeCloseTo(37.04, 1);
  });

  test("lowercase code, full name and mixed case all resolve to the same country", async () => {
    for (const word of ["pk", "Pakistan", "PAKISTAN"]) {
      const s = await resolveScope(sql, { country: word });
      expect(s!.codes, word).toEqual(["PK"]);
    }
  });

  test("a comma-separated list resolves to every code", async () => {
    const s = await resolveScope(sql, { country: "PK, IN,BD" });
    expect(s!.codes).toEqual(["BD", "IN", "PK"]); // sorted
    // The bbox is the UNION — it has to cover all three.
    expect(s!.bbox[0]).toBeLessThan(61); // west of Pakistan
    expect(s!.bbox[2]).toBeGreaterThan(92); // east of Bangladesh
  });

  test("a country whose NE name differs from the common one still resolves", async () => {
    // Natural Earth publishes the OFFICIAL name only — the short form a
    // reader actually types comes from COUNTRY_ALIASES.
    for (const word of ["USA", "America", "United States"]) {
      expect((await resolveScope(sql, { country: word }))!.codes, word).toEqual(["US"]);
    }
    expect((await resolveScope(sql, { country: "UK" }))!.codes).toEqual(["GB"]);
    expect((await resolveScope(sql, { country: "Britain" }))!.codes).toEqual(["GB"]);
    expect((await resolveScope(sql, { country: "Holland" }))!.codes).toEqual(["NL"]);
    expect((await resolveScope(sql, { country: "Burma" }))!.codes).toEqual(["MM"]);
    expect((await resolveScope(sql, { country: "Ivory Coast" }))!.codes).toEqual(["CI"]);
    expect((await resolveScope(sql, { country: "DR Congo" }))!.codes).toEqual(["CD"]);
    expect((await resolveScope(sql, { country: "Cape Verde" }))!.codes).toEqual(["CV"]);
    expect((await resolveScope(sql, { country: "Macedonia" }))!.codes).toEqual(["MK"]);
    expect((await resolveScope(sql, { country: "UAE" }))!.codes).toEqual(["AE"]);
  });

  test("the accented and unaccented spellings of a country agree", async () => {
    // norm() folds diacritics: without it "Türkiye" folds to "trkiye"
    // and "Côte d'Ivoire" to "ctedivoire", so the unaccented spelling
    // most keyboards produce answers "unknown country".
    for (const pair of [
      ["Türkiye", "Turkiye", "TR"],
      ["Côte d'Ivoire", "Cote d'Ivoire", "CI"],
      ["Česko", "Cesko", "CZ"],
    ] as const) {
      const accented = await resolveScope(sql, { country: pair[0] });
      const plain = await resolveScope(sql, { country: pair[1] });
      expect(accented!.codes, pair[0]).toEqual([pair[2]]);
      expect(plain!.codes, pair[1]).toEqual([pair[2]]);
    }
  });

  test("Taiwan resolves — its NE ISO_A2 is CN-TW, not TW", async () => {
    // Natural Earth stores Taiwan's code as "CN-TW"; a length-2 rule
    // dropped the row entirely, so the filter answered "unknown country"
    // for Taiwan until the builder was changed to fall back to ISO_A2_EH.
    const s = await resolveScope(sql, { country: "Taiwan" });
    expect(s!.codes).toEqual(["TW"]);
  });

  test("no scope requested returns null — the filter must cost nothing", async () => {
    expect(await resolveScope(sql, {})).toBeNull();
    expect(await resolveScope(sql, { country: "", region: "" })).toBeNull();
  });
});

describe("resolveScope — a region word becomes a set of countries", () => {
  test("a Natural Earth subregion resolves to many countries", async () => {
    const s = await resolveScope(sql, { region: "South Asia" });
    expect(s).not.toBeNull();
    expect(s!.codes).toContain("PK");
    expect(s!.codes).toContain("IN");
    expect(s!.codes).toContain("BD");
    expect(s!.codes.length).toBeGreaterThan(3);
  });

  test("the hyphenated and unhyphenated spellings agree", async () => {
    const a = await resolveScope(sql, { region: "Southeast Asia" });
    const b = await resolveScope(sql, { region: "southeast-asia" });
    expect(a!.codes).toEqual(b!.codes);
    expect(a!.codes).toContain("ID");
    expect(a!.codes).toContain("TH");
  });

  test("MENA — an alias NE does not name — resolves to Gulf + North Africa", async () => {
    const s = await resolveScope(sql, { region: "MENA" });
    expect(s).not.toBeNull();
    expect(s!.codes).toContain("SA"); // Western Asia
    expect(s!.codes).toContain("EG"); // Northern Africa
    expect(s!.codes).not.toContain("PK"); // Southern Asia, not MENA
    expect(s!.codes.length).toBeGreaterThan(10);
  });

  test("a continent resolves", async () => {
    const s = await resolveScope(sql, { region: "Europe" });
    expect(s!.codes).toContain("DE");
    expect(s!.codes).toContain("FR");
    expect(s!.codes).not.toContain("US");
  });

  test("a country-set alias (Scandinavia) resolves to exactly those countries", async () => {
    const s = await resolveScope(sql, { region: "Scandinavia" });
    expect([...s!.codes].sort()).toEqual(["DK", "FI", "IS", "NO", "SE"]);
  });
});

describe("resolveScope — failures are loud", () => {
  test("an unknown country is a ScopeError naming the word", async () => {
    try {
      await resolveScope(sql, { country: "Atlantis" });
      throw new Error("expected ScopeError");
    } catch (e) {
      expect(e).toBeInstanceOf(ScopeError);
      expect((e as ScopeError).status).toBe(400);
      expect((e as ScopeError).unknown).toContain("Atlantis");
      expect((e as ScopeError).message).toContain("Atlantis");
    }
  });

  test("an unknown region is a ScopeError, not an empty result", async () => {
    await expect(resolveScope(sql, { region: "Middle Earth" })).rejects.toBeInstanceOf(
      ScopeError
    );
  });

  test("country and region that do not overlap is an error, not the union", async () => {
    // Answering with the union would claim Pakistani news is in Europe.
    await expect(resolveScope(sql, { country: "PK", region: "Europe" })).rejects.toBeInstanceOf(
      ScopeError
    );
  });

  test("country and region that DO overlap intersect", async () => {
    const s = await resolveScope(sql, { country: "PK,IN,DE", region: "South Asia" });
    expect(s!.codes).toEqual(["IN", "PK"]); // DE dropped by the region
  });

  test("one bad word in a list fails the whole request", async () => {
    // Filtering "PK,Atlantis" down to PK would silently answer a question
    // the reader did not ask — they wanted both or an explanation.
    await expect(resolveScope(sql, { country: "PK,Atlantis" })).rejects.toBeInstanceOf(
      ScopeError
    );
  });
});

describe("scopeConditions — the SQL fragments", () => {
  test("both legs get a condition and they are different predicates", async () => {
    const scope = await resolveScope(sql, { country: "PK" });
    const { pinCond, articleCond } = scopeConditions(sql, scope!);

    // The pins leg has no country column — only a geography point — so it
    // must test by point-in-polygon.
    const pinSql = (pinCond as any).strings.join("?");
    expect(pinSql).toContain("ref_countries");
    expect(pinSql).toContain("ST_Covers");
    expect(pinSql).toContain("p.location");

    // The articles leg compares the normalised country column, and only
    // falls back to geometry when that column is empty.
    const artSql = (articleCond as any).strings.join("?");
    expect(artSql).toContain("l.country");
    expect(artSql).toContain("ANY");
    expect(artSql).toContain("ST_Covers");
    expect(artSql).toContain("a.extracted_lat");
  });

  test("the bbox prefilter is present so the fallback uses the coords index", async () => {
    const scope = await resolveScope(sql, { country: "PK" });
    const { articleCond } = scopeConditions(sql, scope!);
    const artSql = (articleCond as any).strings.join("?");
    expect(artSql).toContain("BETWEEN");
    // Parameters carry the union bbox
    expect((articleCond as any).args).toContain(scope!.bbox[0]);
    expect((articleCond as any).args).toContain(scope!.bbox[2]);
  });
});

describe("the query schemas accept the scope params", () => {
  test("ListPinsQuerySchema", () => {
    const r = ListPinsQuerySchema.safeParse({ country: "PK", region: "South Asia" });
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.country).toBe("PK");
      expect(r.data.region).toBe("South Asia");
    }
  });

  test("MapPinsQuerySchema", () => {
    const r = MapPinsQuerySchema.safeParse({ country: "IN" });
    expect(r.success).toBe(true);
  });

  test("the scope params are optional — every existing call still validates", () => {
    expect(ListPinsQuerySchema.safeParse({ limit: 10 }).success).toBe(true);
    expect(MapPinsQuerySchema.safeParse({}).success).toBe(true);
  });

  test("an over-long scope string is rejected by the schema", () => {
    const r = ListPinsQuerySchema.safeParse({ country: "x".repeat(500) });
    expect(r.success).toBe(false);
  });
});
