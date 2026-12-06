import type { AuditAction, DecisionStatus, ReviewLevel, SubmissionStatus } from '@gradewise/shared';

/** Marks as shown to teachers: no trailing zeros ("3", "3.5"). */
export function formatMarks(n: number | null | undefined): string {
  if (n === null || n === undefined || Number.isNaN(n)) return '—';
  return String(Math.round(n * 100) / 100);
}

export function formatMarksOf(marks: number | null | undefined, max: number): string {
  return `${formatMarks(marks)} / ${formatMarks(max)}`;
}

/** A 0–1 share rendered as a percentage. */
export function formatShare(share: number | null | undefined, digits = 0): string {
  if (share === null || share === undefined || Number.isNaN(share)) return '—';
  return `${(share * 100).toFixed(digits)}%`;
}

/** A value already expressed on a 0–100 scale. */
export function formatPercent(pct: number | null | undefined, digits = 1): string {
  if (pct === null || pct === undefined || Number.isNaN(pct)) return '—';
  return `${Number(pct.toFixed(digits))}%`;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(d);
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(d);
}

export function timeAgo(iso: string, now: number = Date.now()): string {
  const diff = Math.max(0, now - new Date(iso).getTime());
  const s = Math.round(diff / 1000);
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  if (d < 30) return `${d} day${d === 1 ? '' : 's'} ago`;
  return formatDate(iso);
}

export function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return '—';
  if (seconds < 60) return `${Math.round(seconds)} s`;
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return `${m} min ${s} s`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function pluralize(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

export const STATUS_LABELS: Record<SubmissionStatus, string> = {
  uploaded: 'Uploaded',
  queued: 'Queued',
  extracting: 'Reading handwriting',
  grading: 'Grading',
  needs_review: 'Needs review',
  finalized: 'Finalized',
  failed: 'Failed',
};

export const LEVEL_LABELS: Record<ReviewLevel, string> = {
  required: 'Required',
  recommended: 'Recommended',
  routine: 'Routine',
};

export const LEVEL_HINTS: Record<ReviewLevel, string> = {
  required: 'The AI could not give a trustworthy suggestion. A teacher must look at this.',
  recommended: 'Something about this answer is uncertain. A careful look is advised.',
  routine: 'No uncertainty flags. Still a suggestion until you approve it.',
};

export const DECISION_LABELS: Record<DecisionStatus, string> = {
  pending: 'Pending',
  approved: 'Approved',
  edited: 'Edited',
  rejected: 'Rejected',
};

export const AUDIT_ACTION_LABELS: Record<AuditAction, string> = {
  'assessment.created': 'Assessment created',
  'assessment.updated': 'Assessment updated',
  'assessment.deleted': 'Assessment deleted',
  'submission.uploaded': 'Paper uploaded',
  'submission.updated': 'Student details changed',
  'submission.reprocessed': 'Paper reprocessed',
  'submission.deleted': 'Paper deleted',
  'evaluation.approved': 'Suggestion approved',
  'evaluation.edited': 'Marks edited',
  'evaluation.rejected': 'Suggestion rejected',
  'evaluation.reopened': 'Decision reopened',
  'evaluation.answer_corrected': 'Answer text corrected',
  'evaluation.bulk_approved': 'Routine suggestions approved in bulk',
  'results.exported': 'Results exported',
  'student.updated': 'Student record updated',
};

export function studentLabel(name: string, id: string): string {
  return id ? `${name} (${id})` : name;
}
