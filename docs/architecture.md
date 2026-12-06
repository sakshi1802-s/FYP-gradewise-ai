# GradeWise AI: Architecture

GradeWise is a modular monolith (one TypeScript codebase: `shared/`, `server/` and `client/`) with a background worker. A small Python service reads handwriting.

**The short version:** a paper goes through **six stages**. **One named tool** does each stage, and every stage writes a trace entry on the paper. The teacher can see exactly which tool did what in the review screen, under "How this paper was processed".

## 1. System at a glance

```mermaid
flowchart LR
  T([Teacher<br/>React app]) -- "HTTPS + session cookie" --> API[Express API]
  API -- "save original<br/>(private)" --> FS[(File storage<br/>local / GridFS)]
  API -- "enqueue job" --> DB[(MongoDB)]
  W[Worker<br/>pipeline stages 1–5] -- "claim job, save results" --> DB
  W -- "page images" --> HTR[HTR service<br/>Python · TrOCR]
  W -- "answer text + rubric" --> LLM[Gemini<br/>grading LLM]
  W -- "embed + nearest neighbours" --> VDB[(Grading memory<br/>vector index in MongoDB)]
  API -- "teacher decisions (stage 6)<br/>write-back" --> VDB
```

| Component | Technology | Job |
|---|---|---|
| Client | React 19, Vite, Tailwind, TanStack Query | Rubric builder, upload, review workspace, results, **student records** |
| API | Node 22 + Express 5 | Auth, validation (zod contracts from `shared/`), owner-scoped access, uploads, teacher decisions |
| Worker | Same codebase (`src/worker.ts`) | Runs pipeline stages 1–5 for each paper, from a MongoDB-backed job queue |
| Database | MongoDB + Mongoose | Assessments, papers, evaluations, decisions, audit log, job queue, **grading memory vectors** |
| HTR service | Python FastAPI + PyTorch, CPU | Line segmentation and TrOCR handwriting recognition, including MCQ-constrained decoding |
| Grading LLM | Google Gemini, behind a vendor-neutral `AiProvider` interface | Grades **text** against the rubric and must quote evidence |
| Embeddings | `all-MiniLM-L6-v2` (384-d), run locally in Node via ONNX (`@huggingface/transformers`) | Turns answers into vectors for the grading memory. No API key and no GPU |

## 2. The pipeline: six stages, one tool each

| # | Stage | Tool that acts | Input → output | Stored in |
|---|---|---|---|---|
| 1 | **Ingest** | Upload validator + private file storage | Uploaded PDF/images → validated originals (magic bytes, size, page count, SHA-256 duplicate check) | `Submission.files`, storage driver |
| 2 | **Read** | **GradeWise HTR service** (TrOCR line recogniser). MCQ lines use **constrained decoding** over the valid options. Fallback: Gemini Vision, labelled as such, used only when the HTR service is offline | Page images → text lines with boxes and a confidence for each line | `Extraction` (raw lines kept) |
| 3 | **Locate** | Rule-based question-number parser (`htr.ts`) | Lines → one answer per question, matched only by written question numbers (`Q2`, `2.`, `Ans 3`); nothing is guessed | `Extraction.answers` |
| 4a | **Grade: MCQ** | **Answer-key match** (`mcq.ts`, plain code, no AI) | The option read → full marks or zero. An unclear option goes to the teacher and is never marked wrong | `Evaluation.ai` (`provider: rules`) |
| 4b | **Grade: memory** | **Vector search** over answers this teacher already marked (`memory/`) | Answer embedding → the 3 most similar marked answers, plus similarity to the answer key | `Evaluation.ai.memory` |
| 4c | **Grade: written** | **Gemini** with the rubric and the memory examples (`grade.ts`) | Answer text → marks per criterion, explanation, quoted evidence (run twice) | `Evaluation.ai` |
| 5 | **Verify & route** | Deterministic rules (`routing.ts`, `text.ts`) | Quote check, mark bounds, run-to-run spread, disagreement with the memory, reading confidence → review level and reasons | `Evaluation.review` |
| 6 | **Teacher review** | The teacher, in the review workspace | Approve / edit / reject. **The decision is written back to the grading memory** | `Evaluation.decision`, `AuditEvent`, `AnswerMemory` |

Rules that hold at every stage:

