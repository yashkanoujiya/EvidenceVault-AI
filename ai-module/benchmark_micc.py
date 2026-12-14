"""Run the unchanged upload analysis on MICC-F220 with a frozen threshold."""
import argparse
import asyncio
import hashlib
import json
import logging
import os
import tempfile
import time
import zipfile
from pathlib import Path

os.environ["ALLOW_EXTERNAL_AI"] = "false"
from app.routers.analysis_router import _run_analysis_pipeline
from evaluate import evaluate
from app.services.regions import check_regions


async def benchmark(archive):
    rows = []
    counts = dict(tp=0, tn=0, fp=0, fn=0, unsupported=0)
    with zipfile.ZipFile(archive) as source, tempfile.TemporaryDirectory() as directory:
        labels = source.read("MICC-F220/groundtruthDB_220.txt").decode().splitlines()
        path = Path(directory) / "sample.jpg"
        for line in labels:
            if not line.strip():
                continue
            filename, label = line.split()
            if label not in ("0", "1"):
                raise ValueError("Bad label")
            raw = source.read("MICC-F220/" + filename)
            region = check_regions(raw)
            if not region.supported:
                counts["unsupported"] += 1
            else:
                key = ("tp" if label == "1" else "fp") if region.flagged else ("fn" if label == "1" else "tn")
                counts[key] += 1
            path.write_bytes(raw)
            result = await _run_analysis_pipeline(
                raw, str(path), "blind", "image/jpeg", path.name, time.time()
            )
            if result.status.value != "complete":
                raise ValueError("Incomplete analysis")
            rows.append(dict(id=filename, altered=label == "1",
                             metadata=result.metadata.model_dump(),
                             anomalies=[a.model_dump() for a in result.anomalies],
                             has_text=bool(result.extractedText and result.extractedText.strip())))
    if len(rows) != 220 or sum(r["altered"] for r in rows) != 110:
        raise ValueError("Expected 110 positives and 110 negatives")
    metrics = evaluate(rows, 60)
    metrics["regions"] = counts
    metrics["sha256"] = hashlib.sha256(archive.read_bytes()).hexdigest()
    return metrics


if __name__ == "__main__":
    logging.disable(logging.WARNING)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    print(json.dumps(asyncio.run(benchmark(parser.parse_args().archive)), indent=2))
