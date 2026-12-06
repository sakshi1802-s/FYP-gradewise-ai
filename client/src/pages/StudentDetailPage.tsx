import type { StudentDetail, StudentQuestionResult } from '@gradewise/shared';
import { Save } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ErrorPanel, PageContainer, PageHeader, SectionTitle, StatCard } from '@/components/layout/common';
import { TrendChart, type TrendPoint } from '@/components/students/TrendChart';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Input, Textarea } from '@/components/ui/Field';
import { PageSkeleton } from '@/components/ui/Skeleton';
import { errorMessage } from '@/lib/api';
import { formatDate, formatMarks, formatMarksOf, formatPercent, STATUS_LABELS } from '@/lib/format';
import { useStudent, useUpdateStudent } from '@/lib/queries';
import { toast } from '@/lib/toastStore';

/** One student's record: every paper, final marks over time, question types and weak spots. */
export function StudentDetailPage() {
  const { key } = useParams();
  const q = useStudent(key);
  if (q.isPending) return <PageSkeleton />;
  if (q.isError)
    return (
      <PageContainer>
        <PageHeader title="Student" back={{ to: '/students', label: 'All students' }} />
        <ErrorPanel error={q.error} onRetry={() => void q.refetch()} />
      </PageContainer>
    );
  return <StudentRecord student={q.data.student} />;
}

