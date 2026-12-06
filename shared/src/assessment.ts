import { z } from 'zod';
import { sumMarks, zIsoDate, zMarks, zObjectId } from './common';

/** One marking criterion of a question's rubric. */
export const CriterionInputSchema = z.object({
  /** Present when editing an existing criterion; omitted for a new one. */
  id: zObjectId.optional(),
  description: z.string().trim().min(3, 'Describe what earns these marks').max(600),
  marks: zMarks.refine((n) => n > 0, 'A criterion must be worth more than 0'),
});
export type CriterionInput = z.infer<typeof CriterionInputSchema>;

/**
 * How a question is marked.
 *  - written: rubric criteria judged by the AI grader (semantic, partial credit, quoted evidence).
 *  - mcq:     the option the student chose is compared with `correctOption` by code — exact,
 *             explainable and free; no language model is involved.
 */
export const QuestionTypeSchema = z.enum(['written', 'mcq']);
export type QuestionType = z.infer<typeof QuestionTypeSchema>;

export const QuestionInputSchema = z
  .object({
    id: zObjectId.optional(),
    type: QuestionTypeSchema.optional().default('written'),
    /** MCQ only: the correct option as students write it, e.g. "B". */
    correctOption: z.string().trim().max(20).optional().default(''),
    /** The label students write on the paper, e.g. "1", "2a", "Q3". */
    label: z.string().trim().min(1, 'Add a question number').max(12),
    text: z.string().trim().min(3, 'Enter the question').max(4000),
    maxMarks: zMarks.refine((n) => n > 0, 'Maximum marks must be more than 0'),
    /** Teacher's answer key for this question. */
    modelAnswer: z.string().trim().min(1, 'Enter the answer key').max(8000),
    criteria: z.array(CriterionInputSchema).min(1, 'Add at least one marking criterion').max(20),
    /** Optional instructions to the grader, e.g. "accept any two examples". */
    gradingNotes: z.string().trim().max(2000).optional().default(''),
  })
  .refine((q) => sumMarks(q.criteria.map((c) => c.marks)) === q.maxMarks, {
    message: 'Criterion marks must add up to the maximum marks',
    path: ['criteria'],
  })
  .refine((q) => q.type !== 'mcq' || q.correctOption.length > 0, {
    message: 'Enter the correct option for this multiple-choice question',
    path: ['correctOption'],
  });
export type QuestionInput = z.infer<typeof QuestionInputSchema>;

/**
 * The language students write their answers in. GradeWise's handwriting model reads English only:
 * 'mixed' = English answers that may contain some Hindi/Marathi/Gujarati words (flagged for review);
 * 'hi' | 'mr' | 'gu' = answers in that script, which the model cannot read, so every answer goes to the
 * teacher (who can type the answer for AI grading) instead of being graded from a misreading.
 */
export const AnswerLanguageSchema = z.enum(['en', 'mixed', 'hi', 'mr', 'gu']);
export type AnswerLanguage = z.infer<typeof AnswerLanguageSchema>;
export const ANSWER_LANGUAGE_LABELS: Record<AnswerLanguage, string> = {
  en: 'English',
  mixed: 'English with some Hindi/Marathi/Gujarati words',
  hi: 'Hindi (Devanagari)',
  mr: 'Marathi (Devanagari)',
  gu: 'Gujarati',
};
/** True when the handwriting model can read answers in this language (Latin script). */
export const htrReadsLanguage = (l: AnswerLanguage | undefined): boolean => l === undefined || l === 'en' || l === 'mixed';

export const AssessmentInputSchema = z
  .object({
    title: z.string().trim().min(3, 'Enter a title').max(160),
    subject: z.string().trim().max(120).optional().default(''),
    description: z.string().trim().max(2000).optional().default(''),
    answerLanguage: AnswerLanguageSchema.optional().default('en'),
    questions: z.array(QuestionInputSchema).min(1, 'Add at least one question').max(60),
  })
  .refine(
    (a) => new Set(a.questions.map((q) => q.label.toLowerCase())).size === a.questions.length,
    { message: 'Question numbers must be unique', path: ['questions'] },
  );
export type AssessmentInput = z.infer<typeof AssessmentInputSchema>;

export const CriterionSchema = z.object({
  id: zObjectId,
  description: z.string(),
  marks: z.number(),
});
export type Criterion = z.infer<typeof CriterionSchema>;

