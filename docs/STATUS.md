# GradeWise AI — Status

Last updated: 2026-12-06.

## Sprint 2026-12-06, part 2 (demo pack, grading from teacher notes, misread markers)

- **Study guide:** [`PROJECT_GUIDE.md`](PROJECT_GUIDE.md) covers what the system is, the stack, the six stages, the vector database, results, limitations and likely examiner questions.
- **Existing tools reviewed:** [`research/existing-tools.md`](research/existing-tools.md) covers Gradescope, Pensieve Grader, IIT Bombay (Sil et al.), TrueGradeAI and commercial graders.
- **Grader learns from the teacher's notes (prompt `grade-v3`):**
  - the comment the teacher writes when deciding an answer is stored with it in the grading memory;
  - it is shown to the grader beside that example for later similar answers, and to the teacher in the memory panel;
  - the prompt also tells the grader that the transcription is machine-read, so it reads through obvious letter misreadings but never invents content.
- **Answer location:** a "Q" marker whose digit was read as a look-alike letter ("QB." for Q8, "QG." for Q9) now starts the next expected question, or an out-of-order written question whose wording the line shares. It is inferred and routed for review. No change on the public dataset, whose students write bare numbers.
- **MCQ reading:** the full stop read as an apostrophe or quote ("2'a", "4' D"), an option letter run into the number ("3nd") and "Q3. B" now get constrained decoding. A slash is not accepted (it is likely a written mark). On the public dataset this adds 49 MCQ lines and removes none.
- **Demo pack:** [`../demo/`](../demo/README.md) holds the question paper, rubric, marking rules, four fictional answer sheets and the expected marks. It is loaded in the local app.

## Sprint 2026-12-06 (architecture, grading memory, MCQs, student records, public dataset test)

Asked for by the supervisor: a clearly defined pipeline, and where and how a vector database is used. Rewritten in [`architecture.md`](architecture.md).

- **Six stages, one tool each, traced per paper:** ingest → read (HTR) → locate → grade → verify & route → teacher review. `Submission.pipeline[]` records the tool, status, time and outcome of each stage. The review screen shows it under "How this paper was processed", and the dashboard has a pipeline card.
- **Grading memory (the vector database):**
  - **Write (stage 6):** the teacher's decided written answers are embedded locally (`all-MiniLM-L6-v2`, 384-d, ONNX on CPU, no key) and stored in MongoDB (`AnswerMemory`).
  - **Read (stage 4):** the 3 nearest marked answers to the same question are retrieved and given to the grader as examples.
  - **Check (stage 5):** a suggestion that disagrees with very similar marked answers is flagged `DIFFERS_FROM_SIMILAR_MARKED`.
  - **Drivers:** exact cosine search (default, any MongoDB) or Atlas Vector Search (index definition in the architecture doc).
- **MCQs:**
  - questions can be typed `mcq` with a correct option;
  - the HTR service reads MCQ lines by **constrained decoding** over "n. A–D";
  - they are graded by **answer-key match** (no LLM);
  - an unclear option goes to the teacher (`MCQ_ANSWER_UNCLEAR`) and is never marked wrong.
