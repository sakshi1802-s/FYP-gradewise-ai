import type {
  AiSuggestion,
  AuditAction,
  PipelineStep,
  DecisionStatus,
  Extraction,
  PageRef,
  ReviewLevel,
  ReviewReason,
  ReviewSignals,
  SubmissionStatus,
} from '@gradewise/shared';
import { type HydratedDocument, model, Schema, type Types } from 'mongoose';

/* ------------------------------------------------------------------ User */

export interface IUser {
  name: string;
  email: string;
  passwordHash: string;
  role: 'teacher';
  createdAt: Date;
  updatedAt: Date;
}
const userSchema = new Schema<IUser>(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: true },
    role: { type: String, enum: ['teacher'], default: 'teacher' },
  },
  { timestamps: true },
);
export const User = model<IUser>('User', userSchema);
export type UserDoc = HydratedDocument<IUser>;

/* ------------------------------------------------------------ Assessment */

export interface ICriterion {
  _id: Types.ObjectId;
  description: string;
  marks: number;
}
export interface IQuestion {
  _id: Types.ObjectId;
  /** 'written' (AI rubric grading) or 'mcq' (option compared with correctOption by code). */
  type: 'written' | 'mcq';
  correctOption: string;
  label: string;
  text: string;
  maxMarks: number;
  modelAnswer: string;
  gradingNotes: string;
  criteria: ICriterion[];
}
export interface IAssessment {
  owner: Types.ObjectId;
  title: string;
  subject: string;
  description: string;
  /** Language of the students' answers (see AnswerLanguageSchema); 'en' for older assessments. */
  answerLanguage: 'en' | 'mixed' | 'hi' | 'mr' | 'gu';
  questions: IQuestion[];
  createdAt: Date;
  updatedAt: Date;
}
const criterionSchema = new Schema<ICriterion>({
  description: { type: String, required: true },
  marks: { type: Number, required: true, min: 0 },
});
const questionSchema = new Schema<IQuestion>({
  type: { type: String, enum: ['written', 'mcq'], default: 'written' },
  correctOption: { type: String, default: '' },
  label: { type: String, required: true },
  text: { type: String, required: true },
  maxMarks: { type: Number, required: true, min: 0 },
  modelAnswer: { type: String, required: true },
  gradingNotes: { type: String, default: '' },
  criteria: { type: [criterionSchema], default: [] },
});
const assessmentSchema = new Schema<IAssessment>(
  {
    owner: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    title: { type: String, required: true },
    subject: { type: String, default: '' },
    description: { type: String, default: '' },
    answerLanguage: { type: String, enum: ['en', 'mixed', 'hi', 'mr', 'gu'], default: 'en' },
    questions: { type: [questionSchema], default: [] },
  },
  { timestamps: true },
);
export const Assessment = model<IAssessment>('Assessment', assessmentSchema);
export type AssessmentDoc = HydratedDocument<IAssessment>;

/* ------------------------------------------------------------ Submission */

