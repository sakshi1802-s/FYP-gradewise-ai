import type { AssessmentInput, Evaluation as EvaluationDTO, SubmissionDetailResponse } from '@gradewise/shared';
import mongoose from 'mongoose';
import { PDFDocument } from 'pdf-lib';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setAiProvider } from '../src/ai';
import { MockProvider } from '../src/ai/mock';
import { AiError, type AiProvider, type StructuredRequest } from '../src/ai/types';
import { createApp } from '../src/app';
import { connectDb, disconnectDb } from '../src/db';
import { claimNextJob, runJob } from '../src/jobs/queue';
import { AuditEvent, Evaluation, Job, Submission } from '../src/models';
import { processSubmission } from '../src/pipeline/process';

const app = createApp();
const H = { 'X-Requested-With': 'gradewise' };

async function makePdf(pages = 1, text = 'answer sheet'): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i += 1) doc.addPage([400, 600]).drawText(`${text} ${i + 1}`, { x: 40, y: 500, size: 14 });
  return Buffer.from(await doc.save());
}

const rubric = (): AssessmentInput => ({
  title: 'Biology Unit Test 1',
  subject: 'Biology',
  description: '',
  answerLanguage: 'en',
  questions: [
    {
      type: 'written',
      correctOption: '',
      label: '1',
      text: 'What is photosynthesis?',
      maxMarks: 3,
      modelAnswer: 'Plants use light energy to make glucose from carbon dioxide and water.',
      gradingNotes: '',
      criteria: [
        { description: 'Light is the energy source', marks: 1 },
        { description: 'Names reactants and product', marks: 2 },
      ],
    },
    {
      type: 'written',
      correctOption: '',
      label: '2',
      text: 'Name the powerhouse of the cell.',
      maxMarks: 1,
      modelAnswer: 'Mitochondria',
      gradingNotes: '',
      criteria: [{ description: 'Mitochondria', marks: 1 }],
    },
  ],
});

/** A fake vision/grading model that behaves like a well-functioning real one. */
class CleanProvider implements AiProvider {
  readonly name = 'fake-clean';
  readonly isMock = false;
  calls: string[] = [];
  async generateStructured<T>(req: StructuredRequest<T>) {
    this.calls.push(req.task);
    const a1 = 'Plants use sunlight to make glucose from water and carbon dioxide.';
    const a2 = 'Mitochondria';
    let data: unknown;
    if (req.task === 'extraction') {
      data = {
        studentName: 'Asha Rao',
        studentId: '21CS045',
        pages: [{ page: 1, quality: 'good', issues: [] }],
        answers: [
          { questionRef: 'q1', found: true, text: a1, pages: [1], regions: [{ page: 1, box: [100, 50, 300, 950] }], legibility: 'clear', labelMatch: 'explicit', notes: '' },
          { questionRef: 'q2', found: true, text: a2, pages: [1], regions: [], legibility: 'clear', labelMatch: 'explicit', notes: '' },
        ],
        unassignedText: '',
      };
    } else if (req.task === 'second_read') {
      data = { answers: [{ questionRef: 'q1', text: a1 }, { questionRef: 'q2', text: a2 }] };
    } else {
      data = {
        results: [
          {
            questionRef: 'q1',
            criteria: [
              { criterionRef: 'c1', verdict: 'met', awardedMarks: 1, evidence: ['use sunlight'], explanation: 'States light is used.' },
              { criterionRef: 'c2', verdict: 'partially_met', awardedMarks: 1.5, evidence: ['glucose from water and carbon dioxide'], explanation: 'Names all three.' },
            ],
            summary: 'Mostly correct.',
            confidence: 'high',
          },
          { questionRef: 'q2', criteria: [{ criterionRef: 'c1', verdict: 'met', awardedMarks: 1, evidence: ['Mitochondria'], explanation: 'Correct.' }], summary: 'Correct.', confidence: 'high' },
        ],
      };
    }
    return { data: req.schema.parse(data), provider: this.name, model: 'fake-1' };
  }
}

