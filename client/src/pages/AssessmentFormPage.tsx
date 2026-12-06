import { CopyPlus, ExternalLink, Lock, Plus, RotateCcw, Sparkles } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useBlocker, useNavigate, useParams } from 'react-router-dom';
import { ANSWER_LANGUAGE_LABELS, AnswerLanguageSchema, htrReadsLanguage } from '@gradewise/shared';
import type { AnswerLanguage, Assessment, AssessmentImport } from '@gradewise/shared';
import { ErrorPanel, PageContainer, PageHeader } from '@/components/layout/common';
import { type ImportedPapers, ImportPapers } from '@/components/rubric/ImportPapers';
import { QuestionEditor } from '@/components/rubric/QuestionEditor';
import { Button, buttonClasses } from '@/components/ui/Button';
import { Badge } from '@/components/ui/Badge';
import { Card, CardBody } from '@/components/ui/Card';
import { ConfirmDialog } from '@/components/ui/Dialog';
import { Input, Select, Textarea } from '@/components/ui/Field';
import { PageSkeleton } from '@/components/ui/Skeleton';
import { validationIssues } from '@/lib/api';
import { formatMarks, pluralize } from '@/lib/format';
import { useAssessment, useCreateAssessment, useDuplicateAssessment, useUpdateAssessment } from '@/lib/queries';
import { toast } from '@/lib/toastStore';
import {
  draftFromAssessment,
  draftFromImport,
  draftSnapshot,
  draftTotalMarks,
  duplicateQuestion,
  emptyDraft,
  emptyQuestion,
  needsAttention,
  validateDraft,
} from '@/lib/rubric';
import type { AssessmentDraft, FieldErrors, ImportNote, QuestionDraft } from '@/lib/rubric';

export function AssessmentFormPage() {
  const { id } = useParams<{ id: string }>();
  const q = useAssessment(id);

  if (id) {
    if (q.isPending) {
      return (
        <PageContainer>
          <PageSkeleton />
        </PageContainer>
      );
    }
    if (q.isError) {
      return (
        <PageContainer>
          <ErrorPanel error={q.error} onRetry={() => void q.refetch()} />
        </PageContainer>
      );
    }
    const assessment = q.data.assessment;
    if (assessment.rubricLocked) return <LockedNotice assessment={assessment} />;
    return <RubricForm key={assessment.id} assessment={assessment} />;
  }
  return <NewAssessment />;
}

interface Imported {
  result: AssessmentImport;
  papers: ImportedPapers;
  draft: AssessmentDraft;
  notes: Record<string, ImportNote>;
}

/** A new assessment is read from the question paper and answer key, then checked by the teacher. */
function NewAssessment() {
  const [imported, setImported] = useState<Imported | null>(null);
  const [round, setRound] = useState(0);
  const [manual, setManual] = useState(false);
  if (manual) return <RubricForm />;
  if (!imported) {
    return (
      <PageContainer>
        <PageHeader
          title="New assessment"
          description="Upload the question paper and the answer key. The AI reads the questions, answers and marks; you check them before anything is saved."
          back={{ to: '/assessments', label: 'Assessments' }}
        />
        <ImportPapers
          onRead={(result, papers) => {
            setRound((r) => r + 1);
            setImported({ result, papers, ...draftFromImport(result) });
          }}
        />
        <p className="mt-4 text-sm text-fg-muted">
          No answer key file, or no AI set up?{' '}
          <button type="button" className="font-medium text-accent hover:underline" onClick={() => setManual(true)}>
            Type the questions in yourself
          </button>
          . Multiple-choice questions only need the correct option.
        </p>
      </PageContainer>
    );
  }
  return <RubricForm key={round} imported={imported} onRestart={() => setImported(null)} />;
}