- **Answer location:** a written number backed by its own line (an MCQ line decoded as "n. option", or a line copying the question's wording) now starts its answer in any order. Students in the public dataset answer out of order and write MCQs after the written part.
- **Student records:** `/students` and `/students/:key` show papers, final score trend against the class average, rank, MCQ versus written share, weakest questions, and the teacher's class and notes.
- **No-AI mode works end to end:**
  - teachers can type a rubric by hand (previously only the AI import could create one);
  - MCQs are still graded;
  - written answers go to manual marking;
  - if the HTR service is down and a key is set, Gemini Vision reads the paper (labelled fallback).
- **Pretrained reader:** this checkout has no fine-tuned weights (`htr/models/current` absent), so the service uses `microsoft/trocr-small-handwritten` on CPU.
- **Public dataset test:** `server/scripts/eval-dataset.ts` (read / score / assessment); results in [`research/mendeley-evaluation.md`](research/mendeley-evaluation.md).
- **Measured on all 50 papers (200 pages, pretrained reader, CPU, no Gemini key):**
  - reading: 17.0 s per page;
  - answers located with the new rule vs the old one: MCQ 60.4% vs 50.3%, written 45.5% vs 30.4%; blank questions given stray text 4.9% vs 3.2%;
  - MCQ option read correctly 44.9% (old 36.9%), unclear and sent to the teacher 50.4%, read wrongly 4.8% (old 2.4%);
  - routing: 38.7% of MCQ suggestions are routine and 2.9% of those carry a wrong mark, vs 19.4% of flagged ones; with the old rule every MCQ was flagged;
  - grading memory, trained on students 1–15 and tested on 16–50: 3-nearest marked answers MAE 0.46 vs question-mean 0.50 (out of 2); the strict estimate applies to only 2.6% of answers;
  - written-answer AI grading was not measured (no key). Later the same day, with a key:
    - demo set: 17/19 written answers exact (MAE 0.08), 12/12 routine exact, both differences flagged;
    - dataset, 153 written answers of students 16–50: MAE 0.74 without memory and 0.71 with memory examples (exact 41.8% → 43.8%); the AI mean was 0.92 vs the teacher's 1.46; routine and flagged MAE were equal (0.71). So written-answer routing is not yet calibrated: next step.
- **Tests:** server 103, client 59; typecheck clean.

## Sprint 2026-12-04/05 (literature-survey gaps, speed, multilingual, answer location)

Six documents in `docs/`: `PERFORMANCE_OPTIMIZATION.md`, `HTR_AND_EXTRACTION_IMPROVEMENTS.md`, `HTR_MODEL_RESEARCH_AND_COMPARISON.md`, `MULTILINGUAL_SUPPORT.md`, `PROJECT_DIFFERENTIATION.md`, `TESTING_AND_BENCHMARKS.md`.

- **Answer location:** copied question text, headings and partly read numbers. Located answers on two real papers: 10 → 20 and 5 → 20 of 20 (development papers, not held out). Answers located this way are marked inferred and routed to review.
- **Teacher can type or correct an answer's text** before deciding. That one question is re-graded; the machine reading is kept and the change audited.
- **Routing:** marks resting on a doubtful line → required review; an answer with any doubtful line is never routine. Model version, prompt and temperature are stored per grading run.
- **Multilingual:** answer-language setting. Hindi, Marathi and Gujarati papers are not read; they go to required review, and the teacher reads or types them in. Typed Indic answers graded correctly 25/25 (constructed set). Indic combining marks are kept; the CSV has a BOM.
- **Progress:** the batch view shows the page being read.
- **Measured:**
  - Page CER 16.8% = 9.6% reading + rest line finding (about 43%).
  - Unflagged lines badly wrong: 2.2% (GNHK) and 0.8% (CVL).
  - Calibration ECE 0.066 (GNHK) vs 0.213 (CVL, over-confident).
  - Speed: the main model is 81% of reading time; 8 threads × batch 8 is already optimal.
  - One vs six questions per grading call: 10/14 same totals, quotes verified 99% vs 92–95%.
- **Owner decisions pending:**
  - grading questions per call (1 vs 6);
  - cascade threshold: measured on a real paper, 0.6 is only 5% faster on the CPU and changes 7 of 77 lines, so 0.8 stays (§9 of `PERFORMANCE_OPTIMIZATION.md`);
  - GPU host for htr-service (needed for the speed target).
- **Owner decisions taken:** no blind marking or agreement features; WiSE-FT seed repeats deferred; HTR model not replaced (none recommended).
- **Speed sprint (2026-12-05), details in `PERFORMANCE_OPTIMIZATION.md` §7:**
  - Laptop: two real papers read in 37.8 min with one attempt each (previously 72 min and 3 attempts for one paper). 15 such papers would take about 4.8 h on this CPU.
  - Free Colab T4, exact deployed weights, public GNHK data only:
    - fp32 output is identical to the laptop's (1,906/1,906 lines);
    - fp16 reads 24.9 lines/s at 11.89% CER (laptop: 0.41 lines/s);
    - with reading on the GPU, line finding becomes the bottleneck;
    - the text detector on the T4 cuts line finding from 4.46 to 1.65 s/page with identical line boxes on all 60 pages. This was measured in `bench_gpu.py` only and is not yet a service setting.
  - New opt-in settings, defaults unchanged: `HTR_HALF`, `HTR_BATCH_SIZE`, `HTR_SEGMENT_WORKERS`. Line finding runs 2.0× faster with 4 processes.
  - Under 5 minutes for 15 papers is reachable only on a GPU host and only for papers of a few pages (estimate). It is not reachable on the laptop.
  - Grading: a paper's Gemini calls are now sent together (`GRADING_CONCURRENCY`, default 6, still under the per-minute limit). Measured 30.5 s → 14.4 s on a 4-call test, identical marks. Details in `PERFORMANCE_OPTIMIZATION.md` §8. New `HTR_DETECTOR_GPU=1` for GPU hosts (§9).
- **Tests:** server 94, client 56, HTR 29; typecheck clean.


## Direction

The core research component is **our own fine-tuned handwriting recogniser (HTR)**, evaluated with CER/WER on real handwriting, including writers it has never seen. Gemini never reads handwriting on the default path. It only grades transcribed text, and is kept as a separately labelled vision baseline (`TRANSCRIPTION_ENGINE=gemini-vision`).

## Deployed recogniser (local; chosen on validation only)

- **Segmentation S2:** text detector + two-pass ink assignment. Margin lines are removed, titles and margin labels are kept on their lines, and the page reports **ink coverage**.
- **Cascade:**
  1. `models/small`, WiSE-FT TrOCR-small (α 0.75), reads every line.
  2. Where its calibrated confidence is below 0.8, `models/current`, WiSE-FT TrOCR-base (α 0.75), re-reads the line.
  3. The more confident reading is kept.
  - Both models are calibrated. Each line records which model produced it.
- **Greedy decoding:** beam search (width 4) was no better on validation (13.23% vs 13.20% CER) and is 50% slower.
- **Line-crop cleaning (E7, 2026-11-20): tried, not deployed.** Evening out each crop's background and stretching its contrast (`flat`):
  - Helped on ground-truth crops: cascade GNHK strict CER 11.94% → 11.74% (not significant), CVL content CER 8.11% → 7.66% (significant).
  - Made full pages read through the segmenter **worse**: 60 GNHK test pages, 16.8% → 17.7% CER, 1.3 points [0.5, 2.4] on a page bootstrap.
  - Off by default. `HTR_ENHANCE=flat` keeps it available for experiments on contributor lines.

## Results

Details are in `docs/research/htr-experiments.md`. No test number was used for any choice.

**Line level.** GNHK test: 1,906 lines. CVL test: 566 lines from 283 writers never used anywhere.

| Model | GNHK test strict CER | CVL test content CER (unseen writers) |
|---|---|---|
| TrOCR-small, pretrained | 36.1% | 7.8% |
| TrOCR-base, pretrained | 31.8% | 6.6% |
| E1-GPU: small fine-tuned on GNHK | 14.2% | 12.7% |
| E4: base fine-tuned on GNHK (deployed until today) | 13.2% | 11.0% |
| **WiSE small (α 0.75)** | **14.1%** | **9.6%** |
| **WiSE base (α 0.75), main model** | **12.1%** | **7.9%** |
| **Deployed cascade (small → base, t = 0.8)** | **11.9%** | **8.1%** |

- **Fine-tuning hurt on unseen writers.** It made both sizes significantly worse on CVL, by 4.9 and 4.3 points. The GNHK models had specialised to phone photos.
- **WiSE-FT fixes most of that without training.** Weight interpolation between the pretrained and fine-tuned models helps both sizes, with no in-domain loss:
  - Small: CVL −3.05 points [−3.56, −2.54].
  - Base vs E4: CVL −3.02 [−3.51, −2.55] and GNHK −1.05 [−1.45, −0.71].

**Validation (selection).**

| Configuration | GNHK val | CVL val |
|---|---|---|
| WiSE base | 9.62% | 8.40% |
| E4 | 10.38% | 11.53% |
| Cascade at 0.8 | 9.49% | 8.46% |

The cascade at 0.8 matches WiSE base while re-reading only about 66% of lines with base.

**End-to-end pages** (60 GNHK test pages, small model):

| Segmenter | Line precision | CER |
|---|---|---|
| Previous | 57.4% | 19.65% |
| S2 | 66.5% | 18.70% |

- The CER gain is not statistically significant on GNHK (page bootstrap). S2 fixes the fragmenting seen on ruled notebook pages.
- **Deployed system end to end** (S2 + cascade): **16.8% CER**, 38.3% WER. Previously 19.65% / 42.2%.

**Real paper** (W001, 2 pages, through the app):
- Answers located: 5 of 5, previously 3.
- Low-confidence lines: 71%, previously 90%.
- Every answer is still routed to required review. Many lines on this writer remain wrong.

**Calibration** of the deployed base model: ECE 0.217 raw → 0.033 calibrated, AUROC 0.88 on test. **int8 quantisation:** rejected (+10.7 CER points).

## Done and verified

- **HTR package** (`htr/`):
  - Segmentation (S2), cascade recogniser, calibration, WiSE-FT (`wise.py`, `select_wise.py`).
  - External CVL benchmark (`cvl.py`, HTTP range sampling), end-to-end evaluator with cascade and coverage.
  - Training (Colab T4), leave-one-writer-out experiment, `htr-service`. 20 pytest tests.
- **Grading pipeline** (server), with separately stored stages:
  1. Upload.
  2. HTR (segmentation → cascade → calibrated lines with boxes).
  3. Notebook-header filter.
  4. Question association by written markers.
  5. Grader transcript with `[illegible]` for very-low-confidence lines.
  6. Rubric grading of text only, with quote verification.
  7. Review routing with stage-labelled reasons, including the new **WRITING_NOT_READ**: writing seen on the page but not placed in any line.
  8. Teacher decision with audit trail.
  9. CSV export.
- **Reliability fix:** the worker no longer uses `fetch` for htr-service. `fetch` aborted any paper slower than 300 s; now the worker waits up to `HTR_TIMEOUT_MS`.
- **Assessment import (2026-11-20).** A new assessment is created by uploading the **question paper** and the **answer key** (PDF or photo). There is no blank manual form any more.
  - `POST /api/assessments/import` sends both documents to Gemini with a strict output schema. Code then checks the draft:
    - Question numbers are normalised to the form student answers are matched by.
    - Marks that neither document states stay empty, and the teacher must enter them.
    - Marking points that do not add up are flagged, never rescaled.
    - An answer missing from the key is flagged.
    - Splits the AI proposed itself are labelled "suggested".
  - Nothing is saved until the teacher has checked the draft in the editor, with the originals one click away, and pressed **Create assessment**.
  - **Verified:** in the browser on a typed test paper and key (6 questions, 2(a)/2(b), one answer deliberately missing), with both configured Gemini models, about 5–35 s per import. 27 server tests cover it.
- **Annotation workspace:** 5,497 contributor lines with model drafts, consent per writer, verbatim transcription with history, and immutable releases.
- **App:**
  - Line boxes on the scan; per-line confidence and the model that read the line.
  - Dashboard card showing both cascade models and every measured evaluation, including unseen writers.
  - Works without a Gemini key (manual marking).
- **Tests (2026-11-20):** server 76, client 53, HTR 25. See the sprint section above for current counts.
- **Deployment files:** `Dockerfile`, `htr/Dockerfile` (now ships both cascade models), `docker-compose.yml`, `docs/deployment.md`. Both images were built and smoke-tested earlier.

## Blocked on the user

1. **Verify contributor lines** (app → Handwriting data). All 5,497 lines are still *pending*. Even **30–50 verified lines per writer** gives the first real CER on your own students' handwriting. About 300 per writer, plus consent and a release, unlocks **E2**: fine-tuning on real student handwriting, the main result still missing. No model output is ever used as a label.
2. **Revoke the old Gemini key** in Google AI Studio, if not already done. A new key is in `server/.env`. It was verified on 2026-11-19: both configured models are available, and `/api/health` reports `aiConfigured: true`.
   - Free-tier terms: Google may use the content and have humans read it, and personal information must not be submitted. Use real student papers only with a billed key, or with no names in the answer text.
3. **Deploy online.** This needs a host account: one 2–4 vCPU / 4 GB VM with `docker compose` (`docs/deployment.md`).
4. **Disk space:** C: is about 97% full.
   - About 20 GB of the Hugging Face cache (`%USERPROFILE%\.cache\huggingface`) belongs to other projects (CLIP, BLIP, GPT-2, Qwen, a pets dataset) and can be cleared.
   - The Docker vhdx can be compacted (about 9 GB).

## Next

1. E2 on verified lines, using WiSE base as the starting point.
2. Re-calibrate on contributor validation lines.
3. A grading agreement study against teacher marks (needs teacher-marked papers).
4. Online deployment.
5. Strong-augmentation training (`--augment strong`) on Colab, when GPU quota allows.
