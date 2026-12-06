import type { MemoryContext } from '@gradewise/shared';
import { Database } from 'lucide-react';
import { formatMarks, formatMarksOf, formatShare } from '@/lib/format';

/**
 * Grading memory (stage 4b): the answers to this question that the teacher has already marked and
 * that are closest in meaning to this one, retrieved from the vector store. They were shown to the AI
 * as calibration examples, and when several are very close their marks give an independent estimate.
 */
export function MemoryPanel({ memory, maxMarks }: { memory: MemoryContext | null | undefined; maxMarks: number }) {
  if (!memory) return null;
  const { neighbours } = memory;
  return (
    <section aria-label="Grading memory" className="border-t border-line px-3 py-3">
      <p className="flex items-center gap-1.5 text-xs font-medium tracking-wide text-fg-subtle uppercase">
        <Database className="size-3.5" aria-hidden />
        Grading memory: similar answers you marked
      </p>
      {neighbours.length === 0 ? (
        <p className="mt-1 text-sm text-fg-muted">None yet. Each answer you decide on is stored here, so later papers are graded against your own marking.</p>
      ) : (
        <>
          {memory.estimate !== null && (
            <p className="mt-1 text-sm text-fg-muted">
              The closest answers you marked suggest about{' '}
              <span className="font-semibold text-fg tabular-nums">{formatMarksOf(memory.estimate, maxMarks)}</span>.
            </p>
          )}
          <ul className="mt-2 space-y-1.5">
            {neighbours.map((n) => (
              <li key={n.evaluationId} className="rounded-md border border-line px-2 py-1.5 text-sm">
                <div className="flex items-center justify-between gap-2 text-xs text-fg-subtle">
                  <span>
                    {n.studentLabel || 'A student'} · {formatShare(n.similarity)} similar
                  </span>
                  <span className="font-medium text-fg tabular-nums">
                    you gave {formatMarks(n.marks)} / {formatMarks(n.maxMarks)}
                  </span>
                </div>
                <p className="mt-0.5 line-clamp-2 font-mono text-[13px] break-words text-fg-muted">"{n.text}"</p>
                {n.note && <p className="mt-0.5 text-xs text-fg-subtle">Your note: {n.note}</p>}
              </li>
            ))}
          </ul>
        </>
      )}
      <p className="mt-2 text-xs text-fg-subtle">
        {memory.usedInPrompt ? 'Given to the AI as marking examples. ' : ''}
        {memory.referenceSimilarity !== null && <>Similarity to the answer key {formatShare(memory.referenceSimilarity)}. </>}
        Embeddings {memory.embeddingModel} · {memory.store}
      </p>
    </section>
  );
}