export interface IStoredFile {
  storageKey: string;
  originalName: string;
  mimeType: string;
  size: number;
  sha256: string;
  pageCount: number;
}
export interface ISubmission {
  owner: Types.ObjectId;
  assessment: Types.ObjectId;
  batchId: string;
  studentName: string;
  studentId: string;
  identitySource: 'filename' | 'teacher' | 'detected';
  identityMismatch: boolean;
  files: IStoredFile[];
  pages: PageRef[];
  status: SubmissionStatus;
  error: string | null;
  attempts: number;
  /** Stored output of the document-processing stage (validated against the shared schema). */
  extraction: Extraction | null;
  processedAt: Date | null;
  processingMs: number | null;
  /** While the handwriting recogniser reads this paper: pages read so far (cleared when reading ends). */
  progress: { pagesRead: number; pages: number; waiting: boolean; updatedAt: Date } | null;
  /** Stage-by-stage trace of the last processing run: which tool acted, how long, what came out. */
  pipeline: PipelineStep[];
  createdAt: Date;
  updatedAt: Date;
}
const submissionSchema = new Schema<ISubmission>(
  {
    owner: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    assessment: { type: Schema.Types.ObjectId, ref: 'Assessment', required: true },
    batchId: { type: String, required: true },
    studentName: { type: String, default: '' },
    studentId: { type: String, default: '' },
    identitySource: { type: String, enum: ['filename', 'teacher', 'detected'], default: 'filename' },
    identityMismatch: { type: Boolean, default: false },
    files: {
      type: [
        new Schema<IStoredFile>(
          {
            storageKey: { type: String, required: true },
            originalName: { type: String, required: true },
            mimeType: { type: String, required: true },
            size: { type: Number, required: true },
            sha256: { type: String, required: true },
            pageCount: { type: Number, required: true },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
    pages: { type: [new Schema<PageRef>({ page: Number, fileIndex: Number, pageInFile: Number }, { _id: false })], default: [] },
    status: {
      type: String,
      enum: ['uploaded', 'queued', 'extracting', 'grading', 'needs_review', 'finalized', 'failed'],
      default: 'uploaded',
    },
    error: { type: String, default: null },
    attempts: { type: Number, default: 0 },
    extraction: { type: Schema.Types.Mixed, default: null },
    processedAt: { type: Date, default: null },
    processingMs: { type: Number, default: null },
    progress: { type: Schema.Types.Mixed, default: null },
    pipeline: { type: Schema.Types.Mixed, default: () => [] },
  },
  { timestamps: true, minimize: false },
);
submissionSchema.index({ assessment: 1, createdAt: 1 });
submissionSchema.index({ assessment: 1, 'files.sha256': 1 });
export const Submission = model<ISubmission>('Submission', submissionSchema);
export type SubmissionDoc = HydratedDocument<ISubmission>;

/* ------------------------------------------------------------ Evaluation */

export interface IDecision {
  status: DecisionStatus;
  finalMarks: number | null;
  criteriaMarks: { criterionId: string; marks: number }[];
  comment: string;
  decidedBy: Types.ObjectId | null;
  decidedByName: string | null;
  decidedAt: Date | null;
}
export interface IEvaluation {
  owner: Types.ObjectId;
  assessment: Types.ObjectId;
  submission: Types.ObjectId;
  questionId: Types.ObjectId;
  questionLabel: string;
  /** Position of the question in the assessment, for stable ordering. */
  order: number;
  maxMarks: number;
  ai: AiSuggestion;
  review: { level: ReviewLevel; reasons: ReviewReason[]; signals: ReviewSignals };
  decision: IDecision;
  createdAt: Date;
  updatedAt: Date;
}
const evaluationSchema = new Schema<IEvaluation>(
  {
    owner: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    assessment: { type: Schema.Types.ObjectId, ref: 'Assessment', required: true },
    submission: { type: Schema.Types.ObjectId, ref: 'Submission', required: true },
    questionId: { type: Schema.Types.ObjectId, required: true },
    questionLabel: { type: String, required: true },
    order: { type: Number, default: 0 },
    maxMarks: { type: Number, required: true },
    ai: { type: Schema.Types.Mixed, required: true },
    review: {
      level: { type: String, enum: ['required', 'recommended', 'routine'], required: true },
      reasons: { type: [Schema.Types.Mixed], default: [] },
      signals: { type: Schema.Types.Mixed, required: true },
    },
    decision: {
      status: { type: String, enum: ['pending', 'approved', 'edited', 'rejected'], default: 'pending' },
      finalMarks: { type: Number, default: null },
      criteriaMarks: { type: [new Schema({ criterionId: String, marks: Number }, { _id: false })], default: [] },
      comment: { type: String, default: '' },
      decidedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
      decidedByName: { type: String, default: null },
      decidedAt: { type: Date, default: null },
    },
  },
  { timestamps: true, minimize: false },
);
// One evaluation per (paper, question): re-processing updates it instead of creating a duplicate.
evaluationSchema.index({ submission: 1, questionId: 1 }, { unique: true });
evaluationSchema.index({ assessment: 1, 'decision.status': 1, 'review.level': 1 });
export const Evaluation = model<IEvaluation>('Evaluation', evaluationSchema);
export type EvaluationDoc = HydratedDocument<IEvaluation>;

/* ------------------------------------------------------------------- Job */

export type JobStatus = 'queued' | 'processing' | 'completed' | 'failed';
export interface IJob {
  type: 'process_submission';
  owner: Types.ObjectId;
  assessment: Types.ObjectId;
  submission: Types.ObjectId;
  status: JobStatus;
  attempts: number;
  maxAttempts: number;
  runAfter: Date;
  lockedBy: string | null;
  lockedUntil: Date | null;
  lastError: string | null;
  completedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}
const jobSchema = new Schema<IJob>(
  {
    type: { type: String, enum: ['process_submission'], default: 'process_submission' },
    owner: { type: Schema.Types.ObjectId, required: true },
    assessment: { type: Schema.Types.ObjectId, required: true },
    submission: { type: Schema.Types.ObjectId, required: true },
    status: { type: String, enum: ['queued', 'processing', 'completed', 'failed'], default: 'queued' },
    attempts: { type: Number, default: 0 },
    maxAttempts: { type: Number, default: 4 },
    runAfter: { type: Date, default: () => new Date() },
    lockedBy: { type: String, default: null },
    lockedUntil: { type: Date, default: null },
    lastError: { type: String, default: null },
    completedAt: { type: Date, default: null },
  },
  { timestamps: true },
);
jobSchema.index({ status: 1, runAfter: 1 });
// At most one live job per submission: a double-click or retry cannot create duplicate work.
jobSchema.index(
  { submission: 1 },
  { unique: true, partialFilterExpression: { status: { $in: ['queued', 'processing'] } } },
);
export const Job = model<IJob>('Job', jobSchema);
export type JobDoc = HydratedDocument<IJob>;

/* ------------------------------------------------------------ AuditEvent */

export interface IAuditEvent {
  action: AuditAction;
  actor: Types.ObjectId;
  actorName: string;
  assessment: Types.ObjectId | null;
  submission: Types.ObjectId | null;
  evaluation: Types.ObjectId | null;
  summary: string;
  before: unknown;
  after: unknown;
  at: Date;
}
const auditSchema = new Schema<IAuditEvent>(
  {
    action: { type: String, required: true },
    actor: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    actorName: { type: String, required: true },
    assessment: { type: Schema.Types.ObjectId, default: null },
    submission: { type: Schema.Types.ObjectId, default: null },
    evaluation: { type: Schema.Types.ObjectId, default: null },
    summary: { type: String, required: true },
    before: { type: Schema.Types.Mixed, default: null },
    after: { type: Schema.Types.Mixed, default: null },
    at: { type: Date, default: () => new Date() },
  },
  { minimize: false },
);
auditSchema.index({ assessment: 1, at: -1 });
auditSchema.index({ evaluation: 1, at: -1 });
export const AuditEvent = model<IAuditEvent>('AuditEvent', auditSchema);

/* ------------------------------------------------------- WorkerHeartbeat */

export interface IWorkerHeartbeat {
  workerId: string;
  lastSeenAt: Date;
}
const heartbeatSchema = new Schema<IWorkerHeartbeat>({
  workerId: { type: String, required: true, unique: true },
  lastSeenAt: { type: Date, required: true },
});
// Heartbeats from dead workers disappear on their own.
heartbeatSchema.index({ lastSeenAt: 1 }, { expireAfterSeconds: 3600 });
export const WorkerHeartbeat = model<IWorkerHeartbeat>('WorkerHeartbeat', heartbeatSchema);

/* ------------------------------------------- Handwriting dataset (GradeWise-HW) */

export interface IHtrWriter {
  writerId: string;
  consent: { recorded: boolean; note: string; recordedBy: Types.ObjectId | null; recordedByName: string | null; recordedAt: Date | null };
}
const htrWriterSchema = new Schema<IHtrWriter>(
  {
    writerId: { type: String, required: true, unique: true },
    consent: {
      recorded: { type: Boolean, default: false },
      note: { type: String, default: '' },
      recordedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
      recordedByName: { type: String, default: null },
      recordedAt: { type: Date, default: null },
    },
  },
  { timestamps: true, minimize: false },
);
export const HtrWriter = model<IHtrWriter>('HtrWriter', htrWriterSchema, 'htr_writers');

export interface IHtrPageMeta {
  page: number;
  image: string;
  width: number;
  height: number;
  skewDeg: number;
  lineHeight: number;
}
export interface IHtrDocument {
  docId: string;
  writerId: string;
  source: string;
  segmenter: string;
  pages: IHtrPageMeta[];
}
const htrDocumentSchema = new Schema<IHtrDocument>(
  {
    docId: { type: String, required: true, unique: true },
    writerId: { type: String, required: true, index: true },
    source: { type: String, required: true },
    segmenter: { type: String, default: '' },
    pages: { type: [new Schema<IHtrPageMeta>({ page: Number, image: String, width: Number, height: Number, skewDeg: Number, lineHeight: Number }, { _id: false })], default: [] },
  },
  { timestamps: true },
);
export const HtrDocument = model<IHtrDocument>('HtrDocument', htrDocumentSchema, 'htr_documents');

export interface IHtrLineHistory {
  status: string;
  transcription: string | null;
  flags: string[];
  by: Types.ObjectId;
  byName: string;
  at: Date;
}
export interface IHtrLine {
  lineId: string;
  docId: string;
  writerId: string;
  page: number;
  index: number;
  box: number[];
  segFlags: string[];
  image: string;
  /** Copy of the crop taken at the first human decision; used for training releases. */
  verifiedImage: string | null;
  draft: { text: string; model: string; meanLogprob: number; minProb: number } | null;
  transcription: string | null;
  status: 'pending' | 'approved' | 'rejected' | 'unreadable';
  flags: string[];
  verifiedBy: Types.ObjectId | null;
  verifiedByName: string | null;
  verifiedAt: Date | null;
  draftEdits: number | null;
  history: IHtrLineHistory[];
}
const htrLineSchema = new Schema<IHtrLine>(
  {
    lineId: { type: String, required: true, unique: true },
    docId: { type: String, required: true },
    writerId: { type: String, required: true },
    page: { type: Number, required: true },
    index: { type: Number, required: true },
    box: { type: [Number], required: true },
    segFlags: { type: [String], default: [] },
    image: { type: String, required: true },
    verifiedImage: { type: String, default: null },
    draft: { type: Schema.Types.Mixed, default: null },
    transcription: { type: String, default: null },
    status: { type: String, enum: ['pending', 'approved', 'rejected', 'unreadable'], default: 'pending' },
    flags: { type: [String], default: [] },
    verifiedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    verifiedByName: { type: String, default: null },
    verifiedAt: { type: Date, default: null },
    draftEdits: { type: Number, default: null },
    history: {
      type: [new Schema<IHtrLineHistory>({ status: String, transcription: String, flags: [String], by: Schema.Types.ObjectId, byName: String, at: Date }, { _id: false })],
      default: [],
    },
  },
  { timestamps: true, minimize: false },
);
htrLineSchema.index({ docId: 1, page: 1, index: 1 });
htrLineSchema.index({ writerId: 1, status: 1 });
export const HtrLine = model<IHtrLine>('HtrLine', htrLineSchema, 'htr_lines');

/* ------------------------------------------------------- Grading memory */

/**
 * The vector store behind the grading memory (stage 4). One document per embedded text:
 *  - 'reference':      the teacher's answer key for a question;
 *  - 'teacher_marked': a student's answer together with the marks the teacher finally gave it.
 * Vectors from different embedding models are never compared (`model` is part of every search).
 * In production the same collection is served by a MongoDB Atlas Vector Search index on `embedding`.
 */
export interface IAnswerMemory {
  owner: Types.ObjectId;
  assessment: Types.ObjectId;
  questionId: Types.ObjectId;
  kind: 'reference' | 'teacher_marked';
  /** Source evaluation for 'teacher_marked' entries (one entry per evaluation). */
  evaluation: Types.ObjectId | null;
  submission: Types.ObjectId | null;
  studentLabel: string;
  text: string;
  textHash: string;
  model: string;
  embedding: number[];
  marks: number | null;
  maxMarks: number;
  /** The teacher's comment on the decision, shown to the grader with the example. */
  note: string;
  createdAt: Date;
  updatedAt: Date;
}
const answerMemorySchema = new Schema<IAnswerMemory>(
  {
    owner: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    assessment: { type: Schema.Types.ObjectId, ref: 'Assessment', required: true },
    questionId: { type: Schema.Types.ObjectId, required: true },
    kind: { type: String, enum: ['reference', 'teacher_marked'], required: true },
    evaluation: { type: Schema.Types.ObjectId, ref: 'Evaluation', default: null },
    submission: { type: Schema.Types.ObjectId, ref: 'Submission', default: null },
    studentLabel: { type: String, default: '' },
    text: { type: String, required: true },
    textHash: { type: String, required: true },
    model: { type: String, required: true },
    embedding: { type: [Number], required: true },
    marks: { type: Number, default: null },
    maxMarks: { type: Number, required: true },
    note: { type: String, default: '' },
  },
  { timestamps: true },
);
answerMemorySchema.index({ owner: 1, questionId: 1, kind: 1, model: 1 });
answerMemorySchema.index({ evaluation: 1 }, { unique: true, partialFilterExpression: { kind: 'teacher_marked' } });
export const AnswerMemory = model<IAnswerMemory>('AnswerMemory', answerMemorySchema);

/* ------------------------------------------------------ Student records */

/** The teacher's own notes about a student (identity and marks come from the papers themselves). */
export interface IStudentProfile {
  owner: Types.ObjectId;
  key: string;
  className: string;
  notes: string;
  createdAt: Date;
  updatedAt: Date;
}
const studentProfileSchema = new Schema<IStudentProfile>(
  {
    owner: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    key: { type: String, required: true },
    className: { type: String, default: '' },
    notes: { type: String, default: '' },
  },
  { timestamps: true },
);
studentProfileSchema.index({ owner: 1, key: 1 }, { unique: true });
export const StudentProfile = model<IStudentProfile>('StudentProfile', studentProfileSchema);
