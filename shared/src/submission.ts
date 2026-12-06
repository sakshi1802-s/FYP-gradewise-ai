import { z } from 'zod';
import { zIsoDate, zObjectId } from './common';

/**
 * Lifecycle of one student's paper.
 * uploaded → queued → extracting → grading → needs_review → finalized
 * Any processing stage can end in `failed` (retryable).
 * `finalized` means every question has a teacher decision — never set by the AI.
 */
export const SubmissionStatusSchema = z.enum([
  'uploaded',
  'queued',
  'extracting',
  'grading',
  'needs_review',
  'finalized',
  'failed',
]);
export type SubmissionStatus = z.infer<typeof SubmissionStatusSchema>;

export const PROCESSING_STATUSES: SubmissionStatus[] = ['uploaded', 'queued', 'extracting', 'grading'];

export const SubmissionFileSchema = z.object({
  index: z.number(),
  originalName: z.string(),
  mimeType: z.string(),
  size: z.number(),
  pageCount: z.number(),
});
export type SubmissionFile = z.infer<typeof SubmissionFileSchema>;

/** Maps a submission-wide page number (1-based) to a page inside one uploaded file. */
export const PageRefSchema = z.object({
  page: z.number(),
  fileIndex: z.number(),
  /** 1-based page inside the file; always 1 for images. */
  pageInFile: z.number(),
});
export type PageRef = z.infer<typeof PageRefSchema>;

export const LegibilitySchema = z.enum(['clear', 'partly_legible', 'illegible', 'blank']);
export type Legibility = z.infer<typeof LegibilitySchema>;

/** How the answer was tied to its question. */
export const LabelMatchSchema = z.enum(['explicit', 'inferred', 'missing']);
export type LabelMatch = z.infer<typeof LabelMatchSchema>;

/** Region on a page, normalised to 0–1000 on both axes: [yMin, xMin, yMax, xMax]. */
export const AnswerRegionSchema = z.object({
  page: z.number(),
  box: z.tuple([z.number(), z.number(), z.number(), z.number()]),
});
export type AnswerRegion = z.infer<typeof AnswerRegionSchema>;

/** One recognised handwriting line that belongs to an answer. */
export const RecognizedLineSchema = z.object({
  page: z.number(),
  /** [yMin, xMin, yMax, xMax], 0–1000 relative to the original page. */
  box: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  text: z.string(),
  /**
   * Line confidence in [0, 1]. When `calibrated` (on the extraction) is false this is the
   * geometric-mean token probability of the recogniser — a ranking signal, NOT a probability.
   */
  confidence: z.number().nullable(),
  lowConfidence: z.boolean(),
  /** Which recogniser produced this reading (the service runs a small→base cascade). */
  model: z.string().optional(),
});
export type RecognizedLine = z.infer<typeof RecognizedLineSchema>;

/** Which engine read the handwriting. "htr" is the project's own trained recogniser. */
export const RecognitionInfoSchema = z.object({
  /** 'teacher': the teacher typed or corrected this answer's text; there is no reading uncertainty. */
  engine: z.enum(['htr', 'vision-llm', 'mock', 'teacher']),
  model: z.string(),
  meanConfidence: z.number().nullable(),
  minConfidence: z.number().nullable(),
  lowConfidenceLines: z.number(),
  /** True only when line confidence was calibrated on held-out human-verified lines. */
  calibrated: z.boolean(),
});
export type RecognitionInfo = z.infer<typeof RecognitionInfoSchema>;

