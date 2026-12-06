import { ClipboardCheck, Database, FileScan, ListOrdered, ShieldCheck, Sparkles, Upload } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { Card, CardHeader } from '@/components/ui/Card';

interface Stage {
  icon: LucideIcon;
  name: string;
  tool: string;
  text: string;
}

const STAGES: Stage[] = [
  {
    icon: Upload,
    name: 'Ingest',
    tool: 'Upload checks + private storage',
    text: 'File type, size and duplicates checked; the original is kept.',
  },
  {
    icon: FileScan,
    name: 'Read',
    tool: 'GradeWise HTR (TrOCR)',
    text: 'Handwriting to text lines, each with a confidence. MCQ lines read as one of the valid options.',
  },
  {
    icon: ListOrdered,
    name: 'Locate',
    tool: 'Question-number parser',
    text: 'Lines assigned to questions by the numbers written on the paper. Nothing guessed.',
  },
  {
    icon: Sparkles,
    name: 'Grade',
    tool: 'Answer key · grading memory · Gemini',
    text: 'MCQs by answer-key match. Written answers by the rubric, with similar answers you marked as examples.',
  },
  {
    icon: ShieldCheck,
    name: 'Verify',
    tool: 'Deterministic checks',
    text: 'Quotes, mark limits, run agreement and memory agreement decide what you must review.',
  },
  {
    icon: ClipboardCheck,
    name: 'Review',
    tool: 'You',
    text: 'Approve, edit or reject. Only your marks are final, and they teach the grading memory.',
  },
];

/** The six pipeline stages and the tool acting at each, for the dashboard. */
export function PipelineCard() {
  return (
    <Card>
      <CardHeader
        title="How a paper is graded"
        description="Six stages, one tool each. Every paper records which tool acted at each stage (open a paper and choose “How this paper was processed”)."
      />
      <ol className="grid gap-px overflow-hidden rounded-b-lg bg-line sm:grid-cols-2 lg:grid-cols-6">
        {STAGES.map((s, i) => (
          <li key={s.name} className="bg-surface p-4">
            <div className="flex items-center gap-2">
              <span className="flex size-6 items-center justify-center rounded-full bg-accent-soft text-xs font-semibold text-accent tabular-nums">
                {i + 1}
              </span>
              <s.icon className="size-4 text-fg-subtle" aria-hidden />
              <span className="text-sm font-semibold text-fg">{s.name}</span>
            </div>
            <p className="mt-2 text-xs font-medium text-fg">{s.tool}</p>
            <p className="mt-1 text-xs text-fg-muted">{s.text}</p>
            {s.name === 'Grade' && (
              <p className="mt-2 inline-flex items-center gap-1 rounded bg-sunken px-1.5 py-0.5 text-[11px] text-fg-muted">
                <Database className="size-3" aria-hidden />
                vector search runs here
              </p>
            )}
          </li>
        ))}
      </ol>
    </Card>
  );
}
