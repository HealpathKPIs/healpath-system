'use client';

import { useRef, useState } from 'react';

import type { BracketCell, BracketColumn, SpecialtyBracketRow } from '@/lib/capacity/brackets';

/**
 * Specialty x time-of-day, coloured by utilisation.
 *
 * Diverging, not sequential, and the midpoint is 100% rather than the middle of
 * the data. Utilisation has a true neutral - booked time exactly equal to
 * rostered time - and the two sides mean opposite things: cool is capacity
 * standing idle, warm is a clinic taking more than it rostered for. A single
 * light-to-dark ramp would paint 40% and 160% as "quiet" and "busy" ends of one
 * scale and hide the only boundary anybody acts on.
 *
 * The neutral sits at the surface colour, so a bracket running at capacity
 * disappears into the card and the eye is left with the exceptions. Strength
 * carries distance from 100%, saturating at 0% one way and 150% the other -
 * past that the difference stops being actionable and more ink only hurts the
 * cells around it.
 *
 * Colour never carries the number on its own: every cell prints its own value,
 * the scale is labelled, and the table below the grid holds every underlying
 * count.
 */

export interface SpecialtyBracketGridProps {
  brackets: BracketColumn[];
  rows: SpecialtyBracketRow[];
  columnTotals: BracketCell[];
  grandTotal: BracketCell;
}

const COOL = 'var(--cap-util)';
const WARM = 'var(--cap-cancelled)';

/**
 * Which measure the grid is showing.
 *
 * Both are the same fraction of the same rostered minutes, so they share the
 * scale and the midpoint and the cells stay comparable when you switch. The
 * difference is the numerator: utilisation counts time that was booked, yield
 * counts only the time that became a completed consultation. The gap between
 * them is the capacity that was spoken for and then cancelled or no-showed,
 * which is why seeing them one after the other on the same grid is worth a
 * button - utilisation says the clinic was full, yield says whether being full
 * was worth anything.
 */
export type BracketMetric = 'utilisation' | 'yield';

const METRICS: Record<BracketMetric, { label: string; value: (cell: BracketCell) => number | null; low: string; foot: string }> = {
  utilisation: {
    label: 'Utilisation',
    value: (cell) => cell.utilisation,
    low: 'Idle',
    foot: 'booked time ÷ rostered time',
  },
  yield: {
    label: 'Yield',
    value: (cell) => cell.yield,
    low: 'Unconverted',
    foot: 'completed time ÷ rostered time',
  },
};

/** Full cool at 0%, neutral at 100%, full warm at 150% and above. */
function fillFor(utilisation: number | null): { background: string; onFill: boolean } {
  if (utilisation == null) return { background: 'transparent', onFill: false };

  const gap = utilisation - 100;
  const hue = gap < 0 ? COOL : WARM;
  const distance = gap < 0 ? Math.min(1, -gap / 100) : Math.min(1, gap / 50);
  const weight = Math.round((0.08 + 0.74 * distance) * 100);

  return {
    background: `color-mix(in srgb, ${hue} ${weight}%, var(--surface))`,
    // Past roughly half strength the fill is dark enough that body ink stops
    // clearing contrast in either theme, so the value flips to white.
    onFill: weight >= 46,
  };
}

const hours = (minutes: number) => minutes / 60;

