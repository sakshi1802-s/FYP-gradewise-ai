import type { StudentSummary } from '@gradewise/shared';
import { Search, Users } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ErrorPanel, PageContainer, PageHeader, StatCard } from '@/components/layout/common';
import { Sparkline } from '@/components/students/TrendChart';
import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { Input, Select } from '@/components/ui/Field';
import { Skeleton } from '@/components/ui/Skeleton';
import { formatPercent, timeAgo } from '@/lib/format';
import { useStudents } from '@/lib/queries';

type SortKey = 'name' | 'average' | 'latest' | 'pending';

const SORTS: Record<SortKey, (a: StudentSummary, b: StudentSummary) => number> = {
  name: (a, b) => nameOf(a).localeCompare(nameOf(b), undefined, { numeric: true }),
  average: (a, b) => (b.stats.averagePercent ?? -1) - (a.stats.averagePercent ?? -1),
  latest: (a, b) => (b.stats.latestPercent ?? -1) - (a.stats.latestPercent ?? -1),
  pending: (a, b) => b.stats.pendingReviews - a.stats.pendingReviews,
};

const nameOf = (s: Pick<StudentSummary, 'name' | 'studentId'>) => s.name || s.studentId || 'Unnamed student';

/** Every student who has a paper in any of the teacher's assessments, with their record so far. */
export function StudentsPage() {
  const q = useStudents();
  const [search, setSearch] = useState('');
  const [className, setClassName] = useState('');
  const [sort, setSort] = useState<SortKey>('name');

  const students = useMemo(() => q.data?.students ?? [], [q.data]);
  const classes = useMemo(() => [...new Set(students.map((s) => s.className).filter(Boolean))].sort(), [students]);
  const shown = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return students
      .filter((s) => !className || s.className === className)
      .filter((s) => !needle || `${s.name} ${s.studentId} ${s.className}`.toLowerCase().includes(needle))
      .sort(SORTS[sort]);
  }, [students, search, className, sort]);

  const graded = students.filter((s) => s.stats.averagePercent !== null);
  const cohortAverage = graded.length ? graded.reduce((a, s) => a + s.stats.averagePercent!, 0) / graded.length : null;
  const papers = students.reduce((n, s) => n + s.stats.papers, 0);
  const pending = students.reduce((n, s) => n + s.stats.pendingReviews, 0);

  return (
    <PageContainer wide>
      <PageHeader
        title="Students"
        description="Each student's papers and final marks across all your assessments. Records build up automatically from uploaded papers; only teacher-approved marks count towards a student's scores."
      />
      {q.isPending && (
        <div role="status" aria-label="Loading students" className="grid gap-3">
          <Skeleton className="h-24" />
          <Skeleton className="h-72" />
        </div>
      )}
      {q.isError && <ErrorPanel error={q.error} onRetry={() => void q.refetch()} />}
      {q.data && students.length === 0 && (
        <EmptyState
          icon={<Users className="size-6" aria-hidden />}
          title="No student records yet"
          description="Students appear here once an uploaded paper carries a student name or ID. Name files like “Aisha Khan_21CS045.pdf” or correct the name on the review screen."
          action={
            <Link to="/assessments" className="text-sm font-medium text-accent hover:underline">
              Go to assessments
            </Link>
          }
        />
      )}
      {students.length > 0 && (
        <div className="grid grid-cols-1 gap-6">
          <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
            <StatCard
              label="Students"
              value={students.length}
              hint={classes.length ? `${classes.length} ${classes.length === 1 ? 'class' : 'classes'}` : undefined}
            />
            <StatCard label="Papers on record" value={papers} />
            <StatCard
              label="Average final score"
              value={formatPercent(cohortAverage)}
              hint={`over ${graded.length} students with finalized papers`}
              tone="accent"
            />
            <StatCard label="Answers awaiting review" value={pending} tone={pending ? 'warn' : 'ok'} to={pending ? '/review' : undefined} />
          </div>

          <div className="flex flex-wrap items-end gap-3">
            <div className="relative min-w-60 flex-1">
              <Search className="pointer-events-none absolute top-[2.15rem] left-3 size-4 text-fg-subtle" aria-hidden />
              <Input label="Search" placeholder="Name, ID or class" value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9" />
            </div>
            {classes.length > 0 && (
              <Select label="Class" value={className} onChange={(e) => setClassName(e.target.value)} wrapperClassName="w-44">
                <option value="">All classes</option>
                {classes.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </Select>
            )}
            <Select label="Sort by" value={sort} onChange={(e) => setSort(e.target.value as SortKey)} wrapperClassName="w-48">
              <option value="name">Name</option>
              <option value="average">Average (high to low)</option>
              <option value="latest">Latest score</option>
              <option value="pending">Pending reviews</option>
            </Select>
          </div>

          <Card className="overflow-x-auto">
            <table className="w-full min-w-[52rem] text-left text-sm">
              <caption className="sr-only">Student records</caption>
              <thead>
                <tr className="border-b border-line text-xs text-fg-subtle uppercase">
                  <th scope="col" className="px-4 py-2.5 font-medium">
                    Student
                  </th>
                  <th scope="col" className="px-3 py-2.5 font-medium">
                    Class
                  </th>
                  <th scope="col" className="px-3 py-2.5 text-right font-medium">
                    Papers
                  </th>
                  <th scope="col" className="px-3 py-2.5 text-right font-medium">
                    Average
                  </th>
                  <th scope="col" className="px-3 py-2.5 text-right font-medium">
                    Latest
                  </th>
                  <th scope="col" className="px-3 py-2.5 font-medium">
                    Trend
                  </th>
                  <th scope="col" className="px-3 py-2.5 font-medium">
                    Status
                  </th>
                  <th scope="col" className="px-4 py-2.5 font-medium">
                    Last activity
                  </th>
                </tr>
              </thead>
              <tbody>
                {shown.map((s) => (
                  <tr key={s.key} className="border-t border-line hover:bg-sunken/40">
                    <th scope="row" className="px-4 py-2.5 text-left font-medium text-fg">
                      <Link to={`/students/${s.key}`} className="hover:text-accent hover:underline">
                        {nameOf(s)}
                      </Link>
                      {s.name && s.studentId && <span className="block text-xs font-normal text-fg-subtle">{s.studentId}</span>}
                    </th>
                    <td className="px-3 py-2.5 text-fg-muted">{s.className || <span className="text-fg-subtle">—</span>}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">
                      {s.stats.finalizedPapers}
                      <span className="text-fg-subtle"> / {s.stats.papers}</span>
                    </td>
                    <td className="px-3 py-2.5 text-right font-medium tabular-nums">{formatPercent(s.stats.averagePercent)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{formatPercent(s.stats.latestPercent)}</td>
                    <td className="px-3 py-2.5">
                      <Sparkline values={s.stats.trend} label={`Final scores: ${s.stats.trend.map((v) => formatPercent(v)).join(', ') || 'none yet'}`} />
                    </td>
                    <td className="px-3 py-2.5">
                      {s.stats.pendingReviews > 0 ? (
                        <Badge tone="warn">{s.stats.pendingReviews} to review</Badge>
                      ) : s.stats.finalizedPapers === s.stats.papers ? (
                        <Badge tone="ok">Up to date</Badge>
                      ) : (
                        <Badge>Processing</Badge>
                      )}
                    </td>
                    <td className="px-4 py-2.5 text-fg-muted">{s.stats.lastActivity ? timeAgo(s.stats.lastActivity) : '—'}</td>
                  </tr>
                ))}
                {shown.length === 0 && (
                  <tr>
                    <td colSpan={8} className="px-4 py-8 text-center text-fg-muted">
                      No students match these filters.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </Card>
        </div>
      )}
    </PageContainer>
  );
}
