import { htrReadsLanguage, type Extraction, type PipelineStage, type PipelineStep } from '@gradewise/shared';
import { aiConfigured, getAiProvider } from '../ai';
import type { AiProvider } from '../ai/types';
import { config } from '../config';
import { logger } from '../logger';
import { memoryContexts, memoryStatus } from '../memory';
import { Assessment, Evaluation, Submission } from '../models';
import { getStorage } from '../storage';
import { extractAnswers, type ExtractionFile } from './extract';
import { extractWithHtr, HtrServiceError, scriptNotSupportedExtraction, type HtrProgress } from './htr';
import { gradeAnswers } from './grade';
import { normalizeText } from './text';

/**
 * The GradeWise pipeline for one student's paper — six stages, one tool each:
 *
 *   1. ingest   load the validated originals from private storage            (storage driver)
 *   2. read     handwriting → text lines with confidence                     (GradeWise HTR: TrOCR, MCQ-constrained;
 *                                                                              fallback: Gemini Vision)
 *   3. locate   lines → one answer per question, by written question numbers (rule-based parser)
 *   4. grade    MCQ → answer-key match (code); written → grading memory      (vector search over teacher-marked
 *               retrieval + rubric grading by an LLM with quoted evidence    answers, then Gemini)
 *   5. verify   quote check, mark bounds, run agreement, memory agreement,   (deterministic rules)
 *               reading confidence → review level + reasons
 *   6. review   the teacher approves / edits / rejects; decided answers are  (teacher, in the app)
 *               written back to the grading memory
 *
 * Stages 1–5 run here, in the background worker. Each records a PipelineStep (tool, time, outcome) on the
 * submission, so every result can be traced to the stage and tool that produced it.
 *
 * Safe to run more than once for the same submission:
 *  - a stored extraction is reused, so a retry after a grading failure does not re-read the paper;
 *  - evaluations are upserted per (submission, question), so no duplicates are created;
 *  - evaluations that already carry a teacher decision are never overwritten.
 * The AI never sets a final mark and never moves a paper to `finalized` on its own.
 */

/** Thrown for problems that retrying will not fix; the job is marked failed immediately. */
export class PermanentProcessingError extends Error {}

function identitiesConflict(recorded: string, detected: string | null): boolean {
  if (!recorded || !detected) return false;
  const a = normalizeText(recorded).replace(/\s/g, '');
  const b = normalizeText(detected).replace(/\s/g, '');
  if (!a || !b) return false;
  return !(a === b || a.includes(b) || b.includes(a));
}

/** Collects the stage-by-stage trace of one processing run. */
class Trace {
  readonly steps: PipelineStep[] = [];
  add(stage: PipelineStage, tool: string, status: PipelineStep['status'], detail: string, ms: number | null = null): void {
    this.steps.push({ stage, tool, status, ms, detail, at: new Date().toISOString() });
  }
}

const HTR_TOOL = 'GradeWise HTR service (TrOCR line recogniser)';
const VISION_TOOL = 'Gemini Vision (fallback reader)';

