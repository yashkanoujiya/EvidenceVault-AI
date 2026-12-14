# Image review benchmark

The legacy heuristic failed to distinguish originals from copy-move edits at the prespecified cutoff. The UI and PDF omit the numeric rating. New local summaries and external model prompts also omit it. The API still returns the original field for compatibility. Never interpret it as a probability or use it to approve or reject evidence.

## MICC-F220

On 15 December 2026 we ran all 220 JPEG files in [MICC-F220](https://www.kaggle.com/datasets/aiotsir/micc-f220) using the archive's groundtruthDB_220.txt labels. Label 1 denotes an altered file. The application received a neutral filename and no label. There were 110 original and 110 modified images. The benchmark used Windows, Python 3.14 and OpenCV 4.13 with local summaries and no Tesseract installation.

| Check | Altered flagged | Originals unflagged | False alarms | Missed edits | Accuracy |
| --- | ---: | ---: | ---: | ---: | ---: |
| Legacy score below 60 | 110 | 0 | 110 | 0 | 50.00% |
| Repeated-region check | 104 | 93 | 17 | 6 | 89.55% |

The repeated-region check had 94.55% sensitivity and 84.55% specificity. There were no unsupported items in this run. A file with too few distinct features is reported as unsupported. It must not be counted as an authentic image.

This check matches local SIFT features in spatially separated areas of the same image. At least six distinct pairs must agree with a common geometric transform, with minimum area checks on both groups. Repeated structures can generate false alarms. Small, smooth or heavily transformed copied patches may be missed.

The check was designed after seeing the baseline fail on this dataset. Its settings were fixed before measuring the new check, but this is a development benchmark, not an independent final validation study. The numbers do not transfer to splicing, generated images, documents, other media or the overall application. Do not infer that an unflagged file is genuine. Review the source, its provenance and individual findings.

## Reproduce

Download the ZIP separately from the dataset link. Do not commit the images. The benchmarked archive has SHA-256 digest `f5e303b328f004c5cd05eb2a5f3d38a0bb418903c2b58234efbc4f73ef8fb0a2`. From the root with the Python environment activated, run the following command.

```sh
python ai-module/benchmark_micc.py /path/to/micc.zip
```

The command prints the archive digest, the legacy confusion matrix and repeated-region counts. A run can take several minutes. OCR availability may change legacy inputs. The repeated-region check only uses image pixels.

## Evaluating the legacy score on additional samples

Keep a held-out JSON Lines file outside Git. Record one row per independently reviewed case. Use a unique pseudonymous ID, a boolean ground-truth label, the structured metadata and anomaly array from analysis, and whether extracted text was present. For example, the following illustrates the schema only.

```json
{"id":"sample-001","altered":false,"metadata":{},"anomalies":[],"has_text":true}
```

Include both original and deliberately modified examples. Record the edits independently of the tool, group related files by source, and keep source groups used for tuning separate from the final test set. Choose the threshold before inspecting the test outcomes. From the AI module directory run the following, replacing 60 with the prespecified threshold.

```sh
python evaluate.py /path/to/held-out.jsonl --threshold 60
```

The positive class is an altered sample with a score below the threshold. The tool reports true and false positives and negatives, sensitivity and specificity. Report class sizes, provenance, uncertainty and results by file format. Inspect errors such as unedited files with stripped metadata. Keep the score uncalibrated unless a separate validation study supports a stronger claim.
