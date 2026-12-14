# EvidenceVault AI

EvidenceVault AI is an investigation workspace for collecting files, recording custody events, reviewing automated findings and comparing file hashes with a Solidity registry. This is a research project. Use synthetic data for demonstrations.

## Local setup

Use Node.js 24 with npm, Python 3.12?3.14, and a running MongoDB server. For features that use database transactions, configure MongoDB as a replica set. Install the Tesseract executable and add it to PATH for image OCR. Python packages alone do not install that executable.

Run these commands from the repository root. The activation command below is for PowerShell. On macOS or Linux use `source .venv/bin/activate`.

```powershell
npm ci --prefix backend
npm ci --prefix frontend --legacy-peer-deps
npm ci --prefix blockchain
python -m venv .venv
.venv\Scripts\Activate.ps1
python -m pip install -r ai-module/requirements.txt
node backend/scripts/setup-local.js
```

The last command creates a new ignored `backend/.env` using random local keys and refuses to overwrite an existing file. Retain the encryption key with your private backups. A different key cannot open existing files. Local recovery email is written to `backend/tmp/email`. The repository contains no user accounts or database snapshot.

Open three terminals at the repository root. Activate the virtual environment in the AI terminal.

| Component | Command | Local address |
| --- | --- | --- |
| Analysis | `python -m uvicorn app.main:app --app-dir ai-module --host 127.0.0.1 --port 8000` | http://127.0.0.1:8000/health |
| API | `npm start --prefix backend` | http://localhost:3000/api/health |
| UI | `npm start --prefix frontend` | http://localhost:4200 |

Register a local account, create an investigation and upload a small synthetic text file. The detail screen refreshes while the worker processes it. A production frontend build expects the API under the same origin at `/api`.

## Optional local chain

In a separate terminal run `npm run node --prefix blockchain`. Run `npm run deploy:local --prefix blockchain` from another terminal. In the private backend environment set `EVIDENCE_REGISTRY_ADDRESS` to the deployment address and configure `BLOCKCHAIN_PRIVATE_KEY` for an authorized disposable development signer. Use a local test network only. Restart the backend before uploading. Restarting an ephemeral network requires redeployment. Without configuration the registration remains pending. Existing pending records are not automatically backfilled.

## What a result means

- The API validates, hashes and encrypts the upload, stores the ciphertext on disk and records metadata in MongoDB. One API process polls MongoDB for pending work. Run a single backend instance. Uploads still buffer the file in memory, up to 500 MiB.
- Analysis and registration have separate states. A failed analysis stays in manual review even if the registry accepted the hash. Configured registration uses three attempts by default, with exponential backoff. Exhausted attempts require operator review. Interrupted jobs resume on restart. If a transaction landed before a crash, reconcile the on-chain record before retrying.
- A matching hash establishes a match to the registered bytes. It cannot establish who created a file or whether the original was genuine.
- Image processing can include OCR, metadata and anomaly checks. Plain text, plain email bodies and PDF text layers support extraction up to 100,000 characters. Scanned PDFs need separate OCR. WAV audio can include duration, channels and sample rate. Supported video containers can include dimensions and frame rate. Other media receive file-level classification and available metadata only. There is no speech transcription or comprehensive video analysis.
- The numeric score combines metadata, text presence and anomaly rules. It has no validated accuracy or probability interpretation. See [evaluation instructions](docs/evaluation.md).
- Summaries use local templates by default. Only set `ALLOW_EXTERNAL_AI=true` and `GROQ_API_KEY` in `ai-module/.env` if sharing the analysis is authorized. The Groq prompt can contain extracted text, metadata, classifications, anomalies, score and registry state. The AI service itself receives the original file from the backend. Restart it after configuration changes.
- Report export creates a PDF in the browser. Check generated summaries and source records before relying on them.

## Verification

Run the following from the root with the Python environment active.

```powershell
npm test --prefix backend -- --runInBand
npm run build --prefix frontend
npm run test:unit --prefix frontend
npm test --prefix blockchain
cd ai-module
python -m pytest -q
cd ..
```

Hardhat may download the Solidity compiler on its first run. The [continuous integration workflow](.github/workflows/checks.yml) runs the suites separately from any live deployment.

## Repository scope

Only source code, tests, lockfiles, public UI assets and current documentation belong here. Keep environment files, wallet material, uploads, database backups, labeled datasets, email outboxes, academic reports and local design drafts private. Check `git status --short` before pushing. No public data or generated coverage numbers are bundled.
