# Evaluation on a public teacher-marked exam dataset (Mendeley sf3kvjwknt)

**Measured on 2026-12-06.** Every number below comes from `server/scripts/eval-dataset.ts`, whose report is written to `.data/eval/mendeley/report.json`. Nothing was tuned on a separate test split: this is a whole-dataset measurement of the pipeline as it runs in the app.

## Dataset

Dinesh K P, *A Dataset of Digitized Student Examination Papers, Answer Keys, and Manual Evaluations for Automated Grading Research*, Mendeley Data v1, 2026, doi:10.17632/sf3kvjwknt.1 (CC BY 4.0).

- **Papers:** 50 scanned handwritten answer papers from a university data-science exam.
- **Questions:** 20 MCQs (1 mark) and 15 short answers (2 marks), 50 marks in total.
- **Teacher marks:** item-level marks in `Teacher_manual_marks_Anonymized.csv`, the only marks file used. `Student_MCQ.csv` contains real names and was not opened by the pipeline.

**Dataset caveats found while measuring:**

- **MCQ totals disagree with the answer key.** The teacher's `MCQ mark` equals the answer key applied to the options recorded in the same sheet for only 13 of 50 students (24 are one mark higher). So MCQ marks are scored against the recorded options, which is a reading measure, and not against the teacher's totals.
- **`NC` and `NM` codes.** `NC` ("no mark awarded, not corrected", per the README) appears twice and `NM` (undefined) once. Both are treated as not marked.

## Setup

- **Hardware:** one laptop CPU (Intel, 8 logical cores), no GPU.
- **Stage 2, reading:** the HTR service with **pretrained `microsoft/trocr-small-handwritten`**. This checkout has no fine-tuned weights, so the project's own fine-tuned models are *not* what is measured here. MCQ lines use constrained decoding over "n. A–D".
- **Stage 3, locating answers:** the rule-based question-number parser, measured with the new rule (a bare number may start its answer out of order when the line backs it) and with the old rule (`--legacy-locate`, in order only).
- **Stage 4a, MCQ grading:** answer-key match.
- **Stage 4b, grading memory:** `all-MiniLM-L6-v2` embeddings with exact cosine search. Students 1–15 act as papers the teacher has already marked, and students 16–50 are graded with the memory.
- **Stage 4c, LLM grading of written answers:** Gemini (`gemini-3.5-flash-lite`, with `gemini-3.8-flash` as fallback), two runs per answer as in the app, on the located written answers of students 16–50. Measured twice: without the grading memory, and with the 3 nearest answers the teacher marked among students 1–15 as examples.

## Results (50 papers, 200 pages)

### Stage 2: reading

- **Speed:** 17.0 s per page on the laptop CPU. That is about 68 s for a typical 4-page paper, measured while other work shared the CPU.
- **Constrained decoding, spot check before the full run (Student 1):** free decoding misread the student's stylised "D" as "0" or "3" and question numbers as "s" or "is". With constrained decoding, 19 of 20 options were read correctly. The one wrong option had a posterior of 0.46 and was flagged low-confidence.

### Stage 3: locating answers (the question-number parser)

| | Old rule (in order only) | New rule (out of order when the line backs the number) | **New rule + MCQ punctuation fix** |
|---|---|---|---|
| MCQ answers located (of 987 the teacher recorded) | 496 (50.3%) | 596 (60.4%) | **630 (63.8%)** |
| Written answers located (of 565 the teacher marked) | 172 (30.4%) | 257 (45.5%) | **257 (45.5%)** |
| Blank questions that still received some text (of 185) | 6 (3.2%) | 9 (4.9%) | 9 (4.9%) |

**MCQ punctuation fix (measured later on 2026-12-06).** The reader often turns the full stop of "4. D" into an apostrophe or quote ("4' D", "8' c"), or runs the letter into the number ("3nd"). Such lines are now also re-read by constrained decoding. On this dataset that is 49 more lines, and no line lost it. The 27 papers containing such lines were re-read with the service. The other 23 papers' readings are unchanged by construction.

Why the new rule was needed:

- Students in this dataset answer written questions out of order (21, 26, 28, 25…), and many write the MCQ block *after* the written answers.
- The old rule accepted a bare "26." only if it came after the current question, so it discarded those answers as list items.
- The new rule accepts the number in any order when the line itself backs it: an MCQ line decoded as "n. option", or a line copying the question's wording.

The cost is three more blank questions that picked up stray text. Those answers still go to the teacher, because a wrong placement fails the evidence and confidence checks.

The answers that are still missing are mostly **reading** failures, not parser failures:

- question numbers circled or written in the margin that the line segmenter cuts off;
- boxed MCQ letters;
- back-page show-through, for example on Student 16.

Every missing answer is routed to the teacher as `ANSWER_NOT_FOUND`, never scored as zero.

### Stage 4a: MCQ grading by answer-key match

Measured against the option recorded on the teacher's sheet, for 987 answered MCQs:

| | Old rule | New rule | **+ MCQ punctuation fix** |
|---|---|---|---|
| Option read correctly | 364 (36.9%) | 443 (44.9%) | **479 (48.5%)** |
| MCQ marks equal to the teacher sheet's option marked against the key | 371 (37.6%) | 458 (46.4%) | **495 (50.2%)** |
| No single option read → sent to the teacher | 599 (60.7%) | 497 (50.4%) | 456 (46.2%) |
| Option read wrongly | 24 (2.4%) | 47 (4.8%) | 52 (5.3%) |
| Precision of the options read | 93.8% | 90.4% | 90.2% |

