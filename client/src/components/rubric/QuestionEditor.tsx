import { clsx } from 'clsx';
import { ArrowDown, ArrowUp, CircleAlert, CircleCheck, Copy, ListChecks, Plus, Sparkles, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { Button, IconButton } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Input, Textarea } from '@/components/ui/Field';
import { formatMarks } from '@/lib/format';
import { emptyCriterion, marksBalance, needsAttention } from '@/lib/rubric';
import type { CriterionDraft, FieldErrors, ImportNote, QuestionDraft } from '@/lib/rubric';

export function MarksBalanceNote({ question, error }: { question: QuestionDraft; error?: string | undefined }) {
  const b = marksBalance(question);
  if (error) {
    return (
      <p role="alert" className="flex items-center gap-1.5 text-sm font-medium text-danger">
        <CircleAlert className="size-4 shrink-0" aria-hidden />
        {error}. Criteria total {formatMarks(b.total)}
        {b.max !== null && <> of {formatMarks(b.max)}</>}.
      </p>
    );
  }
  if (b.max === null || b.max <= 0) {
    return <p className="text-sm text-fg-muted tabular-nums">Criteria total {formatMarks(b.total)}. Set the maximum marks above.</p>;
  }
  if (b.balanced) {
    return (
      <p className="flex items-center gap-1.5 text-sm font-medium text-ok tabular-nums">
        <CircleCheck className="size-4 shrink-0" aria-hidden />
        Criteria add up to {formatMarks(b.max)} marks
      </p>
    );
  }
  const remaining = b.remaining ?? 0;
  return (
    <p className="flex items-center gap-1.5 text-sm font-medium text-warn tabular-nums">
      <CircleAlert className="size-4 shrink-0" aria-hidden />
      Criteria total {formatMarks(b.total)} of {formatMarks(b.max)}:{' '}
      {remaining > 0 ? `${formatMarks(remaining)} marks still to allocate` : `${formatMarks(-remaining)} marks over`}
    </p>
  );
}

/** What the AI was unsure about when it read this question from the papers. */
function ImportNotice({ note }: { note: ImportNote }) {
  const pages = [note.questionPage && `question paper p. ${note.questionPage}`, note.answerPage && `answer key p. ${note.answerPage}`].filter(Boolean).join(' · ');
  if (!needsAttention(note)) {
    return (
      <p className="flex items-center gap-1.5 text-xs text-fg-subtle">
        <Sparkles className="size-3.5" aria-hidden />
        Read by AI from the papers{pages && ` (${pages})`}. Check it against them.
      </p>
    );
  }
  return (
    <div role="note" className="rounded-lg border border-warn-line bg-warn-soft px-3 py-2.5 text-sm text-fg">
      <p className="flex flex-wrap items-center gap-2 font-medium text-warn">
        <CircleAlert className="size-4 shrink-0" aria-hidden />
        Check this question
        {note.suggestedSplit && <Badge tone="warn">Marks split suggested by AI</Badge>}
        {pages && <span className="text-xs font-normal text-fg-muted">{pages}</span>}
      </p>
      <ul className="mt-1.5 list-disc space-y-0.5 pl-6 text-fg-muted">
        {note.suggestedSplit && <li>The answer key does not say how the marks are split, so the AI proposed the marking points below. Make sure they match how you mark.</li>}
        {note.issues.map((issue) => (
          <li key={issue}>{issue}</li>
        ))}
      </ul>
    </div>
  );
}