async function newTeacher(email: string) {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/register').set(H).send({ name: 'Teacher One', email, password: 'correct-horse-9' });
  expect(res.status).toBe(201);
  return agent;
}
async function runAllJobs() {
  for (let i = 0; i < 20; i += 1) {
    const job = await claimNextJob('test-worker');
    if (!job) return;
    await runJob(job, 'test-worker');
  }
}

beforeAll(async () => {
  await connectDb(process.env.MONGODB_URI);
  await mongoose.connection.dropDatabase();
  await Promise.all(Object.values(mongoose.models).map((m) => m.syncIndexes()));
});
afterAll(async () => {
  setAiProvider(null);
  await disconnectDb();
});

describe('authentication and request guards', () => {
  it('registers, signs in, and protects routes', async () => {
    expect((await request(app).get('/api/assessments')).status).toBe(401);
    const agent = await newTeacher('auth@example.test');
    expect((await agent.get('/api/auth/me')).body.user.email).toBe('auth@example.test');
    expect((await agent.get('/api/auth/me')).body.user.passwordHash).toBeUndefined();

    const dup = await request(app).post('/api/auth/register').set(H).send({ name: 'X Y', email: 'auth@example.test', password: 'another-pass-1' });
    expect(dup.status).toBe(409);
    const bad = await request(app).post('/api/auth/login').set(H).send({ email: 'auth@example.test', password: 'wrong' });
    expect(bad.status).toBe(401);
    const weak = await request(app).post('/api/auth/register').set(H).send({ name: 'X Y', email: 'weak@example.test', password: 'short' });
    expect(weak.status).toBe(400);
    expect(weak.body.error.code).toBe('VALIDATION');

    // State-changing request without the CSRF header is refused even with a valid session.
    expect((await agent.post('/api/assessments').send(rubric())).status).toBe(403);
    await agent.post('/api/auth/logout').set(H);
    expect((await agent.get('/api/auth/me')).status).toBe(401);
  });

  it('reports the AI provider on the public health route', async () => {
    const res = await request(app).get('/api/health');
    expect(res.body).toMatchObject({ status: 'ok', aiProvider: 'mock', aiIsMock: true });
  });
});

describe('assessment rubric rules', () => {
  it('rejects a rubric whose criteria do not add up, and duplicate question numbers', async () => {
    const agent = await newTeacher('rubric@example.test');
    const wrongSum = rubric();
    wrongSum.questions[0]!.criteria[1]!.marks = 1;
    const res = await agent.post('/api/assessments').set(H).send(wrongSum);
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body.error.details)).toContain('add up');

    const dupLabels = rubric();
    dupLabels.questions[1]!.label = '1';
    expect((await agent.post('/api/assessments').set(H).send(dupLabels)).status).toBe(400);

    const ok = await agent.post('/api/assessments').set(H).send(rubric());
    expect(ok.status).toBe(201);
    expect(ok.body.assessment).toMatchObject({ totalMarks: 4, rubricLocked: false });
    expect(ok.body.assessment.questions[0].criteria).toHaveLength(2);
  });
});

