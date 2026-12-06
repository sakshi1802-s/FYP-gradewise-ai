import { AnswerTextInputSchema, DecisionInputSchema, PROCESSING_STATUSES, SubmissionUpdateSchema } from '@gradewise/shared';
import { type Request, Router } from 'express';
import { enqueueSubmission } from '../../jobs/queue';
import { correctAnswerText } from '../../pipeline/correct';
import { Assessment, type AssessmentDoc, AuditEvent, Evaluation, type EvaluationDoc, Submission, type SubmissionDoc } from '../../models';
import { forgetDecision } from '../../memory';
import { applyDecision, audit, deleteSubmissionCascade, refreshSubmissionStatus, studentLabelOf } from '../../services/domain';
import { buildReviewQueue } from '../../services/reports';
import { emptyStats, statsForAssessments, submissionDTOs, toAssessmentSummary, toAuditDTO, toEvaluationDTO } from '../../services/serialize';
import { getStorage } from '../../storage';
import { badRequest, conflict, me, notFound, oid, parse } from '../errors';

/* ============================================================ submissions */

export const submissionsRouter = Router();

async function ownSubmission(req: Request): Promise<{ submission: SubmissionDoc; assessment: AssessmentDoc }> {
  const submission = await Submission.findOne({ _id: oid(req.params.id, 'Paper'), owner: me(req).id });
  if (!submission) throw notFound('Paper');
  const assessment = await Assessment.findById(submission.assessment);
  if (!assessment) throw notFound('Paper');
  return { submission, assessment };
}
const oneDTO = async (submission: SubmissionDoc, assessment: AssessmentDoc) => (await submissionDTOs([submission.toObject()], assessment))[0];

submissionsRouter.get('/:id', async (req, res) => {
  const { submission, assessment } = await ownSubmission(req);
  const evaluations = await Evaluation.find({ submission: submission._id }).sort({ order: 1 }).lean();
  res.json({
    submission: await oneDTO(submission, assessment),
    extraction: submission.extraction,
    evaluations: evaluations.map(toEvaluationDTO),
  });
});

submissionsRouter.patch('/:id', async (req, res) => {
  const user = me(req);
  const { submission, assessment } = await ownSubmission(req);
  const input = parse(SubmissionUpdateSchema, req.body);
  const before = { studentName: submission.studentName, studentId: submission.studentId };
  submission.set({ studentName: input.studentName, studentId: input.studentId, identitySource: 'teacher', identityMismatch: false });
  await submission.save();
  await audit({
    action: 'submission.updated',
    actor: user,
    assessment: assessment._id,
    submission: submission._id,
    summary: `Set student to ${studentLabelOf(submission)}${input.studentId ? ` (${input.studentId})` : ''}`,
    before,
    after: { studentName: input.studentName, studentId: input.studentId },
  });
  res.json({ submission: await oneDTO(submission, assessment) });
});

submissionsRouter.delete('/:id', async (req, res) => {
  const user = me(req);
  const { submission, assessment } = await ownSubmission(req);
  await deleteSubmissionCascade(submission);
  await audit({ action: 'submission.deleted', actor: user, assessment: assessment._id, submission: submission._id, summary: `Deleted the paper of ${studentLabelOf(submission)}` });
  res.status(204).end();
});

