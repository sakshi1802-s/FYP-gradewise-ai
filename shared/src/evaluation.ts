import { z } from 'zod';
import { zIsoDate, zMarks, zObjectId } from './common';
import { ExtractedAnswerSchema, ExtractionSchema, SubmissionSchema } from './submission';

export const CriterionVerdictSchema = z.enum(['met', 'partially_met', 'not_met', 'cannot_determine']);
export type CriterionVerdict = z.infer<typeof CriterionVerdictSchema>;

/** A quote the AI cited from the student's answer, after deterministic verification. */
export const EvidenceSchema = z.object({
  quote: z.string(),
  /** True only when the quote was found in the transcription by the server (not by the model). */
  verified: z.boolean(),
  /** Best fuzzy-match similarity (0–1) against the transcription. */
  similarity: z.number(),
});
export type Evidence = z.infer<typeof EvidenceSchema>;

export const CriterionResultSchema = z.object({
  criterionId: zObjectId,
  maxMarks: z.number(),
  awardedMarks: z.number(),
  verdict: CriterionVerdictSchema,
  explanation: z.string(),
  evidence: z.array(EvidenceSchema),
});
export type CriterionResult = z.infer<typeof CriterionResultSchema>;

/**
 * Review level decides queue priority only. Every evaluation — including
 * "routine" — remains a suggestion until a teacher records a decision.
 */
export const ReviewLevelSchema = z.enum(['required', 'recommended', 'routine']);
export type ReviewLevel = z.infer<typeof ReviewLevelSchema>;

export const ReviewReasonCodeSchema = z.enum([
  // extraction stage
  'EXTRACTION_ILLEGIBLE',
  'EXTRACTION_PARTLY_LEGIBLE',
  'EXTRACTION_READS_DISAGREE',
  'LOW_RECOGNITION_CONFIDENCE',
  /** HTR: marks were awarded on evidence from a line the recogniser was unsure about. */
  'EVIDENCE_ON_UNCERTAIN_READING',
  'ANSWER_NOT_FOUND',
  'QUESTION_MATCH_INFERRED',
  'PAGE_QUALITY_POOR',
  'WRITING_NOT_READ',
  /** Answers are (or may be) in a script the handwriting model cannot read. */
  'SCRIPT_NOT_SUPPORTED',
  /** MCQ: no single option letter could be read from the answer. */
  'MCQ_ANSWER_UNCLEAR',
  // grading stage
  /** Grading memory: answers the teacher already marked that are very similar got clearly different marks. */
  'DIFFERS_FROM_SIMILAR_MARKED',
  'EVIDENCE_NOT_IN_ANSWER',
  'EVIDENCE_MISSING',
  'GRADING_RUNS_DISAGREE',
  'CRITERION_UNDETERMINED',
  'MARKS_ADJUSTED',
  'LOW_SELF_REPORTED_CONFIDENCE',
  // system
  'AI_OUTPUT_INVALID',
  'MOCK_PROVIDER',
]);
export type ReviewReasonCode = z.infer<typeof ReviewReasonCodeSchema>;

export const ReviewReasonSchema = z.object({
  code: ReviewReasonCodeSchema,
  level: z.enum(['required', 'recommended']),
  stage: z.enum(['extraction', 'grading', 'system']),
  message: z.string(),
  criterionId: zObjectId.nullable(),
});
export type ReviewReason = z.infer<typeof ReviewReasonSchema>;

/** Raw measured signals behind the review level — kept for evaluation and transparency. */
export const ReviewSignalsSchema = z.object({
  legibility: z.string(),
  labelMatch: z.string(),
  illegibleSpans: z.number(),
  readAgreement: z.number().nullable(),
  /** Lowest line confidence from the HTR recogniser (see RecognitionInfo.calibrated). */
  recognitionMinConfidence: z.number().nullable().optional(),
  lowConfidenceLines: z.number().optional(),
  evidenceTotal: z.number(),
  evidenceVerified: z.number(),
  gradingRuns: z.number(),
  /** Largest difference in total suggested marks between grading runs. */
  gradingSpread: z.number().nullable(),
  marksAdjusted: z.boolean(),
  /** Grading memory: cosine similarity (0–1) of the answer to the answer key. Absent on older evaluations. */
  referenceSimilarity: z.number().nullable().optional(),
  /** Grading memory: marks implied by very similar answers the teacher already marked (null when too few). */
  memoryEstimate: z.number().nullable().optional(),
  /**
   * Provisional 0–1 risk ordering used to sort the queue. NOT a calibrated
   * probability and never displayed as a confidence percentage.
   */
  riskScore: z.number(),
});
export type ReviewSignals = z.infer<typeof ReviewSignalsSchema>;