function StudentRecord({ student: s }: { student: StudentDetail }) {
  const name = s.name || s.studentId || 'Unnamed student';
  const chronological = [...s.papers].reverse();
  const points: TrendPoint[] = chronological
    .filter((p) => p.percent !== null)
    .map((p) => ({
      label: p.assessmentTitle,
      percent: p.percent!,
      classAverage: p.classAveragePercent,
      detail: p.rank !== null ? `Rank ${p.rank} of ${p.rankedOf} · ${formatMarksOf(p.finalTotal, p.maxTotal)}` : undefined,
    }));
  const first = s.stats.trend[0];
  const last = s.stats.trend[s.stats.trend.length - 1];
  const change = s.stats.trend.length > 1 && first !== undefined && last !== undefined ? last - first : null;

  return (
    <PageContainer wide>
      <PageHeader
        title={name}
        back={{ to: '/students', label: 'All students' }}
        meta={
          <>
            {s.name && s.studentId && <span>ID {s.studentId}</span>}
            {s.className && <Badge tone="accent">{s.className}</Badge>}
            <span>
              {s.stats.papers} {s.stats.papers === 1 ? 'paper' : 'papers'} on record
            </span>
          </>
        }
      />

      <div className="grid grid-cols-1 gap-6">
        <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
          <StatCard
            label="Average final score"
            value={formatPercent(s.stats.averagePercent)}
            hint={`over ${s.stats.finalizedPapers} finalized ${s.stats.finalizedPapers === 1 ? 'paper' : 'papers'}`}
            tone="accent"
          />
          <StatCard
            label="Latest score"
            value={formatPercent(s.stats.latestPercent)}
            hint={change === null ? 'needs two finalized papers for a trend' : `${change >= 0 ? '+' : ''}${formatPercent(change)} since the first paper`}
          />
          <StatCard
            label="Papers finalized"
            value={`${s.stats.finalizedPapers} / ${s.stats.papers}`}
            tone={s.stats.finalizedPapers === s.stats.papers ? 'ok' : 'default'}
          />
          <StatCard label="Answers awaiting review" value={s.stats.pendingReviews} tone={s.stats.pendingReviews ? 'warn' : 'ok'} />
        </div>

        <div className="grid gap-6 lg:grid-cols-3">
          <Card className="lg:col-span-2">
            <CardHeader
              title="Final score per paper"
              description="Teacher-approved totals only, oldest to newest, against the class average for the same assessment."
            />
            <CardBody>
              {points.length ? (
                <TrendChart points={points} />
              ) : (
                <p className="py-10 text-center text-sm text-fg-muted">The chart appears once a paper of this student is fully reviewed.</p>
              )}
            </CardBody>
          </Card>
          <RecordNotes student={s} />
        </div>

        <section>
          <SectionTitle>Papers</SectionTitle>
          <Card className="overflow-x-auto">
            <table className="w-full min-w-[48rem] text-left text-sm">
              <caption className="sr-only">Papers of {name}</caption>
              <thead>
                <tr className="border-b border-line text-xs text-fg-subtle uppercase">
                  <th scope="col" className="px-4 py-2.5 font-medium">
                    Assessment
                  </th>
                  <th scope="col" className="px-3 py-2.5 font-medium">
                    Uploaded
                  </th>
                  <th scope="col" className="px-3 py-2.5 font-medium">
                    Status
                  </th>
                  <th scope="col" className="px-3 py-2.5 text-right font-medium">
                    Final
                  </th>
                  <th scope="col" className="px-3 py-2.5 text-right font-medium">
                    Score
                  </th>
                  <th scope="col" className="px-3 py-2.5 text-right font-medium">
                    Class avg.
                  </th>
                  <th scope="col" className="px-4 py-2.5 text-right font-medium">
                    Rank
                  </th>
                </tr>
              </thead>
              <tbody>
                {s.papers.map((p) => (
                  <tr key={p.submissionId} className="border-t border-line hover:bg-sunken/40">
                    <th scope="row" className="px-4 py-2.5 text-left font-medium text-fg">
                      <Link to={`/assessments/${p.assessmentId}/review/${p.submissionId}`} className="hover:text-accent hover:underline">
                        {p.assessmentTitle}
                      </Link>
                      {p.subject && <span className="block text-xs font-normal text-fg-subtle">{p.subject}</span>}
                    </th>
                    <td className="px-3 py-2.5 text-fg-muted">{formatDate(p.date)}</td>
                    <td className="px-3 py-2.5">{p.finalTotal !== null ? <Badge tone="ok">Finalized</Badge> : <Badge>{STATUS_LABELS[p.status]}</Badge>}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">
                      {p.finalTotal !== null ? (
                        formatMarksOf(p.finalTotal, p.maxTotal)
                      ) : p.suggestedTotal !== null ? (
                        <span className="text-fg-subtle" title="AI suggestion, not yet approved by you">
                          ~{formatMarks(p.suggestedTotal)} / {formatMarks(p.maxTotal)}
                        </span>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-right font-medium tabular-nums">{formatPercent(p.percent)}</td>
                    <td className="px-3 py-2.5 text-right text-fg-muted tabular-nums">{formatPercent(p.classAveragePercent)}</td>
                    <td className="px-4 py-2.5 text-right text-fg-muted tabular-nums">{p.rank !== null ? `${p.rank} of ${p.rankedOf}` : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
          <p className="mt-2 text-xs text-fg-subtle">A “~” total is the AI's provisional suggestion; it becomes final only after you review every question.</p>
        </section>

        <div className="grid gap-6 lg:grid-cols-3">
          <Card>
            <CardHeader title="By question type" description="Teacher-decided answers only." />
            <CardBody className="grid gap-4">
              <TypeMeter label="Multiple choice" part={s.breakdown.mcq} />
              <TypeMeter label="Written answers" part={s.breakdown.written} />
            </CardBody>
          </Card>
          <QuestionList
            className="lg:col-span-2"
            title="Where marks were lost"
            description="Questions with the lowest share of marks, across all papers."
            empty="No marks lost on any reviewed question yet."
            items={s.weakest}
          />
        </div>
        {s.strongest.length > 0 && (
          <QuestionList title="Full marks on written answers" description="Written answers that earned every mark." empty="" items={s.strongest} />
        )}
      </div>
    </PageContainer>
  );
}

function TypeMeter({ label, part }: { label: string; part: { marks: number; maxMarks: number; questions: number } }) {
  const share = part.maxMarks > 0 ? part.marks / part.maxMarks : null;
  return (
    <div>
      <div className="mb-1.5 flex items-baseline justify-between gap-2 text-sm">
        <span className="font-medium text-fg">{label}</span>
        <span className="text-fg-muted tabular-nums">
          {share === null ? '—' : `${formatMarksOf(part.marks, part.maxMarks)} · ${formatPercent(share * 100, 0)}`}
        </span>
      </div>
      <div
        className="h-2 overflow-hidden rounded-full bg-sunken"
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={share === null ? 0 : Math.round(share * 100)}
      >
        <div className="h-full rounded-full bg-accent" style={{ width: `${share === null ? 0 : Math.max(2, share * 100)}%` }} />
      </div>
      <p className="mt-1 text-xs text-fg-subtle">
        {part.questions} {part.questions === 1 ? 'answer' : 'answers'} decided
      </p>
    </div>
  );
}

function QuestionList({
  title,
  description,
  empty,
  items,
  className,
}: {
  title: string;
  description: string;
  empty: string;
  items: StudentQuestionResult[];
  className?: string;
}) {
  return (
    <Card className={className}>
      <CardHeader title={title} description={description} />
      {items.length === 0 ? (
        <CardBody>
          <p className="text-sm text-fg-muted">{empty}</p>
        </CardBody>
      ) : (
        <ul className="divide-y divide-line">
          {items.map((r, i) => (
            <li key={i} className="flex items-start justify-between gap-4 px-5 py-3 text-sm">
              <div className="min-w-0">
                <p className="font-medium text-fg">
                  Q{r.questionLabel}
                  <span className="ml-2 text-xs font-normal text-fg-subtle">
                    {r.assessmentTitle} · {r.type === 'mcq' ? 'MCQ' : 'written'}
                  </span>
                </p>
                <p className="mt-0.5 truncate text-fg-muted">{r.questionText}</p>
              </div>
              <span className="shrink-0 font-medium tabular-nums">{formatMarksOf(r.marks, r.maxMarks)}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function RecordNotes({ student }: { student: StudentDetail }) {
  const update = useUpdateStudent();
  const [className, setClassName] = useState(student.className);
  const [notes, setNotes] = useState(student.notes);
  useEffect(() => {
    setClassName(student.className);
    setNotes(student.notes);
  }, [student.key, student.className, student.notes]);
  const dirty = className !== student.className || notes !== student.notes;

  return (
    <Card>
      <CardHeader title="Teacher's record" description="Private to you. Not shown to students." />
      <CardBody>
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            update.mutate(
              {
                key: student.key,
                input: { className: className.trim(), notes },
              },
              {
                onSuccess: () => toast.success('Record saved'),
                onError: (err) => toast.error('Could not save the record', errorMessage(err)),
              },
            );
          }}
        >
          <Input label="Class / section" placeholder="e.g. BSc CS – A" value={className} maxLength={80} onChange={(e) => setClassName(e.target.value)} />
          <Textarea
            label="Notes"
            placeholder="Strengths, concerns, follow-ups…"
            rows={5}
            value={notes}
            maxLength={4000}
            onChange={(e) => setNotes(e.target.value)}
          />
          <div className="flex justify-end">
            <Button type="submit" variant="primary" size="sm" icon={<Save className="size-4" aria-hidden />} disabled={!dirty} loading={update.isPending}>
              Save record
            </Button>
          </div>
        </form>
      </CardBody>
    </Card>
  );
}