describe('full grading workflow', () => {
  let agent: ReturnType<typeof request.agent>;
  let assessmentId: string;
  let submissionId: string;
  let evals: EvaluationDTO[];
  const clean = new CleanProvider();

  beforeAll(async () => {
    agent = await newTeacher('flow@example.test');
    assessmentId = (await agent.post('/api/assessments').set(H).send(rubric())).body.assessment.id;
  });

  it('validates uploads, stores accepted papers and queues them', async () => {
    const pdf = await makePdf(2);
    const res = await agent
      .post(`/api/assessments/${assessmentId}/submissions`)
      .set(H)
      .attach('files', pdf, '21CS045_asha_rao.pdf')
      .attach('files', pdf, 'copy_of_same.pdf')
      .attach('files', Buffer.from('this is not a pdf at all, just text'), 'fake.pdf')
      .attach('files', Buffer.from('MZ\x90\x00 binary'), 'virus.exe');
    expect(res.status).toBe(201);
    expect(res.body.submissions).toHaveLength(1);
    expect(res.body.rejected.map((r: { fileName: string }) => r.fileName).sort()).toEqual(['copy_of_same.pdf', 'fake.pdf', 'virus.exe']);
    const sub = res.body.submissions[0];
    submissionId = sub.id;
    expect(sub).toMatchObject({ status: 'queued', studentName: 'Asha Rao', studentId: '21CS045', finalTotal: null, suggestedTotal: null });
    expect(sub.pages).toHaveLength(2);
    expect(await Job.countDocuments({ submission: submissionId, status: 'queued' })).toBe(1);

    // Uploading the same scan again is rejected rather than creating a second result.
    const again = await agent.post(`/api/assessments/${assessmentId}/submissions`).set(H).attach('files', pdf, 'again.pdf');
    expect(again.body.submissions).toHaveLength(0);
    expect(again.body.rejected[0].reason).toMatch(/already uploaded/i);

    const progress = (await agent.get(`/api/assessments/${assessmentId}/progress`)).body;
    expect(progress).toMatchObject({ total: 1, active: true, worker: { online: false } });
  });

  it('locks the rubric once papers exist', async () => {
    const res = await agent.put(`/api/assessments/${assessmentId}`).set(H).send(rubric());
    expect(res.status).toBe(409);
  });

  it('serves the original file only to its owner', async () => {
    const file = await agent.get(`/api/submissions/${submissionId}/files/0`);
    expect(file.status).toBe(200);
    expect(file.headers['content-type']).toBe('application/pdf');
    expect(file.headers['cache-control']).toContain('private');
    expect((await agent.get(`/api/submissions/${submissionId}/files/7`)).status).toBe(404);
    expect((await request(app).get(`/api/submissions/${submissionId}/files/0`)).status).toBe(401);
  });

  it('retries transient AI failures, then processes the paper', async () => {
    setAiProvider({
      name: 'down',
      isMock: false,
      generateStructured: async () => {
        throw new AiError('unavailable', 'model overloaded');
      },
    });
    await runAllJobs();
    let job = await Job.findOne({ submission: submissionId });
    expect(job).toMatchObject({ status: 'queued', attempts: 1 });
    expect(job!.runAfter.getTime()).toBeGreaterThan(Date.now());
    expect((await Submission.findById(submissionId))?.status).toBe('queued');

    setAiProvider(clean);
    await Job.updateOne({ _id: job!._id }, { $set: { runAfter: new Date() } });
    await runAllJobs();
    job = await Job.findOne({ submission: submissionId });
    expect(job?.status).toBe('completed');

    const detail = (await agent.get(`/api/submissions/${submissionId}`)).body as SubmissionDetailResponse;
    expect(detail.submission).toMatchObject({ status: 'needs_review', suggestedTotal: 3.5, finalTotal: null, identityMismatch: false });
    expect(detail.submission.progress).toMatchObject({ questionsTotal: 2, evaluated: 2, decided: 0, routinePending: 2 });
    expect(detail.extraction?.answers[0]).toMatchObject({ found: true, readAgreement: 1, legibility: 'clear' });
    expect(detail.evaluations.map((e) => e.questionLabel)).toEqual(['1', '2']);
    expect(detail.evaluations.every((e) => e.decision.status === 'pending' && e.decision.finalMarks === null)).toBe(true);
    expect(detail.evaluations[0]?.ai.criteria[1]).toMatchObject({ awardedMarks: 1.5, verdict: 'partially_met' });
    expect(detail.evaluations[0]?.ai.criteria.flatMap((c) => c.evidence).every((e) => e.verified)).toBe(true);
    expect(detail.evaluations[0]?.review.level).toBe('routine');
    evals = detail.evaluations;
    // extraction (1) + second read (1) + two grading runs (2)
    expect(clean.calls).toEqual(['extraction', 'second_read', 'grading', 'grading']);
  });

  it('is idempotent: processing again creates no duplicates', async () => {
    await processSubmission(submissionId, clean);
    expect(await Evaluation.countDocuments({ submission: submissionId })).toBe(2);
  });

  it('shows pending suggestions in the review queue and never in final results', async () => {
    const queue = (await agent.get(`/api/assessments/${assessmentId}/review-queue`)).body;
    expect(queue.items).toHaveLength(2);
    expect(queue.counts).toEqual({ required: 0, recommended: 0, routine: 2 });
    const results = (await agent.get(`/api/assessments/${assessmentId}/results`)).body;
    expect(results.rows[0]).toMatchObject({ finalTotal: null, percentage: null, decided: 0 });
    expect(results.rows[0].questions[0]).toMatchObject({ suggestedMarks: 2.5, finalMarks: null });
    expect(results.summary).toMatchObject({ finalized: 0, average: null });
  });

  it('validates teacher decisions and records them with an audit trail', async () => {
    const [q1, q2] = evals as [EvaluationDTO, EvaluationDTO];
    const post = (id: string, body: object) => agent.post(`/api/evaluations/${id}/decision`).set(H).send(body);

    expect((await post(q1.id, { action: 'edit' })).status).toBe(400); // marks required
    expect((await post(q1.id, { action: 'edit', finalMarks: 9 })).status).toBe(400); // above max
    expect((await post(q1.id, { action: 'edit', finalMarks: 2.3 })).status).toBe(400); // not a half step
    const c = q1.ai.criteria;
    const mismatch = await post(q1.id, { action: 'edit', finalMarks: 3, criteriaMarks: [{ criterionId: c[0]!.criterionId, marks: 1 }, { criterionId: c[1]!.criterionId, marks: 1 }] });
    expect(mismatch.status).toBe(400);

    const edited = await post(q1.id, {
      action: 'edit',
      finalMarks: 3,
      criteriaMarks: [{ criterionId: c[0]!.criterionId, marks: 1 }, { criterionId: c[1]!.criterionId, marks: 2 }],
      comment: 'Reactants and product are all named.',
    });
    expect(edited.status).toBe(200);
    expect(edited.body.evaluation.decision).toMatchObject({ status: 'edited', finalMarks: 3, decidedByName: 'Teacher One' });
    expect(edited.body.evaluation.ai.suggestedMarks).toBe(2.5); // the AI suggestion is preserved for comparison
    expect(edited.body.submission).toMatchObject({ status: 'needs_review', finalTotal: null });

    const approved = await post(q2.id, { action: 'approve' });
    expect(approved.body.evaluation.decision).toMatchObject({ status: 'approved', finalMarks: 1 });
    expect(approved.body.submission).toMatchObject({ status: 'finalized', finalTotal: 4 });

    const history = (await agent.get(`/api/evaluations/${q1.id}/history`)).body.events;
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({ action: 'evaluation.edited', actorName: 'Teacher One' });
    expect(history[0].after).toMatchObject({ finalMarks: 3, suggestedMarks: 2.5 });
  });

  it('reports final results, CSV and measured AI-teacher agreement', async () => {
    const results = (await agent.get(`/api/assessments/${assessmentId}/results`)).body;
    expect(results.rows[0]).toMatchObject({ finalTotal: 4, percentage: 100, status: 'finalized' });
    expect(results.summary).toMatchObject({ finalized: 1, average: 4, highest: 4, maxTotal: 4 });

    const csv = await agent.get(`/api/assessments/${assessmentId}/results.csv`);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.text).toContain('21CS045,Asha Rao,3,1,4,4,100,Final (teacher approved)');
    expect(csv.text.charCodeAt(0)).toBe(0xfeff); // so Excel reads it as UTF-8

    const insights = (await agent.get(`/api/assessments/${assessmentId}/insights`)).body;
    expect(insights.overall).toEqual({ n: 2, meanAbsoluteError: 0.25, exactAgreement: 0.5, withinOneMark: 1, overrideRate: 0.5 });
    expect(insights.decisions).toEqual({ approved: 1, edited: 1, rejected: 0, pending: 0 });
    expect(insights.evidence).toEqual({ quotes: 3, verified: 3 });
  });

  it('never lets a re-run overwrite teacher decisions', async () => {
    expect((await agent.post(`/api/submissions/${submissionId}/reprocess`).set(H)).status).toBe(409);
    await processSubmission(submissionId, clean); // even a direct re-run must leave decisions intact
    const detail = (await agent.get(`/api/submissions/${submissionId}`)).body as SubmissionDetailResponse;
    expect(detail.evaluations.map((e) => e.decision.status)).toEqual(['edited', 'approved']);
    expect(detail.submission.finalTotal).toBe(4);

    const reopened = await agent.post(`/api/evaluations/${evals[1]!.id}/reopen`).set(H);
    expect(reopened.body.evaluation.decision).toMatchObject({ status: 'pending', finalMarks: null });
    expect(reopened.body.submission).toMatchObject({ status: 'needs_review', finalTotal: null });
  });

  it('lets the teacher correct an answer text before deciding, then re-grades only that question', async () => {
    const [q1, q2] = evals as [EvaluationDTO, EvaluationDTO];
    const put = (id: string, text: string) => agent.put(`/api/evaluations/${id}/answer-text`).set(H).send({ text });
    expect((await put(q1.id, 'Plants make food.')).status).toBe(409); // Q1 already has a decision
    expect((await put(q2.id, '   ')).status).toBe(400); // blank: record 0 marks instead

    const prompts: string[] = [];
    setAiProvider({
      name: 'fake-regrade',
      isMock: false,
      generateStructured: async (req) => {
        prompts.push(req.parts.map((p) => ('text' in p ? p.text : '')).join(''));
        const data = {
          results: [{ questionRef: 'q1', criteria: [{ criterionRef: 'c1', verdict: 'met', awardedMarks: 1, evidence: ['mitochondria'], explanation: 'Named.' }], summary: 'Correct.', confidence: 'high' }],
        };
        return { data: req.schema.parse(data), provider: 'fake-regrade', model: 'fake-2' };
      },
    });
    const res = await put(q2.id, 'The mitochondria is the powerhouse.\n');
    expect(res.status).toBe(200);
    // Only this one question went to the AI (one call per grading run), with the teacher's text.
    expect(prompts).toHaveLength(2);
    expect(prompts[0]).toContain('The mitochondria is the powerhouse.');
    expect(prompts[0]).not.toContain('photosynthesis');
    expect(res.body.evaluation).toMatchObject({ decision: { status: 'pending', finalMarks: null }, ai: { status: 'ok', suggestedMarks: 1, model: 'fake-2' } });
    expect(res.body.evaluation.review.level).toBe('routine');

    const detail = (await agent.get(`/api/submissions/${submissionId}`)).body as SubmissionDetailResponse;
    const answer = detail.extraction?.answers.find((a) => a.questionId === q2.questionId);
    expect(answer).toMatchObject({
      text: 'The mitochondria is the powerhouse.',
      recognition: { engine: 'teacher' },
      corrected: { machineText: 'Mitochondria', byName: 'Teacher One' },
    });
    // The other question's reading and evaluation are untouched.
    expect(detail.extraction?.answers.find((a) => a.questionId === q1.questionId)?.corrected).toBeUndefined();
    expect(detail.evaluations[0]?.decision.status).toBe('edited');

    // A second correction keeps the recogniser's original reading for comparison.
    await put(q2.id, 'Mitochondria.');
    setAiProvider(clean);
    const again = (await agent.get(`/api/submissions/${submissionId}`)).body as SubmissionDetailResponse;
    expect(again.extraction?.answers.find((a) => a.questionId === q2.questionId)?.corrected?.machineText).toBe('Mitochondria');

    const history = (await agent.get(`/api/evaluations/${q2.id}/history`)).body.events;
    expect(history.filter((e: { action: string }) => e.action === 'evaluation.answer_corrected')).toHaveLength(2);
  });

  it('bulk-approves only routine suggestions, as an audited teacher action', async () => {
    const res = await agent.post(`/api/assessments/${assessmentId}/evaluations/bulk-approve`).set(H).send({});
    expect(res.body).toEqual({ approved: 1 });
    expect(await AuditEvent.countDocuments({ action: 'evaluation.bulk_approved', evaluation: evals[1]!.id })).toBe(1);
    expect((await agent.get(`/api/submissions/${submissionId}`)).body.submission.status).toBe('finalized');
  });

  it("hides one teacher's data from another", async () => {
    const other = await newTeacher('other@example.test');
    for (const url of [
      `/api/assessments/${assessmentId}`,
      `/api/assessments/${assessmentId}/submissions`,
      `/api/assessments/${assessmentId}/results.csv`,
      `/api/submissions/${submissionId}`,
      `/api/submissions/${submissionId}/files/0`,
      `/api/evaluations/${evals[0]!.id}/history`,
    ]) {
      expect((await other.get(url)).status, url).toBe(404);
    }
    expect((await other.post(`/api/evaluations/${evals[0]!.id}/decision`).set(H).send({ action: 'approve' })).status).toBe(404);
    expect((await other.delete(`/api/submissions/${submissionId}`).set(H)).status).toBe(404);
    expect((await other.get('/api/assessments')).body.assessments).toEqual([]);
    expect((await other.get('/api/assessments/not-an-id')).status).toBe(404);
  });
});