export default function SpecialtyBracketGrid({
  brackets,
  rows,
  columnTotals,
  grandTotal,
}: SpecialtyBracketGridProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<{ cell: BracketCell; label: string; x: number; y: number } | null>(
    null,
  );
  // Local state rather than a URL filter: the whole page is force-dynamic and
  // costs seconds in the database, so routing a view toggle through the server
  // would turn an instant switch into a full reload for no gain.
  const [metric, setMetric] = useState<BracketMetric>('utilisation');
  const active = METRICS[metric];

  if (!brackets.length || !rows.length) {
    return (
      <p className="muted" style={{ margin: 0 }}>
        No rostered shifts or appointments in this range to place into brackets.
      </p>
    );
  }

  const show = (cell: BracketCell, label: string) => (event: React.MouseEvent<HTMLElement>) => {
    const wrap = wrapRef.current?.getBoundingClientRect();
    if (!wrap) return;
    const box = event.currentTarget.getBoundingClientRect();
    setHover({
      cell,
      label,
      x: Math.min(Math.max(box.left - wrap.left + box.width / 2, 90), wrap.width - 90),
      y: box.top - wrap.top,
    });
  };

  const renderCell = (cell: BracketCell, bracketLabel: string, isTotal: boolean) => {
    const value = active.value(cell);
    const { background, onFill } = fillFor(value);
    const hasRoster = cell.rosteredMinutes > 0;
    // Nothing rostered here, but appointments all the same: demand standing
    // outside any shift, which is a finding rather than an empty cell.
    const orphans = cell.booked + cell.notRostered;
    const label = `${cell.specialty} · ${bracketLabel}`;

    return (
      <td
        key={`${cell.specialty}-${cell.bracketStart}`}
        className={`cap-bracket-cell${isTotal ? ' is-total' : ''}${hasRoster ? '' : ' is-unrostered'}`}
        style={{ background }}
        onMouseEnter={show(cell, bracketLabel)}
        onMouseLeave={() => setHover(null)}
        title={
          hasRoster
            ? `${label}: ${active.label.toLowerCase()} ${value?.toFixed(0)}% of ${hours(cell.rosteredMinutes).toFixed(1)} rostered hours`
            : orphans > 0
              ? `${label}: ${orphans} booked with no rostered time`
              : `${label}: nothing rostered, nothing booked`
        }
      >
        {hasRoster ? (
          <span style={{ color: onFill ? '#fff' : 'var(--text)', fontWeight: onFill ? 600 : 500 }}>
            {value?.toFixed(0)}%
          </span>
        ) : orphans > 0 ? (
          <span className="cap-bracket-orphan">{orphans.toLocaleString()}</span>
        ) : (
          <span className="cap-bracket-void">·</span>
        )}
      </td>
    );
  };

  return (
    <div className="cap-chart-wrap" ref={wrapRef}>
      <div className="cap-metric-switch" role="group" aria-label="Measure shown in the grid">
        {(Object.keys(METRICS) as BracketMetric[]).map((key) => (
          <button
            key={key}
            type="button"
            className="cap-metric-btn"
            aria-pressed={metric === key}
            onClick={() => setMetric(key)}
            title={`${METRICS[key].label}: ${METRICS[key].foot}`}
          >
            {METRICS[key].label}
          </button>
        ))}
        <span className="cap-metric-foot">{active.foot}</span>
      </div>

      <div className="cap-bracket-scale">
        <span>{active.low}</span>
        <span className="cap-bracket-ramp" aria-hidden="true" />
        <span>Over capacity</span>
        <span className="cap-bracket-scale-ticks">0% · 100% · 150%+</span>
      </div>

      <div className="table-wrap">
        <table className="cap-bracket-grid">
          <caption className="sr-only">
            {active.label} by specialty and two-hour bracket. Each cell is {active.foot} inside that
            bracket. Use the Utilisation and Yield buttons above to switch measure.
          </caption>
          <thead>
            <tr>
              <th scope="col">Specialty</th>
              {brackets.map((bracket) => (
                <th key={bracket.start} scope="col" className="num" title={bracket.label}>
                  {bracket.shortLabel}
                </th>
              ))}
              <th scope="col" className="num">
                All day
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.specialty}>
                <th scope="row">
                  {row.specialty}
                  <span className="cap-bracket-sub">
                    {hours(row.total.rosteredMinutes).toFixed(0)} h · {row.total.doctors}{' '}
                    {row.total.doctors === 1 ? 'doctor' : 'doctors'}
                  </span>
                </th>
                {row.cells.map((cell, index) => renderCell(cell, brackets[index].label, false))}
                {renderCell(row.total, 'All brackets', true)}
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">All specialties</th>
              {columnTotals.map((cell, index) => renderCell(cell, brackets[index].label, true))}
              {renderCell(grandTotal, 'All brackets', true)}
            </tr>
          </tfoot>
        </table>
      </div>

      <p className="muted" style={{ margin: '10px 0 0', fontSize: 12 }}>
        A percentage is {active.foot} inside that bracket. A{' '}
        <span className="cap-bracket-orphan">blue number</span> is appointments booked in a bracket
        with nothing rostered in it — demand with no shift behind it, which has no percentage to
        report. A dot means nothing rostered and nothing booked.
      </p>

      {hover && (
        <div
          className="cap-tooltip"
          style={{ left: hover.x, top: hover.y, transform: 'translate(-50%, calc(-100% - 10px))' }}
        >
          <div style={{ fontWeight: 600, marginBottom: 4 }}>{hover.cell.specialty}</div>
          <div className="muted" style={{ marginBottom: 6 }}>{hover.label}</div>
          <div className="cap-tooltip-row">
            <span>Rostered</span>
            <span className="cap-tooltip-num">
              {hours(hover.cell.rosteredMinutes).toFixed(1)} h · {hover.cell.slots.toLocaleString()} slots
            </span>
          </div>
          <div className="cap-tooltip-row">
            <span>Booked against roster</span>
            <span className="cap-tooltip-num">{hover.cell.booked.toLocaleString()}</span>
          </div>
          {/* Both, always. The one on the grid is marked, so there is never a
              doubt about which number the colour is showing. */}
          <div className="cap-tooltip-row" style={{ fontWeight: metric === 'utilisation' ? 700 : 400 }}>
            <span>Utilisation{metric === 'utilisation' ? ' ·' : ''}</span>
            <span className="cap-tooltip-num">
              {hover.cell.utilisation == null ? '—' : `${hover.cell.utilisation.toFixed(1)}%`}
            </span>
          </div>
          <div className="cap-tooltip-row" style={{ fontWeight: metric === 'yield' ? 700 : 400 }}>
            <span>Yield{metric === 'yield' ? ' ·' : ''}</span>
            <span className="cap-tooltip-num">
              {hover.cell.yield == null ? '—' : `${hover.cell.yield.toFixed(1)}%`}
            </span>
          </div>
          <div className="cap-tooltip-row">
            <span>Completed</span>
            <span className="cap-tooltip-num">{hover.cell.completed.toLocaleString()}</span>
          </div>
          <div className="cap-tooltip-row">
            <span>Cancelled / no-show</span>
            <span className="cap-tooltip-num">
              {hover.cell.canceled.toLocaleString()} / {hover.cell.noShow.toLocaleString()}
            </span>
          </div>
          <div className="cap-tooltip-row">
            <span>Slots never booked</span>
            <span className="cap-tooltip-num">{hover.cell.unbookedSlots.toLocaleString()}</span>
          </div>
          {hover.cell.notRostered > 0 && (
            <div className="cap-tooltip-row">
              <span>Booked, not rostered</span>
              <span className="cap-tooltip-num">{hover.cell.notRostered.toLocaleString()}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
