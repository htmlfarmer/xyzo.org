"""
THE RANKING GATE (T1.3 acceptance).

The plan's acceptance criterion, verbatim: "a committed baseline number
(NDCG@10 of ts_rank_cd) and a test that FAILS when a model's score is
below it".

Four things are asserted here, in order of how easily they are got wrong:

1. THE BASELINE EXISTS AND IS A NUMBER. nn_model_registry has carried
   metrics = {} for article_understanding since it was written - an empty
   object, never a validation number. This fails on an empty or
   non-finite one.

2. THE EVAL SET HAS NOT DRIFTED FROM ITS OWN RECORD. baseline.json stores
   the sha256 of ranking.jsonl; if someone regenerates one without the
   other the two disagree and this fails. A baseline that has silently
   changed is worse than no baseline, because the model is then being
   compared against a number nobody chose.

3. THE METRICS ARE WHAT WE THINK THEY ARE. A perfect ordering scores 1.0
   and an empty query is skipped rather than scored zero - if that ever
   inverts, every downstream number means the opposite of its name.

4. THE GATE ITSELF. If eval/model_predictions.json exists, its NDCG@10
   must be >= the baseline. With no model file present the test passes
   (there is nothing to gate yet) but still asserts the baseline is
   recorded, so the day a model lands the comparison is already wired.
"""

import hashlib
import json
import math
import os
import sys

import pytest

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, REPO)

from worker.ranking_metrics import (  # noqa: E402
    mrr_at_k,
    ndcg_at_k,
    score_groups,
)

EVAL_DIR = os.path.join(REPO, "eval")
BASELINE = os.path.join(EVAL_DIR, "baseline.json")
JSONL = os.path.join(EVAL_DIR, "ranking.jsonl")
PREDICTIONS = os.path.join(EVAL_DIR, "model_predictions.json")


def _load_baseline():
    if not os.path.exists(BASELINE):
        pytest.skip("eval/baseline.json not built - run scripts/build_eval_set.py")
    with open(BASELINE) as fh:
        return json.load(fh)


def _load_records():
    with open(JSONL) as fh:
        return [json.loads(line) for line in fh if line.strip()]


class TestBaselineIsRecorded:
    def test_baseline_exists_and_is_a_real_number(self):
        b = _load_baseline()
        ndcg = b["baseline"]["ndcg_at_k"]
        mrr = b["baseline"]["mrr_at_k"]
        assert isinstance(ndcg, (int, float)) and math.isfinite(ndcg), (
            "baseline NDCG must be a finite number, not {} or null - "
            "an empty metrics object is exactly the disease this gate exists for"
        )
        assert 0.0 <= ndcg <= 1.0, f"NDCG outside [0,1]: {ndcg}"
        assert 0.0 <= mrr <= 1.0, f"MRR outside [0,1]: {mrr}"

    def test_the_set_actually_holds_labels(self):
        b = _load_baseline()
        assert b["positives"] > 0, "eval set has no relevant documents"
        assert b["queries"] > 0, "eval set has no queries"
        assert b["rows"] > b["positives"], (
            "every row is positive - no negatives to rank against"
        )

    def test_the_set_is_large_enough_to_gate_a_rerank(self):
        """Deliberately RED until the telemetry earns its keep.

        This is the one assertion here allowed to fail, and it is allowed to
        fail LOUDLY. The 139 labels are genuine reader engagement, but only
        13 of them can be attributed to a query defensibly - the click must
        sit within 5 minutes of the search AND the article must actually
        match that query. Pairing a click with "whenever the last search
        happened in this session" yields 119 pairs of which 15 match at all,
        because the session id persists in localStorage for weeks.

        A number built from the other 106 would read as a ranking metric
        while measuring the join, which is the failure T1.3b spent three
        permutation runs identifying. So the set ships as small as it
        honestly is, and this fails until the click telemetry produces more.

        See Q-N77 and README for the measured breakdown.
        """
        b = _load_baseline()
        usable = b.get("labels_used", 0)
        assert usable >= 100, (
            f"only {usable} query-attributable labels (need >= 100). The raw "
            f"telemetry has {b['positives']} positives in the set, but most "
            f"cannot be tied to the search that surfaced them: a click must "
            f"follow its search within 5 minutes AND match it lexically, or "
            f"the metric scores the join rather than the ranking. "
            f"Historically pin_click produced no usable rows at all because "
            f"only the DOM L.marker path recorded analytics - the canvas "
            f"renderer, which is what readers actually get, never called "
            f"trackPinView or computed dwell. That path now mirrors the DOM "
            f"one, so rows accrue from 2026-12-06; this turns green when "
            f"they have. See Q-N77."
        )