/** The transcription of one question's answer, with traceability back to the scan. */
export const ExtractedAnswerSchema = z.object({
  questionId: zObjectId,
  /** False when no answer to this question was located on the paper. */
  found: z.boolean(),
  /** Verbatim transcription. Unreadable words appear as the marker "[illegible]". */
  text: z.string(),
  pages: z.array(z.number()),
  regions: z.array(AnswerRegionSchema),
  legibility: LegibilitySchema,
  labelMatch: LabelMatchSchema,
  /**
   * HTR only: how the start of an 'inferred' answer was located when its question number was not read
   * cleanly — from the question text the student copied out, a heading worded like the question, or a
   * partly read number in the expected place. `numberRead` is set when a number WAS read but the copied
   * question text clearly belongs to this question instead (always routed for required review).
   */
  located: z
    .object({
      method: z.enum(['question_copy', 'question_heading', 'question_number']),
      numberRead: z.string().nullable(),
    })
    .nullable()
    .optional(),
  /**
   * Why the answer was not read at all: 'script_not_supported' when the assessment's answers are in a
   * script the handwriting model cannot read (Hindi, Marathi, Gujarati). Absent otherwise.
   */
  notRead: z.enum(['script_not_supported']).nullable().optional(),
  /**
   * Set when the teacher typed or corrected this answer's text. `machineText` is what the recogniser read
   * (empty when nothing was read), kept so corrections can be measured and, with consent, used as
   * training data. The teacher's text replaces `text`; the scan and line boxes are kept for traceability.
   */
  corrected: z
    .object({ machineText: z.string(), by: z.string(), byName: z.string(), at: zIsoDate })
    .nullable()
    .optional(),
  illegibleSpans: z.number(),
  notes: z.string(),
  /**
   * Agreement (0–1) between two independent transcriptions of the same answer.
   * Null when the second read was not run. A measured signal, not a probability.
   */
  readAgreement: z.number().nullable(),
  /** The second, independent transcription — shown to the teacher when the reads disagree. */
  secondReadText: z.string().nullable(),
  /** Recognised lines (HTR engine only), in reading order, for line-level traceability. */
  lines: z.array(RecognizedLineSchema).optional(),
  recognition: RecognitionInfoSchema.nullable().optional(),
});
export type ExtractedAnswer = z.infer<typeof ExtractedAnswerSchema>;

export const PageQualitySchema = z.object({
  page: z.number(),
  quality: z.enum(['good', 'fair', 'poor']),
  issues: z.array(z.string()),
  /**
   * HTR only: share of the writing on this page that was seen but not placed in any recognised line,
   * set when it exceeds the configured limit (HTR_MIN_INK_COVERAGE). Drives WRITING_NOT_READ.
   */
  unreadWriting: z.number().min(0).max(1).nullable().optional(),
});
export type PageQuality = z.infer<typeof PageQualitySchema>;

export const ExtractionSchema = z.object({
  provider: z.string(),
  model: z.string(),
  /** True when produced by the mock provider — not a genuine reading of the paper. */
  isMock: z.boolean(),
  answers: z.array(ExtractedAnswerSchema),
  pageQuality: z.array(PageQualitySchema),
  /** Text on the paper that could not be assigned to any question. */
  unassignedText: z.string(),
  detectedStudentName: z.string().nullable(),
  detectedStudentId: z.string().nullable(),
  completedAt: zIsoDate,
  /** Per-stage counts of the HTR path, for transparency and evaluation. */
  stats: z
    .object({
      pages: z.number(),
      lines: z.number(),
      furnitureLines: z.number(),
      unassignedLines: z.number(),
      illegibleLines: z.number(),
      lowConfidenceLines: z.number(),
      answersFound: z.number(),
      recognitionSeconds: z.number(),
    })
    .optional(),
});
export type Extraction = z.infer<typeof ExtractionSchema>;

export const SubmissionProgressSchema = z.object({
  questionsTotal: z.number(),
  evaluated: z.number(),
  decided: z.number(),
  /** Pending evaluations with review level "required". */
  requiredPending: z.number(),
  recommendedPending: z.number(),
  routinePending: z.number(),
});
export type SubmissionProgress = z.infer<typeof SubmissionProgressSchema>;

/**
 * The six pipeline stages, in order. Every processed paper records which tool acted at each
 * stage, how long it took and what came out, so a result can be traced to the stage that made it.
 */
export const PipelineStageSchema = z.enum(['ingest', 'read', 'locate', 'grade', 'verify', 'review']);
export type PipelineStage = z.infer<typeof PipelineStageSchema>;