submissionsRouter.post('/:id/reprocess', async (req, res) => {
  const user = me(req);
  const { submission, assessment } = await ownSubmission(req);
  if ((PROCESSING_STATUSES as string[]).includes(submission.status)) throw conflict('This paper is already being processed');
  // Re-running the AI must never discard marks a teacher has already decided.
  if (await Evaluation.exists({ submission: submission._id, 'decision.status': { $ne: 'pending' } })) {
    throw conflict('Some questions on this paper already have your decision. Reopen them before re-running the AI.');
  }
  const retryAfterFailure = submission.status === 'failed';
  // A manual re-run reads the scan again, which would throw away answer text the teacher typed in.
  const typed = (submission.extraction?.answers ?? []).filter((a) => a.corrected).length;
  if (!retryAfterFailure && typed > 0) {
    throw conflict(
      `You typed the text of ${typed} answer${typed === 1 ? '' : 's'} on this paper. Re-running the AI would read the scan again and replace ${typed === 1 ? 'it' : 'them'}, so it is not allowed.`,
    );
  }
  await Evaluation.deleteMany({ submission: submission._id, 'decision.status': 'pending' });
  // After a failure keep a completed extraction (saves a re-read); a manual re-run starts from the scan again.
  submission.set({ attempts: 0, error: null, processedAt: null, processingMs: null, ...(retryAfterFailure ? {} : { extraction: null }) });
  await submission.save();
  await enqueueSubmission(submission);
  submission.status = 'queued';
  await audit({
    action: 'submission.reprocessed',
    actor: user,
    assessment: assessment._id,
    submission: submission._id,
    summary: `${retryAfterFailure ? 'Retried' : 'Re-ran'} AI processing for ${studentLabelOf(submission)}`,
  });
  res.json({ submission: await oneDTO(submission, assessment) });
});

