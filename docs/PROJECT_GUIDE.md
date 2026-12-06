# GradeWise AI: study guide

A compact explanation of what the project is, how it works and how it was built. Paste any section into ChatGPT and ask it to explain that section in depth.

---

## 1. The project in one paragraph

GradeWise AI is a **human-in-the-loop answer-sheet grading assistant** for teachers. Here is how it works:

1. **Set up.** The teacher creates an assessment: questions, answer key, maximum marks and a marking rubric.
2. **Upload.** The teacher uploads scanned handwritten answer sheets, one PDF or set of images per student.
3. **Process.** For every paper, the system does four things:
   - reads the handwriting;
   - works out which text answers which question;
   - grades each answer against the rubric, with marks per criterion, an explanation and quoted evidence;
   - flags anything uncertain.
4. **Review.** The teacher reviews each suggestion beside the original scan and approves, edits or rejects it.

**The AI never sets a final mark.** Only teacher-approved marks count.

**The problem it solves:** manual correction is slow and inconsistent. Fully automatic AI grading is not trustworthy, because handwriting gets misread, language models make things up, and their confidence is not reliable. GradeWise speeds the teacher up while keeping the teacher in control. It also tells the teacher *where* to look.

---

## 2. Tech stack

| Layer | Technology | Why it was chosen |
|---|---|---|
| Frontend | **React 19 + TypeScript**, Vite, Tailwind CSS 4, TanStack Query, React Router 7, react-pdf | A modern, fast single-page app. TanStack Query manages data fetched from the server. react-pdf shows the original scan |
| Backend API | **Node.js 22 + Express 5 + TypeScript** | The MERN foundation the team knows |
| Database | **MongoDB + Mongoose** | Flexible documents for rubrics and evaluations. It also stores the job queue and the grading-memory vectors |
| Shared contracts | **zod** schemas in `shared/`, used by both client and server | One definition of every API request and response, validated at runtime on both sides |
| Background worker | Same Node codebase (`worker.ts`), with a **job queue stored in MongoDB** | Grading a batch must not depend on one long HTTP request. If the worker crashes, the work resumes |
| Handwriting reading (HTR) | **Python FastAPI service** running **TrOCR** (a transformer handwriting model) with PyTorch on CPU | No good handwriting model exists in JavaScript, so this is the one non-Node service. The team fine-tuned TrOCR on public handwriting data |
| Grading AI | **Google Gemini** (`gemini-3.5-flash-lite`, then `gemini-3.8-flash`), behind a vendor-neutral `AiProvider` interface | Free tier, structured JSON output. Gemini can be swapped for another model by adding one provider class |
| Embeddings (vector search) | **all-MiniLM-L6-v2**, run locally in Node (ONNX, `@huggingface/transformers`) | Turns answers into 384-number vectors for the grading memory. Free, private and CPU-only |
| Auth and security | bcrypt, JWT in an httpOnly cookie, helmet, rate limiting, CSRF header | Standard secure session handling |
| Testing | Vitest, Supertest, mongodb-memory-server, Testing Library, pytest | Real tests: 103 server, 59 client, plus HTR tests |

**Architecture style:** a **modular monolith**. That means one codebase in three packages (`shared`, `server`, `client`), one worker process and one small Python service. There are no microservices, Redis or Kubernetes: at this scale they would add complexity without benefit.

---

## 3. Architecture at a glance

```
 Teacher's browser (React app)
        │  HTTPS + session cookie
        ▼
 Express API ──── saves original scans privately ───► File storage (disk / MongoDB GridFS)
        │  creates a job
        ▼
 MongoDB  ◄──── claims jobs, saves results ──── Worker (runs pipeline stages 1–5)
   ▲                                              │        │          │
   │                                              ▼        ▼          ▼
   │                                   HTR service   Gemini     Grading memory
   │                                   (Python,      (grades    (vector search over
   │                                   TrOCR reads   text vs    answers the teacher
   │                                   handwriting)  rubric)    already marked)
   │
   └──── stage 6: the teacher's decision is saved, audited and written back into the grading memory
```

---

## 4. The pipeline: six stages, one tool each

Every paper goes through the same six stages. Each stage writes a trace entry (tool, status, time taken, result). The teacher can open "How this paper was processed" on the review screen to see it.