Most common misreadings (latest): D→A (13), B→A (11), C→A (7), D→B (7).

### Stage 5: review routing for MCQs, the safety measure

Each MCQ suggestion was routed exactly as in the app. The question is how many suggestions reach the teacher *without* a flag, and how many of those carry the wrong mark:

| | Old rule | New rule | **+ MCQ punctuation fix** |
|---|---|---|---|
| Routine (not flagged), share of answered MCQs | 0 (0%): every answer was flagged "question number inferred" | 382 (38.7%) | **417 (42.2%)** |
| Wrong marks among routine suggestions | n/a | 11 of 382 (2.9%) | **12 of 417 (2.9%)** |
| Wrong marks among flagged suggestions | 17 of 388 (4.4%) | 21 of 108 (19.4%) | 24 of 114 (21.1%) |

- **Old rule:** every MCQ answer went to the teacher.
- **New rule:** about 39% (now 42%) of MCQ answers need no check, and their errors are concentrated in the flagged group (19–21% wrong) rather than in the routine group (2.9% wrong).

The 2.9% routine error rate includes cases where the teacher's sheet itself disagrees with the answer key (see the caveats). A teacher can still open any routine answer, and every mark needs the teacher's approval.

### Stage 4b: grading memory (vector search)

Setup:

- Students 1–15 play the role of papers the teacher has already marked: 153 written answers located and marked by the teacher.
- Each of those answers is embedded.
- For every located written answer of students 16–50, the 3 most similar marked answers to the same question are retrieved.

Mean absolute error against the teacher (marks out of 2):

| Predictor | MAE |
|---|---|
| Question mean of the marked answers (baseline) | 0.50 |
| Similarity-weighted marks of the 3 nearest marked answers | **0.46** (0.458 after the re-read) |
| Memory estimate (≥ 2 neighbours with similarity ≥ 0.8), on the 4 answers (2.6%) where it applies | 0.50 (question mean on the same 4: 0.38) |

- **Similar answers do carry the teacher's marking**, though modestly: 0.46 versus 0.50 MAE with no language model at all. This supports giving them to the grader as examples (stage 4c).
- **The strict estimate used for the `DIFFERS_FROM_SIMILAR_MARKED` flag almost never fires on 15 marked papers** (4 of 153 answers). It was designed to be conservative and stays provisional until there are more marked papers.
- **Similarity to the answer key alone predicts the teacher's mark poorly** (Pearson r = 0.13). So the system does not grade by similarity to the key, and an LLM with the rubric is still needed for written answers.

### Stage 4c: AI grading of written answers (measured 2026-12-06)

153 located written answers (2 marks each) from students 16–50. 114 of them had at least one similar marked answer to show the AI.

| Measure (marks out of 2) | Without memory | With memory examples |
|---|---|---|
| Mean absolute error vs teacher | 0.74 | **0.71** |
| Exact agreement | 41.8% | **43.8%** |
| Within 0.5 marks | 43.8% | 45.1% |
| Mean mark: AI vs teacher | 0.85 vs 1.46 | 0.92 vs 1.46 |
| Suggestions routed *routine* | 52.3% | 53.6% |
| MAE of routine vs flagged suggestions | 0.79 vs 0.68 | 0.71 vs 0.71 |

For comparison, with no language model: question mean 0.50 MAE, 3 nearest marked answers 0.46 (stage 4b above).

**What this shows:**

- **On real handwriting, the AI grader is not yet accurate.** Its error (0.71) is higher than simply predicting the question's average mark (0.50).
- **The error is mostly one-sided: the AI is harsher than the teacher**, by about 0.55 marks per answer.
  - A likely cause is reading errors in the text the AI is given. For example, "Medicare accuracy" was read for "moderate accuracy", and "STM" for "SVM". The grader is told not to fill in missing content, so garbled answers lose marks. The teacher reads the actual page.
  - The teacher also marks generously here (73% of the marks on average).
  - We have not separated these two causes. The reader was the pretrained TrOCR-small, not the project's fine-tuned model.
- **The grading memory helps, but only a little:** 0.74 → 0.71 MAE and 41.8% → 43.8% exact, on the same answers. This is too small a difference on 153 answers to call it significant.
- **For written answers, routing does not yet separate good and bad suggestions** (routine 0.71 vs flagged 0.71 MAE). This is unlike MCQs, where routine marks were wrong 2.9% of the time against 21% for flagged ones. So on real handwriting **every AI-graded written answer needs the teacher's review**. The provisional thresholds were not calibrated for this.
- **On cleanly written sheets, the same grader is accurate:** 17 of 19 demo answers exact (`demo/README.md`). This also points to reading quality as the limit.

### Not measured
- **The project's fine-tuned HTR models.** They are absent from this checkout; the pretrained TrOCR-small was used.
- **Calibration of the routing thresholds on this dataset.** They remain provisional.

## Reproduce

```bash
cd server
npx tsx scripts/eval-dataset.ts read          # needs htr-service on :8100; caches .data/eval/mendeley/htr/
npx tsx scripts/eval-dataset.ts score         # report.json
npx tsx scripts/eval-dataset.ts score --legacy-locate --out report-legacy-locate.json
npx tsx scripts/eval-dataset.ts assessment    # the exam as an assessment for the app (POST /api/assessments body)
```
