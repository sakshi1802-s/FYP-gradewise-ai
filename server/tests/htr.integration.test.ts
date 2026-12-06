import { createServer, type Server } from 'node:http';
import type { AssessmentInput } from '@gradewise/shared';
import mongoose from 'mongoose';
import { PDFDocument } from 'pdf-lib';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setAiProvider } from '../src/ai';
import type { AiProvider, StructuredRequest } from '../src/ai/types';
import { createApp } from '../src/app';
import { config } from '../src/config';
import { connectDb, disconnectDb } from '../src/db';
import { claimNextJob, runJob } from '../src/jobs/queue';

/**
 * The HTR path end to end, against a stub of htr-service (the real Python service is tested in htr/tests).
 * Checks that: the scan is sent to the service, lines are associated with questions by written markers,
 * the grader receives TEXT ONLY (never the scan), and HTR confidence drives review routing.
 */
const app = createApp();
const H = { 'X-Requested-With': 'gradewise' };
const PORT = 18100;

const serviceLines = [
  { index: 0, box: [10, 60, 30, 300], text: 'Date', meanLogprob: -0.1, minProb: 0.9, confidence: 0.9, lowConfidence: false, flags: [] },
  { index: 1, box: [80, 60, 110, 900], text: 'Q1 Plants use sunlight to make', meanLogprob: -0.05, minProb: 0.8, confidence: 0.95, lowConfidence: false, flags: [] },
  { index: 2, box: [115, 60, 145, 900], text: 'glucose from water and carbon dioxide', meanLogprob: -0.9, minProb: 0.1, confidence: 0.41, lowConfidence: true, flags: [] },
  { index: 3, box: [300, 60, 330, 600], text: 'Q2 Mitochondria', meanLogprob: -0.02, minProb: 0.9, confidence: 0.98, lowConfidence: false, flags: [] },
  { index: 4, box: [340, 60, 370, 600], text: 'xq vlorp dnn', meanLogprob: -3.5, minProb: 0.01, confidence: 0.05, lowConfidence: true, flags: [] },
];

let stub: Server;
let received: { contentType: string; bytes: number }[] = [];

class TextOnlyGrader implements AiProvider {
  readonly name = 'fake-grader';
  readonly isMock = false;
  requests: StructuredRequest<unknown>[] = [];
  async generateStructured<T>(req: StructuredRequest<T>) {
    this.requests.push(req as StructuredRequest<unknown>);
    if (req.task !== 'grading') throw new Error(`unexpected task ${req.task}: the HTR path must not call a vision model`);
    const data = {
      results: [
        {
          questionRef: 'q1',
          criteria: [
            { criterionRef: 'c1', verdict: 'met', awardedMarks: 1, evidence: ['use sunlight'], explanation: 'Light named.' },
            { criterionRef: 'c2', verdict: 'met', awardedMarks: 2, evidence: ['glucose from water and carbon dioxide'], explanation: 'All named.' },
          ],
          summary: 'Correct.',
          confidence: 'high',
        },
        { questionRef: 'q2', criteria: [{ criterionRef: 'c1', verdict: 'met', awardedMarks: 1, evidence: ['Mitochondria'], explanation: 'Correct.' }], summary: 'Correct.', confidence: 'high' },
      ],
    };
    return { data: req.schema.parse(data), provider: this.name, model: 'fake-1' };
  }
}

const rubric = (): AssessmentInput => ({
  title: 'HTR path',
  subject: 'Biology',
  description: '',
  answerLanguage: 'en',
  questions: [
    {
      type: 'written',
      correctOption: '',
      label: 'Q1',
      text: 'What is photosynthesis?',
      maxMarks: 3,
      modelAnswer: 'Plants use light energy to make glucose from carbon dioxide and water.',
      gradingNotes: '',
      criteria: [
        { description: 'Light is the energy source', marks: 1 },
        { description: 'Names reactants and product', marks: 2 },
      ],
    },
    { type: 'written', correctOption: '', label: 'Q2', text: 'Powerhouse of the cell?', maxMarks: 1, modelAnswer: 'Mitochondria', gradingNotes: '', criteria: [{ description: 'Mitochondria', marks: 1 }] },
  ],
});

const htrConfig = config.htr as { engine: string };
const grader = new TextOnlyGrader();

