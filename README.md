# MARS

Multilingual AI Retraining & Self-Learning System. A local, offline AI engineering platform for importing, training, evaluating, improving and deploying models in English, Simplified and Traditional Chinese, Korean and Russian. The requirements are in [docs/MARS-SRS-001.md](docs/MARS-SRS-001.md).

## Stack

| Layer | Versions |
|---|---|
| Runtime | Node 12.22.12, npm 6.14.16 |
| Backend | Express 4.18.2, TypeScript 4.9.5, mysql2 2.3.3, ws 8.13.0 |
| Frontend | Next.js 12.3.4, React 18.2.0, MUI 5.15.20 |
| Database | MySQL 5.6-compatible SQL (tested on 5.6.51) |
| AI workers | Python 3.7: scikit-learn 1.0.2, ONNX Runtime 1.14.1, skl2onnx 1.14.1, pandas 1.3.5 |

All JavaScript dependencies live in one `node_modules` at the repository root. `backend/` and `frontend/` have no dependencies of their own and call their tools through `../node_modules`. Run `npm install` only at the root.

## What is built

| SRS area | Screens | API |
|---|---|---|
| Security and users | Sign-in, password change, users, roles, audit log | `/auth`, `/users`, `/roles`, `/audit-logs` |
| Model management | Model library, import, registry with lineage, version detail, comparison | `/models` |
| ONNX Studio | Inspect, test inference, benchmark, optimize, quantize | `/models/versions/:id/{inspect,infer,benchmark,optimize,quantize}` |
| Data engineering | Datasets, versions, profiling, cleaning pipeline, splits with leakage check, merge | `/datasets` |
| Annotation | Tasks, assignment, keyboard labelling, review, Fleiss' kappa, export to a dataset version | `/annotation` |
| Training | Experiments, full retraining, fine-tuning, live curves, pause, resume, cancel, compare | `/training` |
| Evaluation | Per-language metrics, confusion matrix, error samples, regression comparison | `/evaluations` |
| Self-learning | Feedback queue, learning cycles with regression gate and human approval | `/learning` |
| Knowledge | Document sources, upload, approval, offline multilingual search (BM25) | `/knowledge` |
| Multilingual | Language registry, detection, normalisation, resources, tokenizers, translation through a deployed local model | `/languages`, `/tokenizers`, `/translation` |
| Deployment | Local inference services, approval, start, stop, rollback, test prediction, health | `/deployments` |
| Monitoring | CPU, RAM, disk and GPU (live and history), job statistics, model health, drift (PSI) | `/monitoring` |
| Administration | Policy settings, storage, backups with verification and recovery test, offline packages | `/admin` |
| Jobs | Queue with CPU/GPU slots, logs, cancel | `/jobs` |

Every module page is translated through `frontend/lib/ui-dict.ts`. The zh-CN, zh-TW, ko and ru strings were drafted by machine and need review by native speakers before release.

## Layout

```
backend/     Express API: src/, migrations/, scripts/ (migrate, create-admin, restore-backup), test/
frontend/    Next.js UI: pages/, components/, lib/
ai-engine/   Python 3.7 workers (one process per job), requirements, tests, sample data generator
scripts/     PowerShell: hardware check, offline repo build/install; database creation SQL
docs/        SRS, setup guide, dependency compatibility matrix
```

Setup: [docs/SETUP.md](docs/SETUP.md). Version decisions: [docs/dependency-matrix.md](docs/dependency-matrix.md).

## How the parts fit

- The backend owns the database and the storage folder. Long work (training, evaluation, conversion, backups) becomes a row in `jobs`.
- The job runner starts `python -I -u ai-engine/workers/run.py` for each job, with a minimal environment and a scratch folder. Imported models are never loaded inside the Node process.
- Progress, metrics and logs stream back over stdout. The backend stores them and pushes events over the WebSocket at `/api/v1/ws`. The UI polls the REST endpoints, so it works through the Next.js proxy as well.
- Deployments run `serve.py` as a separate process on 127.0.0.1 and are watched every minute for latency, errors and drift.

## Checks

```powershell
npm run typecheck        # backend and frontend
npm test                 # backend unit tests; set MARS_TEST_DB for API and end-to-end tests
npm run test:python      # AI worker tests
npm run build            # backend and frontend production builds
```
