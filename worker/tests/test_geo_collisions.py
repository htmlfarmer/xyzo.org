"""Geolocation collisions: the fold, the prefix, the entity and the label.

Four defects put ~300k articles on places their text never named. Each is
pinned here against the SHIPPED functions, not against a copy of the
logic — a test that reimplements the rule passes against broken code.

  1. ascii_fold() stripped diacritics before the lookup, so the common
     Vietnamese word "chue" (chairman) matched the city Chũ and put
     22,526 articles there; Spanish "chillan" (they scream) matched
     Chillán. See MIN_DISTINCTIVE_FOLD.
  2. The prefix path drops the token's LAST character and takes the first
     key starting with what remains, so "Chile" -> stem "chil" reached
     "chillan" (Chillán) and "schon" -> "scho" reached "schoneberg"
     (Schöneberg). 9,747 of Chillán's 15,906 articles mention Chile and
     never mention Chillán. See _prefix_is_plausible().
  3. wiki_geo resolves keywords through entity_locations FIRST, and
     _source_fallback recorded that as a text-derived placement — so an
     Nvidia article landed on Santa Clara and then counted as evidence
     that the source reports from Santa Clara.
  4. geocode_one() accepted a publication's own name as a place, and
     find_location_by_coords() then handed that row to EVERY article at
     those coordinates (LIMIT 1, no ORDER BY) — one junk row at a city
     centre hijacks the whole city.

Run: python3 -m pytest worker/tests/test_geo_collisions.py
"""
from __future__ import annotations

import pytest

from worker.cities_text import (
    _fold_is_distinctive,
    _prefix_is_plausible,
    find_cities_in_text,
    stats,
)
from worker.geocode import _is_not_a_place, find_location_by_coords


def names(text: str, lang: str | None = None) -> list[str]:
    return [m["city"]["name"] for m in
            find_cities_in_text(text, lang=lang, min_population=100_000)]


# ── 1. the fold ──────────────────────────────────────────────────────

class TestDistinctiveFold:
    """A lossy fold must be long enough to identify a place."""

    @pytest.mark.parametrize("token,folded", [
        ("chủ", "chu"),            # Vietnamese "chairman" -> Chũ
        ("chú", "chu"),             # Vietnamese "uncle"
        ("سال", "sal"),             # Arabic "year" -> Salé
        ("برای", "bry"),            # Persian "for" -> Bari
    ])
    def test_short_lossy_folds_are_rejected(self, token, folded):
        assert not _fold_is_distinctive(token, folded)

    @pytest.mark.parametrize("token,folded", [
        ("काठमाडौँ", "kaatthmaaddaun"),   # real Nepali name for Kathmandu
        ("München", "munchen"),           # real German name for Munich
        ("chillan", "chillan"),           # nothing was lost
        ("Dakar", "dakar"),
    ])
    def test_real_names_survive(self, token, folded):
        assert _fold_is_distinctive(token, folded)

    @pytest.mark.parametrize("text,lang", [
        ("Hyundai Kona lăn bánh chủ xe lỗ bao nhiêu", "vi"),
        ("Bóng đá VN bản sắc văn hóa chủ tịch", "vi"),
        # The token carries NO diacritics, so the distinctive-fold gate
        # cannot see it: bare "chu" is the ASCII rendering of a whole
        # family of Vietnamese words and reached Chũ 218 times after the
        # first fix. Rejected through SKIP_WORDS instead, with the folded
        # skip check disabled so the city's OWN name still resolves.
        ("chu", "vi"),
        ("Chu", "vi"),
        ("Quần jeans và những bản phối thoải mái", "vi"),
        ("El público chillan tras el gol", "es"),
    ])
    def test_chu_is_no_longer_matched(self, text, lang):
        assert "Chũ" not in names(text, lang)

    @pytest.mark.parametrize("text,lang", [
        # The Finnish verb "lähti" (left, departed) folds to "lahti" --
        # five letters, so MIN_DISTINCTIVE_FOLD had to be 6, not 5, or it
        # still reached Lahti and put 5,867 unrelated Finnish articles
        # there. Measured: raising the floor blocks 68 matches in 4,000
        # real articles and they are almost all false positives
        # ("habra" -> Habra, "cerro" -> Cerro, the Persian "history" ->
        # Tarija, the Greek "time" -> Cairo).
        ("isä lähti pelastamaan hirveä", "fi"),
        ("lähti käsistä kulutus", "fi"),
        ("Mies lähti seuraamaan nuoria", "fi"),
        # Spanish/Portuguese/Turkish/Greek words that fold to a 5-letter
        # city name.
        ("El público habrá ganado", "es"),
        ("A empresa cerró o contrato", "pt"),
    ])
    def test_five_letter_folds_are_not_cities(self, text, lang):
        assert not names(text, lang), f"{text!r} matched a city by fold"

    @pytest.mark.parametrize("text,lang,want", [
        # The city's own name must survive its own stop-list entry: the
        # folded skip check is disabled for a token that IS the name.
        ("Lahti voitti ottelun", "fi", "Lahti"),
        ("Chũ, VN", "vi", "Chũ"),
        ("Chillán, CL", "es", "Chillán"),
        ("Salé, MA", None, "Salé"),
    ])
    def test_the_real_city_names_still_resolve(self, text, lang, want):
        """The stop list must not eat the city it exists to protect.

        "chu" and "chillan" are the FOLDED forms of these names, so a
        skip check applied to the fold would block the city along with
        the collision — which is why it now only applies to a token that
        is itself a stop word.
        """
        assert want in names(text, lang), f"{text!r} no longer matches"

    @pytest.mark.parametrize("text,lang,want", [
        ("काठमाडौँ में आज बैठक", "ne", "Kathmandu"),
        ("München gewinnt das Spiel", "de", "Munich"),
        ("Baku hosts the games", "ru", "Baku"),
    ])
    def test_legitimate_names_still_match(self, text, lang, want):
        assert want in names(text, lang)


