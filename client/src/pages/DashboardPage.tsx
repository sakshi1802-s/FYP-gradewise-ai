import { ArrowRight, ClipboardCheck, FilePlus2, FileText, Sparkles, Upload } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useAuth } from '@/auth/AuthContext';
import { ErrorPanel, PageContainer, PageHeader, StatCard } from '@/components/layout/common';
import { buttonClasses } from '@/components/ui/Button';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { PageSkeleton } from '@/components/ui/Skeleton';
import { ActivityList } from '@/components/workspace/ActivityList';
import { AssessmentCard } from '@/components/workspace/AssessmentCard';
import { PipelineCard } from '@/components/workspace/PipelineCard';
import { reviewLink } from '@/components/workspace/QueueList';
import { ReviewLevelBadge } from '@/components/domain/badges';
import { HtrModelCard } from '@/components/htr/HtrModelCard';
import { formatMarks, pluralize, studentLabel } from '@/lib/format';
import { useDashboard, useGlobalReviewQueue } from '@/lib/queries';

const STEPS = [
  { icon: FileText, title: 'Build a rubric', text: 'Add questions, an answer key and marking criteria that add up to the marks.' },
  { icon: Upload, title: 'Upload papers', text: 'Drop in scanned answer sheets. The AI reads the handwriting and suggests marks.' },
  { icon: ClipboardCheck, title: 'Review and approve', text: 'Check every suggestion beside the original scan. Only your approved marks are final.' },
];

export function DashboardPage() {
  const { user } = useAuth();
  const dash = useDashboard();
  const queue = useGlobalReviewQueue();

  if (dash.isPending) {
    return (
      <PageContainer>
        <PageSkeleton />
      </PageContainer>
    );
  }
  if (dash.isError) {
    return (
      <PageContainer>
        <ErrorPanel error={dash.error} onRetry={() => void dash.refetch()} />
      </PageContainer>
    );
  }

  const { totals, recentAssessments, recentActivity } = dash.data;
  const first = queue.data?.items[0];
  const firstName = user?.name.split(' ')[0] ?? '';

  if (totals.assessments === 0) {
    return (
      <PageContainer>
        <PageHeader title={`Welcome${firstName ? `, ${firstName}` : ''}`} description="GradeWise AI suggests marks for handwritten answer sheets. You review and approve every one." />
        <EmptyState
          icon={<Sparkles className="size-6" aria-hidden />}
          title="Create your first assessment"
          description="Start by entering the questions and marking criteria. You can upload scanned papers once the rubric is saved."
          action={
            <Link to="/assessments/new" className={buttonClasses('primary')}>
              <FilePlus2 className="size-4" aria-hidden />
              New assessment
            </Link>
          }
        />
        <ol className="mt-8 grid gap-4 md:grid-cols-3">
          {STEPS.map(({ icon: Icon, title, text }, i) => (
            <li key={title}>
              <Card className="h-full p-5">
                <div className="mb-3 flex items-center gap-3">
                  <span className="flex size-8 items-center justify-center rounded-lg bg-accent-soft text-accent">
                    <Icon className="size-4" aria-hidden />
                  </span>
                  <span className="text-xs font-semibold text-fg-subtle">STEP {i + 1}</span>
                </div>
                <h3 className="font-semibold text-fg">{title}</h3>
                <p className="mt-1 text-sm text-fg-muted">{text}</p>
              </Card>
            </li>
          ))}
        </ol>
      </PageContainer>
    );
  }

  return (
    <PageContainer>
      <PageHeader
        title={`Welcome back${firstName ? `, ${firstName}` : ''}`}
        description="Where your marking stands right now."
        actions={
          <Link to="/assessments/new" className={buttonClasses('primary')}>
            <FilePlus2 className="size-4" aria-hidden />
            New assessment
          </Link>
        }
      />

      {first ? (
        <Card className="mb-6 border-accent/40 bg-accent-soft/60">
          <div className="flex flex-wrap items-center justify-between gap-4 p-5">
            <div className="min-w-0">
              <p className="text-sm font-semibold text-accent">Continue reviewing</p>
              <p className="mt-1 text-base font-medium text-fg">
                {pluralize(totals.pendingReviews, 'suggestion')} waiting for your decision
                {totals.requiredReviews > 0 && <span className="text-danger"> · {totals.requiredReviews} need a teacher</span>}
              </p>
              <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-fg-muted">
                Next up: {studentLabel(first.studentName, first.studentId)}, question {first.questionLabel}
                <ReviewLevelBadge level={first.level} />
                <span className="tabular-nums">
                  suggested {formatMarks(first.suggestedMarks)} / {formatMarks(first.maxMarks)}
                </span>
              </p>
            </div>
            <Link to={reviewLink(first)} className={buttonClasses('primary')}>
              Open next suggestion
              <ArrowRight className="size-4" aria-hidden />
            </Link>
          </div>
        </Card>
      ) : (
        totals.submissions > 0 &&
        totals.processing === 0 && (
          <Card className="mb-6 p-5 text-sm text-fg-muted">Nothing is waiting for review. New papers will appear here once they have been processed.</Card>
        )
      )}

      <HtrModelCard />

      <div className="mb-8 grid grid-cols-2 gap-4 md:grid-cols-4 xl:grid-cols-7">
        <StatCard label="Assessments" value={totals.assessments} to="/assessments" />
        <StatCard label="Papers" value={totals.submissions} />
        <StatCard label="Processing" value={totals.processing} tone={totals.processing > 0 ? 'accent' : 'default'} hint={totals.failed > 0 ? `${totals.failed} failed` : undefined} />
        <StatCard label="Pending reviews" value={totals.pendingReviews} tone={totals.pendingReviews > 0 ? 'warn' : 'default'} to="/review" />
        <StatCard label="Required reviews" value={totals.requiredReviews} tone={totals.requiredReviews > 0 ? 'danger' : 'default'} to="/review" />
        <StatCard label="Finalized papers" value={totals.finalized} tone="ok" />
        <StatCard label="Failed" value={totals.failed} tone={totals.failed > 0 ? 'danger' : 'default'} />
      </div>

      <div className="grid gap-6 lg:grid-cols-5">
        <section className="lg:col-span-3" aria-labelledby="recent-assessments">
          <div className="mb-3 flex items-center justify-between">
            <h2 id="recent-assessments" className="text-base font-semibold">Recent assessments</h2>
            <Link to="/assessments" className="text-sm font-medium text-accent hover:underline">
              View all
            </Link>
          </div>
          <div className="grid gap-3">
            {recentAssessments.map((a) => (
              <AssessmentCard key={a.id} assessment={a} />
            ))}
          </div>
        </section>
        <section className="lg:col-span-2" aria-labelledby="recent-activity">
          <Card>
            <CardHeader title={<span id="recent-activity">Recent activity</span>} description="Every approval and edit is recorded." />
            <CardBody>
              {recentActivity.length === 0 ? (
                <p className="text-sm text-fg-muted">Activity will appear here as you work.</p>
              ) : (
                <ActivityList events={recentActivity} compact />
              )}
            </CardBody>
          </Card>
        </section>
      </div>
      <div className="mt-6">
        <PipelineCard />
      </div>
    </PageContainer>
  );
}
