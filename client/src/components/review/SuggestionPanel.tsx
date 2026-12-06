import { clsx } from 'clsx';
import { Check, CircleAlert, Sparkles } from 'lucide-react';
import type { Evaluation, Question } from '@gradewise/shared';
import { MockBadge, VerdictBadge } from '@/components/domain/badges';
import { MemoryPanel } from '@/components/review/MemoryPanel';
import { formatMarks } from '@/lib/format';

export function SuggestionPanel({
  evaluation: ev,
  question,
  activeQuote,
  onQuote,
}: {
  evaluation: Evaluation;
  question: Question | undefined;
  activeQuote: string | null;
  onQuote: (quote: string | null) => void;
}) {
  const { ai } = ev;
  const describe = (criterionId: string): string => question?.criteria.find((c) => c.id === criterionId)?.description ?? 'Criterion';

  return (
    <section aria-label="AI suggestion" className="rounded-lg border border-line">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-sunken/60 px-3 py-2.5">
        <h3 className="flex items-center gap-1.5 text-sm font-semibold text-fg">
          <Sparkles className="size-4 text-accent" aria-hidden />
          {ai.provider === 'rules' ? 'Answer-key match' : 'AI suggestion'}
          <span className="font-normal text-fg-subtle">(not final)</span>
        </h3>
        <div className="flex items-center gap-2">
          {ai.isMock && <MockBadge />}
          <p className="text-sm tabular-nums text-fg-muted">
            Suggested{' '}
            <span className="text-lg font-semibold text-fg">{formatMarks(ai.suggestedMarks)}</span> / {formatMarks(ev.maxMarks)}
          </p>
        </div>
      </div>

      {ai.isMock && (
        <p role="note" className="border-b border-warn-line bg-warn-soft px-3 py-2 text-xs text-warn">
          Mock data: this suggestion was produced by a placeholder provider, not by reading the answer. Do not rely on it.
        </p>
      )}

      {ai.status === 'failed' ? (
        <div role="alert" className="m-3 rounded-lg border border-danger-line bg-danger-soft p-3 text-sm text-danger">
          <p className="flex items-center gap-1.5 font-semibold">
            <CircleAlert className="size-4" aria-hidden />
            {ai.provider === 'system' ? 'No marks suggested' : 'The AI could not evaluate this answer'}
          </p>
          <p className="mt-1 text-fg-muted">{ai.error ?? 'No reason was given.'}</p>
          <p className="mt-1 text-fg-muted">There is no suggestion to approve. Look at the scan and use Edit marks to record your own marks.</p>
        </div>
      ) : (
        <>
          <ul className="divide-y divide-line">
            {ai.criteria.map((c) => (
              <li key={c.criterionId} className="px-3 py-3">
                <div className="flex items-start justify-between gap-3">
                  <p className="text-sm font-medium text-fg">{describe(c.criterionId)}</p>
                  <p className="shrink-0 text-sm font-semibold tabular-nums text-fg">
                    {formatMarks(c.awardedMarks)} <span className="font-normal text-fg-subtle">/ {formatMarks(c.maxMarks)}</span>
                  </p>
                </div>
                <div className="mt-1.5">
                  <VerdictBadge verdict={c.verdict} />
                </div>
                {c.explanation && <p className="mt-2 text-sm text-fg-muted">{c.explanation}</p>}
                {c.evidence.length > 0 && (
                  <ul className="mt-2 space-y-1.5" aria-label="Evidence quoted from the answer">
                    {c.evidence.map((e, i) => {
                      const active = activeQuote === e.quote;
                      return (
                        <li key={i}>
                          {e.verified ? (
                            <button
                              type="button"
                              aria-pressed={active}
                              onClick={() => onQuote(active ? null : e.quote)}
                              className={clsx(
                                'flex w-full items-start gap-2 rounded-md border px-2 py-1.5 text-left text-sm transition-colors',
                                active ? 'border-accent bg-accent-soft' : 'border-line hover:bg-sunken',
                              )}
                            >
                              <Check className="mt-0.5 size-4 shrink-0 text-ok" aria-hidden />
                              <span className="min-w-0">
                                <span className="font-mono text-[13px] break-words text-fg">"{e.quote}"</span>
                                <span className="mt-0.5 block text-xs text-ok">Found in the answer. Click to highlight.</span>
                              </span>
                            </button>
                          ) : (
                            <div className="flex items-start gap-2 rounded-md border border-warn-line bg-warn-soft px-2 py-1.5 text-sm">
                              <CircleAlert className="mt-0.5 size-4 shrink-0 text-warn" aria-hidden />
                              <span className="min-w-0">
                                <span className="font-mono text-[13px] break-words text-fg-muted line-through decoration-warn">"{e.quote}"</span>
                                <span className="mt-0.5 block text-xs font-medium text-warn">Not found in the answer. Do not treat this as evidence.</span>
                              </span>
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
                {c.evidence.length === 0 && c.awardedMarks > 0 && <p className="mt-2 text-xs font-medium text-warn">Marks suggested without any quoted evidence.</p>}
              </li>
            ))}
          </ul>
          {ai.summary && (
            <div className="border-t border-line px-3 py-3">
              <p className="text-xs font-medium tracking-wide text-fg-subtle uppercase">AI summary</p>
              <p className="mt-1 text-sm text-fg-muted">{ai.summary}</p>
            </div>
          )}
        </>
      )}

      <MemoryPanel memory={ai.memory} maxMarks={ev.maxMarks} />

      <div className="border-t border-line bg-sunken/40 px-3 py-2 text-xs text-fg-subtle">
        {ai.selfReportedConfidence && (
          <p>
            AI self-reported confidence (uncalibrated): <span className="font-medium text-fg-muted">{ai.selfReportedConfidence}</span>. This is the model's own statement, not a measured probability.
          </p>
        )}
        {ai.runMarks.length > 1 && (
          <p className="tabular-nums">Repeated grading runs suggested: {ai.runMarks.map((m) => formatMarks(m)).join(', ')}.</p>
        )}
        <p>
          {ai.provider} / {ai.model} · prompt {ai.promptVersion}
          {ai.runs && ai.runs.length > 0 && (
            <span className="tabular-nums">
              {' '}
              · runs:{' '}
              {ai.runs.map((r, i) => `${i + 1}) ${r.modelVersion ?? r.model} at temperature ${r.temperature}${r.ok ? '' : ' (no valid output)'}`).join('; ')}
            </span>
          )}
        </p>
      </div>
    </section>
  );
}