export const PIPELINE_STAGE_LABELS: Record<PipelineStage, string> = {
  ingest: '1. Ingest',
  read: '2. Read handwriting',
  locate: '3. Locate answers',
  grade: '4. Grade',
  verify: '5. Verify & route',
  review: '6. Teacher review',
};

export const PipelineStepSchema = z.object({
  stage: PipelineStageSchema,
  /** The component that did the work, e.g. "GradeWise HTR (TrOCR)" or "Answer-key match". */
  tool: z.string(),
  status: z.enum(['ok', 'fallback', 'skipped', 'failed']),
  ms: z.number().nullable(),
  /** One-line, human-readable outcome. */
  detail: z.string(),
  at: zIsoDate,
});
export type PipelineStep = z.infer<typeof PipelineStepSchema>;

export const SubmissionSchema = z.object({
  id: zObjectId,
  assessmentId: zObjectId,
  batchId: z.string(),
  studentName: z.string(),
  /** Roll number / student identifier. */
  studentId: z.string(),
  /** Where the current identity came from. */
  identitySource: z.enum(['filename', 'teacher', 'detected']),
  /** True when the name/ID read from the paper conflicts with the recorded identity. */
  identityMismatch: z.boolean(),
  files: z.array(SubmissionFileSchema),
  pages: z.array(PageRefSchema),
  status: SubmissionStatusSchema,
  /** Human-readable failure reason when status is `failed`. */
  error: z.string().nullable(),
  attempts: z.number(),
  progress: SubmissionProgressSchema,
  maxTotal: z.number(),
  /** Sum of AI-suggested marks. A suggestion only — never a final result. */
  suggestedTotal: z.number().nullable(),
  /** Sum of teacher-approved marks; null until every question is decided. */
  finalTotal: z.number().nullable(),
  createdAt: zIsoDate,
  updatedAt: zIsoDate,
  processedAt: zIsoDate.nullable(),
  /** Stage-by-stage trace of the last processing run (empty before processing). */
  pipeline: z.array(PipelineStepSchema),
});
export type Submission = z.infer<typeof SubmissionSchema>;

/** GET /api/assessments/:id/submissions */
export const SubmissionListResponseSchema = z.object({ submissions: z.array(SubmissionSchema) });
export type SubmissionListResponse = z.infer<typeof SubmissionListResponseSchema>;

/**
 * POST /api/assessments/:id/submissions  (multipart/form-data)
 *   files:  one or more PDFs / images (field name "files")
 *   mode:   "per_file" — each file is one student's paper (default)
 *           "single"   — all files together are one student's paper (e.g. photos of each page)
 *   studentName, studentId: optional, only used with mode "single"
 */
export const UploadModeSchema = z.enum(['per_file', 'single']);
export type UploadMode = z.infer<typeof UploadModeSchema>;

export const UploadFieldsSchema = z.object({
  mode: UploadModeSchema.optional().default('per_file'),
  studentName: z.string().trim().max(120).optional().default(''),
  studentId: z.string().trim().max(60).optional().default(''),
});
export type UploadFields = z.infer<typeof UploadFieldsSchema>;

export const RejectedUploadSchema = z.object({ fileName: z.string(), reason: z.string() });
export type RejectedUpload = z.infer<typeof RejectedUploadSchema>;

export const UploadResponseSchema = z.object({
  batchId: z.string(),
  submissions: z.array(SubmissionSchema),
  /** Files that failed validation; the rest of the batch is still accepted. */
  rejected: z.array(RejectedUploadSchema),
});
export type UploadResponse = z.infer<typeof UploadResponseSchema>;

/** PATCH /api/submissions/:id */
export const SubmissionUpdateSchema = z.object({
  studentName: z.string().trim().min(1, 'Enter the student name').max(120),
  studentId: z.string().trim().max(60).default(''),
});
export type SubmissionUpdate = z.infer<typeof SubmissionUpdateSchema>;
