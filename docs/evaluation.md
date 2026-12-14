# Checking the score against labeled evidence

The score is a heuristic. No independently labeled evaluation collection was included. Unit tests cover implementation behavior and cannot establish forensic accuracy.

Keep a held-out JSON Lines file outside Git. Record one row per independently reviewed case. Use a unique pseudonymous ID, a boolean ground-truth label, the structured metadata and anomaly array from analysis, and whether extracted text was present. For example, the following illustrates the schema only.

```json
{"id":"sample-001","altered":false,"metadata":{},"anomalies":[],"has_text":true}
```

Include both original and deliberately modified examples. Record the edits independently of the tool, group related files by source, and keep source groups used for tuning separate from the final test set. Choose the threshold before inspecting the test outcomes. From the AI module directory run the following, replacing 60 with the prespecified threshold.

```sh
python evaluate.py /path/to/held-out.jsonl --threshold 60
```

The positive class is an altered sample with a score below the threshold. The tool reports true and false positives and negatives, sensitivity and specificity. Report class sizes, provenance, uncertainty and results by file format. Inspect errors such as unedited files with stripped metadata. Keep the score uncalibrated unless a separate validation study supports a stronger claim.
