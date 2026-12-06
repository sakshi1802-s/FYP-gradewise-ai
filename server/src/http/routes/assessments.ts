import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import {
  type AssessmentImportResponse,
  type AssessmentInput,
  AssessmentInputSchema,
  BulkApproveInputSchema,
  PROCESSING_STATUSES,
  type ProgressResponse,
  type RejectedUpload,
  type SubmissionStatus,
  UPLOAD_LIMITS,
  UploadFieldsSchema,
} from '@gradewise/shared';
import { type Request, Router } from 'express';
import { Types } from 'mongoose';
import multer from 'multer';
import { AiError, aiConfigured } from '../../ai';
import { config } from '../../config';
import { logger } from '../../logger';
import { enqueueSubmission, workerStatus } from '../../jobs/queue';
import { Assessment, type AssessmentDoc, AuditEvent, Evaluation, type IStoredFile, Submission } from '../../models';
import { rememberDecision } from '../../memory';
import { normalizeOption } from '../../pipeline/mcq';
import { importAssessment } from '../../services/assessmentImport';
import { audit, deleteAssessmentCascade, refreshSubmissionStatus, studentLabelOf } from '../../services/domain';
import { buildInsights, buildResults, buildReviewQueue, resultsToCsv } from '../../services/reports';
import { emptyStats, statsForAssessments, submissionDTOs, toAssessmentDTO, toAssessmentSummary, toAuditDTO } from '../../services/serialize';
import { buildPageMap, extensionFor, identityFromFileName, type ValidatedFile, validateUpload } from '../../services/uploads';
import { getStorage } from '../../storage';
import { badRequest, conflict, HttpError, me, notFound, oid, parse } from '../errors';

export const assessmentsRouter = Router();

mkdirSync(config.paths.tmpDir, { recursive: true });
const upload = multer({
  dest: config.paths.tmpDir,
  limits: { fileSize: UPLOAD_LIMITS.maxFileBytes, files: UPLOAD_LIMITS.maxFilesPerRequest, fields: 10 },
});

/** Load an assessment owned by the signed-in teacher, or 404. */
async function ownAssessment(req: Request): Promise<AssessmentDoc> {
  const assessment = await Assessment.findOne({ _id: oid(req.params.id, 'Assessment'), owner: me(req).id });
  if (!assessment) throw notFound('Assessment');
  return assessment;
}
async function dto(assessment: AssessmentDoc) {
  const stats = (await statsForAssessments(assessment.owner, [assessment._id])).get(String(assessment._id)) ?? emptyStats();
  return toAssessmentDTO(assessment.toObject(), stats);
}

function questionsFromInput(input: AssessmentInput, existing?: AssessmentDoc) {
  const known = new Set(existing?.questions.flatMap((q) => [String(q._id), ...q.criteria.map((c) => String(c._id))]) ?? []);
  const keep = (id?: string) => (id && known.has(id) ? new Types.ObjectId(id) : new Types.ObjectId());
  return input.questions.map((q) => ({
    _id: keep(q.id),
    type: q.type ?? 'written',
    correctOption: q.type === 'mcq' ? normalizeOption(q.correctOption ?? '') : '',
    label: q.label,
    text: q.text,
    maxMarks: q.maxMarks,
    modelAnswer: q.modelAnswer,
    gradingNotes: q.gradingNotes ?? '',
    criteria: q.criteria.map((c) => ({ _id: keep(c.id), description: c.description, marks: c.marks })),
  }));
}

/* ------------------------------------------------------------------ CRUD */

assessmentsRouter.get('/', async (req, res) => {
  const user = me(req);
  const [assessments, stats] = await Promise.all([Assessment.find({ owner: user.id }).sort({ createdAt: -1 }).lean(), statsForAssessments(user.id)]);
  res.json({ assessments: assessments.map((a) => toAssessmentSummary(a, stats.get(String(a._id)) ?? emptyStats())) });
});

