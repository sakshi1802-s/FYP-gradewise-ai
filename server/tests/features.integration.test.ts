import type { AssessmentInput, StudentDetailResponse, StudentListResponse, SubmissionDetailResponse } from '@gradewise/shared';
import mongoose from 'mongoose';
import { PDFDocument } from 'pdf-lib';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setAiProvider } from '../src/ai';
import type { AiProvider, StructuredRequest } from '../src/ai/types';
import { createApp } from '../src/app';
import { connectDb, disconnectDb } from '../src/db';
import { claimNextJob, runJob } from '../src/jobs/queue';
import { estimateFrom, setMemoryEnabled } from '../src/memory';
import { HashingEmbedder, setEmbedder } from '../src/memory/embedder';
import { AnswerMemory } from '../src/models';
import { gradeMcq, normalizeOption, readChosenOption } from '../src/pipeline/mcq';

const app = createApp();
const H = { 'X-Requested-With': 'gradewise' };

/* ------------------------------------------------------------------ unit */

describe('MCQ answer-key match (stage 4a)', () => {
  it('reads the chosen option from common ways of writing it', () => {
    expect(readChosenOption('D').option).toBe('D');
    expect(readChosenOption('(b)').option).toBe('B');
    expect(readChosenOption('c)').option).toBe('C');
    expect(readChosenOption('Ans: C').option).toBe('C');
    expect(readChosenOption('7. B').option).toBe('B');
    expect(readChosenOption('B. Random Forest').option).toBe('B');
    expect(readChosenOption('True', 'TRUE').option).toBe('TRUE');
    // The article "a" in a sentence is not option A; two options are ambiguous; nothing is unclear.
    expect(readChosenOption('it is a forest').option).toBeNull();
    expect(readChosenOption('A or C').found).toEqual(['A', 'C']);
    expect(readChosenOption('A or C').option).toBeNull();
    expect(readChosenOption('[illegible]').option).toBeNull();
    expect(normalizeOption(' (b) ')).toBe('B');
  });

  it('marks by code, explains itself, and never scores an unreadable answer as wrong', () => {
    const q = { maxMarks: 1, correctOption: 'B', criteria: [{ _id: new mongoose.Types.ObjectId(), description: 'Chooses B', marks: 1 }] };
    const answer = (text: string) => ({ questionId: String(new mongoose.Types.ObjectId()), found: true, text, pages: [1], regions: [], legibility: 'clear' as const, labelMatch: 'explicit' as const, illegibleSpans: 0, notes: '', readAgreement: null, secondReadText: null });
    const right = gradeMcq(q, answer('B'), false);
    expect(right.ai).toMatchObject({ status: 'ok', suggestedMarks: 1, provider: 'rules', model: 'answer-key-match' });
    expect(right.ai.criteria[0]?.evidence[0]?.verified).toBe(true);
    const wrong = gradeMcq(q, answer('D'), false);
    expect(wrong.ai.suggestedMarks).toBe(0);
    expect(wrong.ai.criteria[0]?.explanation).toMatch(/chose D; the answer key is B/);
    const unclear = gradeMcq(q, answer('?'), false);
    expect(unclear.ai).toMatchObject({ status: 'failed', suggestedMarks: null });
    expect(unclear.unclear).toBe('?');
  });
});

describe('grading memory estimate', () => {
  it('needs at least two very close neighbours and scales to the question', () => {
    expect(estimateFrom([{ similarity: 0.95, marks: 2, maxMarks: 2 }], 2)).toBeNull();
    expect(estimateFrom([{ similarity: 0.95, marks: 2, maxMarks: 2 }, { similarity: 0.6, marks: 0, maxMarks: 2 }], 2)).toBeNull();
    expect(estimateFrom([{ similarity: 0.9, marks: 2, maxMarks: 2 }, { similarity: 0.9, marks: 1, maxMarks: 2 }], 2)).toBe(1.5);
    expect(estimateFrom([{ similarity: 0.9, marks: 4, maxMarks: 4 }, { similarity: 0.85, marks: 4, maxMarks: 4 }], 2)).toBe(2);
  });
});

/* ----------------------------------------------------------- integration */

const WRITTEN = 'Overfitting: the model memorised the training data and does not generalise to new data.';

