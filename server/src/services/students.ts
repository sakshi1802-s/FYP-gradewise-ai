import {
  type StudentDetail,
  type StudentPaper,
  type StudentQuestionResult,
  type StudentStats,
  type StudentSummary,
  studentKeyOf,
  sumMarks,
} from '@gradewise/shared';
import type { Types } from 'mongoose';
import { Assessment, Evaluation, type IAssessment, type ISubmission, StudentProfile, Submission } from '../models';
import { rollupsForSubmissions } from './serialize';

/**
 * Student records, built from the papers themselves.
 *
 * Identity and marks come from submissions and teacher decisions; a student exists as soon as a paper
 * carries their ID or name. The only stored per-student data is the teacher's own record keeping
 * (class and notes, in StudentProfile). Final marks count only when the teacher has decided every
 * question of a paper; AI suggestions are reported separately as provisional.
 */

type Sub = Pick<ISubmission, 'assessment' | 'studentName' | 'studentId' | 'status' | 'createdAt' | 'updatedAt'> & { _id: Types.ObjectId };
type Asmt = Pick<IAssessment, 'title' | 'subject' | 'questions' | 'createdAt'> & { _id: Types.ObjectId };

interface PaperRow {
  sub: Sub;
  assessment: Asmt;
  maxTotal: number;
  finalTotal: number | null;
  suggestedTotal: number | null;
  pending: number;
}

const round1 = (n: number) => Math.round(n * 10) / 10;
const percentOf = (marks: number | null, max: number) => (marks === null || max <= 0 ? null : round1((100 * marks) / max));

async function loadPapers(owner: Types.ObjectId): Promise<{ rows: PaperRow[]; assessments: Map<string, Asmt> }> {
  const [subs, assessments] = await Promise.all([
    Submission.find({ owner }).select('assessment studentName studentId status createdAt updatedAt').lean<Sub[]>(),
    Assessment.find({ owner }).select('title subject questions createdAt').lean<Asmt[]>(),
  ]);
  const byId = new Map(assessments.map((a) => [String(a._id), a]));
  const rollups = await rollupsForSubmissions(subs.map((s) => s._id));
  const rows: PaperRow[] = [];
  for (const sub of subs) {
    const assessment = byId.get(String(sub.assessment));
    if (!assessment) continue;
    const r = rollups.get(String(sub._id));
    const questions = assessment.questions.length;
    const allDecided = Boolean(r) && r!.evaluated === questions && r!.decided === questions;
    rows.push({
      sub,
      assessment,
      maxTotal: sumMarks(assessment.questions.map((q) => q.maxMarks)),
      finalTotal: allDecided ? sumMarks([r!.finalTotal]) : null,
      suggestedTotal: r && r.suggestedCount > 0 ? sumMarks([r.suggestedTotal]) : null,
      pending: r ? r.evaluated - r.decided : 0,
    });
  }
  return { rows, assessments: byId };
}

function groupByStudent(rows: PaperRow[]): Map<string, PaperRow[]> {
  const groups = new Map<string, PaperRow[]>();
  for (const row of rows) {
    const key = studentKeyOf(row.sub);
    if (!key) continue; // a paper with neither ID nor name cannot be attributed to a student
    const list = groups.get(key) ?? [];
    list.push(row);
    groups.set(key, list);
  }
  for (const list of groups.values()) list.sort((a, b) => a.sub.createdAt.getTime() - b.sub.createdAt.getTime());
  return groups;
}

function statsOf(papers: PaperRow[]): StudentStats {
  const finalized = papers.filter((p) => p.finalTotal !== null);
  const trend = finalized.map((p) => percentOf(p.finalTotal, p.maxTotal)!).filter((n) => n !== null);
  const last = papers.reduce<Date | null>((d, p) => (!d || p.sub.updatedAt > d ? p.sub.updatedAt : d), null);
  return {
    papers: papers.length,
    finalizedPapers: finalized.length,
    averagePercent: trend.length ? round1(trend.reduce((a, b) => a + b, 0) / trend.length) : null,
    latestPercent: trend.length ? trend[trend.length - 1]! : null,
    trend,
    pendingReviews: papers.reduce((n, p) => n + p.pending, 0),
    lastActivity: last ? last.toISOString() : null,
  };
}

/** Most recent non-empty value (a teacher's correction on a later paper wins). */
const latest = (papers: PaperRow[], field: 'studentName' | 'studentId') =>
  [...papers].reverse().map((p) => p.sub[field].trim()).find(Boolean) ?? '';

function summaryOf(key: string, papers: PaperRow[], className: string): StudentSummary {
  return { key, studentId: latest(papers, 'studentId'), name: latest(papers, 'studentName'), className, stats: statsOf(papers) };
}

