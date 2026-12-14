"""Evaluate a frozen heuristic on independently labeled, held-out cases."""
import argparse
import json
from collections import Counter
from pathlib import Path

from app.models.schemas import AnalysisMetadata, AnomalyEntry
from app.services.scorer_service import compute_authenticity_score


def evaluate(rows, threshold):
    counts = Counter()
    seen = set()
    for row in rows:
        if not row["id"] or row["id"] in seen or type(row["altered"]) is not bool:
            raise ValueError("Expected unique IDs and boolean labels")
        if type(row["has_text"]) is not bool:
            raise ValueError("has_text must be a boolean")
        seen.add(row["id"])
        score = compute_authenticity_score(
            AnalysisMetadata.model_validate(row["metadata"]),
            [AnomalyEntry.model_validate(a) for a in row["anomalies"]],
            "present" if row["has_text"] else None,
        )
        counts[row["altered"], score < threshold] += 1
    tp, fn = counts[True, True], counts[True, False]
    tn, fp = counts[False, False], counts[False, True]
    if not (tp + fn and tn + fp):
        raise ValueError("Both ground-truth classes are required")
    return dict(threshold=threshold, cases=len(seen), tp=tp, tn=tn, fp=fp, fn=fn,
                sensitivity=tp / (tp + fn), specificity=tn / (tn + fp))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dataset", type=Path)
    parser.add_argument("--threshold", required=True, type=int, choices=range(101))
    args = parser.parse_args()
    with args.dataset.open(encoding="utf-8") as data:
        print(json.dumps(evaluate(map(json.loads, data), args.threshold), indent=2))
