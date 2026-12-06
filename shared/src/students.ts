import { z } from 'zod';
import { zIsoDate } from './common';
import { SubmissionStatusSchema } from './submission';

/**
 * Student records: one teacher's view of each student across all assessments.
 *
 * A student is identified by the roll number / student ID recorded on their papers (or, when a paper has
 * no ID, by the student's name). `key` is that identity in URL-safe form. Marks shown as final come only
 * from teacher decisions; AI-suggested totals are reported separately and always labelled provisional.
 */

export const StudentStatsSchema = z.object({
  papers: z.number(),
  /** Papers where every question has a teacher decision. */
  finalizedPapers: z.number(),
  /** Mean percentage over finalized papers; null until one exists. */
  averagePercent: z.number().nullable(),
  /** Percentage on the most recent finalized paper. */
  latestPercent: z.number().nullable(),
  /** Percentages on finalized papers, oldest first (for a sparkline). */
  trend: z.array(z.number()),
  /** Questions on this student's papers still waiting for a teacher decision. */
  pendingReviews: z.number(),
  lastActivity: zIsoDate.nullable(),
});
export type StudentStats = z.infer<typeof StudentStatsSchema>;

export const StudentSummarySchema = z.object({
  key: z.string(),
  studentId: z.string(),
  name: z.string(),
  className: z.string(),
  stats: StudentStatsSchema,
});
export type StudentSummary = z.infer<typeof StudentSummarySchema>;

/** GET /api/students */
export const StudentListResponseSchema = z.object({ students: z.array(StudentSummarySchema) });
export type StudentListResponse = z.infer<typeof StudentListResponseSchema>;

export const StudentPaperSchema = z.object({
  submissionId: z.string(),
  assessmentId: z.string(),
  assessmentTitle: z.string(),
  subject: z.string(),
  date: zIsoDate,
  status: SubmissionStatusSchema,
  maxTotal: z.number(),
  /** Teacher-approved total; null until every question is decided. */
  finalTotal: z.number().nullable(),
  /** Sum of AI suggestions — provisional, never a result. */
  suggestedTotal: z.number().nullable(),
  percent: z.number().nullable(),
  /** Mean percentage of all finalized papers in the same assessment. */
  classAveragePercent: z.number().nullable(),
  /** 1 = highest finalized total in the assessment; null until finalized. */
  rank: z.number().nullable(),
  rankedOf: z.number(),
});
export type StudentPaper = z.infer<typeof StudentPaperSchema>;

/** How the student did on one question type or topic, over teacher-decided questions only. */
export const StudentBreakdownSchema = z.object({
  marks: z.number(),
  maxMarks: z.number(),
  questions: z.number(),
});
export type StudentBreakdown = z.infer<typeof StudentBreakdownSchema>;

export const StudentQuestionResultSchema = z.object({
  assessmentTitle: z.string(),
  questionLabel: z.string(),
  questionText: z.string(),
  type: z.enum(['written', 'mcq']),
  marks: z.number(),
  maxMarks: z.number(),
});
export type StudentQuestionResult = z.infer<typeof StudentQuestionResultSchema>;

export const StudentDetailSchema = StudentSummarySchema.extend({
  notes: z.string(),
  papers: z.array(StudentPaperSchema),
  breakdown: z.object({ mcq: StudentBreakdownSchema, written: StudentBreakdownSchema }),
  /** Teacher-decided questions with the lowest share of marks (most in need of attention). */
  weakest: z.array(StudentQuestionResultSchema),
  /** Teacher-decided questions answered fully correctly. */
  strongest: z.array(StudentQuestionResultSchema),
});
export type StudentDetail = z.infer<typeof StudentDetailSchema>;

/** GET /api/students/:key */
export const StudentDetailResponseSchema = z.object({ student: StudentDetailSchema });
export type StudentDetailResponse = z.infer<typeof StudentDetailResponseSchema>;

/** PUT /api/students/:key — the teacher's own record-keeping fields. */
export const StudentUpdateSchema = z.object({
  className: z.string().trim().max(80).optional().default(''),
  notes: z.string().trim().max(4000).optional().default(''),
});
export type StudentUpdate = z.infer<typeof StudentUpdateSchema>;

/** Stable, URL-safe key for a student: the ID when there is one, otherwise the name. */
export function studentKeyOf(s: { studentId: string; studentName: string }): string | null {
  const id = s.studentId.trim().toLowerCase().replace(/\s+/g, ' ');
  if (id) return `id-${encodeKeyPart(id)}`;
  const name = s.studentName.trim().toLowerCase().replace(/\s+/g, ' ');
  return name ? `name-${encodeKeyPart(name)}` : null;
}

function encodeKeyPart(s: string): string {
  // Characters outside [a-z0-9._-] become ~XXXX (UTF-16 code unit), so the key stays URL-safe and unique.
  return s.replace(/[^a-z0-9._-]/g, (c) => `~${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}