export async function listStudents(owner: Types.ObjectId): Promise<StudentSummary[]> {
  const [{ rows }, profiles] = await Promise.all([loadPapers(owner), StudentProfile.find({ owner }).lean()]);
  const classOf = new Map(profiles.map((p) => [p.key, p.className]));
  return [...groupByStudent(rows).entries()]
    .map(([key, papers]) => summaryOf(key, papers, classOf.get(key) ?? ''))
    .sort((a, b) => (a.name || a.studentId).localeCompare(b.name || b.studentId, undefined, { numeric: true }));
}

export async function studentDetail(owner: Types.ObjectId, key: string): Promise<StudentDetail | null> {
  const [{ rows }, profile] = await Promise.all([loadPapers(owner), StudentProfile.findOne({ owner, key }).lean()]);
  const groups = groupByStudent(rows);
  const mine = groups.get(key);
  if (!mine) return null;

  // Class comparison per assessment, over finalized papers only.
  const finalByAssessment = new Map<string, number[]>();
  for (const row of rows) {
    if (row.finalTotal === null) continue;
    const list = finalByAssessment.get(String(row.assessment._id)) ?? [];
    list.push(row.finalTotal);
    finalByAssessment.set(String(row.assessment._id), list);
  }
  const papers: StudentPaper[] = [...mine].reverse().map((p) => {
    const cohort = finalByAssessment.get(String(p.assessment._id)) ?? [];
    return {
      submissionId: String(p.sub._id),
      assessmentId: String(p.assessment._id),
      assessmentTitle: p.assessment.title,
      subject: p.assessment.subject,
      date: p.sub.createdAt.toISOString(),
      status: p.sub.status,
      maxTotal: p.maxTotal,
      finalTotal: p.finalTotal,
      suggestedTotal: p.suggestedTotal,
      percent: percentOf(p.finalTotal, p.maxTotal),
      classAveragePercent: cohort.length ? round1((100 * cohort.reduce((a, b) => a + b, 0)) / cohort.length / Math.max(p.maxTotal, 1)) : null,
      rank: p.finalTotal === null ? null : 1 + cohort.filter((t) => t > p.finalTotal!).length,
      rankedOf: cohort.length,
    };
  });

  // Question-level results from teacher decisions only.
  const evaluations = await Evaluation.find({ owner, submission: { $in: mine.map((p) => p.sub._id) }, 'decision.status': { $ne: 'pending' } })
    .select('submission questionId questionLabel maxMarks decision.finalMarks')
    .lean();
  const subAssessment = new Map(mine.map((p) => [String(p.sub._id), p.assessment]));
  const results: StudentQuestionResult[] = [];
  const breakdown = { mcq: { marks: 0, maxMarks: 0, questions: 0 }, written: { marks: 0, maxMarks: 0, questions: 0 } };
  for (const e of evaluations) {
    const assessment = subAssessment.get(String(e.submission));
    const question = assessment?.questions.find((q) => String(q._id) === String(e.questionId));
    if (!assessment || !question || e.decision.finalMarks == null) continue;
    const type = question.type === 'mcq' ? 'mcq' : 'written';
    breakdown[type].marks = sumMarks([breakdown[type].marks, e.decision.finalMarks]);
    breakdown[type].maxMarks = sumMarks([breakdown[type].maxMarks, e.maxMarks]);
    breakdown[type].questions += 1;
    results.push({
      assessmentTitle: assessment.title,
      questionLabel: e.questionLabel,
      questionText: question.text.split('\n')[0]!.slice(0, 160),
      type,
      marks: e.decision.finalMarks,
      maxMarks: e.maxMarks,
    });
  }
  const share = (r: StudentQuestionResult) => (r.maxMarks > 0 ? r.marks / r.maxMarks : 0);
  const byLabel = (a: StudentQuestionResult, b: StudentQuestionResult) => a.questionLabel.localeCompare(b.questionLabel, undefined, { numeric: true });
  return {
    ...summaryOf(key, mine, profile?.className ?? ''),
    notes: profile?.notes ?? '',
    papers,
    breakdown,
    weakest: results.filter((r) => share(r) < 1).sort((a, b) => share(a) - share(b) || byLabel(a, b)).slice(0, 8),
    strongest: results.filter((r) => share(r) === 1 && r.type === 'written').sort(byLabel).slice(0, 8),
  };
}

export async function updateStudentProfile(owner: Types.ObjectId, key: string, input: { className: string; notes: string }): Promise<void> {
  await StudentProfile.updateOne({ owner, key }, { $set: { className: input.className, notes: input.notes } }, { upsert: true });
}