assessmentsRouter.post('/', async (req, res) => {
  const user = me(req);
  const input = parse(AssessmentInputSchema, req.body);
  const assessment = await Assessment.create({
    owner: user.id,
    title: input.title,
    subject: input.subject ?? '',
    description: input.description ?? '',
    answerLanguage: input.answerLanguage ?? 'en',
    questions: questionsFromInput(input),
  });
  await audit({ action: 'assessment.created', actor: user, assessment: assessment._id, summary: `Created assessment "${assessment.title}"` });
  res.status(201).json({ assessment: await dto(assessment) });
});

const importUpload = multer({
  dest: config.paths.tmpDir,
  limits: { fileSize: UPLOAD_LIMITS.maxFileBytes, files: 2, fields: 0 },
});

/** AI failures while reading the papers, as messages a teacher can act on. */
function importError(err: AiError): HttpError {
  switch (err.kind) {
    case 'not_configured':
      return new HttpError(503, 'AI_NOT_CONFIGURED', 'Reading papers needs the AI to be set up (GEMINI_API_KEY in server/.env).');
    case 'auth':
      return new HttpError(503, 'AI_NOT_CONFIGURED', 'The AI provider rejected the API key. Check GEMINI_API_KEY.');
    case 'rate_limited':
      return new HttpError(429, 'AI_BUSY', 'The AI service has reached its usage limit. Try again in a minute.');
    case 'timeout':
      return new HttpError(504, 'AI_TIMEOUT', 'Reading the papers took too long. Try again, or upload smaller files.');
    case 'unavailable':
      return new HttpError(503, 'AI_UNAVAILABLE', 'The AI service is not reachable right now. Try again shortly.');
    default:
      return new HttpError(502, 'AI_UNREADABLE', 'The AI could not read these papers. Check that both files are the right, legible documents and try again.');
  }
}

/**
 * Reads a draft assessment from an answer key and, optionally, the question paper. Nothing is saved: the client
 * shows the draft for the teacher to check and correct, then creates it with POST /api/assessments.
 */
assessmentsRouter.post(
  '/import',
  importUpload.fields([
    { name: 'questionPaper', maxCount: 1 },
    { name: 'answerKey', maxCount: 1 },
  ]),
  async (req, res) => {
    const files = (req.files ?? {}) as Record<string, Express.Multer.File[] | undefined>;
    const temp = Object.values(files).flatMap((f) => f ?? []);
    try {
      const user = me(req);
      const paperFile = files.questionPaper?.[0];
      const keyFile = files.answerKey?.[0];
      if (!keyFile) throw badRequest('Upload the answer key');
      const key = await validateUpload(keyFile.originalname, await readFile(keyFile.path));
      if (!key.ok) throw badRequest(`Answer key: ${key.reason}`);
      // The question paper is optional: many answer keys print the questions too.
      const paper = paperFile ? await validateUpload(paperFile.originalname, await readFile(paperFile.path)) : null;
      if (paper && !paper.ok) throw badRequest(`Question paper: ${paper.reason}`);
      if (paper?.ok && paper.file.sha256 === key.file.sha256) throw badRequest('The question paper and the answer key are the same file');
      if (!aiConfigured()) throw importError(new AiError('not_configured', 'not configured'));

      const started = Date.now();
      const result = await importAssessment(paper?.ok ? paper.file : null, key.file).catch((e: unknown) => {
        throw e instanceof AiError ? importError(e) : e;
      });
      logger.info(
        { user: user.id, questions: result.questions.length, ms: Date.now() - started, readBy: result.readBy },
        'assessment import read',
      );
      res.json({ import: result } satisfies AssessmentImportResponse);
    } finally {
      await Promise.all(temp.map((f) => rm(f.path, { force: true })));
    }
  },
);

assessmentsRouter.get('/:id', async (req, res) => {
  res.json({ assessment: await dto(await ownAssessment(req)) });
});

assessmentsRouter.put('/:id', async (req, res) => {
  const user = me(req);
  const assessment = await ownAssessment(req);
  const input = parse(AssessmentInputSchema, req.body);
  // Changing the rubric after papers were graded against it would silently invalidate those evaluations.
  if (await Submission.exists({ assessment: assessment._id })) {
    throw conflict('This assessment already has papers, so its rubric is locked. Duplicate the assessment to change the rubric.');
  }
  assessment.set({
    title: input.title,
    subject: input.subject ?? '',
    description: input.description ?? '',
    answerLanguage: input.answerLanguage ?? 'en',
    questions: questionsFromInput(input, assessment),
  });
  await assessment.save();
  await audit({ action: 'assessment.updated', actor: user, assessment: assessment._id, summary: `Updated assessment "${assessment.title}"` });
  res.json({ assessment: await dto(assessment) });
});