- **The AI never sets a final mark.** `decision.finalMarks` is written only by a signed-in teacher's action, and that action is audited.
- **Every stage leaves a trace.** `Submission.pipeline[]` holds `{stage, tool, status: ok|fallback|skipped|failed, ms, detail}`. A wrong mark can therefore be traced to the stage that caused it: misread (2), wrongly located (3) or wrongly graded (4).
- **Uncertainty goes to the teacher.** Any of these is flagged for review rather than guessed:
  - low reading confidence;
  - an unclear MCQ option;
  - an unverifiable quote;
  - disagreement between grading runs;
  - disagreement with similar answers the teacher already marked.

### Why MCQs skip the LLM

A multiple-choice question has exactly one right answer, so an LLM adds cost and randomness and no value. Two steps replace it:

1. **Stage 2, constrained decoding.** The HTR model scores each valid reading of the line ("5. A", "5. B", …) and keeps the most probable one. Its probability becomes the line's confidence.
2. **Stage 4a, answer-key match.** A plain string comparison gives full marks or zero.

The result is exact, instant, free and repeatable. On the Mendeley dataset this fixed the most common misreading: a stylised "D" read as "0" or "3" (see the evaluation report).

## 3. Grading memory: where the vector database is used

The supervisor asked where the vector database is used, at which stage, and which tool acts. The answer is the **grading memory**: a vector index of every written answer the teacher has already marked, kept per question.

| When | Stage | What happens | Code |
|---|---|---|---|
| **Write** | 6, teacher review | When the teacher decides a written answer, its text is embedded (`all-MiniLM-L6-v2`, 384-d) and stored with the teacher's final marks. Reopening the decision deletes the entry. The answer key is stored once per question as a `reference` entry | `rememberDecision`, `forgetDecision` |
| **Read** | 4b, before LLM grading | The answer is embedded, and the **k = 3 nearest marked answers to the same question** (cosine similarity ≥ 0.5) are retrieved. They go into the grading prompt as *teacher-marked examples* | `memoryContexts` |
| **Check** | 5, verify & route | If at least 2 neighbours are very close (similarity ≥ 0.8), their similarity-weighted marks form an estimate. When the AI's suggestion differs from it by at least half the question's marks, the answer is flagged `DIFFERS_FROM_SIMILAR_MARKED` for review | `estimateFrom`, `routeReview` |

**What it is for:** consistency with *this teacher's* marking. It works in three ways:

- the grader sees how this teacher scored similar answers;
- the teacher is warned when a suggestion breaks that pattern;
- the memory grows as the teacher works, so later papers are graded with more context.

The memory never sets marks itself.

**Storage:** the vectors live in the `AnswerMemory` collection in the same MongoDB:

```
{ owner, assessment, questionId, kind: 'reference'|'teacher_marked', evaluation, submission,
  studentLabel, text, textHash, model, embedding: [384 floats], marks, maxMarks }
```

Two interchangeable search drivers sit behind one `VectorStore` interface. `VECTOR_STORE` selects the driver:

- **`exact`** (default): exact cosine similarity over one question's vectors. A class has tens to hundreds of answers per question, so this is exact and fast, and it works on any MongoDB, including the embedded development database.
- **`atlas`**: MongoDB **Atlas Vector Search** (`$vectorSearch`, approximate HNSW) on the same collection, for large deployments. Create this search index (name `answer_memory_vector`) on `answermemories`:

```json
{
  "fields": [
    { "type": "vector", "path": "embedding", "numDimensions": 384, "similarity": "cosine" },
    { "type": "filter", "path": "owner" },
    { "type": "filter", "path": "questionId" },
    { "type": "filter", "path": "kind" },
    { "type": "filter", "path": "model" },
    { "type": "filter", "path": "submission" }
  ]
}
```

Vectors are stored together with the embedding model's name. Changing the model therefore never mixes incompatible vectors. If the embedding model cannot load, grading continues without the memory, and the trace says so (`skipped`).

**Settings:** `GRADING_MEMORY` (on), `EMBEDDING_MODEL`, `VECTOR_STORE`, `ATLAS_VECTOR_INDEX`, `MEMORY_TOP_K` (3).

## 4. Student records

The student records feature has no separate student table to keep in sync. A record is built from the papers themselves:

