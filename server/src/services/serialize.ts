import {
  type Assessment as AssessmentDTO,
  type AssessmentStats,
  type AssessmentSummary,
  type AuditEvent as AuditEventDTO,
  type Evaluation as EvaluationDTO,
  PROCESSING_STATUSES,
  type Submission as SubmissionDTO,
  type SubmissionProgress,
  sumMarks,
  type User as UserDTO,
} from '@gradewise/shared';
import type { Types } from 'mongoose';
import { Evaluation, type IAssessment, type IAuditEvent, type IEvaluation, type ISubmission, type IUser, Submission } from '../models';

type WithId<T> = T & { _id: Types.ObjectId };
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

export const toUserDTO = (u: WithId<IUser>): UserDTO => ({
  id: String(u._id),
  name: u.name,
  email: u.email,
  role: 'teacher',
  createdAt: u.createdAt.toISOString(),
});

/* -------------------------------------------------------------- stats */

const EMPTY_STATS: AssessmentStats = {
  submissions: 0,
  processing: 0,
  failed: 0,
  needsReview: 0,
  finalized: 0,
  evaluationsPending: 0,
  evaluationsRequired: 0,
};

/** Live counters for a set of assessments, in two aggregate queries. */
export async function statsForAssessments(owner: Types.ObjectId, assessmentIds?: Types.ObjectId[]): Promise<Map<string, AssessmentStats>> {
  const match = { owner, ...(assessmentIds ? { assessment: { $in: assessmentIds } } : {}) };
  const [subRows, evalRows] = await Promise.all([
    Submission.aggregate<{ _id: { a: Types.ObjectId; s: string }; n: number }>([
      { $match: match },
      { $group: { _id: { a: '$assessment', s: '$status' }, n: { $sum: 1 } } },
    ]),
    Evaluation.aggregate<{ _id: { a: Types.ObjectId; l: string }; n: number }>([
      { $match: { ...match, 'decision.status': 'pending' } },
      { $group: { _id: { a: '$assessment', l: '$review.level' }, n: { $sum: 1 } } },
    ]),
  ]);
  const out = new Map<string, AssessmentStats>();
  const get = (id: Types.ObjectId) => {
    const key = String(id);
    let s = out.get(key);
    if (!s) out.set(key, (s = { ...EMPTY_STATS }));
    return s;
  };
  for (const row of subRows) {
    const s = get(row._id.a);
    s.submissions += row.n;
    if ((PROCESSING_STATUSES as string[]).includes(row._id.s)) s.processing += row.n;
    else if (row._id.s === 'failed') s.failed += row.n;
    else if (row._id.s === 'needs_review') s.needsReview += row.n;
    else if (row._id.s === 'finalized') s.finalized += row.n;
  }
  for (const row of evalRows) {
    const s = get(row._id.a);
    s.evaluationsPending += row.n;
    if (row._id.l === 'required') s.evaluationsRequired += row.n;
  }
  return out;
}

export const emptyStats = (): AssessmentStats => ({ ...EMPTY_STATS });

export function toAssessmentDTO(a: WithId<IAssessment>, stats: AssessmentStats): AssessmentDTO {
  return {
    id: String(a._id),
    title: a.title,
    subject: a.subject,
    description: a.description,
    answerLanguage: a.answerLanguage ?? 'en',
    totalMarks: sumMarks(a.questions.map((q) => q.maxMarks)),
    questions: a.questions.map((q) => ({
      id: String(q._id),
      type: q.type ?? 'written',
      correctOption: q.correctOption ?? '',
      label: q.label,
      text: q.text,
      maxMarks: q.maxMarks,
      modelAnswer: q.modelAnswer,
      gradingNotes: q.gradingNotes ?? '',
      criteria: q.criteria.map((c) => ({ id: String(c._id), description: c.description, marks: c.marks })),
    })),
    rubricLocked: stats.submissions > 0,
    stats,
    createdAt: a.createdAt.toISOString(),
    updatedAt: a.updatedAt.toISOString(),
  };
}

export function toAssessmentSummary(a: WithId<IAssessment>, stats: AssessmentStats): AssessmentSummary {
  const { questions, ...rest } = toAssessmentDTO(a, stats);
  return { ...rest, questionCount: questions.length };
}

/* -------------------------------------------------------- submissions */

interface EvalRollup {
  evaluated: number;
  decided: number;
  requiredPending: number;
  recommendedPending: number;
  routinePending: number;
  suggestedTotal: number;
  suggestedCount: number;
  finalTotal: number;
}

