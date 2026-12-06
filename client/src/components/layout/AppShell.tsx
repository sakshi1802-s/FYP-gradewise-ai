import { clsx } from 'clsx';
import { ClipboardCheck, FileText, GraduationCap, LayoutDashboard, LogOut, Menu, PenLine, TriangleAlert, Users, X } from 'lucide-react';
import { Fragment, useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { DotBackground } from './DotBackground';
import { useAuth } from '@/auth/AuthContext';
import { useGlobalReviewQueue, useHealth } from '@/lib/queries';

function Logo({ compact = false }: { compact?: boolean }) {
  return (
    <div className="flex items-center gap-2.5">
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-on">
        <GraduationCap className="size-5" aria-hidden />
      </span>
      {!compact && <span className="text-base font-semibold tracking-tight text-fg">GradeWise AI</span>}
    </div>
  );
}

function NavItems({ pending, expanded, onNavigate }: { pending: number; expanded: boolean; onNavigate?: () => void }) {
  const items = [
    { to: '/', label: 'Dashboard', icon: LayoutDashboard, end: true, badge: 0, section: 'Grading' },
    { to: '/assessments', label: 'Assessments', icon: FileText, end: false, badge: 0, section: 'Grading' },
    { to: '/review', label: 'Review queue', icon: ClipboardCheck, end: false, badge: pending, section: 'Grading' },
    { to: '/students', label: 'Students', icon: Users, end: false, badge: 0, section: 'Grading' },
    { to: '/handwriting', label: 'Handwriting data', icon: PenLine, end: false, badge: 0, section: 'Research' },
  ];
  return (
    <nav aria-label="Main" className="flex flex-col gap-1">
      {items.map(({ to, label, icon: Icon, end, badge, section }, i) => (
        <Fragment key={to}>
          {expanded && section !== items[i - 1]?.section && (
            <p className={clsx('px-3 pb-1 text-[11px] font-semibold tracking-wider text-fg-subtle uppercase', i > 0 && 'mt-4')}>{section}</p>
          )}
          {!expanded && i > 0 && section !== items[i - 1]?.section && <hr className="my-2 border-line" />}
        <NavLink
          to={to}
          end={end}
          title={label}
          onClick={onNavigate}
          className={({ isActive }) =>
            clsx(
              'relative flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors',
              isActive ? 'bg-accent-soft text-accent' : 'text-fg-muted hover:bg-sunken hover:text-fg',
              !expanded && 'justify-center',
            )
          }
        >
          <Icon className="size-5 shrink-0" aria-hidden />
          <span className={clsx(expanded ? 'inline' : 'sr-only')}>{label}</span>
          {badge > 0 && (
            <span
              className={clsx(
                'rounded-full bg-accent px-1.5 py-0.5 text-xs font-semibold text-accent-on tabular-nums',
                expanded ? 'ml-auto' : 'absolute top-0.5 right-0.5 px-1 py-0 text-[10px]',
              )}
              aria-label={`${badge} pending`}
            >
              {badge > 99 ? '99+' : badge}
            </span>
          )}
        </NavLink>
        </Fragment>
      ))}
    </nav>
  );
}

export function AppShell() {
  const { user, logout } = useAuth();
  const health = useHealth();
  const queue = useGlobalReviewQueue();
  const [menuOpen, setMenuOpen] = useState(false);
  const location = useLocation();

  useEffect(() => setMenuOpen(false), [location.pathname]);

  const pending = queue.data ? queue.data.counts.required + queue.data.counts.recommended + queue.data.counts.routine : 0;

  return (
    <div className="isolate flex h-dvh bg-canvas">
      <DotBackground />
      <aside className="hidden w-16 shrink-0 flex-col border-r border-line bg-surface p-3 md:flex lg:w-60 lg:p-4">
        <div className="mb-6 flex h-8 items-center justify-center lg:justify-start">
          <span className="lg:hidden">
            <Logo compact />
          </span>
          <span className="hidden lg:block">
            <Logo />
          </span>
        </div>
        <div className="lg:hidden">
          <NavItems pending={pending} expanded={false} />
        </div>
        <div className="hidden lg:block">
          <NavItems pending={pending} expanded />
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {health.data?.aiConfigured === false && (
          <div role="status" className="flex items-center justify-center gap-2 border-b border-warn-line bg-warn-soft px-4 py-2 text-center text-sm text-warn">
            <TriangleAlert className="size-4 shrink-0" aria-hidden />
            <span>
              <strong className="font-semibold">AI grading is not configured.</strong> Handwriting is still read by the GradeWise model and multiple-choice
              answers are still marked against the answer key; written answers go to you for manual marking until a grading API key is set on the server.
            </span>
          </div>
        )}
        {health.data?.aiIsMock && (
          <div role="status" className="flex items-center justify-center gap-2 bg-warn-soft px-4 py-2 text-center text-sm text-warn border-b border-warn-line">
            <TriangleAlert className="size-4 shrink-0" aria-hidden />
            <span>
              <strong className="font-semibold">Mock AI is active.</strong> Suggestions are placeholder data, not a real evaluation of the
              papers.
            </span>
          </div>
        )}

        <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-line bg-surface px-4">
          <div className="flex items-center gap-3 md:hidden">
            <button
              type="button"
              aria-label={menuOpen ? 'Close menu' : 'Open menu'}
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((o) => !o)}
              className="rounded-lg p-1.5 text-fg-muted hover:bg-sunken"
            >
              {menuOpen ? <X className="size-5" aria-hidden /> : <Menu className="size-5" aria-hidden />}
            </button>
            <Logo />
          </div>
          <div className="hidden md:block" />
          <div className="flex items-center gap-3">
            <div className="hidden text-right sm:block">
              <p className="text-sm leading-tight font-medium text-fg">{user?.name}</p>
              <p className="text-xs leading-tight text-fg-subtle">{user?.email}</p>
            </div>
            <span
              aria-hidden
              className="flex size-8 items-center justify-center rounded-full bg-accent-soft text-sm font-semibold text-accent"
            >
              {user?.name.trim().charAt(0).toUpperCase()}
            </span>
            <button
              type="button"
              onClick={() => void logout()}
              className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm font-medium text-fg-muted hover:bg-sunken hover:text-fg"
            >
              <LogOut className="size-4" aria-hidden />
              Sign out
            </button>
          </div>
        </header>

        {menuOpen && (
          <div className="border-b border-line bg-surface p-3 md:hidden">
            <NavItems pending={pending} expanded onNavigate={() => setMenuOpen(false)} />
          </div>
        )}

        <main className="min-h-0 flex-1 overflow-y-auto">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