/** Links that open the uploaded originals in a new tab, so the teacher can compare the draft with them. */
function useObjectUrls(papers: ImportedPapers) {
  const [urls, setUrls] = useState<{ questionPaper: string; answerKey: string } | null>(null);
  useEffect(() => {
    const next = { questionPaper: URL.createObjectURL(papers.questionPaper), answerKey: URL.createObjectURL(papers.answerKey) };
    setUrls(next);
    return () => {
      URL.revokeObjectURL(next.questionPaper);
      URL.revokeObjectURL(next.answerKey);
    };
  }, [papers]);
  return urls;
}

function ImportSummary({ imported, draft, onRestart }: { imported: Imported; draft: AssessmentDraft; onRestart: () => void }) {
  const urls = useObjectUrls(imported.papers);
  const attention = draft.questions.filter((q) => needsAttention(imported.notes[q.key])).length;
  const { result } = imported;
  return (
    <Card className="border-accent/40">
      <CardBody className="space-y-3">
        <div className="flex flex-wrap items-start gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent">
            <Sparkles className="size-5" aria-hidden />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="font-semibold text-fg">The AI read {pluralize(result.questions.length, 'question')} from your papers</h2>
            <p className="mt-0.5 text-sm text-fg-muted">
              Compare each question with the papers and correct anything that is wrong. Students are graded against exactly what you save here.
            </p>
          </div>
          <Badge tone="neutral" className="font-mono">
            AI draft · {result.readBy}
          </Badge>
        </div>
        {attention > 0 ? (
          <p className="text-sm font-medium text-warn">
            {attention === 1 ? '1 question below needs' : `${attention} questions below need`} your attention.
          </p>
        ) : (
          <p className="text-sm font-medium text-ok">No problems were found, but still check every question.</p>
        )}
        {result.warnings.length > 0 && (
          <ul className="list-disc space-y-0.5 rounded-lg border border-warn-line bg-warn-soft py-2 pr-3 pl-8 text-sm text-fg">
            {result.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap gap-2">
          {urls && (
            <>
              <a href={urls.questionPaper} target="_blank" rel="noreferrer" className={buttonClasses('secondary', 'sm')}>
                <ExternalLink className="size-4" aria-hidden /> Question paper
              </a>
              <a href={urls.answerKey} target="_blank" rel="noreferrer" className={buttonClasses('secondary', 'sm')}>
                <ExternalLink className="size-4" aria-hidden /> Answer key
              </a>
            </>
          )}
          <Button size="sm" variant="ghost" icon={<RotateCcw className="size-4" aria-hidden />} onClick={onRestart}>
            Upload different papers
          </Button>
        </div>
      </CardBody>
    </Card>
  );
}

function LockedNotice({ assessment }: { assessment: Assessment }) {
  const navigate = useNavigate();
  const duplicate = useDuplicateAssessment();
  const onDuplicate = (): void => {
    duplicate.mutate(assessment.id, {
      onSuccess: (res) => {
        toast.success('Assessment duplicated', 'You can now edit the copy.');
        navigate(`/assessments/${res.assessment.id}/edit`);
      },
    });
  };
  return (
    <PageContainer>
      <PageHeader title="Rubric is locked" back={{ to: `/assessments/${assessment.id}`, label: assessment.title }} />
      <Card>
        <CardBody className="flex flex-col items-start gap-4 sm:flex-row">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-warn-soft text-warn">
            <Lock className="size-5" aria-hidden />
          </span>
          <div>
            <h2 className="font-semibold text-fg">{pluralize(assessment.stats.submissions, 'paper')} already uploaded</h2>
            <p className="mt-1 max-w-xl text-sm text-fg-muted">
              Changing questions or marking criteria after papers have been graded would make earlier suggestions and approvals inconsistent, so the rubric can no longer be edited. To use a
              different rubric, duplicate this assessment. The copy has the same questions and no papers.
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
              <Button variant="primary" icon={<CopyPlus className="size-4" aria-hidden />} loading={duplicate.isPending} onClick={onDuplicate}>
                Duplicate assessment
              </Button>
              <Link to={`/assessments/${assessment.id}`} className={buttonClasses('secondary')}>
                Back to assessment
              </Link>
            </div>
          </div>
        </CardBody>
      </Card>
    </PageContainer>
  );
}

function RubricForm({ assessment, imported, onRestart }: { assessment?: Assessment; imported?: Imported; onRestart?: () => void }) {
  const navigate = useNavigate();
  const create = useCreateAssessment();
  const update = useUpdateAssessment(assessment?.id ?? '');
  const initial = useMemo(() => (assessment ? draftFromAssessment(assessment) : (imported?.draft ?? emptyDraft())), [assessment, imported]);
  // A draft read from papers counts as unsaved work from the start: leaving would lose the reading.
  const initialSnapshot = useRef(imported ? '' : draftSnapshot(initial));
  const [confirmRestart, setConfirmRestart] = useState(false);
  const [draft, setDraft] = useState<AssessmentDraft>(initial);
  const [showErrors, setShowErrors] = useState(false);
  const [serverErrors, setServerErrors] = useState<FieldErrors>({});
  const [saved, setSaved] = useState(false);

  const dirty = !saved && draftSnapshot(draft) !== initialSnapshot.current;
  const blocker = useBlocker(dirty);
  const validation = useMemo(() => validateDraft(draft), [draft]);
  const errors: FieldErrors = { ...serverErrors, ...(showErrors ? validation.errors : {}) };
  const saving = create.isPending || update.isPending;

  useEffect(() => {
    if (!dirty) return;
    const handler = (e: BeforeUnloadEvent): void => e.preventDefault();
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirty]);

  const change = (next: AssessmentDraft): void => {
    setDraft(next);
    setServerErrors({});
  };
  const setQuestions = (questions: QuestionDraft[]): void => change({ ...draft, questions });

  const move = (i: number, dir: -1 | 1): void => {
    const j = i + dir;
    if (j < 0 || j >= draft.questions.length) return;
    const next = [...draft.questions];
    const a = next[i];
    const b = next[j];
    if (!a || !b) return;
    next[i] = b;
    next[j] = a;
    setQuestions(next);
  };

  const duplicateAt = (i: number): void => {
    const src = draft.questions[i];
    if (!src) return;
    const next = [...draft.questions];
    next.splice(i + 1, 0, duplicateQuestion(src, draft.questions));
    setQuestions(next);
  };

  const onSave = (): void => {
    setShowErrors(true);
    if (!validation.input) {
      toast.error('Fix the highlighted fields', 'Some parts of the rubric are incomplete or do not add up.');
      return;
    }
    const onError = (err: unknown): void => {
      const issues = validationIssues(err);
      if (issues.length > 0) {
        const mapped: FieldErrors = {};
        for (const it of issues) if (!(it.path in mapped)) mapped[it.path] = it.message;
        setServerErrors(mapped);
      }
    };
    const onSuccess = (res: { assessment: Assessment }): void => {
      setSaved(true);
      toast.success(assessment ? 'Rubric saved' : 'Assessment created');
      // Defer so the blocker sees `saved` before navigation.
      setTimeout(() => navigate(`/assessments/${res.assessment.id}`), 0);
    };
    if (assessment) update.mutate(validation.input, { onSuccess, onError });
    else create.mutate(validation.input, { onSuccess, onError });
  };

  const total = draftTotalMarks(draft);

  return (
    <PageContainer>
      <PageHeader
        title={assessment ? 'Edit rubric' : 'Check the new assessment'}
        description="Questions, answer keys and marking criteria. The AI grades against exactly this rubric and never changes it."
        back={assessment ? { to: `/assessments/${assessment.id}`, label: assessment.title } : { to: '/assessments', label: 'Assessments' }}
      />

      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSave();
        }}
        noValidate
        className="space-y-6 pb-24"
      >
        {imported && <ImportSummary imported={imported} draft={draft} onRestart={() => setConfirmRestart(true)} />}

        <Card>
          <CardBody className="grid gap-4 md:grid-cols-2">
            <Input
              label="Title"
              wrapperClassName="md:col-span-2"
              placeholder="e.g. Physics mid-term, Class 10B"
              value={draft.title}
              error={errors.title}
              onChange={(e) => change({ ...draft, title: e.target.value })}
            />
            <Input label="Subject (optional)" value={draft.subject} error={errors.subject} onChange={(e) => change({ ...draft, subject: e.target.value })} />
            <Select
              label="Language of students' answers"
              hint={
                htrReadsLanguage(draft.answerLanguage)
                  ? 'Handwriting is read by the GradeWise model (English).'
                  : 'The GradeWise handwriting model reads English only. Every answer will go to you to read from the scan; you can type an answer in to get an AI suggestion.'
              }
              value={draft.answerLanguage}
              onChange={(e) => change({ ...draft, answerLanguage: e.target.value as AnswerLanguage })}
            >
              {AnswerLanguageSchema.options.map((l) => (
                <option key={l} value={l}>
                  {ANSWER_LANGUAGE_LABELS[l]}
                </option>
              ))}
            </Select>
            <Textarea
              label="Description (optional)"
              rows={2}
              value={draft.description}
              error={errors.description}
              onChange={(e) => change({ ...draft, description: e.target.value })}
            />
          </CardBody>
        </Card>

        {errors.questions && (
          <p role="alert" className="text-sm font-medium text-danger">
            {errors.questions}
          </p>
        )}

        <div className="space-y-4">
          {draft.questions.map((question, i) => (
            <QuestionEditor
              key={question.key}
              index={i}
              count={draft.questions.length}
              question={question}
              errors={errors}
              note={imported?.notes[question.key]}
              onChange={(next) => setQuestions(draft.questions.map((x, xi) => (xi === i ? next : x)))}
              onRemove={() => setQuestions(draft.questions.filter((_, xi) => xi !== i))}
              onDuplicate={() => duplicateAt(i)}
              onMove={(dir) => move(i, dir)}
            />
          ))}
        </div>

        <Button icon={<Plus className="size-4" aria-hidden />} onClick={() => setQuestions([...draft.questions, emptyQuestion(draft.questions)])}>
          {imported ? 'Add a question the AI missed' : 'Add question'}
        </Button>

        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-surface/95 backdrop-blur md:left-16 lg:left-60">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6 lg:px-8">
            <p className="text-sm text-fg-muted tabular-nums" aria-live="polite">
              <span className="font-semibold text-fg">{pluralize(draft.questions.length, 'question')}</span> · total{' '}
              <span className="font-semibold text-fg">{formatMarks(total)} marks</span>
              {dirty && <span className="ml-3 text-warn">Unsaved changes</span>}
            </p>
            <div className="flex gap-2">
              <Link to={assessment ? `/assessments/${assessment.id}` : '/assessments'} className={buttonClasses('secondary')}>
                Cancel
              </Link>
              <Button type="submit" variant="primary" loading={saving}>
                {assessment ? 'Save rubric' : 'Create assessment'}
              </Button>
            </div>
          </div>
        </div>
      </form>

      <ConfirmDialog
        open={confirmRestart}
        onClose={() => setConfirmRestart(false)}
        onConfirm={() => {
          setConfirmRestart(false);
          setSaved(true);
          onRestart?.();
        }}
        title="Upload different papers?"
        message="The questions read from these papers, and any corrections you made, will be discarded."
        confirmLabel="Discard and start again"
        tone="danger"
      />
      <ConfirmDialog
        open={blocker.state === 'blocked'}
        onClose={() => blocker.reset?.()}
        onConfirm={() => blocker.proceed?.()}
        title="Discard unsaved changes?"
        message="You have edits to this rubric that have not been saved. If you leave now they will be lost."
        confirmLabel="Discard changes"
        tone="danger"
      />
    </PageContainer>
  );
}
