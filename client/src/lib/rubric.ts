import { AssessmentInputSchema, sumMarks } from '@gradewise/shared';
import type { AnswerLanguage, Assessment, AssessmentImport, AssessmentInput, QuestionType } from '@gradewise/shared';

let keyCounter = 0;
const newKey = (): string => `k${++keyCounter}`;

export interface CriterionDraft {
  key: string;
  id?: string;
  description: string;
  marks: string;
}

export interface QuestionDraft {
  key: string;
  id?: string;
  /** 'mcq' questions are graded by answer-key match: one criterion worth the full marks. */
  type: QuestionType;
  /** MCQ only: the correct option, e.g. "B". */
  correctOption: string;
  label: string;
  text: string;
  maxMarks: string;
  modelAnswer: string;
  gradingNotes: string;
  criteria: CriterionDraft[];
}

export interface AssessmentDraft {
  title: string;
  subject: string;
  description: string;
  answerLanguage: AnswerLanguage;
  questions: QuestionDraft[];
}

export type FieldErrors = Record<string, string>;

export function emptyCriterion(): CriterionDraft {
  return { key: newKey(), description: '', marks: '' };
}

export function nextQuestionLabel(questions: Pick<QuestionDraft, 'label'>[]): string {
  const used = new Set(questions.map((q) => q.label.trim().toLowerCase()));
  let n = questions.length + 1;
  while (used.has(String(n))) n += 1;
  return String(n);
}

export function emptyQuestion(existing: Pick<QuestionDraft, 'label'>[] = []): QuestionDraft {
  return {
    key: newKey(),
    type: 'written',
    correctOption: '',
    label: nextQuestionLabel(existing),
    text: '',
    maxMarks: '',
    modelAnswer: '',
    gradingNotes: '',
    criteria: [emptyCriterion()],
  };
}

export function emptyDraft(): AssessmentDraft {
  return { title: '', subject: '', description: '', answerLanguage: 'en', questions: [emptyQuestion()] };
}

export function draftFromAssessment(a: Assessment): AssessmentDraft {
  return {
    title: a.title,
    subject: a.subject,
    description: a.description,
    answerLanguage: a.answerLanguage ?? 'en',
    questions: a.questions.map((q) => ({
      key: newKey(),
      id: q.id,
      type: q.type ?? 'written',
      correctOption: q.correctOption ?? '',
      label: q.label,
      text: q.text,
      maxMarks: String(q.maxMarks),
      modelAnswer: q.modelAnswer,
      gradingNotes: q.gradingNotes,
      criteria: q.criteria.map((c) => ({
        key: newKey(),
        id: c.id,
        description: c.description,
        marks: String(c.marks),
      })),
    })),
  };
}

/** What the import found out about one question; shown in the editor until the teacher saves. */
export interface ImportNote {
  issues: string[];
  /** The AI proposed the marking points (the answer key does not state them). */
  suggestedSplit: boolean;
  questionPage: number | null;
  answerPage: number | null;
}

/** A draft from the AI's reading of the question paper and answer key, with notes keyed by question key. */
export function draftFromImport(imp: AssessmentImport): { draft: AssessmentDraft; notes: Record<string, ImportNote> } {
  const notes: Record<string, ImportNote> = {};
  const questions = imp.questions.map((q): QuestionDraft => {
    const key = newKey();
    notes[key] = { issues: q.issues, suggestedSplit: q.criteriaSource === 'suggested', questionPage: q.questionPage, answerPage: q.answerPage };
    return {
      key,
      type: 'written',
      correctOption: '',
      label: q.label,
      text: q.text,
      maxMarks: q.maxMarks === null ? '' : String(q.maxMarks),
      modelAnswer: q.modelAnswer,
      gradingNotes: q.gradingNotes,
      criteria: q.criteria.length > 0 ? q.criteria.map((c) => ({ key: newKey(), description: c.description, marks: String(c.marks) })) : [emptyCriterion()],
    };
  });
  return {
    draft: { title: imp.title, subject: imp.subject, description: '', answerLanguage: 'en', questions: questions.length > 0 ? questions : [emptyQuestion()] },
    notes,
  };
}

/** Questions the teacher should look at before saving: an issue, or marks the AI split itself. */
export function needsAttention(note: ImportNote | undefined): boolean {
  return Boolean(note && (note.issues.length > 0 || note.suggestedSplit));
}