export const QuestionSchema = z.object({
  id: zObjectId,
  type: QuestionTypeSchema,
  correctOption: z.string(),
  label: z.string(),
  text: z.string(),
  maxMarks: z.number(),
  modelAnswer: z.string(),
  criteria: z.array(CriterionSchema),
  gradingNotes: z.string(),
});
export type Question = z.infer<typeof QuestionSchema>;

/** Live counters for an assessment; cheap enough to poll. */
export const AssessmentStatsSchema = z.object({
  submissions: z.number(),
  /** uploaded | queued | extracting | grading */
  processing: z.number(),
  failed: z.number(),
  /** Submissions with at least one evaluation awaiting a teacher decision. */
  needsReview: z.number(),
  /** Submissions where every question has a teacher decision. */
  finalized: z.number(),
  evaluationsPending: z.number(),
  /** Pending evaluations whose review level is "required". */
  evaluationsRequired: z.number(),
});
export type AssessmentStats = z.infer<typeof AssessmentStatsSchema>;

export const AssessmentSchema = z.object({
  id: zObjectId,
  title: z.string(),
  subject: z.string(),
  description: z.string(),
  answerLanguage: AnswerLanguageSchema,
  totalMarks: z.number(),
  questions: z.array(QuestionSchema),
  /** True once submissions exist: the rubric can no longer be edited. */
  rubricLocked: z.boolean(),
  stats: AssessmentStatsSchema,
  createdAt: zIsoDate,
  updatedAt: zIsoDate,
});
export type Assessment = z.infer<typeof AssessmentSchema>;

/** GET /api/assessments */
export const AssessmentSummarySchema = AssessmentSchema.omit({ questions: true }).extend({
  questionCount: z.number(),
});
export type AssessmentSummary = z.infer<typeof AssessmentSummarySchema>;

export const AssessmentListResponseSchema = z.object({ assessments: z.array(AssessmentSummarySchema) });
export type AssessmentListResponse = z.infer<typeof AssessmentListResponseSchema>;

/** POST /api/assessments, GET|PUT /api/assessments/:id */
export const AssessmentResponseSchema = z.object({ assessment: AssessmentSchema });
export type AssessmentResponse = z.infer<typeof AssessmentResponseSchema>;

/* ------------------------------------------------ import from question paper + answer key */

export const ImportedCriterionSchema = z.object({ description: z.string(), marks: z.number() });
export type ImportedCriterion = z.infer<typeof ImportedCriterionSchema>;

export const ImportedQuestionSchema = z.object({
  label: z.string(),
  text: z.string(),
  /** null when neither paper states the marks: the teacher must enter them. */
  maxMarks: z.number().nullable(),
  modelAnswer: z.string(),
  criteria: z.array(ImportedCriterionSchema),
  /**
   * answer_key: the marking points and their marks are written in the answer key.
   * suggested: the AI split the key's answer into points and proposed the marks; the teacher must check them.
   * whole_answer: no marking points were found; one point covers the whole answer.
   */
  criteriaSource: z.enum(['answer_key', 'suggested', 'whole_answer']),
  gradingNotes: z.string(),
  /** 1-based page numbers where the question and its answer were found, when known. */
  questionPage: z.number().nullable(),
  answerPage: z.number().nullable(),
  /** Problems found while reading this question that the teacher should check. */
  issues: z.array(z.string()),
});
export type ImportedQuestion = z.infer<typeof ImportedQuestionSchema>;

/**
 * POST /api/assessments/import (multipart: questionPaper, answerKey).
 * A draft read by the AI from the two documents. Nothing is saved: the teacher checks and corrects
 * it, then creates the assessment with POST /api/assessments.
 */
export const AssessmentImportSchema = z.object({
  title: z.string(),
  subject: z.string(),
  questions: z.array(ImportedQuestionSchema),
  /** Problems that concern the whole paper, e.g. "Attempt any four" or questions missing from the key. */
  warnings: z.array(z.string()),
  /** The model that read the documents, so the draft is always labelled as AI output. */
  readBy: z.string(),
});
export type AssessmentImport = z.infer<typeof AssessmentImportSchema>;

export const AssessmentImportResponseSchema = z.object({ import: AssessmentImportSchema });
export type AssessmentImportResponse = z.infer<typeof AssessmentImportResponseSchema>;
