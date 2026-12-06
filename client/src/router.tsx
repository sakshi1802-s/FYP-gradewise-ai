import { createBrowserRouter, Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '@/auth/AuthContext';
import { AppShell } from '@/components/layout/AppShell';
import { Skeleton } from '@/components/ui/Skeleton';
import { AssessmentFormPage } from '@/pages/AssessmentFormPage';
import { AssessmentWorkspacePage } from '@/pages/AssessmentWorkspacePage';
import { AssessmentsPage } from '@/pages/AssessmentsPage';
import { DashboardPage } from '@/pages/DashboardPage';
import { HandwritingPage } from '@/pages/HandwritingPage';
import { LoginPage, RegisterPage } from '@/pages/AuthPages';
import { NotFoundPage } from '@/pages/NotFoundPage';
import { ReviewInboxPage } from '@/pages/ReviewInboxPage';
import { StudentDetailPage } from '@/pages/StudentDetailPage';
import { StudentsPage } from '@/pages/StudentsPage';

function FullScreenLoading() {
  return (
    <div role="status" aria-label="Loading" className="flex min-h-dvh items-center justify-center bg-canvas p-8">
      <Skeleton className="h-10 w-48" />
    </div>
  );
}

function RequireAuth() {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <FullScreenLoading />;
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  return <AppShell />;
}

function PublicOnly() {
  const { user, loading } = useAuth();
  if (loading) return <FullScreenLoading />;
  if (user) return <Navigate to="/" replace />;
  return <Outlet />;
}

export const router = createBrowserRouter([
  {
    element: <PublicOnly />,
    children: [
      { path: '/login', element: <LoginPage /> },
      { path: '/register', element: <RegisterPage /> },
    ],
  },
  {
    element: <RequireAuth />,
    children: [
      { index: true, element: <DashboardPage /> },
      { path: '/assessments', element: <AssessmentsPage /> },
      { path: '/assessments/new', element: <AssessmentFormPage /> },
      { path: '/assessments/:id/edit', element: <AssessmentFormPage /> },
      { path: '/assessments/:id', element: <AssessmentWorkspacePage /> },
      {
        // The review workspace carries the PDF renderer, so it loads on demand.
        path: '/assessments/:id/review/:submissionId',
        lazy: async () => ({ Component: (await import('@/pages/ReviewPage')).ReviewPage }),
      },
      { path: '/review', element: <ReviewInboxPage /> },
      { path: '/students', element: <StudentsPage /> },
      { path: '/students/:key', element: <StudentDetailPage /> },
      { path: '/handwriting', element: <HandwritingPage /> },
      {
        path: '/handwriting/:docId',
        lazy: async () => ({ Component: (await import('@/pages/AnnotatePage')).AnnotatePage }),
      },
      { path: '*', element: <NotFoundPage /> },
    ],
  },
]);