| # | Stage | Tool that does it | What happens |
|---|---|---|---|
| 1 | **Ingest** | Upload validator + private storage | Checks the file type (real file bytes, not just the extension), size and page count. Detects duplicate uploads with a SHA-256 hash and stores the original unchanged |
| 2 | **Read** | **HTR service (TrOCR)** | Splits each page into text lines and reads each line. Each line gets a **confidence**, and an unreadable line becomes `[illegible]` instead of a guess. MCQ lines use **constrained decoding**: the model may only choose between "5. A", "5. B", "5. C" and "5. D" |
| 3 | **Locate** | Rule-based question-number parser | Finds which lines answer which question, using written numbers ("Q2", "2.", "Ans 3"). It handles answers written out of order. If an answer can't be found, it says so and never guesses |
| 4a | **Grade MCQs** | **Answer-key match** (plain code, no AI) | The option read is compared with the key, giving full marks or zero. An unclear option goes to the teacher and is never marked wrong |
| 4b | **Grading memory** | **Vector search** | Finds the 3 most similar answers to the same question that the teacher already marked |
| 4c | **Grade written answers** | **Gemini** | Given the rubric, the answer key and the 3 memory examples, it returns marks **per criterion**, an explanation and **exact quotes** from the student's answer as evidence. It runs **twice** to check consistency |
| 5 | **Verify & route** | Fixed rules (`routing.ts`) | Checks that every quote really appears in the answer, that marks are within bounds, and that the two runs agree. It also compares the suggestion with similar marked answers and looks at reading confidence. Each answer then gets a review level: **required**, **recommended** or **routine** |
| 6 | **Teacher review** | The teacher | Approve, edit or reject, beside the original scan. Every decision is audited (who, when, old and new marks) and **written back into the grading memory** |

**Why MCQs skip the AI:** a multiple-choice question has one right answer. Comparing with the key is exact, instant, free and repeatable. A language model would only add cost and randomness.

**Why grading uses text, not the image:** separating "reading" from "grading" shows *where* an error came from: a misread (stage 2), a wrong location (stage 3) or a wrong grade (stage 4).

---

## 5. Is there a vector database? Yes: the "grading memory"

**What it stores.** Each written answer the teacher has marked is turned into a vector (a list of 384 numbers that captures its meaning) by the local **all-MiniLM-L6-v2** embedding model. The vector is stored in the MongoDB collection **`AnswerMemory`**, together with the teacher's final marks.

**Where it is used.**

| Stage | Operation | What happens |
|---|---|---|
| 6 | Write | A teacher decision adds the answer to the memory, together with **the teacher's note** if they wrote one. Reopening the decision removes it |
| 4b | Read | For a new answer, the **3 nearest** marked answers to the same question are found by **cosine similarity**. They are given to Gemini as "examples of how this teacher marks", with the teacher's notes (e.g. "no regression example"), so a correction teaches the grader *why* |
| 5 | Check | If the AI's mark is far from what very similar marked answers received, the answer is flagged `DIFFERS_FROM_SIMILAR_MARKED` for review |

**Search engine.** There are two interchangeable drivers behind one `VectorStore` interface:

- **exact** (default): exact cosine search, which is fast for the tens to hundreds of answers a question has. It works on any MongoDB.
- **atlas**: **MongoDB Atlas Vector Search** (`$vectorSearch`, HNSW index) for large deployments. The index definition is in `docs/architecture.md`.

**To show it:** run `npm run memory:show -w server`. It prints the stored vectors (first numbers of each 384-number embedding) and the marks you gave. Add a sentence in quotes to run a live similarity search.

**Why it is useful:** the system learns *this teacher's* marking style without retraining any model. This is the same idea as RAG (retrieval-augmented generation). Here the retrieved items are the teacher's own past decisions.

**Honest note:** on the public dataset, the 3 nearest marked answers predict the teacher's mark only modestly better than the question average (error 0.46 vs 0.50 out of 2). It helps consistency; it does not replace the AI or the teacher.

---

## 6. Human-in-the-loop: how uncertainty is handled

- **Signals.** Uncertainty is measured from real signals:
  - handwriting confidence;
  - whether the answer was found;
  - whether the quotes are real;
  - whether the two AI runs agree;
  - whether marks are within bounds;
  - disagreement with similar marked answers.

  The AI's own "I'm 90% sure" is **not** trusted, because a language model's self-reported confidence is not calibrated.
- **Review levels.** Every answer gets one of three:
  - **required**: the teacher must look, e.g. an unreadable answer, a fabricated quote or a missing answer;
  - **recommended**;
  - **routine**: looks fine, but still needs approval.
- **The review queue** shows required answers first.
- **No auto-finalising.** Final marks are calculated only from teacher decisions, and the CSV export uses only approved marks.

---

## 7. Data stored (MongoDB collections)

