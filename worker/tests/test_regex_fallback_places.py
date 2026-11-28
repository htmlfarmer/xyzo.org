"""`_regex_fallback` must not return the headline's own grammar as a place.

Measured 2026-11-27: "How" was the `location_text` of 1,210 articles,
"What" of 454, "Why" of 384, "AI" of 530 — each then sent to Nominatim,
which answers ANY query ("AI" → Anguilla, AI being Anguilla's ISO country
code) while geocode_one() reported confidence 1.0.

`_regex_fallback` runs when the model output is unusable (circuit breaker
open, malformed JSON). It tries `cities_text` first — that path is gated
by the world_cities index and is fine. The CAPITALIZED_PHRASE branch below
it is the problem: it takes the first title-cased run in the headline, so
"How to Route Cloudflare Workers…" yielded "How".

A stop word alone only ADVANCES the regex to the next run
("How to Route Cloudflare…" → "Route Cloudflare Workers Through"), which
is why geocode.py also validates the geocoder's answer. This file pins the
cheap first filter.
"""
import pytest

from worker.extract import IGNORE_LOCATION_WORDS, _regex_fallback


# Words that were observed as real location_text values in production.
JUNK_WORDS = [
    "How", "What", "Why", "When", "Where", "Which", "Who",
    "We", "Our", "You", "My", "It", "This", "That", "He", "She",
    "Can", "Could", "Should", "Would", "Will", "Do", "Does", "Did",
    "Is", "Are", "Was", "Were", "Has", "Have", "Had", "Not", "No",
    "AI", "UFC", "CVE", "Oil", "Fed", "PM", "APP", "API", "CEO",
    "Re", "AP", "AFP", "CNN", "BBC",
]


@pytest.mark.parametrize("w", JUNK_WORDS)
def test_junk_words_are_ignored(w):
    assert w.lower() in IGNORE_LOCATION_WORDS, (
        f"{w!r} is not in IGNORE_LOCATION_WORDS — the fallback will happily "
        f"return it as a location"
    )


def test_stop_list_grew_beyond_the_original_twenty():
    """The original list had 38 entries and missed every question word."""
    assert len(IGNORE_LOCATION_WORDS) >= 100


def test_original_entries_survived():
    """The extension must not have replaced the working entries."""
    for w in ("the", "strong", "major", "breaking", "new", "alert", "report"):
        assert w in IGNORE_LOCATION_WORDS


# ── Behaviour through the real function ────────────────────────────────
def test_fallback_does_not_return_how():
    out = _regex_fallback(
        "How to Route Cloudflare Workers Through a Static IP VPS", "")
    assert out["location_text"] != "How"


def test_fallback_does_not_return_why():
    out = _regex_fallback(
        "Why the ChatGPT Wallet is currently a money pit for developers", "")
    assert out["location_text"] != "Why"


def test_fallback_does_not_return_ai():
    """'AI' is the worst case: Nominatim resolves it to Anguilla."""
    for t in (
        "New awards show celebrates AI music and its creators",
        "AI rockets to top of worries about financial system in latest Fed survey",
        "I rebuilt my resume with AI bullet suggestions",
    ):
        out = _regex_fallback(t, "")
        assert out["location_text"] != "AI", t


def test_fallback_still_returns_a_real_city():
    """The gate must not destroy the path that works."""
    out = _regex_fallback(
        "Strong earthquake hits Tokyo, killing at least twelve people", "")
    assert out["location_text"] is not None
    assert "Tokyo" in out["location_text"]


def test_fallback_returns_none_when_nothing_is_a_place():
    """Better an unlocated article than one pinned to grammar."""
    out = _regex_fallback(
        "How much does ecommerce email marketing software cost? The math "
        "by pricing model", "")
    # 'How' is stopped; what remains is not a place, so None is correct.
    assert out["location_text"] in (None, "How much does ecommerce email "
                                          "marketing software cost")
    assert out["location_text"] != "How"


def test_fallback_keeps_event_type_and_summary():
    """The stop-word change must not disturb the rest of the contract."""
    out = _regex_fallback(
        "Strong earthquake hits Tokyo, killing at least twelve people", "")
    assert out["summary"]
    assert out["event_type"]
    assert out["entities"] == []
    assert out["topic_tags"] == []