/** Private file access: only the owning teacher's session can read an uploaded paper. */
submissionsRouter.get('/:id/files/:index', async (req, res) => {
  const { submission } = await ownSubmission(req);
  const file = submission.files[Number(req.params.index)];
  if (!file || !/^\d+$/.test(String(req.params.index))) throw notFound('File');
  let stream;
  try {
    stream = await getStorage().getStream(file.storageKey);
  } catch {
    throw notFound('File');
  }
  res.setHeader('Content-Type', file.mimeType);
  res.setHeader('Content-Length', String(file.size));
  res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(file.originalName)}`);
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  stream.on('error', () => res.destroy());
  stream.pipe(res);
});

/* ============================================================ evaluations */

export const evaluationsRouter = Router();

async function ownEvaluation(req: Request): Promise<EvaluationDoc> {
  const evaluation = await Evaluation.findOne({ _id: oid(req.params.id, 'Evaluation'), owner: me(req).id });
  if (!evaluation) throw notFound('Evaluation');
  return evaluation;
}
async function evaluationResponse(evaluation: EvaluationDoc) {
  const [submission, assessment] = await Promise.all([Submission.findById(evaluation.submission), Assessment.findById(evaluation.assessment)]);
  if (!submission || !assessment) throw notFound('Evaluation');
  return { evaluation: toEvaluationDTO(evaluation.toObject()), submission: await oneDTO(submission, assessment) };
}

evaluationsRouter.post('/:id/decision', async (req, res) => {
  const user = me(req);
  const evaluation = await ownEvaluation(req);
  const input = parse(DecisionInputSchema, req.body);
  const [submission, assessment] = await Promise.all([
    Submission.findById(evaluation.submission).select('studentName studentId'),
    Assessment.findById(evaluation.assessment),
  ]);
  const question = assessment?.questions.find((q) => String(q._id) === String(evaluation.questionId));
  if (!submission || !question) throw notFound('Evaluation');
  await applyDecision(evaluation, question, input, user, studentLabelOf(submission));
  res.json(await evaluationResponse(evaluation));
});

/**
 * The teacher types or corrects an answer's text; the AI then suggests marks for that text. Only while
 * the question has no decision, so a recorded mark never silently rests on different text.
 */
evaluationsRouter.put('/:id/answer-text', async (req, res) => {
  const user = me(req);
  const evaluation = await ownEvaluation(req);
  const input = parse(AnswerTextInputSchema, req.body);
  const text = input.text.replace(/\s+$/u, '');
  if (!text.trim()) throw badRequest('Type the answer text. If the student left this question blank, record 0 marks with Edit marks instead.');
  if (evaluation.decision.status !== 'pending') throw conflict('This question already has your decision. Reopen it before changing the answer text.');
  const [submission, assessment] = await Promise.all([Submission.findById(evaluation.submission), Assessment.findById(evaluation.assessment)]);
  const question = assessment?.questions.find((q) => String(q._id) === String(evaluation.questionId));
  if (!submission || !assessment || !question) throw notFound('Evaluation');
  if ((PROCESSING_STATUSES as string[]).includes(submission.status)) throw conflict('This paper is being processed. Wait until it has finished.');
  if (!submission.extraction) throw conflict('This paper has not been read yet.');
  const { before } = await correctAnswerText({ submission, assessment, evaluation, question, text, actor: user });
  await audit({
    action: 'evaluation.answer_corrected',
    actor: user,
    assessment: assessment._id,
    submission: submission._id,
    evaluation: evaluation._id,
    summary: `Q${evaluation.questionLabel}: ${before.found ? 'corrected' : 'typed in'} the answer text of ${studentLabelOf(submission)}; the AI suggested ${
      evaluation.ai.status === 'ok' ? `${evaluation.ai.suggestedMarks} marks` : 'no marks'
    }`,
    before: { text: before.found ? before.text : null, engine: before.recognition?.engine ?? null },
    after: { text, suggestedMarks: evaluation.ai.suggestedMarks },
  });
  res.json(await evaluationResponse(evaluation));
});

evaluationsRouter.post('/:id/reopen', async (req, res) => {
  const user = me(req);
  const evaluation = await ownEvaluation(req);
  if (evaluation.decision.status === 'pending') throw conflict('This evaluation has no decision to reopen');
  const before = { status: evaluation.decision.status, finalMarks: evaluation.decision.finalMarks };
  evaluation.decision = { status: 'pending', finalMarks: null, criteriaMarks: [], comment: '', decidedBy: null, decidedByName: null, decidedAt: null };
  await evaluation.save();
  await forgetDecision(evaluation._id); // no longer the teacher's marking: remove it from the grading memory
  await audit({
    action: 'evaluation.reopened',
    actor: user,
    assessment: evaluation.assessment,
    submission: evaluation.submission,
    evaluation: evaluation._id,
    summary: `Q${evaluation.questionLabel}: reopened (was ${before.status}, ${before.finalMarks} marks)`,
    before,
    after: { status: 'pending', finalMarks: null },
  });
  await refreshSubmissionStatus(evaluation.submission);
  res.json(await evaluationResponse(evaluation));
});

evaluationsRouter.get('/:id/history', async (req, res) => {
  const evaluation = await ownEvaluation(req);
  const events = await AuditEvent.find({ evaluation: evaluation._id }).sort({ at: -1, _id: -1 }).limit(200).lean();
  res.json({ events: events.map(toAuditDTO) });
});

/* ================================================== dashboard, global queue */

export const overviewRouter = Router();

overviewRouter.get('/review-queue', async (req, res) => {
  res.json(await buildReviewQueue(me(req).id, { status: 'pending', limit: 200 }));
});

overviewRouter.get('/dashboard', async (req, res) => {
  const user = me(req);
  const [assessments, stats, activity] = await Promise.all([
    Assessment.find({ owner: user.id }).sort({ updatedAt: -1 }).lean(),
    statsForAssessments(user.id),
    AuditEvent.find({ actor: user.id }).sort({ at: -1, _id: -1 }).limit(12).lean(),
  ]);
  const totals = { assessments: assessments.length, submissions: 0, processing: 0, failed: 0, pendingReviews: 0, requiredReviews: 0, finalized: 0 };
  for (const s of stats.values()) {
    totals.submissions += s.submissions;
    totals.processing += s.processing;
    totals.failed += s.failed;
    totals.pendingReviews += s.evaluationsPending;
    totals.requiredReviews += s.evaluationsRequired;
    totals.finalized += s.finalized;
  }
  res.json({
    totals,
    recentAssessments: assessments.slice(0, 6).map((a) => toAssessmentSummary(a, stats.get(String(a._id)) ?? emptyStats())),
    recentActivity: activity.map(toAuditDTO),
  });
});
