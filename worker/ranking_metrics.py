"""Ranking metrics for the frozen evaluation set (T1.3).

Three things this module exists to get right, each easy to get subtly
wrong:

1. NDCG IS NORMALISED PER QUERY, THEN AVERAGED. Summing DCG across all
   queries first would let a query with fifty relevant documents dominate
   one with a single relevant document - the metric would then measure
   "which query is biggest" rather than "how well did we rank".

2. IDCG IS THE IDEAL ORDERING OF THE SAME CANDIDATE SET, not of some
   universal corpus. If a query returns five candidates of which one is
   relevant, the ideal puts that one first - so NDCG is 1.0 exactly when
   the relevant document is first, whatever else is in the set.

3. A QUERY WITH NO RELEVANT DOCUMENT IS SKIPPED, NOT SCORED AS ZERO.
   There is no correct answer to rank, so scoring it zero would punish a
   model for the eval set being empty there. It is counted separately so
   the skip rate stays visible.

The metrics are dependency-free: the trainer imports them to score a run
and the gate test imports them to score a model, so the two can never
disagree about what a number means.
"""

import math
from typing import Dict, List, Sequence


def dcg_at_k(relevances: Sequence[int], k: int) -> float:
    """Discounted cumulative gain of the given ordering, cut at k."""
    total = 0.0
    for i, rel in enumerate(relevances[:k], start=1):
        # 2^rel - 1: a relevance of 2 is worth 3x a relevance of 1, not 2x.
        # Binary labels are all the reader telemetry produces today
        # (clicked / not clicked), so this reduces to rel / log2(i + 1) -
        # but the form is kept so graded labels cannot silently mean
        # something different later.
        total += (2.0 ** rel - 1.0) / math.log2(i + 1)
    return total


def ndcg_at_k(relevances: Sequence[int], k: int) -> float:
    """Normalised DCG: 1.0 is a perfect ordering of this candidate set."""
    actual = dcg_at_k(relevances, k)
    ideal = dcg_at_k(sorted(relevances, reverse=True), k)
    if ideal <= 0.0:
        return float("nan")  # nothing relevant - the caller must skip
    return actual / ideal


def mrr_at_k(relevances: Sequence[int], k: int) -> float:
    """Reciprocal rank of the FIRST relevant document, cut at k."""
    for i, rel in enumerate(relevances[:k], start=1):
        if rel > 0:
            return 1.0 / i
    return 0.0


def score_groups(
    groups: Dict[str, List[int]],
    k: int = 10,
) -> Dict[str, float]:
    """Average NDCG@k and MRR@k over query groups.

    `groups` maps a query key to its relevances IN RANK ORDER. Queries
    with no relevant document are dropped and reported in `skipped`, so a
    metric computed over five queries cannot be mistaken for one computed
    over five hundred.
    """
    ndcg_sum = 0.0
    mrr_sum = 0.0
    used = 0
    skipped = 0
    for rels in groups.values():
        if not any(r > 0 for r in rels):
            skipped += 1
            continue
        ndcg_sum += ndcg_at_k(rels, k)
        mrr_sum += mrr_at_k(rels, k)
        used += 1
    if used == 0:
        return {"ndcg": float("nan"), "mrr": float("nan"),
                "queries": 0, "skipped": skipped}
    return {
        "ndcg": ndcg_sum / used,
        "mrr": mrr_sum / used,
        "queries": used,
        "skipped": skipped,
    }
