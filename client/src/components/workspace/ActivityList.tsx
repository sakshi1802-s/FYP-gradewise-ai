import { Ban, CircleCheck, Download, FilePlus2, FileX2, History, Pencil, PencilLine, RotateCw, Undo2, UserPen, FileText } from 'lucide-react';
import type { AuditAction, AuditEvent } from '@gradewise/shared';
import { AUDIT_ACTION_LABELS, formatDateTime, timeAgo } from '@/lib/format';

const ICONS: Record<AuditAction, typeof History> = {
  'assessment.created': FileText,
  'assessment.updated': Pencil,
  'assessment.deleted': FileX2,
  'submission.uploaded': FilePlus2,
  'submission.updated': UserPen,
  'submission.reprocessed': RotateCw,
  'submission.deleted': FileX2,
  'evaluation.approved': CircleCheck,
  'evaluation.edited': Pencil,
  'evaluation.rejected': Ban,
  'evaluation.reopened': Undo2,
  'evaluation.answer_corrected': PencilLine,
  'evaluation.bulk_approved': CircleCheck,
  'results.exported': Download,
  'student.updated': UserPen,
};

export function ActivityList({ events, compact = false }: { events: AuditEvent[]; compact?: boolean }) {
  return (
    <ol className="relative">
      {events.map((e, i) => {
        const Icon = ICONS[e.action] ?? History;
        return (
          <li key={e.id} className="relative flex gap-3 pb-4 last:pb-0">
            {i < events.length - 1 && <span aria-hidden className="absolute top-8 bottom-0 left-4 w-px bg-line" />}
            <span className="z-10 flex size-8 shrink-0 items-center justify-center rounded-full border border-line bg-surface text-fg-muted">
              <Icon className="size-4" aria-hidden />
            </span>
            <div className="min-w-0 flex-1 pt-0.5">
              <p className="text-sm text-fg">
                <span className="font-medium">{AUDIT_ACTION_LABELS[e.action] ?? e.action}</span>
                {e.summary && <span className="text-fg-muted"> — {e.summary}</span>}
              </p>
              <p className="text-xs text-fg-subtle">
                {e.actorName} · <time dateTime={e.at} title={formatDateTime(e.at)}>{timeAgo(e.at)}</time>
                {!compact && <span className="ml-1">({formatDateTime(e.at)})</span>}
              </p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