assessmentsRouter.delete('/:id', async (req, res) => {
  const user = me(req);
  const assessment = await ownAssessment(req);
  await deleteAssessmentCascade(assessment._id);
  await audit({ action: 'assessment.deleted', actor: user, assessment: assessment._id, summary: `Deleted assessment "${assessment.title}" and its papers` });
  res.status(204).end();
});

assessmentsRouter.post('/:id/duplicate', async (req, res) => {
  const user = me(req);
  const source = await ownAssessment(req);
  const copy = await Assessment.create({
    owner: user.id,
    title: `${source.title} (copy)`.slice(0, 160),
    subject: source.subject,
    description: source.description,
    answerLanguage: source.answerLanguage ?? 'en',
    questions: source.questions.map((q) => ({
      type: q.type ?? 'written',
      correctOption: q.correctOption ?? '',
      label: q.label,
      text: q.text,
      maxMarks: q.maxMarks,
      modelAnswer: q.modelAnswer,
      gradingNotes: q.gradingNotes,
      criteria: q.criteria.map((c) => ({ description: c.description, marks: c.marks })),
    })),
  });
  await audit({ action: 'assessment.created', actor: user, assessment: copy._id, summary: `Created "${copy.title}" as a copy of "${source.title}"` });
  res.status(201).json({ assessment: await dto(copy) });
});

/* ----------------------------------------------------------- submissions */

assessmentsRouter.get('/:id/submissions', async (req, res) => {
  const assessment = await ownAssessment(req);
  const subs = await Submission.find({ assessment: assessment._id }).sort({ createdAt: 1, _id: 1 }).select('-extraction').lean();
  res.json({ submissions: await submissionDTOs(subs, assessment) });
});