const rubric = (): AssessmentInput => ({
  title: 'Data Science quiz',
  subject: 'Data Science',
  description: '',
  answerLanguage: 'en',
  questions: [
    { type: 'mcq', correctOption: 'b', label: '1', text: 'Which is an ensemble of trees?\nA. SVM\nB. Random Forest', maxMarks: 1, modelAnswer: 'Option B', gradingNotes: '', criteria: [{ description: 'Chooses B', marks: 1 }] },
    {
      type: 'written',
      correctOption: '',
      label: '2',
      text: '99% training accuracy but 30% test accuracy: what is happening?',
      maxMarks: 2,
      modelAnswer: 'Overfitting; the model has memorised the training data but failed to generalise.',
      gradingNotes: '',
      criteria: [{ description: 'Names overfitting and explains it', marks: 2 }],
    },
  ],
});

/** Reads every paper as MCQ "B" and the same written answer; records the grading prompts it is sent. */
class FakeProvider implements AiProvider {
  readonly name = 'fake';
  readonly isMock = false;
  prompts: string[] = [];
  async generateStructured<T>(req: StructuredRequest<T>) {
    let data: unknown;
    if (req.task === 'extraction') {
      data = {
        studentName: '',
        studentId: '',
        pages: [{ page: 1, quality: 'good', issues: [] }],
        answers: [
          { questionRef: 'q1', found: true, text: 'B', pages: [1], regions: [], legibility: 'clear', labelMatch: 'explicit', notes: '' },
          { questionRef: 'q2', found: true, text: WRITTEN, pages: [1], regions: [], legibility: 'clear', labelMatch: 'explicit', notes: '' },
        ],
        unassignedText: '',
      };
    } else if (req.task === 'second_read') {
      data = { answers: [{ questionRef: 'q1', text: 'B' }, { questionRef: 'q2', text: WRITTEN }] };
    } else {
      const part = req.parts[0];
      this.prompts.push(part?.type === 'text' ? part.text : '');
      data = {
        results: [{ questionRef: 'q1', criteria: [{ criterionRef: 'c1', verdict: 'met', awardedMarks: 2, evidence: ['Overfitting'], explanation: 'Names it.' }], summary: 'Good.', confidence: 'high' }],
      };
    }
    return { data: req.schema.parse(data), provider: this.name, model: 'fake-1' };
  }
}

async function makePdf(text: string): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.addPage([400, 600]).drawText(text, { x: 40, y: 500, size: 14 });
  return Buffer.from(await doc.save());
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
  setEmbedder(new HashingEmbedder());
  setMemoryEnabled(true);
});
afterAll(async () => {
  setAiProvider(null);
  setEmbedder(null);
  setMemoryEnabled(null);
  await disconnectDb();
});

