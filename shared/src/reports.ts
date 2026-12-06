import { z } from 'zod';
import { zIsoDate, zObjectId } from './common';
import { AssessmentSummarySchema } from './assessment';
import { DecisionStatusSchema, ReviewLevelSchema } from './evaluation';
import { SubmissionStatusSchema } from './submission';

/** GET /api/health */
export const HealthResponseSchema = z.object({
  status: z.literal('ok'),
  aiProvider: z.string(),
  /** True when the server is running the mock AI provider. The UI must show a banner. */
  aiIsMock: z.boolean(),
  /** False when no grading API key is configured: answers are routed to manual marking. */
  aiConfigured: z.boolean().optional(),
  time: zIsoDate,
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;

/** GET /api/assessments/:id/progress — polled while a batch is processing. */
export const ProgressResponseSchema = z.object({
  total: z.number(),
  byStatus: z.record(SubmissionStatusSchema, z.number()),
  /** Submissions whose AI processing has finished (needs_review + finalized). */
  processed: z.number(),
  failed: z.number(),
  active: z.boolean(),
  worker: z.object({
    /** False when no worker has reported in recently — uploads will sit in the queue. */
    online: z.boolean(),
    lastSeenAt: zIsoDate.nullable(),
  }),
  /** Papers the handwriting recogniser is reading now, page by page (HTR path; absent from older servers). */
  reading: z
    .array(
      z.object({
        submissionId: zObjectId,
        studentName: z.string(),
        pagesRead: z.number(),
        pages: z.number(),
        /** True while the paper waits for the recogniser to finish another paper. */
        waiting: z.boolean(),
      }),
    )
    .optional(),
});
export type ProgressResponse = z.infer<typeof ProgressResponseSchema>;

export const ResultQuestionSchema = z.object({
  questionId: zObjectId,
  label: z.string(),
  maxMarks: z.number(),
  suggestedMarks: z.number().nullable(),
  /** Teacher-approved marks; null while the decision is pending. */
  finalMarks: z.number().nullable(),
  decisionStatus: DecisionStatusSchema,
});
export type ResultQuestion = z.infer<typeof ResultQuestionSchema>;

export const ResultRowSchema = z.object({
  submissionId: zObjectId,
  studentName: z.string(),
  studentId: z.string(),
  status: SubmissionStatusSchema,
  questions: z.array(ResultQuestionSchema),
  maxTotal: z.number(),
  /** Null until every question has a teacher decision. */
  finalTotal: z.number().nullable(),
  percentage: z.number().nullable(),
  decided: z.number(),
  questionsTotal: z.number(),
});
export type ResultRow = z.infer<typeof ResultRowSchema>;

/**
 * GET /api/assessments/:id/results
 * GET /api/assessments/:id/results.csv  (same data as a file; final marks only)
 */
export const ResultsResponseSchema = z.object({
  rows: z.array(ResultRowSchema),
  summary: z.object({
    students: z.number(),
    finalized: z.number(),
    average: z.number().nullable(),
    highest: z.number().nullable(),
    lowest: z.number().nullable(),
    maxTotal: z.number(),
  }),
});
export type ResultsResponse = z.infer<typeof ResultsResponseSchema>;

export const AgreementStatsSchema = z.object({
  /** Decided evaluations that had an AI suggestion to compare against. */
  n: z.number(),
  meanAbsoluteError: z.number().nullable(),
  exactAgreement: z.number().nullable(),
  withinOneMark: z.number().nullable(),
  /** Share of suggestions the teacher changed or rejected. */
  overrideRate: z.number().nullable(),
});
export type AgreementStats = z.infer<typeof AgreementStatsSchema>;

/**
 * GET /api/assessments/:id/insights
 * Measured comparison of AI suggestions with the teacher's recorded decisions.
 * Computed only from decided evaluations; nothing here is estimated.
 */
export const InsightsResponseSchema = z.object({
  overall: AgreementStatsSchema,
  byReviewLevel: z.array(AgreementStatsSchema.extend({ level: ReviewLevelSchema })),
  byQuestion: z.array(AgreementStatsSchema.extend({ questionId: zObjectId, label: z.string() })),
  byReason: z.array(AgreementStatsSchema.extend({ code: z.string(), label: z.string() })),
  decisions: z.object({
    approved: z.number(),
    edited: z.number(),
    rejected: z.number(),
    pending: z.number(),
  }),
  routing: z.object({
    required: z.number(),
    recommended: z.number(),
    routine: z.number(),
  }),
  evidence: z.object({ quotes: z.number(), verified: z.number() }),
  processing: z.object({
    submissions: z.number(),
    failed: z.number(),
    averageSecondsPerSubmission: z.number().nullable(),
  }),
});
export type InsightsResponse = z.infer<typeof InsightsResponseSchema>;

export const AuditActionSchema = z.enum([
  'assessment.created',
  'assessment.updated',
  'assessment.deleted',
  'submission.uploaded',
  'submission.updated',
  'submission.reprocessed',
  'submission.deleted',
  'evaluation.approved',
  'evaluation.edited',
  'evaluation.rejected',
  'evaluation.reopened',
  'evaluation.answer_corrected',
  'evaluation.bulk_approved',
  'results.exported',
  'student.updated',
]);
export type AuditAction = z.infer<typeof AuditActionSchema>;

export const AuditEventSchema = z.object({
  id: zObjectId,
  action: AuditActionSchema,
  actorId: zObjectId,
  actorName: z.string(),
  assessmentId: zObjectId.nullable(),
  submissionId: zObjectId.nullable(),
  evaluationId: zObjectId.nullable(),
  /** Short human-readable description, e.g. "Q2 for Asha Rao: 3 → 4 marks". */
  summary: z.string(),
  before: z.unknown().nullable(),
  after: z.unknown().nullable(),
  at: zIsoDate,
});
export type AuditEvent = z.infer<typeof AuditEventSchema>;

/**
 * GET /api/assessments/:id/audit?limit=100
 * GET /api/evaluations/:id/history
 */
export const AuditListResponseSchema = z.object({ events: z.array(AuditEventSchema) });
export type AuditListResponse = z.infer<typeof AuditListResponseSchema>;

/** GET /api/dashboard */
export const DashboardResponseSchema = z.object({
  totals: z.object({
    assessments: z.number(),
    submissions: z.number(),
    processing: z.number(),
    failed: z.number(),
    pendingReviews: z.number(),
    requiredReviews: z.number(),
    finalized: z.number(),
  }),
  recentAssessments: z.array(AssessmentSummarySchema),
  recentActivity: z.array(AuditEventSchema),
});
export type DashboardResponse = z.infer<typeof DashboardResponseSchema>;
