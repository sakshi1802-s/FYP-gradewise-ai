import { TriangleAlert } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { Extraction, Submission } from '@gradewise/shared';
import { MockBadge, SubmissionStatusBadge } from '@/components/domain/badges';
import { PipelineTrace } from '@/components/review/PipelineTrace';
import { ProgressBar } from '@/components/ui/ProgressBar';
import { formatMarks } from '@/lib/format';

export function StudentHeader({ submission: s, extraction }: { submission: Submission; extraction: Extraction | null }) {
  const detected = [extraction?.detectedStudentName, extraction?.detectedStudentId].filter(Boolean).join(' / ');
  return (
    <div className="border-b border-line px-4 pt-3 pb-3">
      <Link to={`/assessments/${s.assessmentId}?tab=papers`} className="text-xs text-fg-muted hover:text-fg">
        ← Back to papers
      </Link>
      <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h1 className="truncate text-lg leading-tight font-semibold text-fg">{s.studentName || 'Unnamed student'}</h1>
          <p className="text-xs text-fg-subtle">{s.studentId ? `ID ${s.studentId}` : 'No student ID recorded'}</p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {extraction?.isMock && <MockBadge />}
          <SubmissionStatusBadge status={s.status} />
        </div>
      </div>

      {s.identityMismatch && (
        <p role="alert" className="mt-2 flex items-start gap-2 rounded-lg border border-warn-line bg-warn-soft px-3 py-2 text-xs text-warn">
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span>
            The name or ID on the paper{detected ? ` (${detected})` : ''} does not match the recorded student. Check the scan before approving, and correct the details on the Papers tab if
            needed.
          </span>
        </p>
      )}

      <div className="mt-3 flex items-center gap-3">
        <ProgressBar className="flex-1" value={s.progress.decided} max={s.progress.questionsTotal} label="Questions decided on this paper" tone="ok" />
        <p className="shrink-0 text-xs text-fg-muted tabular-nums">
          {s.progress.decided} / {s.progress.questionsTotal} decided
        </p>
      </div>
      <p className="mt-1 text-xs text-fg-muted tabular-nums">
        {s.finalTotal !== null ? (
          <>
            <span className="font-semibold text-fg">Final total {formatMarks(s.finalTotal)}</span> / {formatMarks(s.maxTotal)}
          </>
        ) : (
          <>
            Final total pending
            {s.suggestedTotal !== null && <> · AI-suggested total {formatMarks(s.suggestedTotal)} / {formatMarks(s.maxTotal)} (not final)</>}
          </>
        )}
      </p>
      <PipelineTrace steps={s.pipeline ?? []} />
    </div>
  );
}
