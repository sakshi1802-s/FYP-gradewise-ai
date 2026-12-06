import { PIPELINE_STAGE_LABELS, type PipelineStep } from '@gradewise/shared';
import { clsx } from 'clsx';
import { Workflow } from 'lucide-react';
import { Badge, type BadgeTone } from '@/components/ui/Badge';

const TONE: Record<PipelineStep['status'], BadgeTone> = {
  ok: 'ok',
  fallback: 'warn',
  skipped: 'neutral',
  failed: 'danger',
};
const STATUS: Record<PipelineStep['status'], string> = {
  ok: 'done',
  fallback: 'fallback',
  skipped: 'skipped',
  failed: 'failed',
};

/** Which tool acted at each pipeline stage for this paper, how long it took and what it produced. */
export function PipelineTrace({ steps }: { steps: PipelineStep[] }) {
  if (steps.length === 0) return null;
  const total = steps.reduce((ms, s) => ms + (s.ms ?? 0), 0);
  return (
    <details className="group mt-2 rounded-lg border border-line text-xs">
      <summary className="flex cursor-pointer list-none items-center gap-1.5 px-3 py-2 font-medium text-fg-muted hover:text-fg">
        <Workflow className="size-3.5 text-accent" aria-hidden />
        How this paper was processed
        <span className="font-normal text-fg-subtle">
          · {steps.length} steps
          {total > 0 && `, ${(total / 1000).toFixed(1)} s`}
        </span>
        <span className="ml-auto text-fg-subtle group-open:hidden">Show</span>
        <span className="ml-auto hidden text-fg-subtle group-open:inline">Hide</span>
      </summary>
      <ol className="border-t border-line">
        {steps.map((s, i) => (
          <li key={i} className={clsx('grid grid-cols-[6.5rem_1fr] gap-x-3 px-3 py-2', i > 0 && 'border-t border-line/70')}>
            <span className="font-medium text-fg">{PIPELINE_STAGE_LABELS[s.stage]}</span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <code className="rounded bg-sunken px-1 py-0.5 text-[11px] text-fg">{s.tool}</code>
                <Badge tone={TONE[s.status]}>{STATUS[s.status]}</Badge>
                {s.ms !== null && <span className="text-fg-subtle tabular-nums">{s.ms < 1000 ? `${s.ms} ms` : `${(s.ms / 1000).toFixed(1)} s`}</span>}
              </div>
              {s.detail && <p className="mt-0.5 text-fg-muted">{s.detail}</p>}
            </div>
          </li>
        ))}
      </ol>
    </details>
  );
}