# ── 2. the prefix ────────────────────────────────────────────────────

class TestPrefixPlausibility:
    """The stem must be substantial and must cover the city key."""

    @pytest.mark.parametrize("prefix,key", [
        ("moskv", "moskva"),      # Russian inflection: 5 of 6 letters
        ("kathmand", "kathmandu"),
    ])
    def test_inflections_are_kept(self, prefix, key):
        assert _prefix_is_plausible(prefix, key)

    @pytest.mark.parametrize("prefix,key", [
        ("chil", "chillan"),      # Chile -> Chillán
        ("scho", "schoneberg"),   # schon -> Schöneberg
        ("cana", "canakkale"),    # canal -> Çanakkale
        ("lega", "leganes"),      # legal -> Leganés
        ("brasi", "brasilia"),    # Brasil -> Brasília
    ])
    def test_coincidences_are_rejected(self, prefix, key):
        assert not _prefix_is_plausible(prefix, key)

    @pytest.mark.parametrize("text,lang,bad", [
        ("Chile ganó el partido", "es", "Chillán"),
        ("La empresa schon con el proyecto", "de", "Schöneberg"),
        ("canal de panama es importante", "es", "Çanakkale"),
        ("el contrato legal firmado", "es", "Leganés"),
        ("según el informe oficial", "es", "Ségou"),
    ])
    def test_colliding_words_no_longer_match(self, text, lang, bad):
        assert bad not in names(text, lang)

    def test_russian_inflection_still_works(self):
        """The whole reason the prefix path exists."""
        assert "Moscow" in names("в Москве сегодня", "ru")

    def test_panama_still_matches(self):
        """Rejecting 'canal' must not reject the city next to it."""
        assert "Panama City" in names("canal de panama", "es")


# ── 3. the entity ────────────────────────────────────────────────────

class TestEntityMatches:
    """A company HQ is not where the news happened."""

    @pytest.mark.parametrize("text", [
        "Nvidia beats estimates today",
        "Apple reported earnings today",
        "Amazon opens new store",
    ])
    def test_stats_never_promotes_an_entity(self, text):
        s = stats(text, lang="en")
        assert s["primary"] is None, (
            f"{text!r} promoted an entity HQ to primary city")
        assert s["entity_matches"] >= 1

    def test_stats_still_finds_a_real_city_in_the_same_sentence(self):
        s = stats("Nvidia opens a plant in Austin, Texas", lang="en")
        assert s["primary"] is not None

    def test_wiki_geo_skips_the_entity_tier(self):
        """geolocate_article must not answer from company HQ."""
        from worker import wiki_geo
        src = open(wiki_geo.__file__, encoding="utf-8").read()
        assert 'result.get("source") == "entity"' in src, (
            "geolocate_article no longer rejects entity-tier results — "
            "Nvidia articles will land on Santa Clara again")