/** Per-submission review progress and totals, in one aggregate query. */
export async function rollupsForSubmissions(submissionIds: Types.ObjectId[]): Promise<Map<string, EvalRollup>> {
  if (submissionIds.length === 0) return new Map();
  const pendingAt = (level: string) => ({
    $sum: { $cond: [{ $and: [{ $eq: ['$decision.status', 'pending'] }, { $eq: ['$review.level', level] }] }, 1, 0] },
  });
  const rows = await Evaluation.aggregate<EvalRollup & { _id: Types.ObjectId }>([
    { $match: { submission: { $in: submissionIds } } },
    {
      $group: {
        _id: '$submission',
        evaluated: { $sum: 1 },
        decided: { $sum: { $cond: [{ $ne: ['$decision.status', 'pending'] }, 1, 0] } },
        requiredPending: pendingAt('required'),
        recommendedPending: pendingAt('recommended'),
        routinePending: pendingAt('routine'),
        suggestedTotal: { $sum: { $ifNull: ['$ai.suggestedMarks', 0] } },
        suggestedCount: { $sum: { $cond: [{ $ne: [{ $ifNull: ['$ai.suggestedMarks', null] }, null] }, 1, 0] } },
        finalTotal: { $sum: { $ifNull: ['$decision.finalMarks', 0] } },
      },
    },
  ]);
  return new Map(rows.map((r) => [String(r._id), r]));
}

export function toSubmissionDTO(s: WithId<ISubmission>, assessment: Pick<IAssessment, 'questions'>, rollup?: EvalRollup): SubmissionDTO {
  const questionsTotal = assessment.questions.length;
  const progress: SubmissionProgress = {
    questionsTotal,
    evaluated: rollup?.evaluated ?? 0,
    decided: rollup?.decided ?? 0,
    requiredPending: rollup?.requiredPending ?? 0,
    recommendedPending: rollup?.recommendedPending ?? 0,
    routinePending: rollup?.routinePending ?? 0,
  };
  // A final total exists only when the teacher has decided every question.
  const allDecided = Boolean(rollup) && rollup!.evaluated === questionsTotal && rollup!.decided === questionsTotal;
  return {
    id: String(s._id),
    assessmentId: String(s.assessment),
    batchId: s.batchId,
    studentName: s.studentName,
    studentId: s.studentId,
    identitySource: s.identitySource,
    identityMismatch: s.identityMismatch,
    files: s.files.map((f, index) => ({ index, originalName: f.originalName, mimeType: f.mimeType, size: f.size, pageCount: f.pageCount })),
    pages: s.pages.map((p) => ({ page: p.page, fileIndex: p.fileIndex, pageInFile: p.pageInFile })),
    status: s.status,
    error: s.error,
    attempts: s.attempts,
    progress,
    maxTotal: sumMarks(assessment.questions.map((q) => q.maxMarks)),
    suggestedTotal: rollup && rollup.suggestedCount > 0 ? sumMarks([rollup.suggestedTotal]) : null,
    finalTotal: allDecided ? sumMarks([rollup!.finalTotal]) : null,
    createdAt: s.createdAt.toISOString(),
    updatedAt: s.updatedAt.toISOString(),
    processedAt: iso(s.processedAt),
    pipeline: s.pipeline ?? [],
  };
}

export async function submissionDTOs(subs: WithId<ISubmission>[], assessment: Pick<IAssessment, 'questions'>): Promise<SubmissionDTO[]> {
  const rollups = await rollupsForSubmissions(subs.map((s) => s._id));
  return subs.map((s) => toSubmissionDTO(s, assessment, rollups.get(String(s._id))));
}

/* -------------------------------------------------------- evaluations */

export function toEvaluationDTO(e: WithId<IEvaluation>): EvaluationDTO {
  return {
    id: String(e._id),
    assessmentId: String(e.assessment),
    submissionId: String(e.submission),
    questionId: String(e.questionId),
    questionLabel: e.questionLabel,
    maxMarks: e.maxMarks,
    ai: e.ai,
    review: { level: e.review.level, reasons: e.review.reasons, signals: e.review.signals },
    decision: {
      status: e.decision.status,
      finalMarks: e.decision.finalMarks ?? null,
      criteriaMarks: (e.decision.criteriaMarks ?? []).map((c) => ({ criterionId: c.criterionId, marks: c.marks })),
      comment: e.decision.comment ?? '',
      decidedById: e.decision.decidedBy ? String(e.decision.decidedBy) : null,
      decidedByName: e.decision.decidedByName ?? null,
      decidedAt: iso(e.decision.decidedAt),
    },
    updatedAt: e.updatedAt.toISOString(),
  };
}

export function toAuditDTO(a: WithId<IAuditEvent>): AuditEventDTO {
  return {
    id: String(a._id),
    action: a.action,
    actorId: String(a.actor),
    actorName: a.actorName,
    assessmentId: a.assessment ? String(a.assessment) : null,
    submissionId: a.submission ? String(a.submission) : null,
    evaluationId: a.evaluation ? String(a.evaluation) : null,
    summary: a.summary,
    before: a.before ?? null,
    after: a.after ?? null,
    at: a.at.toISOString(),
  };
}
