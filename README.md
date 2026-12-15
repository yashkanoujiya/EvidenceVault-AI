<div align="center">
  <img src="frontend/public/logo-mark.png" width="112" alt="EvidenceVault AI logo">
  <h1>EvidenceVault AI</h1>
  <p><strong>Follow a digital file from intake to investigation report.</strong></p>
  <p>Encrypted storage · Chain of custody · Local media analysis · Optional blockchain verification</p>
  <p>
    <a href="https://github.com/yashkanoujiya/EvidenceVault-AI/actions/workflows/checks.yml"><img src="https://github.com/yashkanoujiya/EvidenceVault-AI/actions/workflows/checks.yml/badge.svg?branch=main" alt="GitHub Actions checks"></a>
    <img src="https://img.shields.io/badge/Angular-21-b91c51?style=flat-square" alt="Angular 21">
    <img src="https://img.shields.io/badge/Node.js-24-266647?style=flat-square" alt="Node.js 24">
    <img src="https://img.shields.io/badge/Python-FastAPI-00776c?style=flat-square" alt="Python and FastAPI">
    <img src="https://img.shields.io/badge/Solidity-Hardhat-414866?style=flat-square" alt="Solidity and Hardhat">
  </p>
  <p><a href="#quick-start">Quick start</a> · <a href="#first-investigation">First investigation</a> · <a href="#architecture">Architecture</a> · <a href="#image-benchmark">Benchmark</a> · <a href="#testing">Testing</a></p>
</div>

EvidenceVault AI is a research application for organizing digital evidence. An investigator can open a case, upload a file, inspect its history, and export a PDF with the findings. The workspace keeps two questions separate. **Do the file’s bytes match the registered hash?** And **what does a reviewer need to investigate?**

![Evidence review report showing the file hash, uploader, investigation and local text analysis](docs/report.png)

*A synthetic harbor inspection record in the running app. [Open the original evidence view](docs/review.png) to compare the file hash and see the analysis and registration states.*

## What testing changed