/** One answer from the grading memory (vector store) that the teacher has already marked. */
export const MemoryNeighbourSchema = z.object({
  evaluationId: z.string(),
  /** Cosine similarity (0–1) between this answer and the one being graded. */
  similarity: z.number(),
  marks: z.number(),
  maxMarks: z.number(),
  text: z.string(),
  studentLabel: z.string(),
  /** The teacher's comment when they decided this answer, if any. */
  note: z.string().optional(),
});
export type MemoryNeighbour = z.infer<typeof MemoryNeighbourSchema>;

/**
 * What the grading memory (vector database) contributed to one suggestion: the nearest
 * teacher-marked answers to the same question, which were shown to the grader as examples,
 * and the answer's similarity to the answer key. Retrieval only — the teacher still decides.
 */
export const MemoryContextSchema = z.object({
  embeddingModel: z.string(),
  store: z.string(),
  referenceSimilarity: z.number().nullable(),
  neighbours: z.array(MemoryNeighbourSchema),
  /** Similarity-weighted marks of very close neighbours; null when there are too few. */
  estimate: z.number().nullable(),
  /** True when the neighbours were given to the AI grader as calibration examples. */
  usedInPrompt: z.boolean(),
});
export type MemoryContext = z.infer<typeof MemoryContextSchema>;

export const AiSuggestionSchema = z.object({
  status: z.enum(['ok', 'failed']),
  provider: z.string(),
  model: z.string(),
  promptVersion: z.string(),
  /** True when produced by the mock provider — not a genuine AI evaluation. */
  isMock: z.boolean(),
  suggestedMarks: z.number().nullable(),
  criteria: z.array(CriterionResultSchema),
  summary: z.string(),
  /** The model's own stated confidence. Uncalibrated; shown only as a labelled, secondary signal. */
  selfReportedConfidence: z.enum(['high', 'medium', 'low']).nullable(),
  /** Total marks suggested by each independent grading run. */
  runMarks: z.array(z.number()),
  /**
   * How each grading run was made, so a result can be reproduced: the model asked for, the exact build
   * that answered (when the provider reports it) and the sampling temperature. Absent on older evaluations.
   */
  runs: z
    .array(z.object({ model: z.string(), modelVersion: z.string().nullable(), temperature: z.number(), ok: z.boolean() }))
    .optional(),
  error: z.string().nullable(),
  /** Grading memory (vector search) context. Absent for MCQs, failed reads and older evaluations. */
  memory: MemoryContextSchema.nullable().optional(),
  generatedAt: zIsoDate,
});
export type AiSuggestion = z.infer<typeof AiSuggestionSchema>;

export const DecisionStatusSchema = z.enum(['pending', 'approved', 'edited', 'rejected']);
export type DecisionStatus = z.infer<typeof DecisionStatusSchema>;

export const CriterionMarkSchema = z.object({ criterionId: zObjectId, marks: zMarks });
export type CriterionMark = z.infer<typeof CriterionMarkSchema>;

/** The teacher's decision. `finalMarks` is the only value that counts toward results. */
export const DecisionSchema = z.object({
  status: DecisionStatusSchema,
  finalMarks: z.number().nullable(),
  criteriaMarks: z.array(CriterionMarkSchema),
  comment: z.string(),
  decidedById: zObjectId.nullable(),
  decidedByName: z.string().nullable(),
  decidedAt: zIsoDate.nullable(),
});
export type Decision = z.infer<typeof DecisionSchema>;

export const EvaluationSchema = z.object({
  id: zObjectId,
  assessmentId: zObjectId,
  submissionId: zObjectId,
  questionId: zObjectId,
  questionLabel: z.string(),
  maxMarks: z.number(),
  ai: AiSuggestionSchema,
  review: z.object({
    level: ReviewLevelSchema,
    reasons: z.array(ReviewReasonSchema),
    signals: ReviewSignalsSchema,
  }),
  decision: DecisionSchema,
  updatedAt: zIsoDate,
});
export type Evaluation = z.infer<typeof EvaluationSchema>;

/**
 * POST /api/evaluations/:id/decision
 *  - approve: accept the AI's suggested marks as final (only possible when a suggestion exists)
 *  - edit:    keep the suggestion as a basis but record different marks
 *  - reject:  discard the AI suggestion and record the teacher's own marks
 * `finalMarks` is required for edit and reject. If `criteriaMarks` is sent it must
 * cover every criterion and `finalMarks` must equal its sum.
 */
export const DecisionInputSchema = z
  .object({
    action: z.enum(['approve', 'edit', 'reject']),
    finalMarks: zMarks.optional(),
    criteriaMarks: z.array(CriterionMarkSchema).optional(),
    comment: z.string().trim().max(1000).optional().default(''),
  })
  .refine((d) => d.action === 'approve' || d.finalMarks !== undefined, {
    message: 'Enter the marks to record',
    path: ['finalMarks'],
  });