export function QuestionEditor({
  index,
  count,
  question,
  errors,
  note,
  onChange,
  onRemove,
  onDuplicate,
  onMove,
}: {
  index: number;
  count: number;
  question: QuestionDraft;
  errors: FieldErrors;
  /** Present for questions read from uploaded papers. */
  note?: ImportNote | undefined;
  onChange: (next: QuestionDraft) => void;
  onRemove: () => void;
  onDuplicate: () => void;
  onMove: (direction: -1 | 1) => void;
}) {
  const p = `questions.${index}`;
  const set = <K extends keyof QuestionDraft>(key: K, value: QuestionDraft[K]): void => onChange({ ...question, [key]: value });
  const setCriterion = (ci: number, patch: Partial<CriterionDraft>): void =>
    set(
      'criteria',
      question.criteria.map((c, i) => (i === ci ? { ...c, ...patch } : c)),
    );

  return (
    <Card aria-label={`Question ${question.label || index + 1}`}>
      <div className="flex flex-wrap items-end gap-3 border-b border-line px-5 py-4">
        <Input
          label="Question no."
          wrapperClassName="w-24"
          value={question.label}
          error={errors[`${p}.label`]}
          maxLength={12}
          onChange={(e) => set('label', e.target.value)}
        />
        <Input
          label="Max marks"
          wrapperClassName="w-28"
          type="number"
          inputMode="decimal"
          min={0}
          step={0.5}
          value={question.maxMarks}
          error={errors[`${p}.maxMarks`]}
          onChange={(e) => set('maxMarks', e.target.value)}
        />
        <div role="radiogroup" aria-label="Question type" className="mb-0.5 inline-flex rounded-md border border-line bg-sunken p-0.5 text-sm">
          {(['written', 'mcq'] as const).map((t) => (
            <button
              key={t}
              type="button"
              role="radio"
              aria-checked={question.type === t}
              onClick={() => set('type', t)}
              className={clsx('rounded px-3 py-1.5 font-medium transition-colors', question.type === t ? 'bg-surface text-fg shadow-sm' : 'text-fg-muted hover:text-fg')}
            >
              {t === 'written' ? 'Written answer' : 'Multiple choice'}
            </button>
          ))}
        </div>
        {question.type === 'mcq' && (
          <Input
            label="Correct option"
            wrapperClassName="w-32"
            placeholder="e.g. B"
            maxLength={20}
            value={question.correctOption}
            error={errors[`${p}.correctOption`]}
            onChange={(e) => set('correctOption', e.target.value)}
          />
        )}
        <div className="ml-auto flex items-center gap-1 pb-1">
          <IconButton label="Move question up" disabled={index === 0} onClick={() => onMove(-1)}>
            <ArrowUp className="size-4" aria-hidden />
          </IconButton>
          <IconButton label="Move question down" disabled={index === count - 1} onClick={() => onMove(1)}>
            <ArrowDown className="size-4" aria-hidden />
          </IconButton>
          <IconButton label="Duplicate question" onClick={onDuplicate}>
            <Copy className="size-4" aria-hidden />
          </IconButton>
          <IconButton label="Remove question" disabled={count === 1} onClick={onRemove} className="hover:bg-danger-soft hover:text-danger">
            <Trash2 className="size-4" aria-hidden />
          </IconButton>
        </div>
      </div>

      <div className="space-y-4 p-5">
        {note && <ImportNotice note={note} />}
        <Textarea label="Question" value={question.text} error={errors[`${p}.text`]} onChange={(e) => set('text', e.target.value)} />
        <Textarea
          label={question.type === 'mcq' ? 'Answer key (optional)' : 'Answer key'}
          hint={question.type === 'mcq' ? 'Optional: the text of the correct option, shown to you on the review screen.' : "The model answer the AI compares each student's response against."}
          rows={question.type === 'mcq' ? 2 : 4}
          value={question.modelAnswer}
          error={errors[`${p}.modelAnswer`]}
          onChange={(e) => set('modelAnswer', e.target.value)}
        />
        {question.type === 'written' && (
          <Textarea
          label="Grading notes (optional)"
          hint='Extra instructions for the grader, for example "accept any two valid examples".'
          rows={2}
          value={question.gradingNotes}
          error={errors[`${p}.gradingNotes`]}
          onChange={(e) => set('gradingNotes', e.target.value)}
          />
        )}

        {question.type === 'mcq' ? (
          <p className="flex items-start gap-2 rounded-lg border border-line bg-sunken/60 px-3 py-2.5 text-sm text-fg-muted">
            <ListChecks className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden />
            <span>
              Graded by matching the option the student wrote with the correct option: full marks or zero, no AI model involved. If the option cannot be read clearly, the answer
              comes to you for review instead of being marked wrong.
            </span>
          </p>
        ) : (
        <fieldset>
          <legend className="mb-2 text-sm font-medium text-fg">Marking criteria</legend>
          <ul className="space-y-2">
            {question.criteria.map((c, ci) => (
              <li key={c.key} className="flex items-start gap-2">
                <Input
                  hideLabel
                  label={`Criterion ${ci + 1} description`}
                  wrapperClassName="min-w-0 flex-1"
                  placeholder="What the student must show to earn these marks"
                  value={c.description}
                  error={errors[`${p}.criteria.${ci}.description`]}
                  onChange={(e) => setCriterion(ci, { description: e.target.value })}
                />
                <Input
                  hideLabel
                  label={`Criterion ${ci + 1} marks`}
                  wrapperClassName="w-24 shrink-0"
                  type="number"
                  inputMode="decimal"
                  min={0}
                  step={0.5}
                  placeholder="Marks"
                  value={c.marks}
                  error={errors[`${p}.criteria.${ci}.marks`]}
                  onChange={(e) => setCriterion(ci, { marks: e.target.value })}
                />
                <IconButton
                  label={`Remove criterion ${ci + 1}`}
                  disabled={question.criteria.length === 1}
                  className="mt-1 hover:bg-danger-soft hover:text-danger"
                  onClick={() =>
                    set(
                      'criteria',
                      question.criteria.filter((_, i) => i !== ci),
                    )
                  }
                >
                  <Trash2 className="size-4" aria-hidden />
                </IconButton>
              </li>
            ))}
          </ul>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
            <Button size="sm" icon={<Plus className="size-4" aria-hidden />} onClick={() => set('criteria', [...question.criteria, emptyCriterion()])}>
              Add criterion
            </Button>
            <MarksBalanceNote question={question} error={errors[`${p}.criteria`]} />
          </div>
        </fieldset>
        )}
      </div>
    </Card>
  );
}