class TestFrozenIntegrity:
    def test_jsonl_matches_its_recorded_hash(self):
        b = _load_baseline()
        digest = hashlib.sha256(open(JSONL, "rb").read()).hexdigest()
        assert digest == b["ranking_jsonl_sha256"], (
            "eval/ranking.jsonl changed without eval/baseline.json being "
            "rebuilt - the baseline number no longer describes this data"
        )

    def test_the_reference_time_is_recorded(self):
        # The incumbent ranking has a freshness term, so without a frozen
        # reference time the same query returns a different order every
        # minute and the baseline is not reproducible.
        b = _load_baseline()
        assert b.get("frozen_at"), "baseline must record the frozen reference time"


class TestMetricsMeanWhatTheySay:
    def test_a_perfect_ordering_scores_one(self):
        assert ndcg_at_k([1, 0, 0, 0], 10) == pytest.approx(1.0)

    def test_the_worst_ordering_scores_lower(self):
        assert ndcg_at_k([0, 0, 0, 1], 10) < ndcg_at_k([1, 0, 0, 0], 10)

    def test_mrr_is_the_reciprocal_of_the_first_hit(self):
        assert mrr_at_k([1, 0], 10) == pytest.approx(1.0)
        assert mrr_at_k([0, 1, 0], 10) == pytest.approx(0.5)

    def test_an_empty_query_is_skipped_not_zeroed(self):
        # Scoring it zero would punish a model for the eval set being
        # empty there, and would drag the average down for no reason.
        r = score_groups({"a": [1, 0], "empty": [0, 0]}, k=10)
        assert r["queries"] == 1
        assert r["skipped"] == 1


def _score_predictions(groups):
    """NDCG@10 of a model's own ordering of each frozen candidate set."""
    return score_groups(groups, k=10)


class TestTheGate:
    def test_a_model_below_the_baseline_fails(self):
        b = _load_baseline()
        if not os.path.exists(PREDICTIONS):
            pytest.skip("no eval/model_predictions.json yet - nothing to gate")

        records = _load_records()
        labels = {}
        for rec in records:
            labels.setdefault(rec["query"] + "|" + rec["session"], {})[
                rec["candidate_id"]
            ] = rec["label"]

        with open(PREDICTIONS) as fh:
            preds = json.load(fh)

        groups = {}
        for gkey, order in preds["predictions"].items():
            if gkey not in labels:
                continue
            # A prediction naming a candidate outside the frozen set is
            # ignored; a frozen candidate the model omitted is appended, so
            # omitting a relevant document still costs it the rank.
            seen = set()
            rel = []
            for cid in order:
                if cid in labels[gkey] and cid not in seen:
                    rel.append(labels[gkey][cid])
                    seen.add(cid)
            for cid, lab in labels[gkey].items():
                if cid not in seen:
                    rel.append(lab)
            groups[gkey] = rel

        assert groups, "model_predictions shares no query keys with the eval set"

        score = _score_predictions(groups)
        base = b["baseline"]["ndcg_at_k"]
        assert score["ndcg"] >= base, (
            f"model NDCG@10 {score['ndcg']:.4f} is BELOW the committed "
            f"ts_rank_cd baseline {base:.4f} - a model that cannot beat the "
            f"incumbent does not ship (T1.3 acceptance)"
        )
