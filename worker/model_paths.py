"""Where the embedding models live - one resolver, four callers.

T3.1, docs/XYZO_PLAN_2026-12-02.md.

Every model consumer used to call SentenceTransformer(hf-id) directly,
which reaches out to the HuggingFace Hub on first use. On a box with no
network the load fails - and worker/nn_train.py then did something much
worse than fail: it caught the exception, logged a warning, and trained
on abs(hash(text)) % 8192. Python hashes strings with a per-process seed
(PYTHONHASHSEED), so the vocabulary changed every run: the training run
completed, the registry recorded a version, and the artifact was worth
nothing. A silent fallback on a training path is worse than a crash,
because a crash is noticed.

The models are vendored at worker/data/models/<name>/ and this module
resolves them locally first. It never downloads: if the local copy is
missing the caller decides, and the right decision is to raise.
"""
from __future__ import annotations

import os
from pathlib import Path

# worker/ is a package, so this is repo-relative regardless of cwd.
MODEL_ROOT = Path(__file__).resolve().parent / "data" / "models"

# name -> the directory we vendored, when it differs from the HF id.
VENDORED = {
    "sentence-transformers/all-MiniLM-L6-v2": "all-MiniLM-L6-v2",
    "all-MiniLM-L6-v2": "all-MiniLM-L6-v2",
    "distilbert-base-nli-stsb-mean-tokens": "distilbert-base-nli-stsb-mean-tokens",
}


def local_path(model_name: str) -> Path | None:
    """The vendored directory for model_name, or None if we do not carry it.

    Accepts either the full HF id or the bare name - the callers disagree
    about which they pass, and making them agree is a bigger change than
    this one.
    """
    key = VENDORED.get(model_name)
    if key is None:
        p = Path(model_name)
        if p.is_dir():
            return p
        return None
    d = MODEL_ROOT / key
    return d if d.is_dir() else None


def resolve(model_name: str) -> str:
    """A string SentenceTransformer(...) will accept.

    Local copy when we have one, the Hub id otherwise - and the caller is
    expected to RAISE if that second path fails, not to improvise.
    """
    p = local_path(model_name)
    return str(p) if p else model_name


def require(model_name: str) -> str:
    """resolve(), but a missing local copy is an ERROR, not a download.

    Use this on a training path: a model that cannot be loaded must stop
    the run, because the alternative is a model trained on noise that no
    metric catches. The permutation control (docs/XYZO_PLAN_2026-12-02.md
    T1.3a) is what eventually does catch it, and that costs a whole
    training run to discover.
    """
    p = local_path(model_name)
    if p is None:
        raise FileNotFoundError(
            f"{model_name!r} is not vendored at {MODEL_ROOT}. "
            f"Refusing to fall back to a hash encoder: it would train on "
            f"noise that changes every run.",
        )
    return str(p)


def pick_device(torch_module):
    """One device policy for every model in the repo.

    THERE WERE TWO, and they disagreed. worker/nn_infer.py chose CPU (after
    the GPU probe was replaced by an explicit default) while
    worker/nn_train.py still did:

        DEVICE = torch.device("cuda" if torch.cuda.is_available() else "cpu")

    RankingModel.forward lives in nn_train.py and does batch["article_emb"]
    .to(DEVICE) — nn_train's DEVICE. So inference loaded the model onto CPU
    (map_location=DEVICE in nn_infer), passed CPU tensors in, and forward()
    moved them to CUDA while the weights stayed on CPU:

        RuntimeError: Expected all tensors to be on the same device, but
        found at least two devices, cpu and cuda:0

    Caught by a dry run of nn_infer after the CPU default landed. A device
    policy is exactly the kind of thing that must not have two
    implementations — the same rule as the AI client (T0.3).

    CPU by default; XYZO_NN_DEVICE=cuda opts in when the card is genuinely
    free. The models here are 127 MB, 15 KB and 289 KB and inference is a
    forward pass over a few hundred rows, so the GPU buys nothing and costs
    an audit of every .to() in a 1 400-line file.
    """
    if os.environ.get("XYZO_NN_DEVICE", "").lower() == "cuda" and torch_module.cuda.is_available():
        return torch_module.device("cuda")
    return torch_module.device("cpu")


if __name__ == "__main__":  # pragma: no cover - diagnostics
    for name in VENDORED:
        p = local_path(name)
        print(f"{name:55s} " + ("OK " + str(p) if p else "MISSING"))