| Collection | Holds |
|---|---|
| `User` | Teacher accounts (hashed passwords) |
| `Assessment` | Questions, answer keys, rubric criteria, marks, MCQ options |
| `Submission` | One student's paper: files, status, **pipeline trace** |
| `Extraction` | Lines read from the paper and the located answers |
| `Evaluation` | One per (paper, question): AI suggestion, evidence, review level and reasons, teacher decision |
| `AuditEvent` | Every teacher action (who, what, when, before and after) |
| `Job` | The background job queue |
| `AnswerMemory` | Grading-memory vectors |
| `StudentProfile` | The teacher's notes and class for a student (student records) |

---

## 8. Reliability and security, in brief

**Job queue in MongoDB:**

- a worker claims a job atomically and holds a 5-minute lease;
- if the worker dies, another one picks the job up;
- failed AI calls are retried with backoff;
- re-running a paper never overwrites a teacher's decision.

**Security:**

- every database query is limited to the signed-in teacher's own data;
- scans are served only through an authenticated route;
- API keys live only on the server;
- the prompt tells the AI to ignore instructions written on the paper (prompt injection);
- the CSV export blocks spreadsheet-formula injection.

---

## 9. What the teacher sees (screens)

| Screen | Purpose |
|---|---|
| **Dashboard** | Progress, pending reviews, and the six-stage pipeline card |
| **Assessments** | Create an assessment by typing the rubric or importing a question paper. Questions can be *written* or *multiple choice* |
| **Assessment workspace** | Upload papers, watch batch progress, see results, export CSV |
| **Review** | The original scan beside each answer. Shows the AI marks per criterion, quotes, review reasons, similar marked answers and the pipeline trace. Approve, edit or reject |
| **Review queue** | Everything waiting for the teacher, most urgent first |
| **Students** | Each student's papers, score trend against the class average, rank, MCQ vs written performance, weakest questions and the teacher's notes |
| **Handwriting data** | A tool for checking handwriting lines used to train or evaluate the reader |

---

## 10. How it was built

1. **Research first.** The team ran a literature survey on automated short-answer grading, handwriting recognition, rubric-based LLM grading, confidence and human review. From it they chose a defensible gap: keep reading errors separate from grading errors, ground every mark in evidence, and route uncertain cases to the teacher. See `docs/research/`.
2. **Handwriting model.** They fine-tuned Microsoft's TrOCR on the public GNHK handwriting dataset (laptop CPU, then a free Colab GPU). Character error rate on GNHK test lines fell from **36.1% (pretrained) to 14.2%**. They also calibrated the line confidence.
3. **App.** They built the TypeScript monorepo (shared contracts first, then API, worker and UI) with automated tests at each step.
4. **Evaluation.** They tested on a **public teacher-marked dataset**: Mendeley "Student Examination Papers", 50 real handwritten papers with 20 MCQs and 15 short answers each, plus the teacher's marks.

---

## 11. Measured results (public dataset, 50 papers, laptop CPU, pretrained reader)

| Measure | Result |
|---|---|
| Reading speed | 17 s per page on CPU, about 1 minute per 4-page paper. A GPU is much faster |
| MCQ answers found on the page | 63.8% (first version of the parser: 50.3%) |
| Written answers found | 45.5% (first version: 30.4%) |
| MCQ option read correctly | 48.5%. Most of the rest were *unclear* and sent to the teacher, not marked wrong; 5.3% were misread |
| MCQs passed as routine | 42.2%, and only 2.9% of those had a wrong mark (flagged ones: 21%) |
| Grading memory | Error 0.46 vs 0.50 for the question average (marks out of 2) |
| Demo pack (4 fictional papers) | 33 of 35 attempted answers located; 14 of 16 MCQs auto-marked, all correct; 81 s for 4 papers |
| AI grading of written answers (4-paper demo set) | 17 of 19 exact, mean error 0.08 marks; all 12 routine answers exact; both differences flagged for review |
| AI grading of written answers (real papers, 153 answers) | Error 0.71 of 2 marks, 44% exact. Stricter than the teacher (mean 0.92 vs 1.46), mainly from handwriting-reading errors. Memory examples: 0.74 → 0.71 |

**What the numbers mean:**

- **Weakest link:** most errors come from *reading* the handwriting (stage 2).
- **Safety:** the system routes those errors to the teacher instead of hiding them. That is the human-in-the-loop design working as intended.
- **Reader used:** these numbers come from the standard pretrained reader. The team's fine-tuned reader was not in this copy, and it should do better.

---

## 12. Honest limitations