export async function processSubmission(submissionId: string, providerOverride?: AiProvider): Promise<void> {
  const provider = providerOverride ?? getAiProvider();
  const started = Date.now();
  const trace = new Trace();

  const submission = await Submission.findById(submissionId);
  if (!submission) throw new PermanentProcessingError('Submission no longer exists');
  const assessment = await Assessment.findById(submission.assessment);
  if (!assessment) throw new PermanentProcessingError('Assessment no longer exists');
  if (assessment.questions.length === 0) throw new PermanentProcessingError('The assessment has no questions');
  if (submission.files.length === 0) throw new PermanentProcessingError('The submission has no files');

  /* ---- stages 1–3: ingest → read → locate ---- */
  let extraction: Extraction | null = submission.extraction;
  if (!extraction) {
    await Submission.updateOne({ _id: submission._id }, { $set: { status: 'extracting', error: null, progress: null } });

    // 1. ingest
    let t = Date.now();
    const storage = getStorage();
    const files: ExtractionFile[] = await Promise.all(
      submission.files.map(async (f) => {
        try {
          return { mimeType: f.mimeType, name: f.originalName, data: await storage.getBuffer(f.storageKey) };
        } catch (err) {
          throw new PermanentProcessingError(`The uploaded file "${f.originalName}" is missing from storage`, { cause: err });
        }
      }),
    );
    trace.add('ingest', `Private file storage (${config.storage.driver})`, 'ok', `${files.length} file(s), ${submission.pages.length} page(s), validated at upload`, Date.now() - t);

    // 2. read (+ 3. locate, done on the reader's output)
    t = Date.now();
    extraction = await readPaper(provider, assessment.questions, assessment.answerLanguage, files, submission, trace);
    const readMs = Date.now() - t;
    const lastRead = trace.steps.at(-1);
    if (lastRead?.stage === 'read') lastRead.ms = readMs;
    const found = extraction.answers.filter((a) => a.found).length;
    const inferred = extraction.answers.filter((a) => a.found && a.labelMatch === 'inferred').length;
    trace.add(
      'locate',
      extraction.provider === 'gradewise-htr' ? 'Question-number parser (rule-based)' : 'Located by the vision reader',
      'ok',
      `${found} of ${extraction.answers.length} answers located${inferred ? `, ${inferred} without a clear question number` : ''}${extraction.stats ? `, ${extraction.stats.unassignedLines} line(s) not matched to a question` : ''}`,
    );

    const identity: Record<string, unknown> = {};
    const hasRecordedIdentity = submission.identitySource === 'teacher' || Boolean(submission.studentId) || Boolean(submission.studentName);
    if (!hasRecordedIdentity && (extraction.detectedStudentName || extraction.detectedStudentId)) {
      identity.studentName = extraction.detectedStudentName ?? '';
      identity.studentId = extraction.detectedStudentId ?? '';
      identity.identitySource = 'detected';
      identity.identityMismatch = false;
    } else {
      // Never silently replace a recorded identity: flag the conflict for the teacher instead.
      identity.identityMismatch =
        identitiesConflict(submission.studentName, extraction.detectedStudentName) ||
        identitiesConflict(submission.studentId, extraction.detectedStudentId);
    }
    await Submission.updateOne({ _id: submission._id }, { $set: { extraction, ...identity } });
  } else {
    trace.add('read', 'Stored reading (reused)', 'skipped', 'The paper was already read; its stored transcription is reused.');
    trace.add('locate', 'Stored reading (reused)', 'skipped', `${extraction.answers.filter((a) => a.found).length} of ${extraction.answers.length} answers located`);
  }

  /* ---- stage 4: grade ---- */
  await Submission.updateOne({ _id: submission._id }, { $set: { status: 'grading', progress: null } });
  const answersById = new Map(extraction.answers.map((a) => [a.questionId, a]));
  const items = assessment.questions.map((question) => {
    const answer = answersById.get(String(question._id));
    if (!answer) throw new PermanentProcessingError('Stored extraction does not match the assessment questions');
    return { question, answer };
  });

  let t = Date.now();
  const writtenFound = items.filter((i) => i.question.type !== 'mcq' && i.answer.found && i.answer.legibility !== 'illegible');
  const memory = writtenFound.length
    ? await memoryContexts(
        { owner: submission.owner, assessment: assessment._id, submission: submission._id },
        writtenFound.map((i) => ({ question: i.question, text: i.answer.text })),
      )
    : null;
  const examples = memory ? [...memory.values()].reduce((n, m) => n + m.neighbours.length, 0) : 0;
  const graded = await gradeAnswers(provider, items, extraction.pageQuality, {
    runs: config.grading.runs,
    questionsPerCall: config.grading.questionsPerCall,
    concurrency: config.grading.concurrency,
    answerLanguage: assessment.answerLanguage ?? 'en',
    memory,
  });
  const gradeMs = Date.now() - t;
  const mcqCount = items.filter((i) => i.question.type === 'mcq').length;
  const mcqMarked = items.filter((i) => i.question.type === 'mcq' && graded.get(String(i.question._id))?.ai.status === 'ok').length;
  const llmOk = writtenFound.filter((i) => graded.get(String(i.question._id))?.ai.status === 'ok').length;
  const llmModel = writtenFound.map((i) => graded.get(String(i.question._id))?.ai.model).find((m) => m && m !== 'unknown');
  if (mcqCount) trace.add('grade', 'Answer-key match (code, no AI)', 'ok', `${mcqMarked} of ${mcqCount} multiple-choice answers marked; the rest go to the teacher`, null);
  if (memory) {
    trace.add(
      'grade',
      `Grading memory: vector search (${[...memory.values()][0]?.store ?? 'MongoDB'}, ${[...memory.values()][0]?.embeddingModel ?? 'local embeddings'})`,
      'ok',
      `${memory.size} written answer(s) embedded; ${examples} similar teacher-marked answer(s) retrieved as examples`,
      null,
    );
  } else if (writtenFound.length) {
    trace.add('grade', 'Grading memory: vector search', 'skipped', memoryStatus().problem ?? 'Switched off (GRADING_MEMORY=false).', null);
  }
  if (writtenFound.length && !aiConfigured() && !provider.isMock) {
    trace.add('grade', 'AI grader (not configured)', 'skipped', `No grading API key is set: ${writtenFound.length} written answer(s) go to the teacher for manual marking`, null);
  } else if (writtenFound.length) {
    trace.add(
      'grade',
      `${provider.isMock ? 'Mock provider' : 'Gemini'} rubric grader${llmModel ? ` (${llmModel})` : ''}`,
      llmOk === writtenFound.length ? 'ok' : llmOk === 0 ? 'failed' : 'ok',
      llmOk === writtenFound.length
        ? `${llmOk} written answer(s) graded criterion by criterion, ${config.grading.runs} run(s) each`
        : `${llmOk} of ${writtenFound.length} written answer(s) graded; the others need manual marking`,
      gradeMs,
    );
  }

  /* ---- stage 5: verify & route (inside gradeAnswers → routeReview; summarised here) ---- */
  const levels = { required: 0, recommended: 0, routine: 0 };
  for (const g of graded.values()) levels[g.review.level] += 1;
  trace.add(
    'verify',
    'Rule checks: evidence quotes, mark bounds, run agreement, memory agreement, reading confidence',
    'ok',
    `${levels.required} must be checked, ${levels.recommended} should be checked, ${levels.routine} routine`,
  );

  for (const [order, question] of assessment.questions.entries()) {
    const result = graded.get(String(question._id));
    if (!result) continue;
    try {
      await Evaluation.updateOne(
        { submission: submission._id, questionId: question._id, 'decision.status': 'pending' },
        {
          $set: {
            owner: submission.owner,
            assessment: assessment._id,
            questionLabel: question.label,
            order,
            maxMarks: question.maxMarks,
            ai: result.ai,
            review: result.review,
          },
          // On first insert the filter supplies decision.status = "pending"; fill in the rest explicitly.
          $setOnInsert: {
            'decision.finalMarks': null,
            'decision.criteriaMarks': [],
            'decision.comment': '',
            'decision.decidedBy': null,
            'decision.decidedByName': null,
            'decision.decidedAt': null,
          },
        },
        { upsert: true },
      );
    } catch (err) {
      // Duplicate key = an evaluation with a teacher decision already exists. Keep the teacher's decision.
      if ((err as { code?: number }).code !== 11000) throw err;
    }
  }

  /* ---- stage 6: teacher review (happens in the app; recorded as waiting) ---- */
  const pending = await Evaluation.countDocuments({ submission: submission._id, 'decision.status': 'pending' });
  trace.add('review', 'Teacher (review workspace)', pending === 0 ? 'ok' : 'skipped', pending === 0 ? 'Every question already has a teacher decision.' : `${pending} question(s) waiting for the teacher's decision`);
  await Submission.updateOne(
    { _id: submission._id },
    {
      $set: {
        status: pending === 0 ? 'finalized' : 'needs_review',
        error: null,
        processedAt: new Date(),
        processingMs: Date.now() - started,
        pipeline: trace.steps,
      },
    },
  );
  logger.info({ submissionId, ms: Date.now() - started, questions: assessment.questions.length }, 'submission processed');
}

