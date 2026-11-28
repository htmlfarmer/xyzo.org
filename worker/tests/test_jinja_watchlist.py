"""The Jinja/Uganda watchlist entry (2026-11-27).

Owner report: two dev.to stories — a Portuguese Apache Airflow CVE and a
Pyrefly/Swift typing post — were pinned to Jinja, UG at "100% confident".

Root cause: `cities_text` matches the bare word "jinja" (the Jinja2
template engine) against world_cities row 10347 (Jinja, UG — pop 279,184,
over the 250k "medium" floor). Every other guard was silent because dev.to
carries country='', and each of them begins with `if src_country and …`:

  - auto_categorize cross-country Rule A / Rule B
  - the language-mismatch check
  - the source_country prior inside disambiguate()

The watchlist does not consult the source, so it is the only defence that
fires for a global platform. These tests run the REAL article texts from
the database through the REAL context window the pipeline passes
(title + body[:2000]).
"""
from worker.place_disambiguation import (
    disambiguate,
    ENTRIES,
    watchlisted_names,
)

# ── The two articles the owner reported ────────────────────────────────
# 155443625 — "processamento repetido de templates Jinja em dez
#             decoradores TaskFlow…" (jinja at char 298, inside the window)
# 154997590 — `"jinja2.*"` at char 4325, OUTSIDE the 2000-char window, so
#             this one is caught by "pyrefly" in the TITLE instead.
BAD_CTX = [
    ("CVE-2026-120353 no Apache Airflow pode executar comandos e expor "
     "credenciais\nO defeito decorre do processamento repetido de templates "
     "Jinja em dez decoradores TaskFlow distribuídos por quatro provedores",
     "airflow+templates Jinja"),
    ("My Framework Said Any: How a Pyrefly Error Led Me to Fix Typing in "
     "SwiftPY\nmodule = [\"asyncpg.*\", \"aiosmtplib.*\", \"jinja2.*\"]",
     "pyrefly in title"),
]

# ── Legitimate Jinja stories that must survive ────────────────────────
# 153572731 is a real Jinja, Uganda article (Nyege Nyege festival).
GOOD_CTX = [
    ("Too Muck Fun on the Nile: Inside Captain Morgan Muckpit's Amapiano "
     "takeover at Nyege Nyege 2026\nJinja, Uganda | THE INDEPENDENT | "
     "Across four days of mud, music, and magic at Adrift Overland Camp",
     "Nyege Nyege (real story)"),
    ("Floods displace thousands along the Nile\nResidents of Jinja "
     "reported damage to homes and crops.", "nile"),
    ("Kampala, Uganda — the president visited Jinja district.", "kampala"),
    ("Uganda's economy grew in Jinja last year.", "uganda"),
    ("Njeru and Bugembe residents evacuated as the river rose.",
     "neighbouring town"),
]


def test_entry_exists_and_is_bare():
    assert "jinja" in ENTRIES
    assert "jinja" in watchlisted_names()


def test_entry_has_both_patterns_and_rejects():
    e = ENTRIES["jinja"]
    assert e["patterns"], "keep patterns required"
    assert e["reject_patterns"], "reject patterns required"


def test_both_reported_articles_are_rejected():
    for ctx, label in BAD_CTX:
        keep, reason = disambiguate("Jinja", ctx, source_country=None)
        assert keep is False, (
            f"{label}: expected the template-engine reading to be dropped, "
            f"got keep=True ({reason})"
        )
        assert "Jinja" in reason


def test_reported_articles_rejected_even_with_a_source_country():
    """dev.to has country='' — but a source country must not rescue them."""
    for ctx, label in BAD_CTX:
        for cc in ("", "US", "UG", "BR"):
            keep, _ = disambiguate("Jinja", ctx, source_country=cc or None)
            assert keep is False, f"{label} source_country={cc!r} kept it"


def test_legitimate_uganda_stories_are_kept():
    for ctx, label in GOOD_CTX:
        keep, reason = disambiguate("Jinja", ctx, source_country=None)
        assert keep is True, f"{label}: a real Jinja story was dropped ({reason})"


def test_legitimate_stories_kept_from_a_foreign_source():
    """A Ugandan story read from a US/EU wire must still be kept."""
    for ctx, label in GOOD_CTX:
        keep, _ = disambiguate("Jinja", ctx, source_country="US")
        assert keep is True, f"{label}: dropped for a foreign source"


def test_reject_beats_qualified():
    """reject_patterns run BEFORE the qualified bypass — a tech article
    that the AI labelled "Jinja, UG" must still be dropped."""
    ctx = "Apache Airflow TaskFlow decorators and Jinja templates\nimport jinja2"
    keep, reason = disambiguate("Jinja, UG", ctx, source_country=None)
    assert keep is False, reason


def test_tech_words_alone_are_not_enough_without_jinja_context():
    """Guard against over-rejecting: a tech article that never mentions
    Jinja is not this entry's business (it is not on the call path)."""
    keep, _ = disambiguate("Kampala", "Flask vs Django in 2026", None)
    assert keep is True, "a tech word must not drop an unrelated city"


def test_watchlist_still_sorted_and_bare():
    names = watchlisted_names()
    assert names == sorted(names)
    assert all("," not in n for n in names)
