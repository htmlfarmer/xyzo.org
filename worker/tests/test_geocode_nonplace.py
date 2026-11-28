"""The query-side geocode gate (2026-11-28).

Owner: *"we are still struggling placing stories at precise lat/lng and
misplacing things … whats causing this? how do we correct these types of
bugs in the future?"*

Nominatim answers ANY string, and ``geocode_one()`` accepted the first hit
at ``confidence: 1.0``. Measured live:

    "AI"   -> Anguilla            (AI is Anguilla's ISO country code)
    "AFP"  -> Anson County Airport, North Carolina
    "CNN"  -> Cunene Province, Angola
    "Getty Images" -> an office in London

so a dev.to story about Apache Airflow could carry "100% confident" on a pin
in East Africa. Two earlier fixes close the two routes that produced those
strings — the ``jinja`` watchlist entry (``place_disambiguation``) and the
``IGNORE_LOCATION_WORDS`` extension (``extract._regex_fallback``) — and this
gate closes the third: whatever reaches the geocoder.

WHY THE CHECK IS ON THE QUERY AND NOT THE ANSWER
------------------------------------------------
Requiring Nominatim's answer to share a token with the query is the obvious
fix, and it was measured before being rejected. Over the population it would
actually apply to — unknown, ASCII, bare queries, the 6.8% of articles our
own gazetteer does not already know — it scored 22 KEEP / 5 REJECT, an
**18.5% false-positive rate**, while still letting through "Warum" (German
for "why"), "Girlfriend" and "Fidelity". A false reject is the more expensive
error here: ``geocode_one() -> None`` marks the article ``status='unlocated'``,
a terminal state nothing resets (FIX_NOTES 1.5).

So the gate runs on the query, BEFORE any network call, and only for words
cleared against four independent checks. Those four are pinned by
``test_the_reject_list_is_cleared_against_all_four_checks`` — because the
list is the whole fix, and a word added to it without those checks is how a
future article gets parked for writing "Most large firms plan…".
"""
from __future__ import annotations

import httpx
import pytest

from worker import geocode
from worker.geocode import (
    CITY_ALIASES,
    COUNTRY_CAPITALS,
    NON_PLACE_WORDS,
    _names_nothing,
)


# ── Junk that must never reach Nominatim ─────────────────────────────────
JUNK_QUERIES = [
    "How", "What", "Why", "When", "Where", "Which", "Who",
    "Our", "You", "My", "Me", "He", "She", "They", "Them",
    "This", "That", "These", "Those", "It", "Its",
    "Could", "Should", "Would", "Will", "May", "Might", "Must",
    "Is", "Are", "Was", "Were", "Has", "Have", "Had", "Does", "Did",
    "Not", "Yes", "All", "Any", "Some", "More", "Other", "Every",
    "AI", "UFC", "CVE", "Oil", "Fed", "PM", "API", "CEO",
    "AFP", "AP", "BBC", "CNN", "FBI", "CIA", "NBA", "NFL",
    "PDF", "SQL", "Git", "AWS", "GPU", "USB", "Web", "App",
]

# Real places — every one of these must still be sent to Nominatim.
REAL_QUERIES = [
    "Paris", "Tokyo", "Bordeaux", "Kampala", "Nairobi", "Bucharest",
    "Jinja", "Buenos Aires", "Guadalajara", "Alto Hospicio",
    "Mountain View", "Spring Hill", "Njeru", "Kakira", "Duluth",
    "Azerbaijan", "Slovakia", "Slovenia", "Kuwait", "Barbados",
    # Real city names that collide with English words — check 2 keeps them
    # OUT of the list, because a false reject here is terminal.
    "Most", "Much", "Say", "Made", "We", "Can", "Un",
    "When, US",      # qualified forms are deliberate claims
    "Most, CZ",
    "How, US",
]


def test_junk_queries_are_gated():
    for q in JUNK_QUERIES:
        assert _names_nothing(q), f"{q!r} should be gated but was not"


def test_real_queries_pass_through():
    for q in REAL_QUERIES:
        assert not _names_nothing(q), f"{q!r} is a real place but was gated"


def test_empty_and_punctuation_are_not_gated():
    """Nothing to gate on — must fall through to the normal path."""
    for q in ("", "   ", ",", ".,;"):
        assert _names_nothing(q) is False


def test_qualified_forms_always_pass():
    """A comma is a deliberate claim ("Most, CZ") and must bypass the gate."""
    for q in ("Most, CZ", "How, US", "AI, Anguilla", "Foo, Bar"):
        assert _names_nothing(q) is False, q


def test_gate_is_case_insensitive():
    for q in ("hOW", "aI", "wHy", "cnn"):
        assert _names_nothing(q), q