beforeAll(async () => {
  stub = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      received.push({ contentType: req.headers['content-type'] ?? '', bytes: Buffer.concat(chunks).length });
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ model: 'gw-test-model', calibrated: false, lowThreshold: 0.6, pages: [{ page: 1, width: 1000, height: 1400, skewDeg: 0.5, figures: 0, inkCoverage: 0.78, seconds: 1, lines: serviceLines }] }));
    });
  });
  await new Promise<void>((r) => stub.listen(PORT, '127.0.0.1', r));
  htrConfig.engine = 'htr';
  setAiProvider(grader);
  await connectDb(process.env.MONGODB_URI);
  await mongoose.connection.dropDatabase();
});

afterAll(async () => {
  htrConfig.engine = 'gemini-vision';
  setAiProvider(null);
  await new Promise((r) => stub.close(r));
  await disconnectDb();
});

describe('HTR transcription path', () => {
  it('reads the paper with htr-service, grades text only, and routes uncertain lines to the teacher', async () => {
    const agent = request.agent(app);
    await agent.post('/api/auth/register').set(H).send({ name: 'HTR Teacher', email: 'htr@example.test', password: 'correct-horse-9' });
    const assessmentId = (await agent.post('/api/assessments').set(H).send(rubric())).body.assessment.id;
    const doc = await PDFDocument.create();
    doc.addPage([400, 600]);
    const pdf = Buffer.from(await doc.save());
    const up = await agent.post(`/api/assessments/${assessmentId}/submissions`).set(H).attach('files', pdf, 'W9_paper.pdf');
    const submissionId = up.body.submissions[0].id;

    const job = await claimNextJob('t');
    expect(job).not.toBeNull();
    await runJob(job!, 't');

    expect(received).toHaveLength(1);
    expect(received[0]!.contentType).toMatch(/multipart\/form-data/);
    expect(received[0]!.bytes).toBeGreaterThan(pdf.length);

    // The grader only ever saw text parts.
    expect(grader.requests.map((r) => r.task)).toEqual(['grading', 'grading']);
    for (const r of grader.requests) expect(r.parts.every((p) => p.type === 'text')).toBe(true);

    const detail = (await agent.get(`/api/submissions/${submissionId}`)).body;
    expect(detail.extraction).toMatchObject({ provider: 'gradewise-htr', model: 'gw-test-model', isMock: false, detectedStudentName: null });
    const [a1, a2] = detail.extraction.answers;
    expect(a1).toMatchObject({ found: true, labelMatch: 'explicit', text: 'Plants use sunlight to make\nglucose from water and carbon dioxide', legibility: 'partly_legible' });
    expect(a1.lines).toHaveLength(2);
    expect(a1.recognition).toMatchObject({ engine: 'htr', lowConfidenceLines: 1, calibrated: false, minConfidence: 0.41 });
    expect(a1.regions).toEqual([{ page: 1, box: [80, 60, 145, 900] }]);
    // A very-low-confidence line reaches the grader as [illegible]; its raw reading stays in `lines`. "Date" is page furniture.
    expect(a2).toMatchObject({ found: true, text: 'Mitochondria\n[illegible]', legibility: 'partly_legible', illegibleSpans: 1 });
    expect(a2.lines.map((l: { text: string }) => l.text)).toEqual(['Q2 Mitochondria', 'xq vlorp dnn']);
    expect(detail.extraction.unassignedText).toBe('');
    // 22% of the ink on the page was not placed in any line: the teacher is told.
    expect(detail.extraction.pageQuality[0].issues).toContain('about 22% of the writing on this page was not read; check the scan');
    expect(detail.extraction.stats).toMatchObject({ pages: 1, lines: 5, furnitureLines: 1, unassignedLines: 0, illegibleLines: 1, answersFound: 2 });

    const evals = detail.evaluations;
    const q1 = evals.find((e: { questionLabel: string }) => e.questionLabel === 'Q1');
    expect(q1.review.reasons.map((r: { code: string }) => r.code)).toContain('LOW_RECOGNITION_CONFIDENCE');
    expect(q1.review.reasons.map((r: { code: string }) => r.code)).toContain('WRITING_NOT_READ');
    expect(detail.extraction.pageQuality[0].unreadWriting).toBeCloseTo(0.22);
    expect(q1.review.signals).toMatchObject({ lowConfidenceLines: 1, recognitionMinConfidence: 0.41 });
    expect(q1.decision.status).toBe('pending');
  });
});