/** Copy of a question as a brand-new one (no server ids, next free number). */
export function duplicateQuestion(q: QuestionDraft, existing: Pick<QuestionDraft, 'label'>[]): QuestionDraft {
  return {
    key: newKey(),
    type: q.type,
    correctOption: q.correctOption,
    label: nextQuestionLabel(existing),
    text: q.text,
    maxMarks: q.maxMarks,
    modelAnswer: q.modelAnswer,
    gradingNotes: q.gradingNotes,
    criteria: q.criteria.map((c) => ({ key: newKey(), description: c.description, marks: c.marks })),
  };
}

/** Parse a marks field. Returns null for empty or non-numeric text. */
export function parseMarks(text: string): number | null {
  const t = text.trim();
  if (t === '') return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

export function criteriaTotal(q: QuestionDraft): number {
  return sumMarks(q.criteria.map((c) => parseMarks(c.marks) ?? 0));
}

export function draftTotalMarks(d: AssessmentDraft): number {
  return sumMarks(d.questions.map((q) => parseMarks(q.maxMarks) ?? 0));
}

export interface MarksBalance {
  total: number;
  max: number | null;
  /** True when a maximum is set and criteria add up to it exactly. */
  balanced: boolean;
  /** max − total; positive means marks are still unallocated. */
  remaining: number | null;
}

export function marksBalance(q: QuestionDraft): MarksBalance {
  const total = criteriaTotal(q);
  const max = parseMarks(q.maxMarks);
  return {
    total,
    max,
    balanced: max !== null && max > 0 && total === max,
    remaining: max === null ? null : sumMarks([max, -total]),
  };
}

/** Stable text form of a draft for "has anything changed?" checks. */
export function draftSnapshot(d: AssessmentDraft): string {
  return JSON.stringify(d, (k, v: unknown) => (k === 'key' ? undefined : v));
}

export interface DraftValidation {
  input: AssessmentInput | null;
  errors: FieldErrors;
}

function toInputCandidate(d: AssessmentDraft): unknown {
  return {
    title: d.title,
    subject: d.subject,
    description: d.description,
    answerLanguage: d.answerLanguage,
    questions: d.questions.map((q) => {
      const maxMarks = parseMarks(q.maxMarks) ?? undefined;
      const base = { ...(q.id ? { id: q.id } : {}), type: q.type, label: q.label, text: q.text, maxMarks, gradingNotes: q.gradingNotes };
      if (q.type === 'mcq') {
        // One right answer earns the full marks; the answer key defaults to the correct option.
        const option = q.correctOption.trim();
        return {
          ...base,
          correctOption: option,
          modelAnswer: q.modelAnswer.trim() || (option ? `Correct option: ${option}` : ''),
          criteria: [{ ...(q.criteria[0]?.id ? { id: q.criteria[0].id } : {}), description: 'Chose the correct option', marks: maxMarks }],
        };
      }
      return {
        ...base,
        correctOption: '',
        modelAnswer: q.modelAnswer,
        criteria: q.criteria.map((c) => ({
          ...(c.id ? { id: c.id } : {}),
          description: c.description,
          marks: parseMarks(c.marks) ?? undefined,
        })),
      };
    }),
  };
}

/**
 * Validate a draft with the shared schema. Errors are keyed by dotted path, e.g.
 * `questions.0.criteria.1.marks`; a mismatch between criteria and the maximum is
 * reported at `questions.0.criteria`.
 */
export function validateDraft(d: AssessmentDraft): DraftValidation {
  const errors: FieldErrors = {};
  const set = (path: string, message: string): void => {
    if (!(path in errors)) errors[path] = message;
  };

  const result = AssessmentInputSchema.safeParse(toInputCandidate(d));
  if (!result.success) {
    for (const issue of result.error.issues) set(issue.path.join('.'), issue.message);
  }

  d.questions.forEach((q, qi) => {
    if (parseMarks(q.maxMarks) === null) {
      errors[`questions.${qi}.maxMarks`] = q.maxMarks.trim() === '' ? 'Enter the maximum marks' : 'Enter a number';
    }
    if (q.type !== 'mcq') q.criteria.forEach((c, ci) => {
      if (parseMarks(c.marks) === null) {
        errors[`questions.${qi}.criteria.${ci}.marks`] = c.marks.trim() === '' ? 'Enter marks' : 'Enter a number';
      }
    });
  });

  const seen = new Set<string>();
  d.questions.forEach((q, qi) => {
    const label = q.label.trim().toLowerCase();
    if (!label) return;
    if (seen.has(label)) errors[`questions.${qi}.label`] = 'Question numbers must be unique';
    seen.add(label);
  });

  if (Object.keys(errors).length > 0 || !result.success) return { input: null, errors };
  return { input: result.data, errors };
}