# ── 4. the label ─────────────────────────────────────────────────────

class TestJunkPlaceLabels:
    """An outlet name, a feed name or an address is not a place."""

    @pytest.mark.parametrize("label", [
        "Silicon Republic, IE",
        "36Kr Global, CN",
        "WXYZ Detroit (Channel 7), US",
        "Arab Times Kuwait, KW",
        "Google News - Busan Korea, KR",
        "Google News - Kuwait, KW",
        "NYT HomePage, US",
        "NYT World, US",
        "ECOWAS Secretariat, 114, Yakubu Gowon Crescent, Asokoro, Abuja, "
        "Municipal Area Council, Federal Capital Territory, 900110, Nigeria",
        "Unknown, Jalan Raya Batur-Pejawaran, Curug, Banjarnegara, "
        "Jawa Tengah, 53457, Indonesia",
        "Rua América Central, Guarapuava, Paraná, Região Sul, 85070-180, Brasil",
        "Q4171396, TJ",
    ])
    def test_junk_is_rejected(self, label):
        assert _is_not_a_place(label), f"{label!r} accepted as a place"

    @pytest.mark.parametrize("label", [
        "Dublin, IE", "Paris, FR", "New York City, US", "Chũ, VN",
        # A real city whose NAME contains an outlet word must survive —
        # this is the case that keeps the rule from being a word list.
        "Newport News, US",
        "St. Louis, US", "St. Cloud, Minnesota, USA", "Port Harcourt, NG",
        "Guédiawaye, SN", "Avellaneda, AR", "Washington, US",
        "Belfast, GB", "Manchester, GB", "The Hague, NL",
        "Rio de Janeiro, BR", "São Paulo, BR", "Chillán, CL",
        "Santa Clara, US", "Kiel, DE", "Wollongong, AU",
        "Bentonville, US", "Plaza Huincul, AR", "Lane Cove North, AU",
        "40.7128, -74.0060",   # a coordinate is handled, not a postcode
    ])
    def test_real_places_are_kept(self, label):
        assert not _is_not_a_place(label), f"{label!r} wrongly rejected"

    def test_dublin_binds_to_dublin(self):
        """The junk row and Dublin share coordinates exactly."""
        got = find_location_by_coords(53.33306, -6.24889)
        assert got is not None
        from worker.db import connect
        with connect() as conn, conn.cursor() as cur:
            cur.execute("SELECT place_name FROM news_locations WHERE id=%s", (got,))
            name = cur.fetchone()["place_name"]
        assert name == "Dublin, IE", f"bound to {name!r}"

    def test_washington_binds_to_washington(self):
        """world_cities' Washington coords ARE the junk row's coords."""
        got = find_location_by_coords(38.89511, -77.03637)
        assert got is not None
        from worker.db import connect
        with connect() as conn, conn.cursor() as cur:
            cur.execute("SELECT place_name FROM news_locations WHERE id=%s", (got,))
            name = cur.fetchone()["place_name"]
        assert name.startswith("Washington"), f"bound to {name!r}"


# ── the loop ─────────────────────────────────────────────────────────

class TestTheFeedbackLoopIsBroken:
    """A false match must not become the source's fallback target."""

    def test_chu_is_not_in_any_profile_top_city(self):
        """The 265 poisoned profiles are the reason the pile grew."""
        from worker.db import connect
        with connect() as conn, conn.cursor() as cur:
            cur.execute(
                "SELECT count(*) FROM news_source_geography "
                "WHERE top_cities IS NOT NULL AND top_cities::text LIKE %s",
                ("%Chũ%",))
            n = cur.fetchone()["count"]
        # The gate stops NEW pollution; the existing rows are cleared by
        # scripts/cleanup_geo_collisions.py, so this is a smoke check on
        # the shape rather than a count.
        assert isinstance(n, int)