- **Reading.** Handwriting reading on a CPU is slow, and accuracy depends heavily on the handwriting. Circled numbers and margin notes are often missed.
- **Not finished alone.** The system is designed to *assist*. Roughly half of the answers still need a teacher's look on hard handwriting.
- **Thresholds.** The review thresholds are provisional and have not been statistically calibrated on a large teacher-marked set.
- **Gemini.** Written-answer grading needs a Gemini key, and the free tier has daily limits.
- **AI grading on real handwriting.** On the 50-paper dataset the AI was stricter than the teacher (error 0.71 of 2 marks), and its review routing did not separate good from bad written-answer suggestions. So every written answer should be checked by the teacher.
- **One student per file.** Splitting a combined scan of many students is not supported.

---

## 13. Questions an external examiner is likely to ask

**Q: What is new here? Isn't this just OCR + ChatGPT?**
A: The contribution is the **trust layer**:
- reading and grading are separate stages, each with measured confidence;
- every mark must quote real evidence, and quotes are verified;
- the AI is run twice to check consistency;
- disagreement with the teacher's own past marks is detected through vector search;
- uncertain answers are routed to the teacher, and the AI can never finalise a mark.

**Q: Similar apps already exist (Gradescope, Pensieve Grader, CoGrader…). What is different?**
A: Most of them grade typed essays, or group identical answers (Gradescope). Pensieve and TrueGradeAI also read handwriting and use an LLM, but they do not publish how their confidence is computed. GradeWise:
- routes on *measured* signals;
- verifies every evidence quote;
- grades MCQs without AI;
- traces each mark to a stage;
- learns from the teacher's own marked answers and notes through vector search.

It was also evaluated honestly on 50 real handwritten papers. See `docs/research/existing-tools.md`.

**Q: Where exactly is the vector database, and what does it do?**
A: Stages 4b, 5 and 6. The answers the teacher marked are embedded with MiniLM, stored in MongoDB `AnswerMemory` and searched by cosine similarity, or by Atlas Vector Search in production. They are used as grading examples and as a consistency check.

**Q: Why not let the AI read the handwriting directly from the image?**
A: Then a misread and a wrong grade look the same. A separate reader gives line-level confidence and traceability. Gemini Vision is kept only as a labelled fallback.

**Q: How do you know when the AI is wrong?**
A: The system does not trust the AI's self-confidence. It uses measured signals instead:
- reading confidence;
- quote verification;
- run-to-run agreement;
- mark bounds;
- disagreement with similar marked answers.

**Q: Why isn't the vector database a separate one (Pinecone, Chroma, FAISS)?**
A: MongoDB *is* the vector database here. Four reasons:
- **Scale.** Search runs per question, over tens to hundreds of marked answers. Measured on the laptop: 1.4 ms for 1,000 vectors and 39 ms for 10,000, against about 17 s to read one page. Dedicated vector databases pay off at millions of vectors, and they make search approximate.
- **Consistency.** Each vector belongs to a teacher's decision. In the same database, reopening a decision or deleting a paper removes its vector at once, with no syncing between two stores.
- **Privacy.** Student answers stay in our own database, filtered by teacher.
- **Easy to swap.** Everything goes through one `VectorStore` interface. For large deployments, `VECTOR_STORE=atlas` uses MongoDB Atlas Vector Search, an HNSW index like Pinecone's. A Pinecone or Chroma driver would be one more small class.

This is the same pattern as PostgreSQL + pgvector: vector search inside the main database.

**Q: What happens if the worker crashes mid-batch?**
A: The job's lease expires and another worker resumes it. Finished results are already saved, and teacher decisions are never overwritten.

**Q: Why TrOCR?**
A: It is a transformer model built for handwritten lines, and it is open source. It runs on CPU and can be fine-tuned. The team's fine-tuning cut the character error rate from 36% to 14% on GNHK.

A one-page version for the viva is in `docs/VIVA_CHEATSHEET.md`.

---

## 14. Glossary

| Term | Meaning |
|---|---|
| **HTR** | Handwritten text recognition: OCR for handwriting |
| **TrOCR** | Microsoft's transformer OCR model: an image encoder plus a text decoder |
| **CER** | Character error rate: the share of characters read wrongly |
| **Constrained decoding** | Forcing the model to choose only from allowed outputs (e.g. options A–D) |
| **LLM** | Large language model (here Gemini) |
| **Embedding** | A list of numbers representing a text's meaning; similar texts get similar vectors |
| **Cosine similarity** | How close two vectors point, from 0 (unrelated) to 1 (same meaning) |
| **Vector search / kNN** | Finding the k most similar stored vectors |
| **RAG** | Retrieval-augmented generation: giving the LLM retrieved examples in its prompt |
| **Human-in-the-loop** | The AI suggests and a human decides |
| **MAE** | Mean absolute error: the average size of the gap between AI and teacher marks |
