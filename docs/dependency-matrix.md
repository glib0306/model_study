# MARS dependency compatibility matrix

Deliverable 14 of MARS-SRS-001 (section 96), required by section 10.1. Every row has a status:

- **verified**: installed and tested on a named machine, with the date
- **candidate**: chosen on paper, not yet tested on the target workstation
- **blocked**: known not to work with the pinned stack

The target workstation is a Xeon E-2176G with a Quadro P1000 (Pascal, compute 6.1, 4 GB) and 32 GB RAM, running Windows 10 x64. Phase 1 was developed on a different machine (i5-10210U, Windows 11, no NVIDIA GPU), so no GPU row is verified yet.

## Application layer

| Component | Version | Status | Notes |
|---|---|---|---|
| Node.js | 12.22.12 | verified 2026-12-19, dev laptop | Last 12.x. Next.js 12 needs 12.22.0 or newer. End-of-life since April 2022. |
| npm | 6.14.16 | verified 2026-12-21, dev laptop | Ships with Node 12.22.12. npm 6 has no workspaces, so the root package.json holds every dependency and backend/ and frontend/ resolve them from ../node_modules. One install, one copy of React. |
| TypeScript | 4.9.5 | verified 2026-12-19 | Backend and frontend. Target ES2019 so `?.` and `??` are downlevelled for Node 12. |
| Express | 4.18.2 | verified 2026-12-19 | |
| mysql2 | 2.3.3 | verified 2026-12-19 against MySQL 5.6.51 | 3.x also supports Node 12, but 2.3.3 is the conservative pin. |
| bcryptjs | 2.4.3 | verified 2026-12-19 | Pure JS: no native build tools on the offline machine. |
| zod | 3.22.4 | verified 2026-12-19 | Request validation. Needs TS 4.5 or newer. |
| ws | 8.13.0 | verified 2026-12-21 | WebSocket server. Needs Node 10 or newer. |
| jest / ts-jest | 27.5.1 / 27.1.5 | verified 2026-12-19 | Jest 28 and later need Node 14 or newer. |
| Next.js | 12.3.4 | verified 2026-12-21: production build of 43 pages | Last 12.x. Next 13 needs Node 16.8 or newer. Rewrites proxy /api/v1 but not WebSocket upgrades, so pages poll. |
| React / react-dom | 18.2.0 | verified 2026-12-21 with Next 12.3.4 | Next 12.2 and later support React 18. @types/react 18.2.48. |
| MUI | @mui/material 5.15.20 | verified 2026-12-21 | Requires @emotion/react 11.11.4 and @emotion/styled 11.11.5. |

Two transitive dev-only packages declare newer Node engines (`node-releases` through Babel, `@noble/hashes` through superagent). npm 6 only warns about them, and tests pass. They are not shipped in the backend runtime.

## Database

| Component | Version | Status | Notes |
|---|---|---|---|
| MySQL | 5.6.51 | verified 2026-12-21: migrations, API integration tests and the end-to-end pipeline test (37 tests) | 5.6.3 itself is a pre-GA milestone. The schema avoids features newer than 5.6.3. |
| Charset | utf8mb4 / utf8mb4_unicode_ci | verified | Indexed VARCHARs are 191 characters or fewer (767-byte InnoDB key prefix). A unit test enforces this. |

Rules the schema follows because of the 5.6.3 target:

- No `JSON` column type (5.7.8). Structured data goes in `TEXT` holding JSON.
- No `DEFAULT CURRENT_TIMESTAMP` on `DATETIME` (5.6.5) and no fractional seconds (5.6.4). The application writes every timestamp in UTC.
- No `CREATE USER IF NOT EXISTS` (5.7.6).

## AI execution layer

| Environment | Python | Framework | CUDA / cuDNN | Status | Notes |
|---|---|---|---|---|---|
| mars-onnx | 3.7 | onnxruntime 1.14.1 (CPU), onnxruntime-gpu 1.14.1 | CUDA 11.6, cuDNN 8.2-8.4 | candidate | 1.14.x is the last ORT line with Python 3.7 wheels. ORT's on-device training APIs are not usable here. |
| mars-pytorch | 3.7 | torch 1.13.1+cu117 | CUDA 11.7 runtime (bundled in wheel) | candidate | Last PyTorch with Python 3.7. The cu117 wheel includes sm_61 kernels for Pascal. `torch.load(weights_only=True)` is available for untrusted checkpoints. |
| mars-tensorflow | 3.7 | tensorflow 2.10.1 | CUDA 11.2, cuDNN 8.1 | candidate | Last TF with native Windows GPU support. Its CUDA differs from PyTorch's, so it lives in its own environment. Only the NVIDIA driver is shared. |
| mars-core | 3.7.9 | scikit-learn 1.0.2, numpy 1.21.6, pandas 1.3.5, scipy 1.7.3, onnx 1.14.1, onnxruntime 1.14.1 (CPU), skl2onnx 1.14.1, protobuf 3.20.3, psutil 5.9.8, openpyxl 3.1.2, pdfminer.six 20221105 | none | verified 2026-12-21, dev laptop: worker unit tests and the end-to-end pipeline | The environment MARS uses today (ai-engine/requirements/mars-core.txt). These are the last lines for Python 3.7. |
| NVIDIA driver | | | | candidate | Must support both CUDA 11.2 and 11.7 runtimes: R516 or newer. |

## Multilingual tools (Phase 7, candidates)

| Language | Tool | Notes |
|---|---|---|
| zh-CN / zh-TW | jieba (segmentation), OpenCC (Simplified/Traditional) | Check that an OpenCC wheel exists for cp37 win_amd64. |
| ko | kiwipiepy, an older release with cp37 wheels | Morphological analysis. |
| ru | pymorphy2 + pymorphy2-dicts-ru | Pure Python. |
| all | sentencepiece, fastText lid.176 for language detection | |