/**
 * Stage 2 — read the handwriting (and stage 3, which runs on the reader's output). The project's own
 * recogniser is the default; when htr-service cannot be reached and a Gemini key is configured, the paper is
 * read by Gemini Vision instead and labelled as such, so a stopped service does not stop the class's grading.
 */
async function readPaper(
  provider: AiProvider,
  questions: Parameters<typeof extractWithHtr>[0],
  answerLanguage: Parameters<typeof htrReadsLanguage>[0],
  files: ExtractionFile[],
  submission: { _id: unknown; pages: Parameters<typeof extractWithHtr>[2] },
  trace: Trace,
): Promise<Extraction> {
  if (config.htr.engine === 'htr' && !provider.isMock && !htrReadsLanguage(answerLanguage)) {
    // The handwriting model reads English only: rather than grade a misreading of Hindi, Marathi or
    // Gujarati, every answer goes to the teacher, who can read the scan or type the answer in.
    trace.add('read', HTR_TOOL, 'skipped', 'Answers are in a script the recogniser cannot read; every answer goes to the teacher.');
    return scriptNotSupportedExtraction(questions, submission.pages.length);
  }
  if (config.htr.engine === 'htr' && !provider.isMock) {
    try {
      // Page-by-page reading progress for the batch view (written only when it changes).
      let last = '';
      const onProgress = (p: HtrProgress) => {
        const key = `${p.pagesRead}/${p.pages}/${p.waiting}`;
        if (key === last) return;
        last = key;
        void Submission.updateOne({ _id: submission._id }, { $set: { progress: { ...p, updatedAt: new Date() } } }).catch(() => undefined);
      };
      const extraction = await extractWithHtr(questions, files, submission.pages, onProgress);
      const s = extraction.stats;
      const mcqLines = extraction.answers.flatMap((a) => a.lines ?? []).filter((l) => l.model?.endsWith('+mcq')).length;
      trace.add(
        'read',
        `${HTR_TOOL}: ${extraction.model}`,
        'ok',
        s
          ? `${s.lines} line(s) on ${s.pages} page(s) in ${s.recognitionSeconds} s; ${s.lowConfidenceLines} low-confidence${mcqLines ? `; ${mcqLines} MCQ line(s) read by constrained decoding` : ''}`
          : `${extraction.answers.length} answers read`,
      );
      return extraction;
    } catch (err) {
      if (err instanceof HtrServiceError && err.permanent) throw new PermanentProcessingError(err.message, { cause: err });
      const offline = err instanceof HtrServiceError && /unreachable/.test(err.message);
      if (!(offline && config.htr.fallbackToVision && aiConfigured())) throw err;
      logger.warn({ err: err.message }, 'htr-service offline: reading this paper with Gemini Vision instead');
      const extraction = await extractAnswers(provider, questions, files, submission.pages, { secondRead: config.grading.secondRead });
      trace.add('read', VISION_TOOL, 'fallback', `The handwriting service was offline, so Gemini Vision read the paper (${extraction.model}).`);
      return extraction;
    }
  }
  // Labelled baseline engine (TRANSCRIPTION_ENGINE=gemini-vision), or the mock provider in tests.
  const extraction = await extractAnswers(provider, questions, files, submission.pages, { secondRead: config.grading.secondRead });
  trace.add('read', provider.isMock ? 'Mock reader (tests only)' : `Gemini Vision (${extraction.model})`, 'ok', `${extraction.answers.filter((a) => a.found).length} answers transcribed`);
  return extraction;
}
