"""slim() must carry the API's answer through, not re-enumerate it.

Reported 2026-11-28, while fixing a search that said "74 stories" over an
empty map: /api/pins gained `match_mode` and `terms` so the status line can
tell the reader that a search had to relax from AND to OR — and the
pre-index's `slim()` REBUILT the payload from an allow-list of three keys
(pins / next_cursor / has_more), dropping both fields on the way into
`search_preindex`.

The failure is silent and selective: only readers who hit the fast path get
the stored answer, so a BROAD match served from the pre-index read as a
STRICT one — the precise lie the field exists to prevent, reintroduced one
layer above the code that removed it. A storer that enumerates the contract
drops the next field added to it, every time, and nothing fails loudly.

The rule this pins: `slim()` removes `word_freq` (711 KB of a 1.5 MB
answer, fetched on demand instead) and carries EVERY OTHER top-level key.
"""
import importlib.util
import sys
from pathlib import Path

import pytest

_SPEC = importlib.util.spec_from_file_location(
    "search_preindex", Path(__file__).resolve().parents[1] / "search_preindex.py"
)
_mod = importlib.util.module_from_spec(_SPEC)
sys.modules["search_preindex"] = _mod
_SPEC.loader.exec_module(_mod)
slim = _mod.slim


def base_payload():
    return {
        "pins": [
            {"id": 1, "title": "a", "word_freq": {"jinja": 5}},
            {"id": 2, "title": "b", "word_freq": None},
        ],
        "next_cursor": "abc",
        "has_more": True,
    }


def test_word_freq_is_dropped_from_every_pin():
    out = slim(base_payload())
    assert all("word_freq" not in p for p in out["pins"])
    assert out["pins"][0]["title"] == "a"
    assert out["pins"][1]["id"] == 2


def test_the_three_original_keys_survive():
    out = slim(base_payload())
    assert out["next_cursor"] == "abc"
    assert out["has_more"] is True
    assert len(out["pins"]) == 2


def test_match_mode_and_terms_are_carried_through():
    # THE DEFECT. Without these the pre-index serves a broad match that
    # reads as strict — the frontend's searchModeNote() then stays silent
    # about a search that WAS relaxed.
    payload = base_payload()
    payload["match_mode"] = "any"
    payload["terms"] = ["tech", "jinja", "uganda"]
    out = slim(payload)
    assert out["match_mode"] == "any"
    assert out["terms"] == ["tech", "jinja", "uganda"]


def test_a_strict_answer_carries_its_mode_too():
    payload = base_payload()
    payload["match_mode"] = "all"
    payload["terms"] = ["jinja"]
    assert slim(payload)["match_mode"] == "all"
    assert slim(payload)["terms"] == ["jinja"]


def test_any_future_field_survives_without_a_code_change():
    # The general form of the rule: the storer must not need editing when
    # the API's contract grows. An allow-list fails this the moment a field
    # is added — silently, and only for cached readers.
    payload = base_payload()
    payload["some_field_added_next_year"] = {"nested": 1}
    out = slim(payload)
    assert out["some_field_added_next_year"] == {"nested": 1}


def test_a_field_called_word_freq_at_the_top_level_is_not_special():
    # word_freq is removed PER PIN. A top-level key of the same name is not
    # the payload's word_freq and is carried like any other — the rule is
    # "delete nothing", not "delete anything called word_freq".
    payload = base_payload()
    payload["word_freq_note"] = "documentation"
    assert slim(payload)["word_freq_note"] == "documentation"


def test_the_input_is_not_mutated():
    payload = base_payload()
    slim(payload)
    assert "word_freq" in payload["pins"][0], "slim() must not edit its input"
