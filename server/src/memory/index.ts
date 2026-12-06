import { type MemoryContext, roundToMarkStep } from '@gradewise/shared';
import type { Types } from 'mongoose';
import { config } from '../config';
import { logger } from '../logger';
import { AnswerMemory, type EvaluationDoc, type IQuestion, Submission } from '../models';
import { cosine, type Embedder, getEmbedder, textHash } from './embedder';
import { getVectorStore } from './vectorStore';

/**
 * Grading memory — where the vector database is used.
 *
 *   WRITE (stage 6, teacher review): when the teacher decides a written answer, the answer text is
 *   embedded and stored with the teacher's final marks (`rememberDecision`). Reopening the decision
 *   removes it (`forgetDecision`). The answer key of each question is stored as a 'reference' entry.
 *
 *   READ (stage 4, grading): before a written answer is graded, the k most similar answers to the
 *   same question that this teacher has already marked are retrieved (`memoryContexts`). They are
 *   given to the AI grader as calibration examples ("this is how this teacher marks"), and two
 *   measured signals are kept for stage 5: similarity to the answer key and the marks implied by
 *   very close neighbours.
 *
 * Retrieval only: the memory never sets marks. It makes grading more consistent with the teacher's own
 * past decisions and flags suggestions that disagree with them (DIFFERS_FROM_SIMILAR_MARKED).
 */

/** Neighbours below this similarity are not shown to the grader (they are not about the same thing). */
export const MEMORY_PROMPT_MIN_SIMILARITY = 0.5;
/** Only neighbours at least this similar contribute to the memory estimate. Provisional. */
export const MEMORY_ESTIMATE_MIN_SIMILARITY = 0.8;
/** At least this many close neighbours are needed before an estimate is made. */
export const MEMORY_ESTIMATE_MIN_NEIGHBOURS = 2;

const clean = (text: string) => text.replace(/\[illegible\]/gi, ' ').replace(/\s+/g, ' ').trim();
/** Too little text to say anything about meaning. */
const tooShort = (text: string) => clean(text).split(' ').filter(Boolean).length < 2;

let disabledReason: string | null = null;
let enabledOverride: boolean | null = null;
/** Test hook: switch the grading memory on or off regardless of configuration (null = use config). */
export function setMemoryEnabled(enabled: boolean | null): void {
  enabledOverride = enabled;
}
const memoryEnabled = () => enabledOverride ?? config.memory.enabled;
export const memoryStatus = () => ({
  enabled: memoryEnabled() && !disabledReason,
  embeddingModel: getEmbedder().model,
  store: getVectorStore().name,
  problem: disabledReason,
});

/** Run the memory part of the pipeline; if the embedding model cannot load, grading continues without it. */
async function guarded<T>(what: string, fn: (embedder: Embedder) => Promise<T>): Promise<T | null> {
  if (!memoryEnabled()) return null;
  try {
    const result = await fn(getEmbedder());
    disabledReason = null;
    return result;
  } catch (err) {
    disabledReason = `Grading memory unavailable: ${(err as Error).message}`.slice(0, 300);
    logger.warn({ err: (err as Error).message, what }, 'grading memory step skipped');
    return null;
  }
}

export interface MemoryItem {
  question: Pick<IQuestion, '_id' | 'maxMarks' | 'modelAnswer' | 'type'>;
  text: string;
}

/**
 * Stage 4 retrieval for every written answer of one paper (one batched embedding call).
 * Returns null for the whole paper when the memory is switched off or unavailable.
 */
export async function memoryContexts(
  scope: { owner: Types.ObjectId; assessment: Types.ObjectId; submission: Types.ObjectId | null },
  items: MemoryItem[],
): Promise<Map<string, MemoryContext> | null> {
  return guarded('retrieve', async (embedder) => {
    const store = getVectorStore();
    const usable = items.filter((i) => i.question.type !== 'mcq' && !tooShort(i.text));
    const vectors = await embedder.embed(usable.map((i) => clean(i.text)));
    const out = new Map<string, MemoryContext>();
    for (const [n, item] of usable.entries()) {
      const vector = vectors[n]!;
      const questionId = item.question._id;
      const reference = await referenceVector(embedder, scope, item.question);
      const hits = await store.search(
        { owner: scope.owner, questionId, kind: 'teacher_marked', model: embedder.model, excludeSubmission: scope.submission },
        vector,
        config.memory.topK,
      );
      const neighbours = hits
        .filter((h) => h.similarity >= MEMORY_PROMPT_MIN_SIMILARITY && h.marks !== null && h.evaluation)
        .map((h) => ({
          evaluationId: h.evaluation!,
          similarity: round3(h.similarity),
          marks: h.marks!,
          maxMarks: h.maxMarks,
          text: h.text.slice(0, 600),
          studentLabel: h.studentLabel,
          ...(h.note ? { note: h.note } : {}),
        }));
      out.set(String(questionId), {
        embeddingModel: embedder.model,
        store: store.name,
        referenceSimilarity: reference ? round3(Math.max(0, cosine(vector, reference))) : null,
        neighbours,
        estimate: estimateFrom(neighbours, item.question.maxMarks),
        usedInPrompt: neighbours.length > 0,
      });
    }
    return out;
  });
}

