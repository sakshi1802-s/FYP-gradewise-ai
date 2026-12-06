import { useState } from 'react';
import { formatPercent } from '@/lib/format';

/**
 * Score trend charts for student records.
 *
 * One series in the accent colour (the student); the class average is a neutral dashed reference line,
 * not a second coloured series. Text stays in text tokens, the grid is recessive, and the papers table
 * on the same page is the table view of the same numbers.
 */

export interface TrendPoint {
  label: string;
  /** The student's final percentage on this paper. */
  percent: number;
  /** Class average on the same assessment (finalized papers), when known. */
  classAverage: number | null;
  detail?: string;
}

const W = 640;
const H = 220;
const PAD = { top: 14, right: 16, bottom: 28, left: 40 };
const TICKS = [0, 25, 50, 75, 100];

export function TrendChart({ points }: { points: TrendPoint[] }) {
  const [active, setActive] = useState<number | null>(null);
  const innerW = W - PAD.left - PAD.right;
  const innerH = H - PAD.top - PAD.bottom;
  const n = points.length;
  const xAt = (i: number) => PAD.left + (n === 1 ? innerW / 2 : (innerW * i) / (n - 1));
  const yAt = (pct: number) => PAD.top + innerH * (1 - Math.min(100, Math.max(0, pct)) / 100);
  /** A line through the values; a missing value lifts the pen. */
  const path = (values: (number | null)[]) => {
    let d = '';
    let pen = false;
    values.forEach((v, i) => {
      if (v === null) {
        pen = false;
        return;
      }
      d += `${pen ? 'L' : 'M'}${xAt(i).toFixed(1)},${yAt(v).toFixed(1)} `;
      pen = true;
    });
    return d.trim();
  };
  const hasClass = points.some((p) => p.classAverage !== null);
  const band = n > 1 ? innerW / (n - 1) : innerW;
  const tip = active === null ? null : points[active];

  return (
    <figure className="m-0">
      <div className="mb-2 flex flex-wrap items-center gap-4 text-xs text-fg-muted" aria-hidden>
        <span className="inline-flex items-center gap-1.5">
          <svg width="18" height="8">
            <line x1="1" y1="4" x2="17" y2="4" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" />
          </svg>
          This student
        </span>
        {hasClass && (
          <span className="inline-flex items-center gap-1.5">
            <svg width="18" height="8">
              <line x1="1" y1="4" x2="17" y2="4" stroke="var(--fg-subtle)" strokeWidth="2" strokeDasharray="4 3" />
            </svg>
            Class average
          </span>
        )}
      </div>
      <div className="relative">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="block h-auto w-full"
          role="img"
          aria-label={`Final score per paper, ${n} papers`}
          onMouseLeave={() => setActive(null)}
        >
          {TICKS.map((t) => (
            <g key={t}>
              <line x1={PAD.left} x2={W - PAD.right} y1={yAt(t)} y2={yAt(t)} stroke="var(--line)" strokeWidth="1" />
              <text x={PAD.left - 8} y={yAt(t)} dy="0.32em" textAnchor="end" fontSize="11" fill="var(--fg-subtle)">
                {t}%
              </text>
            </g>
          ))}
          {points.map((p, i) => (
            <text key={i} x={xAt(i)} y={H - 8} textAnchor="middle" fontSize="11" fill="var(--fg-subtle)">
              {n <= 8 || i % Math.ceil(n / 8) === 0 ? truncate(p.label, n > 4 ? 12 : 22) : ''}
            </text>
          ))}
          {active !== null && <line x1={xAt(active)} x2={xAt(active)} y1={PAD.top} y2={PAD.top + innerH} stroke="var(--line-strong)" strokeWidth="1" />}
          {hasClass && n > 1 && <path d={path(points.map((p) => p.classAverage))} fill="none" stroke="var(--fg-subtle)" strokeWidth="2" strokeDasharray="5 4" />}
          {/* One paper: the class average is a short reference tick across the student's mark. */}
          {n === 1 && points[0]!.classAverage !== null && (
            <line x1={xAt(0) - 70} x2={xAt(0) + 70} y1={yAt(points[0]!.classAverage)} y2={yAt(points[0]!.classAverage)} stroke="var(--fg-subtle)" strokeWidth="2" strokeDasharray="5 4" />
          )}
          {n > 1 && (
            <path d={path(points.map((p) => p.percent))} fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
          )}
          {points.map((p, i) => (
            <circle key={i} cx={xAt(i)} cy={yAt(p.percent)} r={active === i ? 5.5 : 4} fill="var(--accent)" stroke="var(--surface)" strokeWidth="2" />
          ))}
          {/* Hit targets wider than the marks: one band per paper. */}
          {points.map((_, i) => (
            <rect
              key={i}
              x={Math.max(PAD.left - 6, xAt(i) - band / 2)}
              y={PAD.top}
              width={Math.min(band, innerW + 12)}
              height={innerH}
              fill="transparent"
              onMouseEnter={() => setActive(i)}
            />
          ))}
        </svg>
        {tip && active !== null && (
          <div
            role="status"
            className="pointer-events-none absolute top-1 z-10 w-56 -translate-x-1/2 rounded-md border border-line bg-surface p-2.5 text-xs shadow-lg"
            style={{
              left: `${Math.min(82, Math.max(18, (100 * xAt(active)) / W))}%`,
            }}
          >
            <p className="font-medium text-fg">{tip.label}</p>
            <p className="mt-1 flex justify-between text-fg-muted">
              <span>This student</span>
              <span className="font-medium text-fg tabular-nums">{formatPercent(tip.percent)}</span>
            </p>
            {tip.classAverage !== null && (
              <p className="flex justify-between text-fg-muted">
                <span>Class average</span>
                <span className="tabular-nums">{formatPercent(tip.classAverage)}</span>
              </p>
            )}
            {tip.detail && <p className="mt-1 text-fg-subtle">{tip.detail}</p>}
          </div>
        )}
      </div>
    </figure>
  );
}

/** A tiny trend line for a table row; the row's own numbers are the labels. */
export function Sparkline({ values, label }: { values: number[]; label: string }) {
  if (values.length === 0) return <span className="text-fg-subtle">—</span>;
  const w = 84;
  const h = 24;
  const x = (i: number) => (values.length === 1 ? w / 2 : 4 + ((w - 8) * i) / (values.length - 1));
  const y = (v: number) => 3 + (h - 6) * (1 - Math.min(100, Math.max(0, v)) / 100);
  const d = values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const last = values.length - 1;
  return (
    <svg width={w} height={h} role="img" aria-label={label} className="block">
      <title>{label}</title>
      <line x1="0" x2={w} y1={y(50)} y2={y(50)} stroke="var(--line)" strokeWidth="1" />
      {values.length > 1 && <path d={d} fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />}
      <circle cx={x(last)} cy={y(values[last]!)} r="3" fill="var(--accent)" stroke="var(--surface)" strokeWidth="1.5" />
    </svg>
  );
}

function truncate(s: string, max: number): string {
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}
