# GradeWise AI

AI-powered, human-in-the-loop answer sheet evaluation assistant. Teachers create an assessment by uploading the question paper and the answer key, from which the AI drafts the questions, answers, marks and criterion-level rubric for the teacher to check. They then upload scanned handwritten answer sheets and review AI-suggested marks beside the original scan. **The AI only suggests; a mark is final only after the teacher approves, edits or replaces it.**

**Pipeline:** ingest → read (our HTR model) → locate answers → grade (MCQs by answer-key match; written answers by Gemini with the rubric and the *grading memory*, a vector search over answers the teacher already marked) → verify & route to review → teacher decision. Teachers also get **student records**: each student's papers, final scores over time against the class average, and weak questions.

Handwriting is read by **our own fine-tuned handwriting recognition models** (TrOCR-small and TrOCR-base fine-tuned on public line-level data, made robust to new writers by WiSE-FT weight interpolation, run as a confidence-based cascade: 11.9% CER on GNHK test, 8.1% on 283 unseen CVL writers) in a CPU inference service. A language model (Gemini) only grades the resulting *text* against the rubric. See [htr/README.md](htr/README.md) and [docs/research/htr-experiments.md](docs/research/htr-experiments.md).

- Project instructions: [CLAUDE.md](CLAUDE.md)
- Current status and next steps: [docs/STATUS.md](docs/STATUS.md)
- Architecture (six-stage pipeline, the tool at each stage, where the vector database is used): [docs/architecture.md](docs/architecture.md) · API contract: [docs/api.md](docs/api.md)
- Evaluation on the public Mendeley exam dataset (50 teacher-marked papers): [docs/research/mendeley-evaluation.md](docs/research/mendeley-evaluation.md)
- Research: [HTR model decision](docs/research/reports/Handwriting%20recognition%20model%20selection.md) · [dataset audit](docs/research/dataset-audit.md) · [HTR experiments](docs/research/htr-experiments.md) · [literature-notes.md](docs/research/literature-notes.md)

## Stack

MERN, TypeScript throughout: **M**ongoDB + Mongoose · **E**xpress 5 · **R**eact 19 (Vite, Tailwind, TanStack Query, react-pdf) · **N**ode.js. Background grading runs in a separate worker process using a MongoDB-backed job queue. The handwriting recogniser is an isolated Python service (PyTorch + Hugging Face Transformers, FastAPI), because model training and inference need the Python ML stack; everything else stays in the MERN app. Google Gemini grades transcribed text behind a vendor-neutral interface.

```
shared/   zod schemas + types shared by API and client (the single source of truth for contracts)
server/   Express API, worker, AI pipeline, tests
client/   React teacher dashboard and review workspace
htr/      handwriting recognition: segmentation, training, evaluation, inference service (Python)
docs/     architecture, API contract, research notes, status
```

## Run locally

Requires Node.js 22+ (developed on 26). No MongoDB installation is needed: `npm run dev` starts an embedded development database (the first run downloads the MongoDB binary, ~780 MB).

```bash
npm install
```

```bash
cp server/.env.example server/.env
```

Edit `server/.env` and set `GEMINI_API_KEY` (used for rubric grading of transcribed text). The mock provider is available to automated tests only. Then:

```bash
npm run dev
```

This starts the database, API (`:4000`), worker and web app. Open http://localhost:5173 and create an account.

### Handwriting recognition service

```bash
htr/.venv/Scripts/python -m uvicorn --app-dir htr gradewise_htr.service:app --host 127.0.0.1 --port 8100
```

Setup, data preparation, annotation, training and evaluation: [htr/README.md](htr/README.md). There is no synthetic demo data: the synthetic sheets created earlier were removed because they were not evidence of anything.

## Test

```bash
npm test
```

```bash
npm run typecheck
```

Server tests run the real API against an in-memory MongoDB with fake AI providers and a stub HTR service; no network or API quota is used. HTR tests: `cd htr && .venv/Scripts/python -m pytest -q tests`.

## Production

Everything runs from [`docker-compose.yml`](docker-compose.yml): MongoDB, the web app, the worker and `htr-service` with the deployed model. Hosting options, measured resource needs and the full list of environment variables are in [docs/deployment.md](docs/deployment.md).

```bash
docker compose --env-file .env.compose up -d --build
```

Never commit `server/.env` or `.env.compose`.