assessmentsRouter.post('/:id/submissions', upload.array('files', UPLOAD_LIMITS.maxFilesPerRequest), async (req, res) => {
  const user = me(req);
  const uploaded = (req.files as Express.Multer.File[] | undefined) ?? [];
  try {
    const assessment = await ownAssessment(req);
    const fields = parse(UploadFieldsSchema, req.body ?? {});
    if (uploaded.length === 0) throw badRequest('Choose at least one file to upload');

    const rejected: RejectedUpload[] = [];
    const accepted: ValidatedFile[] = [];
    const seen = new Set<string>();
    for (const f of uploaded) {
      const result = await validateUpload(f.originalname, await readFile(f.path));
      if (!result.ok) {
        rejected.push({ fileName: f.originalname, reason: result.reason });
      } else if (seen.has(result.file.sha256)) {
        rejected.push({ fileName: result.file.originalName, reason: 'The same file appears twice in this upload' });
      } else {
        seen.add(result.file.sha256);
        accepted.push(result.file);
      }
    }
    // The same scan uploaded twice would create two results for one student.
    const existing = await Submission.find({ assessment: assessment._id, 'files.sha256': { $in: [...seen] } }).select('files.sha256 studentName studentId').lean();
    const existingBySha = new Map(existing.flatMap((s) => s.files.map((f) => [f.sha256, studentLabelOf(s)] as const)));
    const fresh = accepted.filter((f) => {
      const dup = existingBySha.get(f.sha256);
      if (dup) rejected.push({ fileName: f.originalName, reason: `Already uploaded to this assessment (${dup})` });
      return !dup;
    });

    const naturalOrder = (a: ValidatedFile, b: ValidatedFile) => a.originalName.localeCompare(b.originalName, undefined, { numeric: true, sensitivity: 'base' });
    let groups: { files: ValidatedFile[]; studentName: string; studentId: string; source: 'filename' | 'teacher' }[];
    if (fields.mode === 'single') {
      const files = [...fresh].sort(naturalOrder);
      const pages = files.reduce((n, f) => n + f.pageCount, 0);
      if (pages > UPLOAD_LIMITS.maxPagesPerSubmission) throw badRequest(`One paper can have at most ${UPLOAD_LIMITS.maxPagesPerSubmission} pages`);
      const given = Boolean(fields.studentName || fields.studentId);
      const guess = files[0] ? identityFromFileName(files[0].originalName) : { studentName: '', studentId: '' };
      groups = files.length === 0 ? [] : [{ files, studentName: given ? fields.studentName : guess.studentName, studentId: given ? fields.studentId : guess.studentId, source: given ? 'teacher' : 'filename' }];
    } else {
      groups = fresh.map((f) => ({ files: [f], ...identityFromFileName(f.originalName), source: 'filename' as const }));
    }

    const batchId = randomUUID();
    const storage = getStorage();
    const created = [];
    for (const group of groups) {
      const _id = new Types.ObjectId();
      const stored: IStoredFile[] = [];
      for (const [index, f] of group.files.entries()) {
        const storageKey = `${String(user.id)}/${String(assessment._id)}/${String(_id)}/${index}-${randomUUID().slice(0, 8)}.${extensionFor(f.mimeType)}`;
        await storage.put(storageKey, f.data, f.mimeType);
        stored.push({ storageKey, originalName: f.originalName, mimeType: f.mimeType, size: f.size, sha256: f.sha256, pageCount: f.pageCount });
      }
      const submission = await Submission.create({
        _id,
        owner: user.id,
        assessment: assessment._id,
        batchId,
        studentName: group.studentName,
        studentId: group.studentId,
        identitySource: group.source,
        files: stored,
        pages: buildPageMap(stored),
        status: 'uploaded',
      });
      await enqueueSubmission(submission);
      submission.status = 'queued';
      created.push(submission.toObject());
    }
    if (created.length > 0) {
      await audit({
        action: 'submission.uploaded',
        actor: user,
        assessment: assessment._id,
        summary: `Uploaded ${created.length} paper${created.length === 1 ? '' : 's'}${rejected.length ? ` (${rejected.length} file${rejected.length === 1 ? '' : 's'} rejected)` : ''}`,
        after: { batchId, submissions: created.length, rejected: rejected.length },
      });
    }
    res.status(201).json({ batchId, submissions: await submissionDTOs(created, assessment), rejected });
  } finally {
    await Promise.all(uploaded.map((f) => rm(f.path, { force: true }).catch(() => undefined)));
  }
});