The first scoring rule flagged **all 110 original images** in a development benchmark. We removed the rating from the interface and new reports. A narrower OpenCV check found 104 of 110 copy-move edits and flagged 17 originals. [See the full results and limitations](#image-benchmark).

A photograph can match its registered hash and still contain a duplicated region. The hash tells you whether the bytes match the registered version. The image check helps a reviewer decide where to look.

> [!IMPORTANT]
> Use synthetic files for demonstrations. Automated findings can miss edits or flag ordinary patterns. A matching hash cannot establish who created a file or whether it was genuine before registration.

## First investigation

1. **Create a case.** Register a local account, sign in, and select **New Investigation**.
2. **Add a file.** Upload a small text file containing a phrase you can recognize. The API computes a SHA-256 hash, encrypts the file with AES-256-GCM, and records custody events.
3. **Review the findings.** Open the evidence record and check the extracted phrase. Analysis runs in the background. Without a configured registry, registration stays pending.
4. **Export the report.** Open the case file in **Reports** and select **Export PDF** to download a browser-generated report.

### What the analyzer can read

| File | What to look for | Processing limits |
| --- | --- | --- |
| Photograph or screenshot | Visible text, metadata and repeated image regions | Similar patterns can trigger false alarms |
| PDF, text or email | PDF text layers, scanned pages, plain text and email bodies | 100,000 characters per document. OCR covers pages without text among the first 20 PDF pages |
| Audio | An offline transcript and available recording properties | First five minutes of supported audio. English model by default |
| Video | Timestamped text and brightness changes between samples | Up to eight sampled frames. No soundtrack analysis |

## Architecture

```mermaid
flowchart TB
    UI["Angular workspace"] --> API["Express API"]
    API --> Store["Encrypted files on disk"]
    API --> DB[("MongoDB · cases and custody")]
    DB --> Worker["Background worker"]
    Worker --> AI["FastAPI · local analysis"]
    Worker --> Chain["Optional Solidity registry"]
    AI -. "Opt-in summary" .-> Groq["Groq"]
    classDef core fill:#103b43,color:#ffffff,stroke:#40b6aa
    classDef optional fill:#242d43,color:#ffffff,stroke:#94a3b8,stroke-dasharray:4 3
    class API,UI,Worker core
    class Chain,Groq optional
```

| Source | Responsibility |
| --- | --- |
| [Angular frontend](frontend/src/app) | Investigations, uploads, review screens and PDF export |
| [Node.js backend](backend/src) | User roles, custody records, file storage and background processing |
| [Python analysis service](ai-module/app) | OCR, speech recognition, image analysis and summaries |
| [EvidenceRegistry.sol](blockchain/contracts/EvidenceRegistry.sol) | Register a file hash and compare it with a later hash. Original files stay off-chain |

The [worker](backend/src/services/evidence.worker.js) tracks analysis and registration independently. An analysis failure stays in manual review even if the blockchain transaction succeeds.

## Image benchmark

The [repeated-region detector](ai-module/app/services/regions.py) looks for groups of matching features that fit the same geometric transformation. This can reveal a **copy-move edit**, where someone copies part of an image to another location in the same picture.

| MICC-F220 development benchmark | Flagged for review | Unflagged |
| --- | ---: | ---: |
| 110 images with copy-move edits | **104** | 6 missed edits |
| 110 original images | 17 false alarms | **93** |

The detector classified **197 of 220 images correctly** on [MICC-F220](https://www.kaggle.com/datasets/aiotsir/micc-f220). The earlier score flagged every original at the tested cutoff. We removed that score from the interface and new reports. The API retains the field for compatibility.

This development benchmark covers one dataset and one kind of edit. The detector was designed after observing the baseline on these images. Independent validation is still needed. [Read the methodology and reproduce the results](docs/evaluation.md).

## Quick start

Install Node.js 24 with npm, Python 3.12–3.14 and MongoDB. Start MongoDB locally on port 27017. Use a replica set for features that require transactions. Install the Tesseract executable on your PATH for image OCR.

### 1. Clone and install

```sh
git clone https://github.com/yashkanoujiya/EvidenceVault-AI.git
cd EvidenceVault-AI
npm ci --prefix backend
npm ci --prefix frontend --legacy-peer-deps
npm ci --prefix blockchain
python -m venv .venv
```

Activate the environment with `.venv\Scripts\Activate.ps1` in PowerShell or `source .venv/bin/activate` on macOS and Linux. Then run the following from the repository root.

```sh
python -m pip install -r ai-module/requirements.txt
node backend/scripts/setup-local.js
```

The setup script creates an ignored `backend/.env` with random local keys. It refuses to overwrite an existing file. Keep the encryption key with your private backups. A replacement key cannot decrypt earlier uploads.

### 2. Start three services

Use a separate terminal for each command. Activate the Python environment in the analysis terminal.

| Service | Command | Open |
| --- | --- | --- |
| Analysis | `python -m uvicorn app.main:app --app-dir ai-module --host 127.0.0.1 --port 8000` | [Health check](http://127.0.0.1:8000/health) |
| API | `npm start --prefix backend` | [Health check](http://localhost:3000/api/health) |
| Frontend | `npm start --prefix frontend` | [Open the workspace](http://localhost:4200/) |

[Try your first investigation](#first-investigation) using a synthetic file. No external AI key or blockchain wallet is needed for this walkthrough.

### 3. Optional services

<details>
<summary><strong>Offline speech recognition and scanned-page OCR</strong></summary>

Run `python ai-module/setup_speech.py` once to download and verify the [small US English Vosk model](https://alphacephei.com/vosk/models). Set `VOSK_MODEL_PATH` to use another local model.

If Tesseract is unavailable, install the fallback for scanned PDFs and video frames with `python -m pip install -r ai-module/requirements-ocr.txt`. Standalone image OCR still requires Tesseract. Restart the analysis service after configuration changes.

</details>

<details>
<summary><strong>Local blockchain registration</strong></summary>

Run `npm run node --prefix blockchain` in a separate terminal. From another terminal run `npm run deploy:local --prefix blockchain`.

Set `EVIDENCE_REGISTRY_ADDRESS` and `BLOCKCHAIN_PRIVATE_KEY` in your private backend environment for an authorized disposable development signer. Use a local test network only. Restart the API before uploading a new file.

An ephemeral chain needs a fresh deployment after restart. Existing pending records are not automatically backfilled. Registration gets three attempts by default, with exponential backoff. If a transaction landed before an interruption, check the on-chain record before retrying.

</details>

<details>
<summary><strong>External summaries and data handling</strong></summary>

Local templates are the default. The analysis service receives the original file from the API. With explicit authorization to share analysis data, you can set `ALLOW_EXTERNAL_AI=true` and `GROQ_API_KEY` in `ai-module/.env` and restart the service.

The external prompt can include extracted text, metadata, classifications, anomalies and registry state. Keep private settings, wallet material, evidence, datasets, email outboxes and database backups out of Git.

</details>

## Testing

From the repository root with the Python environment active, run the component suites and production build.

```sh
npm test --prefix backend -- --runInBand
npm run build --prefix frontend
npm run test:unit --prefix frontend
npm test --prefix blockchain
cd ai-module
python -m pytest -q
cd ..
```

For the [browser test](tests/e2e/browser.cjs), keep MongoDB running locally and complete the build and contract tests above. Hardhat may download its compiler on the first run.

```sh
cd frontend
npx playwright install chromium
cd ..
python tests/e2e/run.py
```

The test uses a temporary database, local chain and synthetic user. It covers registration, login, case creation, upload, text extraction, on-chain hash comparison and PDF download. Set `E2E_CHANNEL` to `chrome` to use installed Chrome. [View GitHub Actions runs](https://github.com/yashkanoujiya/EvidenceVault-AI/actions).

## Operating limits

Run a single backend instance. The worker polls MongoDB for pending jobs and resumes interrupted work after restart. Uploads buffer up to 500 MiB in memory. Analysis has a two-minute timeout. Local recovery email goes to `backend/tmp/email`. A production frontend build expects the API at `/api` on the same origin.

## Contributing

See the [contribution guide](CONTRIBUTING.md) for local checks, synthetic test data and reporting changes to the image detector.