- **Identity.** A paper belongs to a student by student ID or, when there is no ID, by normalised name.
- **Marks.** Final marks count only when the teacher has decided every question on a paper. AI suggestions appear separately and are marked provisional.
- **Teacher's notes.** The only stored student data is the teacher's own record keeping (class and notes) in `StudentProfile`, unique per teacher and student key.

What the student page shows:

- the papers;
- the final score trend against the class average;
- rank within each assessment;
- MCQ versus written performance;
- the questions where marks were lost.

API: `GET /api/students`, `GET /api/students/:key`, `PUT /api/students/:key` (class and notes, audited).

## 5. Server layout

| Path | Responsibility |
|---|---|
| `src/pipeline/process.ts` | **The pipeline orchestrator**: runs stages 1–5 and records the trace |
| `src/pipeline/htr.ts` | Stages 2–3: calls the HTR service (with MCQ hints) and associates lines with questions |
| `src/pipeline/extract.ts` | Stage 2 fallback: the Gemini Vision reader |
| `src/pipeline/mcq.ts` | Stage 4a: reads the chosen option and compares it with the answer key |
| `src/memory/` | Stages 4b and 6: embedder, vector store drivers, grading memory read and write |
| `src/pipeline/grade.ts` | Stage 4c: the rubric prompt, schema-validated output and quote verification |
| `src/pipeline/routing.ts` | Stage 5: a pure function from measured signals to a review level and reasons |
| `src/services/domain.ts` | Stage 6: `applyDecision` (the only writer of final marks), audit, memory write-back |
| `src/services/students.ts` | Student records |
| `src/jobs/queue.ts` | MongoDB-backed job queue and worker loop |
| `src/ai/` | `AiProvider` interface, Gemini implementation, mock implementation (tests only) |
| `src/http/` | Routes, auth, CSRF guard, errors. Every query is scoped to the signed-in teacher |

## 6. Handwriting service (stage 2) in brief

The service (`htr/gradewise_htr/service.py`) does five things:

1. Renders the pages and deskews them.
2. Removes notebook rules.
3. Segments the text lines.
4. Reads each line with TrOCR.
5. Returns each line's box and confidence.

It uses the fine-tuned models in `htr/models/current` (small→base cascade) when they are present. Otherwise it uses the pretrained `microsoft/trocr-small-handwritten`, which runs on CPU (about 1 minute per 4-page paper on a laptop).

The server sends two hints so the service can apply constrained decoding to MCQ lines:

- `choices`: the valid options, e.g. `A,B,C,D`;
- `mcq_numbers`: which question numbers are MCQs.

Lines below the illegibility threshold become `[illegible]`, so no mark can rest on an invented reading. Details: [htr/README.md](../htr/README.md), [research/htr-experiments.md](research/htr-experiments.md).

## 7. Job queue

Jobs live in MongoDB (`Job` collection), so no Redis is needed at this scale.

- **Claiming.** A worker claims a job atomically (`findOneAndUpdate`) and holds a 5-minute lease, which it renews while working. If the worker dies, the lease expires and another worker reclaims the job.
- **No duplicates.** A partial unique index allows only one live job per paper.
- **Failures.** Transient AI failures (429 / 5xx / timeout) are retried with exponential backoff. Permanent failures fail at once with a readable message.
- **Safe re-runs.** Processing is idempotent:
  - a stored reading is reused on retry;
  - evaluations are upserted per (paper, question);
  - an evaluation that has a teacher decision is never overwritten.

## 8. Security boundaries

- **Accounts.** Passwords are hashed with bcrypt. The session is a JWT in an httpOnly, SameSite=Lax cookie. Auth endpoints are rate-limited. State-changing requests need a CSRF header.
- **Access.** Every lookup includes `owner`, so other teachers' ids return 404. Uploaded papers stream only through an authenticated, owner-checked route.
- **Secrets.** AI keys live only in server environment variables. Logs never contain document contents.
- **Student text is data.** Prompts tell the model to ignore instructions written on the paper, and CSV export neutralises formula injection.

## 9. Deployment shape

One web service runs the API and serves the built client. One worker service runs `start:worker`, or set `EMBEDDED_WORKER=true` on hosts without background workers. The HTR service runs as its own container. Data goes in MongoDB Atlas, which also provides Atlas Vector Search if `VECTOR_STORE=atlas`. Files go in `STORAGE_DRIVER=gridfs` where the disk is ephemeral. See [deployment.md](deployment.md).