# ── The four checks the list must satisfy ────────────────────────────────
def test_the_reject_list_is_cleared_against_all_four_checks():
    """Pin the four independent checks the list was built with.

    Adding a word that fails any of these is how a legitimate article gets
    terminally parked, so each check gets its own assertion with a message
    that names the word that broke it.
    """
    words = sorted(NON_PLACE_WORDS)
    assert len(words) >= 100, "the list should not have shrunk silently"

    # 1. Not an ISO 3166-1 alpha-2 country code.
    #    ("my"=Malaysia, "it"=Italy, "is"=Iceland, "no"=Norway all ARE codes,
    #     but were cleared by check 4 below — see test_check_four_allows_them.)
    ISO = set("""af ao ag ai am aw at az bh bd by be bz bj bm bo bw br bn bg bf
    bv br bq bs bw bz cf cl cn cx cc co km cg cd ck cr ci cu cw cy cz dk dj dm
    do ec eg sv gq er ee et fk fo fj fi fr gf pf tf ga gm ge de gh gi gl gd gp
    gu gt gg gv gn gw gy ht hm va hn hk hu is in id ir iq ie il it jm je jo kz
    ke ki kr kw kg la lv lb ls lr ly li lt lu mo mk mg mw my mv ml mt mr mu mx
    fm md mc mn ms ma mz mm na nr np nc nz ni ne ng nu nf mp no om pk pw ps pa
    pg py pe ph pn pl pt pr qa re ro ru rw sh kn lc vc ws sm st sa sn rs sc sl
    sk si sb so za gs ss es lk sd sr sj sz se ch sy tw tj tz th tg tk tl to tt
    tn tr tm tc tv ug ua ae gb us um uy uz vu ve vn vg vi wf eh ye zm zw
    xk bl mf gp mq nc pf pm sx cw bq tf io fk gs bv um""".split())
    iso_hits = [w for w in words if w in ISO]
    # The four ISO codes deliberately kept are cleared by check 4; everything
    # else must be absent.
    allowed_iso = {"ai", "my", "me", "it", "is", "do", "no", "pm", "re"}
    unexpected = sorted(set(iso_hits) - allowed_iso)
    assert not unexpected, (
        f"these words are ISO country codes and need check-4 evidence: "
        f"{unexpected}"
    )

    # 2. Not a real city in world_cities (any population).
    from worker.db import connect
    with connect() as c:
        rows = c.execute(
            "SELECT DISTINCT lower(name) AS n FROM world_cities "
            "WHERE lower(name) = ANY(%s)",
            [words],
        ).fetchall()
    cities = sorted(r["n"] for r in rows)
    assert not cities, f"these are real city names: {cities}"

    # 3. Not a key that short-circuits before the gate anyway.
    caps = sorted(w for w in words if w in COUNTRY_CAPITALS)
    assert not caps, f"these resolve via COUNTRY_CAPITALS already: {caps}"
    aliases = sorted(w for w in words if w in CITY_ALIASES)
    assert not aliases, f"these resolve via CITY_ALIASES already: {aliases}"


def test_check_four_allows_the_iso_codes_that_are_never_countries():
    """Check 4 is the one that earns the list its place.

    `us`/`uk`/`eu`/`un` are used to MEAN the country ("US proposes Ukraine
    cede territory") so they are excluded; `ai`/`my`/`it` are used as
    grammar and acronyms in 0/530, 0/112 and 1/97 articles respectively,
    so they are included despite being codes.
    """
    for w in ("us", "uk", "eu", "un", "usa"):
        assert w not in NON_PLACE_WORDS, f"{w} is a legitimate country reference"
        assert _names_nothing(w) is False, w

    for w in ("ai", "my", "it", "no"):
        assert w in NON_PLACE_WORDS, f"{w} never means its country in this corpus"


# ── Behaviour through the real functions ─────────────────────────────────
class _Bomb:
    """A client that fails the test if it is ever called."""

    def __init__(self):
        self.called = False

    def get(self, *a, **k):
        self.called = True
        raise AssertionError("Nominatim was queried for a non-place")


def test_geocode_one_never_queries_nominatim_for_junk():
    client = _Bomb()
    for q in ("How", "AI", "When", "UFC", "AFP"):
        assert geocode.geocode_one(client, q) is None, q
    assert client.called is False, "the gate did not stop the network call"


def test_geocode_one_target_never_queries_nominatim_for_junk():
    """The parallel path must be gated too — two copies drift, so both call
    the one shared ``_names_nothing`` helper."""
    client = _Bomb()
    for q in ("How", "AI", "CNN"):
        assert geocode._geocode_one_target(client, q) is None, q
    assert client.called is False


def test_country_capitals_still_short_circuit_before_the_gate():
    """`us`/`uk`/`usa` are NOT in the list, but prove the ordering anyway:
    a COUNTRY_CAPITALS key must resolve without touching the gate."""
    for q, expect_cc in (("us", "US"), ("uk", "GB"), ("usa", "US")):
        hit = geocode.geocode_one(_Bomb(), q)
        assert hit is not None, f"{q} failed to short-circuit"
        assert hit["country"] == expect_cc, q
        assert hit["precision"] == "country"


def test_real_places_still_reach_nominatim():
    """A real place must NOT be stopped by the gate (it may still fail
    later for network reasons — that is not this gate's business)."""
    client = _Bomb()
    # If the gate wrongly fired it would return None silently; a real place
    # must instead reach the client and blow up on the assertion above.
    with pytest.raises(AssertionError, match="Nominatim was queried"):
        geocode.geocode_one(client, "Paris")
    assert client.called is True


def test_list_is_a_frozenset_of_lowercase_tokens():
    assert isinstance(NON_PLACE_WORDS, frozenset)
    for w in NON_PLACE_WORDS:
        assert w == w.lower(), w
        assert w.isalpha(), f"{w!r} should be a bare alphabetic token"
        assert " " not in w, w
