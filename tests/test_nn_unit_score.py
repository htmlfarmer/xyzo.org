"""
Tests for the NN score guard.

Why this exists (2026-11-14): two separate ways a model score left the
[0, 1] range and the database said so.

  (1) A COSINE THAT OVERSHOOTS 1.0 — 1.0000001192092896 — rejected by
      the `nn_event_pair_predictions_score_check` constraint, so the
      event-matching INSERT failed for every pair of identical
      headlines (exactly the pairs the matcher cares most about).

  (2) A SCORE THAT IS NOT FINITE — NaN — which PostgreSQL accepts
      happily into a double precision column, so it never errored; it
      just poisoned every reader, because COALESCE does not replace NaN.

Run with: pytest tests/test_nn_unit_score.py -v
"""

import math

import pytest


@pytest.fixture(scope="module")
def unit_score():
    """The helper under test.

    `worker` is a package (worker/__init__.py exists) and pytest.ini
    puts the repo root on the path, so the module is imported the way
    the worker imports it — loading it by path would break its own
    `from .db import connect`.
    """
    from worker.nn_infer import _unit_score
    return _unit_score


class TestCosineOvershoot:
    def test_the_exact_value_from_the_log_is_clamped(self, unit_score):
        """The number PostgreSQL printed in the DETAIL line."""
        assert unit_score(1.0000001192092896) == 1.0

    def test_a_cosine_just_above_one_becomes_exactly_one(self, unit_score):
        assert unit_score(1.0000001) == 1.0
        assert unit_score(1.0) == 1.0

    def test_a_cosine_inside_the_range_is_untouched(self, unit_score):
        assert unit_score(0.75) == 0.75
        assert unit_score(0.5) == 0.5
        assert unit_score(0.0) == 0.0

    def test_a_negative_cosine_becomes_zero(self, unit_score):
        """A negative cosine is not a similarity the schema accepts."""
        assert unit_score(-0.3) == 0.0


class TestNonFiniteScores:
    def test_nan_becomes_the_neutral_default(self, unit_score):
        assert unit_score(float("nan")) == 0.5
        assert not math.isnan(unit_score(float("nan")))

    def test_infinity_becomes_the_neutral_default(self, unit_score):
        assert unit_score(float("inf")) == 0.5
        assert unit_score(float("-inf")) == 0.5

    def test_a_non_numeric_value_becomes_the_neutral_default(self, unit_score):
        assert unit_score(None) == 0.5
        assert unit_score("not a number") == 0.5


class TestGuarantee:
    def test_every_output_is_inside_the_range(self, unit_score):
        """The whole point: whatever goes in, [0, 1] comes out."""
        for value in (1.0000001192092896, -1.0, 0.0, 0.5, 1.0,
                      float("nan"), float("inf"), float("-inf"), None, "x", 2.5):
            out = unit_score(value)
            assert 0.0 <= out <= 1.0, f"{value!r} -> {out!r}"

    def test_the_default_is_the_neutral_value_the_leaderboard_uses(self, unit_score):
        """0.5 is what `COALESCE(nn_r.score, 0.5)` falls back to."""
        assert unit_score(float("nan"), default=0.5) == 0.5