/** Similarity-weighted share of marks of very close neighbours, scaled to this question. */
export function estimateFrom(neighbours: { similarity: number; marks: number; maxMarks: number }[], maxMarks: number): number | null {
  const close = neighbours.filter((n) => n.similarity >= MEMORY_ESTIMATE_MIN_SIMILARITY && n.maxMarks > 0);
  if (close.length < MEMORY_ESTIMATE_MIN_NEIGHBOURS) return null;
  const weight = close.reduce((s, n) => s + n.similarity, 0);
  const share = close.reduce((s, n) => s + n.similarity * (n.marks / n.maxMarks), 0) / weight;
  return roundToMarkStep(Math.min(maxMarks, Math.max(0, share * maxMarks)));
}

/** The answer key's vector, embedded once per (question, key text, model) and kept in the store. */
async function referenceVector(
  embedder: Embedder,
  scope: { owner: Types.ObjectId; assessment: Types.ObjectId },
  question: MemoryItem['question'],
): Promise<number[] | null> {
  const text = clean(question.modelAnswer);
  if (!text) return null;
  const hash = textHash(text);
  const filter = { owner: scope.owner, questionId: question._id, kind: 'reference' as const, model: embedder.model };
  const existing = await AnswerMemory.findOne(filter).select('textHash embedding').lean();
  if (existing?.textHash === hash) return existing.embedding;
  const [embedding] = await embedder.embed([text]);
  await AnswerMemory.updateOne(
    filter,
    { $set: { assessment: scope.assessment, text, textHash: hash, embedding, maxMarks: question.maxMarks, marks: question.maxMarks, studentLabel: 'answer key' } },
    { upsert: true },
  );
  return embedding ?? null;
}

/**
 * Stage 6 write-back: store a teacher-decided written answer with its final marks. Never throws — a
 * memory problem must not stop a teacher's decision from being saved.
 */
export async function rememberDecision(evaluation: Pick<EvaluationDoc, '_id' | 'owner' | 'assessment' | 'submission' | 'questionId' | 'maxMarks' | 'decision'>, question: Pick<IQuestion, 'type'>): Promise<void> {
  if (question.type === 'mcq' || evaluation.decision.finalMarks == null) return;
  await guarded('remember', async (embedder) => {
    const submission = await Submission.findById(evaluation.submission).select('extraction studentName studentId').lean();
    const answer = submission?.extraction?.answers.find((a) => a.questionId === String(evaluation.questionId));
    if (!submission || !answer?.found || tooShort(answer.text)) return;
    const text = clean(answer.text);
    const [embedding] = await embedder.embed([text]);
    await AnswerMemory.updateOne(
      { evaluation: evaluation._id, kind: 'teacher_marked' },
      {
        $set: {
          owner: evaluation.owner,
          assessment: evaluation.assessment,
          questionId: evaluation.questionId,
          submission: evaluation.submission,
          studentLabel: submission.studentName || submission.studentId || 'student',
          text,
          textHash: textHash(text),
          model: embedder.model,
          embedding,
          marks: evaluation.decision.finalMarks,
          maxMarks: evaluation.maxMarks,
          // The teacher's reason travels with the example, so a correction teaches the grader why.
          note: (evaluation.decision.comment ?? '').trim().slice(0, 300),
        },
      },
      { upsert: true },
    );
  });
}

/** A reopened decision no longer counts as the teacher's marking. */
export async function forgetDecision(evaluationId: Types.ObjectId): Promise<void> {
  await AnswerMemory.deleteOne({ evaluation: evaluationId, kind: 'teacher_marked' });
}

export async function forgetSubmission(submissionId: Types.ObjectId): Promise<void> {
  await AnswerMemory.deleteMany({ submission: submissionId });
}

export async function forgetAssessment(assessmentId: Types.ObjectId): Promise<void> {
  await AnswerMemory.deleteMany({ assessment: assessmentId });
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;
