# Existing AI grading assistants, and what GradeWise does differently

Checked on 2026-12-06. Vendor features come from product pages and listings (vendor claims, not independent tests). Research systems come from their papers.

## How they work

| System | Kind | How it works | Human control | Reported results |
|---|---|---|---|---|
| **Gradescope** (Turnitin) | Commercial, universities | Fixed-template PDF exams. Its handwriting AI reads answers and forms **answer groups** of identical answers, so the grader marks a group once. Later uploads are sorted into the existing groups | The grader must confirm the groups before grading | Grading time cut by 75% on one 600-student exam (anecdote, early version) [1][2] |
| **Pensieve Grader** (Yang et al., 2025) | Research + product, STEM | OCR + language models transcribe handwritten work. The LLM drafts a rubric. Instructor corrections become editable "grading wisdoms" used on later answers. Confidence is high, medium or low | Teachers verify low-confidence items | 95.4% agreement on high-confidence grades; 65% less grading time; 300k+ responses [3] |
| **Sil et al., IIT Bombay (2024)** | Research | Detects answer regions from the question-paper layout and highlights teacher-entered **keywords** on the answer crops. No LLM | The teacher grades manually; AI only assists | 31% less time per response, 33% per sheet (468 submissions, 17 graders). No accuracy figures [4] |
| **TrueGradeAI** (Thakur et al., 2025) | Research | Students write on tablets. TrOCR transcribes; Gemini grades with retrieval (RAG) over faculty model answers and textbooks | Appeals, audit logs, confidence flags | Pearson 0.98 with teachers, on textbook question-answer pairs, not real student scripts [5] |
| **Graded.Pro, CoGrader, EssayGrader** | Commercial, schools | Rubric-based LLM grading and feedback. Mostly typed essays through Google Classroom; Graded.Pro also grades handwritten work | The teacher edits feedback before release | Vendor claims only [6] |
| **Indian products** (Vidhya, DeepGrade, GradeSense, CrazyGoldFish) | Commercial | Scan, upload and evaluate descriptive answers against a rubric | Teacher override (vendor descriptions) | Vendor claim: up to 60% less evaluation time [7] |

## What they have in common

1. **Read, then grade:** a transcription step, then grading of the text against a rubric or answer key.
2. **The teacher stays in charge:** the AI suggests and a person confirms.
3. **Reuse teacher work:**
   - Gradescope groups identical answers;
   - Pensieve turns corrections into "wisdoms";
   - TrueGradeAI retrieves model answers.

## Where GradeWise differs

| Feature | GradeWise | Others |
|---|---|---|
| **Uncertainty from measured signals** | Every suggestion is routed by: reading confidence, whether the answer was found, verified quotes, run-to-run agreement, mark bounds and disagreement with similar marked answers. The model's self-reported confidence is not trusted | Pensieve and TrueGradeAI report confidence levels but do not publish how they are computed |
| **Evidence that is checked** | Each criterion's quote must appear in the student's transcription. An unverifiable quote forces review | Not described in the systems above |
| **Separate stages with a per-paper trace** | A wrong mark can be traced to misreading, wrong location or wrong grading | — |
| **MCQs without the LLM** | Constrained decoding plus answer-key match: exact and free | — |
| **Grading memory** | The teacher's own past decisions, retrieved by vector search: given to the grader as examples and used to flag inconsistent suggestions. This is the same idea as Gradescope's groups and Pensieve's wisdoms, built on embeddings | See row above |
| **Honest evaluation on real handwriting** | A public, teacher-marked dataset of 50 real papers, with results reported as measured, including failures | TrueGradeAI used textbook question-answer pairs, not student scripts |

## Adopted from this review (2026-12-06)

**The teacher's note travels with the example.** When the teacher corrects a mark and writes a comment, the comment is stored with the answer in the grading memory. It is then shown to the grader beside that example, together with the marks, for later similar answers. This is the idea of Pensieve's "grading wisdoms" with no new screen. Prompt version `grade-v3`.

**Not adopted:**
- **Gradescope-style "grade the whole group at once":** it needs new review controls, and the scope for this release is to keep the interface simple.
- **LLM-drafted rubrics:** these already exist (Import papers), and the teacher must still edit them.

## Sources

1. Gradescope guide, AI-assisted grading and answer groups: https://guides.gradescope.com/hc/en-us/articles/24838908062093
2. Turnitin, design principles of AI-assisted grading: https://turnitin.com/blog/design-principles-of-ai-assisted-grading; NVIDIA developer blog on Gradescope: https://developer.nvidia.com/blog/artificial-intelligence-helps-grade-exams-90-faster
3. Yang et al., *Pensieve Grader: An AI-Powered, Ready-to-Use Platform for Effortless Handwritten STEM Grading*, arXiv:2507.01431 (2025)
4. Sil, Chaudhuri and Raman, *Can AI Assistance Aid in the Grading of Handwritten Answer Sheets?*, arXiv:2408.12870 (2024)
5. Thakur et al., *TrueGradeAI: Retrieval-Augmented and Bias-Resistant AI for Transparent and Explainable Digital Assessments*, arXiv:2509.22516 (2025)
6. Product listings: https://sourceforge.net/software/product/CoGrader/, https://www.g2.com/categories/ai-grading-tools
7. IndiaAI use case (CrazyGoldFish): https://aikosh.indiaai.gov.in/home/use-cases/details/crazygoldfish_technologies_ai_powered_assessment_engine_reduces_evaluation_time_by_up_to_60_in_subjective_learning_assessments.html; Shaastra (IIT Madras) on DeepGrade: https://shaastramag.iitm.ac.in/special-feature/mark