assessmentsRouter.get('/:id/progress', async (req, res) => {
  const assessment = await ownAssessment(req);
  const [rows, worker, reading] = await Promise.all([
    Submission.aggregate<{ _id: SubmissionStatus; n: number }>([{ $match: { assessment: assessment._id } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
    workerStatus(),
    Submission.find({ assessment: assessment._id, status: 'extracting', progress: { $ne: null } }).select('studentName progress').lean(),
  ]);
  const byStatus: Record<SubmissionStatus, number> = { uploaded: 0, queued: 0, extracting: 0, grading: 0, needs_review: 0, finalized: 0, failed: 0 };
  for (const r of rows) byStatus[r._id] = r.n;
  const processing = PROCESSING_STATUSES.reduce((n, s) => n + byStatus[s], 0);
  const body: ProgressResponse = {
    total: Object.values(byStatus).reduce((a, b) => a + b, 0),
    byStatus,
    processed: byStatus.needs_review + byStatus.finalized,
    failed: byStatus.failed,
    active: processing > 0,
    worker,
    reading: reading
      .filter((s) => s.progress)
      .map((s) => ({ submissionId: String(s._id), studentName: s.studentName, pagesRead: s.progress!.pagesRead, pages: s.progress!.pages, waiting: s.progress!.waiting })),
  };
  res.json(body);
});

/* ---------------------------------------------------- review and results */

assessmentsRouter.get('/:id/review-queue', async (req, res) => {
  const assessment = await ownAssessment(req);
  const status = ['pending', 'decided', 'all'].includes(String(req.query.status)) ? (req.query.status as 'pending' | 'decided' | 'all') : 'pending';
  const level = ['required', 'recommended', 'routine'].includes(String(req.query.level)) ? (req.query.level as 'required' | 'recommended' | 'routine') : undefined;
  res.json(await buildReviewQueue(me(req).id, { assessmentId: assessment._id, status, level, limit: 1000 }));
});

/**
 * Approve all pending "routine" suggestions. This is an explicit action by the
 * signed-in teacher — it records their approval and is audited per evaluation.
 */
assessmentsRouter.post('/:id/evaluations/bulk-approve', async (req, res) => {
  const user = me(req);
  const assessment = await ownAssessment(req);
  const input = parse(BulkApproveInputSchema, req.body ?? {});
  const evals = await Evaluation.find({
    assessment: assessment._id,
    'decision.status': 'pending',
    'review.level': 'routine',
    'ai.status': 'ok',
    'ai.suggestedMarks': { $ne: null },
    ...(input.submissionIds ? { submission: { $in: input.submissionIds.map((id) => new Types.ObjectId(id)) } } : {}),
  });
  const subs = await Submission.find({ _id: { $in: evals.map((e) => e.submission) } }).select('studentName studentId').lean();
  const labels = new Map(subs.map((s) => [String(s._id), studentLabelOf(s)]));
  const now = new Date();
  let approved = 0;
  const events = [];
  for (const e of evals) {
    const result = await Evaluation.updateOne(
      { _id: e._id, 'decision.status': 'pending' },
      {
        $set: {
          decision: {
            status: 'approved',
            finalMarks: e.ai.suggestedMarks,
            criteriaMarks: e.ai.criteria.map((c) => ({ criterionId: c.criterionId, marks: c.awardedMarks })),
            comment: '',
            decidedBy: user.id,
            decidedByName: user.name,
            decidedAt: now,
          },
        },
      },
    );
    if (result.modifiedCount === 1) {
      approved += 1;
      const question = assessment.questions.find((q) => String(q._id) === String(e.questionId));
      if (question) void rememberDecision({ ...e.toObject(), decision: { ...e.decision, finalMarks: e.ai.suggestedMarks } }, question);
      events.push({
        action: 'evaluation.bulk_approved' as const,
        actor: user,
        assessment: assessment._id,
        submission: e.submission,
        evaluation: e._id,
        summary: `Q${e.questionLabel} for ${labels.get(String(e.submission)) ?? 'student'}: approved suggested ${e.ai.suggestedMarks} of ${e.maxMarks} (bulk approval of routine suggestions)`,
        before: { status: 'pending', finalMarks: null },
        after: { status: 'approved', finalMarks: e.ai.suggestedMarks, suggestedMarks: e.ai.suggestedMarks },
      });
    }
  }
  await audit(...events);
  for (const id of new Set(evals.map((e) => String(e.submission)))) await refreshSubmissionStatus(new Types.ObjectId(id));
  res.json({ approved });
});

assessmentsRouter.get('/:id/results', async (req, res) => {
  const assessment = await ownAssessment(req);
  res.json(await buildResults(assessment.toObject()));
});

assessmentsRouter.get('/:id/results.csv', async (req, res) => {
  const user = me(req);
  const assessment = await ownAssessment(req);
  const results = await buildResults(assessment.toObject());
  await audit({
    action: 'results.exported',
    actor: user,
    assessment: assessment._id,
    summary: `Exported results as CSV (${results.summary.finalized} of ${results.summary.students} papers final)`,
  });
  const safeName = assessment.title.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').slice(0, 60) || 'results';
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${safeName}-results.csv"`);
  // Byte-order mark: Excel on Windows otherwise reads UTF-8 as the local code page and garbles
  // non-English names and labels (Devanagari, Gujarati).
  res.send(`\uFEFF${resultsToCsv(assessment.toObject(), results)}`);
});

assessmentsRouter.get('/:id/insights', async (req, res) => {
  const assessment = await ownAssessment(req);
  res.json(await buildInsights(assessment.toObject()));
});

assessmentsRouter.get('/:id/audit', async (req, res) => {
  const assessment = await ownAssessment(req);
  const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 100));
  const events = await AuditEvent.find({ assessment: assessment._id }).sort({ at: -1, _id: -1 }).limit(limit).lean();
  res.json({ events: events.map(toAuditDTO) });
});
