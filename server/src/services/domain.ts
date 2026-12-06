import { type AuditAction, type DecisionInput, sumMarks } from '@gradewise/shared';
import type { Types } from 'mongoose';
import { badRequest, conflict, type SessionUser } from '../http/errors';
import { forgetAssessment, forgetSubmission, rememberDecision } from '../memory';
import { Assessment, AuditEvent, Evaluation, type EvaluationDoc, type IQuestion, Job, Submission, type SubmissionDoc } from '../models';
import { getStorage } from '../storage';

/* ------------------------------------------------------------- audit */

export interface AuditInput {
  action: AuditAction;
  actor: SessionUser;
  summary: string;
  assessment?: Types.ObjectId | null;
  submission?: Types.ObjectId | null;
  evaluation?: Types.ObjectId | null;
  before?: unknown;
  after?: unknown;
}
const auditDoc = (e: AuditInput) => ({
  action: e.action,
  actor: e.actor.id,
  actorName: e.actor.name,
  summary: e.summary,
  assessment: e.assessment ?? null,
  submission: e.submission ?? null,
  evaluation: e.evaluation ?? null,
  before: e.before ?? null,
  after: e.after ?? null,
  at: new Date(),
});
/** Append-only record of who did what and when. */
export async function audit(...events: AuditInput[]): Promise<void> {
  if (events.length > 0) await AuditEvent.insertMany(events.map(auditDoc));
}

/* --------------------------------------------------------- decisions */

const fmt = (n: number | null) => (n === null ? '—' : String(n));

/** Keep a submission's status in step with its teacher decisions. */
export async function refreshSubmissionStatus(submissionId: Types.ObjectId): Promise<void> {
  const pending = await Evaluation.countDocuments({ submission: submissionId, 'decision.status': 'pending' });
  await Submission.updateOne(
    { _id: submissionId, status: { $in: ['needs_review', 'finalized'] } },
    { $set: { status: pending === 0 ? 'finalized' : 'needs_review' } },
  );
}

/**
 * Record the teacher's decision on one AI suggestion. This is the only code
 * path that writes `decision.finalMarks`.
 */
export async function applyDecision(evaluation: EvaluationDoc, question: IQuestion, input: DecisionInput, actor: SessionUser, studentLabel: string): Promise<EvaluationDoc> {
  const suggested = evaluation.ai.status === 'ok' ? evaluation.ai.suggestedMarks : null;
  let status: 'approved' | 'edited' | 'rejected';
  let finalMarks: number;
  let criteriaMarks: { criterionId: string; marks: number }[] = [];

  if (input.action === 'approve') {
    if (suggested === null) throw conflict('There is no AI suggestion to approve for this answer. Enter the marks yourself.');
    status = 'approved';
    finalMarks = suggested;
    criteriaMarks = evaluation.ai.criteria.map((c) => ({ criterionId: c.criterionId, marks: c.awardedMarks }));
  } else {
    finalMarks = input.finalMarks as number;
    if (finalMarks > evaluation.maxMarks) throw badRequest(`Marks cannot exceed the maximum of ${evaluation.maxMarks}`, [{ path: 'finalMarks', message: 'Above the maximum marks' }]);
    if (input.criteriaMarks && input.criteriaMarks.length > 0) {
      const byId = new Map(question.criteria.map((c) => [String(c._id), c]));
      const seen = new Set<string>();
      for (const cm of input.criteriaMarks) {
        const criterion = byId.get(cm.criterionId);
        if (!criterion || seen.has(cm.criterionId)) throw badRequest('Criterion marks do not match this question’s rubric');
        if (cm.marks > criterion.marks) throw badRequest(`A criterion was given more than its maximum of ${criterion.marks}`);
        seen.add(cm.criterionId);
      }
      if (seen.size !== question.criteria.length) throw badRequest('Enter marks for every criterion');
      if (sumMarks(input.criteriaMarks.map((c) => c.marks)) !== finalMarks) throw badRequest('Criterion marks must add up to the final marks');
      criteriaMarks = input.criteriaMarks;
    }
    status = input.action === 'reject' ? 'rejected' : 'edited';
    // An "edit" that changes nothing is an approval; record it truthfully so agreement statistics stay honest.
    if (status === 'edited' && suggested !== null && finalMarks === suggested) {
      const sameSplit =
        criteriaMarks.length === 0 ||
        criteriaMarks.every((cm) => evaluation.ai.criteria.find((c) => c.criterionId === cm.criterionId)?.awardedMarks === cm.marks);
      if (sameSplit) {
        status = 'approved';
        criteriaMarks = evaluation.ai.criteria.map((c) => ({ criterionId: c.criterionId, marks: c.awardedMarks }));
      }
    }
  }

  const before = { status: evaluation.decision.status, finalMarks: evaluation.decision.finalMarks };
  evaluation.decision = {
    status,
    finalMarks,
    criteriaMarks,
    comment: input.comment ?? '',
    decidedBy: actor.id,
    decidedByName: actor.name,
    decidedAt: new Date(),
  };
  await evaluation.save();
  await audit({
    action: `evaluation.${status}`,
    actor,
    assessment: evaluation.assessment,
    submission: evaluation.submission,
    evaluation: evaluation._id,
    summary: `Q${evaluation.questionLabel} for ${studentLabel}: suggested ${fmt(suggested)}, final ${finalMarks} of ${evaluation.maxMarks} (${status})`,
    before,
    after: { status, finalMarks, suggestedMarks: suggested, comment: input.comment ?? '' },
  });
  await refreshSubmissionStatus(evaluation.submission);
  // Stage 6 → grading memory: the teacher's decision becomes an example for grading similar answers.
  // In the background: the decision is already saved and must not wait for (or fail on) the embedding.
  void rememberDecision(evaluation, question);
  return evaluation;
}

export const studentLabelOf = (s: { studentName: string; studentId: string }) => s.studentName || s.studentId || 'unnamed student';

/* ---------------------------------------------------------- deletion */

export async function deleteSubmissionCascade(submission: SubmissionDoc): Promise<void> {
  const storage = getStorage();
  await Promise.all(submission.files.map((f) => storage.delete(f.storageKey).catch(() => undefined)));
  await Promise.all([
    forgetSubmission(submission._id),
    Evaluation.deleteMany({ submission: submission._id }),
    Job.deleteMany({ submission: submission._id }),
    Submission.deleteOne({ _id: submission._id }),
  ]);
}

export async function deleteAssessmentCascade(assessmentId: Types.ObjectId): Promise<void> {
  const submissions = await Submission.find({ assessment: assessmentId });
  for (const s of submissions) await deleteSubmissionCascade(s);
  await forgetAssessment(assessmentId);
  await Assessment.deleteOne({ _id: assessmentId });
}