describe('pipeline stages, grading memory and student records', () => {
  const provider = new FakeProvider();
  let agent: ReturnType<typeof request.agent>;
  let assessmentId: string;
  const subs: Record<string, string> = {};

  beforeAll(async () => {
    setAiProvider(provider);
    agent = request.agent(app);
    await agent.post('/api/auth/register').set(H).send({ name: 'Teacher Two', email: 'features@example.test', password: 'correct-horse-9' });
    const created = await agent.post('/api/assessments').set(H).send(rubric());
    expect(created.status).toBe(201);
    expect(created.body.assessment.questions[0]).toMatchObject({ type: 'mcq', correctOption: 'B' });
    assessmentId = created.body.assessment.id;
  });

  it('refuses an MCQ without its correct option', async () => {
    const bad = rubric();
    bad.questions[0]!.correctOption = '';
    expect((await agent.post('/api/assessments').set(H).send(bad)).status).toBe(400);
  });

  it('grades the MCQ by code, the written answer by the AI, and records every stage', async () => {
    const res = await agent.post(`/api/assessments/${assessmentId}/submissions`).set(H).attach('files', await makePdf('first'), 'Student_1.pdf');
    subs.first = res.body.submissions[0].id;
    expect(res.body.submissions[0]).toMatchObject({ studentName: 'Student 1' });
    await runAllJobs();
    const detail = (await agent.get(`/api/submissions/${subs.first}`)).body as SubmissionDetailResponse;
    const [mcq, written] = detail.evaluations;
    expect(mcq?.ai).toMatchObject({ provider: 'rules', suggestedMarks: 1, status: 'ok' });
    expect(written?.ai).toMatchObject({ provider: 'fake', suggestedMarks: 2 });
    // The memory ran (reference similarity measured) but had no teacher-marked answers yet.
    expect(written?.ai.memory).toMatchObject({ neighbours: [], usedInPrompt: false, embeddingModel: 'hash-bow-256' });
    expect(written?.ai.memory?.referenceSimilarity).toBeGreaterThan(0.3);
    expect(provider.prompts.every((p) => !p.includes('teacher_marked_examples'))).toBe(true);
    // Only the written question went to the AI grader (2 runs), the MCQ never did.
    expect(provider.prompts).toHaveLength(2);
    expect(detail.submission.pipeline.map((s) => s.stage)).toEqual(['ingest', 'read', 'locate', 'grade', 'grade', 'grade', 'verify', 'review']);
    expect(detail.submission.pipeline.find((s) => s.tool.startsWith('Answer-key match'))?.detail).toMatch(/1 of 1/);
  });

  it("feeds the teacher's decision back into the memory and uses it for the next similar answer", async () => {
    const detail = (await agent.get(`/api/submissions/${subs.first}`)).body as SubmissionDetailResponse;
    const written = detail.evaluations[1]!;
    const mcq = detail.evaluations[0]!;
    await agent.post(`/api/evaluations/${mcq.id}/decision`).set(H).send({ action: 'approve' });
    const decided = await agent.post(`/api/evaluations/${written.id}/decision`).set(H).send({ action: 'edit', finalMarks: 1, comment: 'Explanation too thin' });
    expect(decided.status).toBe(200);
    await new Promise((r) => setTimeout(r, 200)); // the write-back runs after the response
    expect(await AnswerMemory.countDocuments({ kind: 'teacher_marked' })).toBe(1);

    provider.prompts = [];
    const res = await agent.post(`/api/assessments/${assessmentId}/submissions`).set(H).attach('files', await makePdf('second'), 'Student_2.pdf');
    subs.second = res.body.submissions[0].id;
    await runAllJobs();
    const next = (await agent.get(`/api/submissions/${subs.second}`)).body as SubmissionDetailResponse;
    const memory = next.evaluations[1]!.ai.memory!;
    expect(memory.neighbours).toHaveLength(1);
    expect(memory.neighbours[0]).toMatchObject({ marks: 1, maxMarks: 2, studentLabel: 'Student 1', note: 'Explanation too thin' });
    expect(memory.neighbours[0]!.similarity).toBeGreaterThan(0.99);
    expect(memory.usedInPrompt).toBe(true);
    expect(provider.prompts[0]).toContain('<teacher_marked_examples ref="q1">');
    expect(provider.prompts[0]).toContain(`marked 1 of 2 (teacher's note: "Explanation too thin")`);

    // Reopening the decision removes it from the memory.
    await agent.post(`/api/evaluations/${written.id}/reopen`).set(H);
    expect(await AnswerMemory.countDocuments({ kind: 'teacher_marked' })).toBe(0);
    await agent.post(`/api/evaluations/${written.id}/decision`).set(H).send({ action: 'edit', finalMarks: 1 });
  });

  it('lists students with final marks only from teacher decisions, and keeps teacher notes', async () => {
    const list = (await agent.get('/api/students')).body as StudentListResponse;
    expect(list.students.map((s) => s.name)).toEqual(['Student 1', 'Student 2']);
    const s1 = list.students[0]!;
    expect(s1.stats).toMatchObject({ papers: 1, finalizedPapers: 1, averagePercent: 66.7, pendingReviews: 0 });
    const s2 = list.students[1]!;
    expect(s2.stats).toMatchObject({ papers: 1, finalizedPapers: 0, averagePercent: null, pendingReviews: 2 });

    const detail = (await agent.get(`/api/students/${s1.key}`)).body as StudentDetailResponse;
    expect(detail.student.papers[0]).toMatchObject({ finalTotal: 2, maxTotal: 3, percent: 66.7, rank: 1, rankedOf: 1 });
    expect(detail.student.breakdown).toMatchObject({ mcq: { marks: 1, maxMarks: 1 }, written: { marks: 1, maxMarks: 2 } });
    expect(detail.student.weakest[0]).toMatchObject({ questionLabel: '2', marks: 1, maxMarks: 2 });

    const saved = await agent.put(`/api/students/${s1.key}`).set(H).send({ className: 'BSc DS — A', notes: 'Revise overfitting.' });
    expect(saved.status).toBe(200);
    expect(saved.body.student).toMatchObject({ className: 'BSc DS — A', notes: 'Revise overfitting.' });
    expect((await agent.get('/api/students')).body.students[0].className).toBe('BSc DS — A');

    // Another teacher sees none of it.
    const other = request.agent(app);
    await other.post('/api/auth/register').set(H).send({ name: 'Other Teacher', email: 'other-features@example.test', password: 'correct-horse-9' });
    expect((await other.get('/api/students')).body.students).toEqual([]);
    expect((await other.get(`/api/students/${s1.key}`)).status).toBe(404);
    expect((await agent.get('/api/students/not-a-key')).status).toBe(400);
  });
});