describe('failure handling and mock labelling', () => {
  it('marks a paper failed after the last attempt and lets the teacher retry', async () => {
    const agent = await newTeacher('fail@example.test');
    const assessmentId = (await agent.post('/api/assessments').set(H).send(rubric())).body.assessment.id;
    const up = await agent.post(`/api/assessments/${assessmentId}/submissions`).set(H).attach('files', await makePdf(1, 'other'), 'scan_001.pdf');
    const id = up.body.submissions[0].id;
    expect(up.body.submissions[0]).toMatchObject({ studentName: '', studentId: '' }); // nothing guessed from "scan_001"

    setAiProvider({
      name: 'bad-key',
      isMock: false,
      generateStructured: async () => {
        throw new AiError('auth', 'key rejected');
      },
    });
    await runAllJobs();
    const failed = (await agent.get(`/api/submissions/${id}`)).body.submission;
    expect(failed).toMatchObject({ status: 'failed', error: 'The AI service rejected the configured API key.' });

    // With the mock provider the retry succeeds, and everything is labelled as mock and routed to required review.
    setAiProvider(new MockProvider());
    expect((await agent.post(`/api/submissions/${id}/reprocess`).set(H)).body.submission.status).toBe('queued');
    await runAllJobs();
    const detail = (await agent.get(`/api/submissions/${id}`)).body as SubmissionDetailResponse;
    expect(detail.submission.status).toBe('needs_review');
    expect(detail.extraction?.isMock).toBe(true);
    expect(detail.evaluations.every((e) => e.ai.isMock && e.review.level === 'required')).toBe(true);
    expect(detail.evaluations.every((e) => e.review.reasons.some((r) => r.code === 'MOCK_PROVIDER'))).toBe(true);
    // Routine-only bulk approval must not touch required-review items.
    expect((await agent.post(`/api/assessments/${assessmentId}/evaluations/bulk-approve`).set(H).send({})).body).toEqual({ approved: 0 });

    // Deleting the assessment removes its papers and evaluations.
    expect((await agent.delete(`/api/assessments/${assessmentId}`).set(H)).status).toBe(204);
    expect(await Submission.countDocuments({ assessment: assessmentId })).toBe(0);
    expect(await Evaluation.countDocuments({ assessment: assessmentId })).toBe(0);
  });
});