export type DecisionInput = z.infer<typeof DecisionInputSchema>;

/**
 * PUT /api/evaluations/:id/answer-text
 * The teacher types or corrects the transcription of one answer; the AI then suggests marks again from
 * that text. Allowed only while the question has no teacher decision. Empty text records that the
 * student wrote nothing for this question.
 */
export const AnswerTextInputSchema = z.object({
  text: z.string().max(8000, 'Keep the answer under 8000 characters'),
});
export type AnswerTextInput = z.infer<typeof AnswerTextInputSchema>;

export const EvaluationResponseSchema = z.object({
  evaluation: EvaluationSchema,
  /** The parent submission after the decision (status and totals may have changed). */
  submission: SubmissionSchema,
});
export type EvaluationResponse = z.infer<typeof EvaluationResponseSchema>;

/**
 * POST /api/assessments/:id/evaluations/bulk-approve
 * An explicit teacher action that approves every pending "routine" suggestion
 * (optionally limited to some submissions). Each approval is audited individually.
 */
export const BulkApproveInputSchema = z.object({
  submissionIds: z.array(zObjectId).max(500).optional(),
});
export type BulkApproveInput = z.infer<typeof BulkApproveInputSchema>;

export const BulkApproveResponseSchema = z.object({ approved: z.number() });
export type BulkApproveResponse = z.infer<typeof BulkApproveResponseSchema>;

/** GET /api/submissions/:id — everything the review workspace needs for one paper. */
export const SubmissionDetailResponseSchema = z.object({
  submission: SubmissionSchema,
  extraction: ExtractionSchema.nullable(),
  evaluations: z.array(EvaluationSchema),
});
export type SubmissionDetailResponse = z.infer<typeof SubmissionDetailResponseSchema>;

/** One row of a review queue. */
export const ReviewQueueItemSchema = z.object({
  evaluationId: zObjectId,
  assessmentId: zObjectId,
  assessmentTitle: z.string(),
  submissionId: zObjectId,
  studentName: z.string(),
  studentId: z.string(),
  questionId: zObjectId,
  questionLabel: z.string(),
  maxMarks: z.number(),
  suggestedMarks: z.number().nullable(),
  level: ReviewLevelSchema,
  reasonCodes: z.array(ReviewReasonCodeSchema),
  topReason: z.string().nullable(),
  riskScore: z.number(),
  decisionStatus: DecisionStatusSchema,
});
export type ReviewQueueItem = z.infer<typeof ReviewQueueItemSchema>;

/**
 * GET /api/assessments/:id/review-queue?status=pending|decided|all&level=required|recommended|routine
 * GET /api/review-queue  (pending items across all of the teacher's assessments)
 * Sorted by level (required first) then riskScore descending.
 */
export const ReviewQueueResponseSchema = z.object({
  items: z.array(ReviewQueueItemSchema),
  counts: z.object({ required: z.number(), recommended: z.number(), routine: z.number() }),
});
export type ReviewQueueResponse = z.infer<typeof ReviewQueueResponseSchema>;

export { ExtractedAnswerSchema };

export const REVIEW_REASON_LABELS: Record<ReviewReasonCode, string> = {
  EXTRACTION_ILLEGIBLE: 'Handwriting unreadable',
  EXTRACTION_PARTLY_LEGIBLE: 'Handwriting partly unreadable',
  EXTRACTION_READS_DISAGREE: 'Two readings of the handwriting differ',
  LOW_RECOGNITION_CONFIDENCE: 'Handwriting recogniser unsure of some lines',
  EVIDENCE_ON_UNCERTAIN_READING: 'Marks rely on an uncertain reading',
  ANSWER_NOT_FOUND: 'No answer found',
  QUESTION_MATCH_INFERRED: 'Question number not read',
  PAGE_QUALITY_POOR: 'Poor scan quality',
  WRITING_NOT_READ: 'Some writing on the page was not read',
  SCRIPT_NOT_SUPPORTED: 'Language not readable by the handwriting model',
  MCQ_ANSWER_UNCLEAR: 'Chosen option could not be read',
  DIFFERS_FROM_SIMILAR_MARKED: 'Similar answers you marked got different marks',
  EVIDENCE_NOT_IN_ANSWER: 'Quoted evidence not found in answer',
  EVIDENCE_MISSING: 'Marks awarded without evidence',
  GRADING_RUNS_DISAGREE: 'Repeated grading gave different marks',
  CRITERION_UNDETERMINED: 'Criterion could not be judged',
  MARKS_ADJUSTED: 'AI marks were out of range',
  LOW_SELF_REPORTED_CONFIDENCE: 'AI reported low confidence',
  AI_OUTPUT_INVALID: 'AI evaluation failed',
  MOCK_PROVIDER: 'Mock data — not a real evaluation',
};
