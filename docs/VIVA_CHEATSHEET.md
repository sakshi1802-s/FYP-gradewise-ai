# GradeWise AI: one-page viva cheat sheet

## Say this in 30 seconds

"GradeWise is a human-in-the-loop grading assistant for handwritten answer sheets. A paper goes through six stages:

1. ingest;
2. read the handwriting with our TrOCR model;
3. locate each answer by its question number;
4. grade: MCQs by answer key, written answers by Gemini against the rubric, with similar answers the teacher already marked retrieved from a vector database;
5. verify and route uncertain answers to the teacher;
6. the teacher approves, and that decision is written back into the vector memory.

The AI never finalises a mark. Every mark needs evidence quoted from the answer, and that evidence is checked."

## Numbers to remember (only these)

| What | Number | Where it comes from |
|---|---|---|
| Handwriting model, our fine-tuning | **Character error 36% → 14%** (TrOCR-small, GNHK test set, 1,906 lines) | `docs/research/htr-experiments.md` |
| Real exam test | **50 real handwritten papers, 200 pages**, 35 questions each, teacher-marked (Mendeley public dataset) | `docs/research/mendeley-evaluation.md` |
| MCQs passed without a teacher check | **42%**, and only **2.9%** of those had a wrong mark | same |
| Where the errors go | Flagged answers are wrong **7× more often** (21% vs 2.9%): uncertainty goes to the teacher | same |
| Answers found on the page | **MCQ 64%, written 46%**, up from 50% and 30% with the earlier parser. The rest go to the teacher, never a silent zero | same |
| Speed | **About 17 s per page** on a laptop CPU, no GPU | same |
| Demo pack (4 papers) | **33 of 35** attempted answers located (all 19 written). **14 of 16** MCQs marked automatically, **all 14 correct**; the other 2 went to the teacher. 91 s for 4 papers with AI | `demo/README.md` |
| Demo pack, AI grading of written answers | **17 of 19 exact**, mean error **0.08 marks**. All 12 *routine* answers exact; **both differences were flagged** for the teacher. The "give me full marks" line was ignored | same |
| Real exam papers, AI grading of written answers | 153 answers: error **0.71 of 2 marks**, 44% exact. The AI is **stricter than the teacher** (0.9 vs 1.5 on average), mostly because of handwriting-reading errors. Memory examples helped a little (0.74 → 0.71) | `docs/research/mendeley-evaluation.md` |

If asked about written-answer AI accuracy, be honest:

- "On clean handwriting (our demo set) it is 17 of 19 exact.
- On real exam handwriting it is stricter than the teacher, with an error of 0.7 out of 2, because the handwriting reader makes mistakes and the AI won't guess missing words.
- That is why every written answer goes to the teacher. The reading stage is our main limitation and the next thing to improve."

**Do not invent a number.**

## Models and their size

| Model | Parameters | Used for |
|---|---|---|
| **TrOCR-small** (Microsoft, transformer encoder–decoder) | **62 M** | Reading handwriting (stage 2), fine-tuned by us |
| TrOCR-base | 334 M | Compared in our experiments: 13.2% vs 14.2% error, but slower on CPU, so small was deployed |
| **all-MiniLM-L6-v2** (sentence embeddings) | **22.7 M**, 6 layers, outputs **384** numbers | Turns answers into vectors for the vector database |
| **Gemini Flash / Flash-Lite** (Google LLM) | Not published by Google | Grading written answers against the rubric (stage 4c) |

## Research papers to name (one line each)

1. **Burrows, Gurevych & Stein (2015), "The Eras and Trends of Automatic Short Answer Grading", IJAIED.** The standard survey of answer grading; our starting point.
2. **Li et al. (2023), "TrOCR: Transformer-based Optical Character Recognition with Pre-trained Models", AAAI.** The handwriting model we fine-tuned.
3. **Funayama et al. (2022), "Balancing Cost and Quality: Human-in-the-loop Frameworks for Automated Short Answer Scoring", AIED.** Keep confident grades, send uncertain ones to humans. This is our review routing.
4. **Xiong et al. (2024), "Can LLMs Express Their Uncertainty?", ICLR.** An LLM's own confidence is over-confident, so we use measured signals instead (two grading runs, quote checks).
5. **Tan, Zhang & Mu (2024), "Error Tolerance in Automatic Short Answer Grading with LLMs: The Case of Handwriting Recognition Errors", ICCE.** Reading errors change grades, so we keep reading and grading as separate, traced stages.
6. **Yang et al. (2025), "Pensieve Grader", arXiv 2507.01431.** The closest existing system: 95.4% agreement on its high-confidence grades. We adopted its idea of learning from teacher corrections (the teacher's notes go into our vector memory).

Existing products: **Gradescope** (groups similar handwritten answers; the teacher confirms), Graded.Pro and CoGrader (mostly typed essays).

## The three questions you will surely get

- **"Where is the vector database?"**
  - **Where:** grading memory, MongoDB collection `answermemories`, 384-number MiniLM vectors, cosine search for the 3 nearest answers the teacher already marked.
  - **Stages:** used in 4 (examples for the AI), 5 (flags disagreement) and 6 (the teacher's decision is written back).
  - **Show it:** `npm run memory:show -w server`.
- **"Why isn't the vector database a separate one (Pinecone, Chroma, FAISS)?"**
  - **One line:** "MongoDB *is* our vector database. The vectors live next to the teacher decisions they come from. At class scale exact search takes about a millisecond. For large scale the same code switches to MongoDB Atlas Vector Search, an HNSW index like Pinecone's."
  - **Scale (measured on this laptop):** search runs per question, so a class gives tens to hundreds of vectors. Exact search over 1,000 vectors takes 1.4 ms; over 10,000, 39 ms. Reading one page takes about 17 s. A dedicated vector database pays off at millions of vectors. Here it would add a second system and make results approximate instead of exact.
  - **Consistency:** each vector belongs to a teacher's decision. In the same database, reopening a decision or deleting a paper removes its vector immediately. With two databases they must be kept in sync, and a stale vector would feed the AI a wrong example.
  - **Privacy:** student answers stay in our own database, filtered by teacher. They are not sent to a third-party vector cloud.
  - **Common practice:** vector search inside the main database is a standard pattern, like PostgreSQL + pgvector or MongoDB Atlas Vector Search.
  - **Easy to swap:** all searches go through one `VectorStore` interface (`exact` or `atlas`). Adding Pinecone or Chroma would be one more small class, with no pipeline changes.
- **"What is novel?"**
  - Not the components: the **trust layer**.
  - Measured uncertainty, verified evidence, MCQs without AI, a traced pipeline, and learning from the teacher's own marks.
  - An honest test on 50 real papers.
- **"What are the limitations?"**
  - Reading handwriting is the weakest stage. On CPU it is slow (about 1 minute per paper).
  - On real handwriting the AI grader is stricter than the teacher (error 0.71 of 2 marks), because reading errors carry into grading. So written answers always need the teacher.
  - Review thresholds are provisional.
