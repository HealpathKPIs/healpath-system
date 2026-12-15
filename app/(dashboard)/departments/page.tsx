import BarRank from '@/components/BarRank';
import DataTable from '@/components/DataTable';
import Donut from '@/components/Donut';
import TrendLine from '@/components/TrendLine';
import StatTile from '@/components/capacity/StatTile';
import DepartmentMonthPicker from '@/components/departments/DepartmentMonthPicker';
import LinkUploader from '@/components/departments/LinkUploader';
import { getCurrentProfile } from '@/lib/auth-server';
import { monthLabel } from '@/lib/departments/format';
import {
  DEPARTMENTS_START,
  getDepartmentOverview,
  perVisit,
  type Metrics,
  type MonthMetrics,
  type SegmentMonthMetrics,
} from '@/lib/departments/queries';
import type { TrendPoint } from '@/lib/types';

export const dynamic = 'force-dynamic';

const fmt = (n: number) => n.toLocaleString();
const pct = (a: number, b: number) => {
  if (!b) return '—';
  const share = (100 * a) / b;
  return a > 0 && share < 0.05 ? '<0.1%' : `${share.toFixed(1)}%`;
};
const avg = (n: number, visits: number) => perVisit(n, visits).toFixed(2);

function toTrend(rows: (MonthMetrics | SegmentMonthMetrics)[]): TrendPoint[] {
  return rows.map((m) => ({
    month: m.month,
    visits: m.visits,
    meds: Number(perVisit(m.meds, m.visits).toFixed(2)),
    labs: Number(perVisit(m.labs, m.visits).toFixed(2)),
    scans: Number(perVisit(m.scans, m.visits).toFixed(2)),
  }));
}

function delta(points: TrendPoint[]) {
  const cur = points[points.length - 1];
  const prev = points[points.length - 2] ?? cur;
  if (!cur) return undefined;
  return {
    meds: Number((cur.meds - prev.meds).toFixed(2)),
    labs: Number((cur.labs - prev.labs).toFixed(2)),
    scans: Number((cur.scans - prev.scans).toFixed(2)),
  };
}

function ComparisonTable({ columns }: { columns: { label: string; m: Metrics; total?: boolean }[] }) {
  const measures: { label: string; value: (m: Metrics) => string }[] = [
    { label: 'Completed consultations', value: (m) => fmt(m.visits) },
    { label: 'Patients', value: (m) => fmt(m.patients) },
    { label: 'Doctors', value: (m) => fmt(m.doctors) },
    {
      label: 'Consultations per doctor',
      value: (m) => (m.doctors ? (m.visits / m.doctors).toFixed(0) : '—'),
    },
    { label: 'Avg Meds / Visit', value: (m) => avg(m.meds, m.visits) },
    { label: 'Avg Labs / Visit', value: (m) => avg(m.labs, m.visits) },
    { label: 'Avg Scans / Visit', value: (m) => avg(m.scans, m.visits) },
  ];
  const totalStyle = {
    borderLeft: '1px solid var(--border, #e4e7ec)',
    color: 'var(--muted, #667085)',
  };
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Measure</th>
            {columns.map((c) => (
              <th key={c.label} className="num" style={c.total ? totalStyle : undefined}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {measures.map((row) => (
            <tr key={row.label}>
              <td>{row.label}</td>
              {columns.map((c) => (
                <td key={c.label} className="num" style={c.total ? totalStyle : undefined}>
                  {row.value(c.m)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default async function Departments({ searchParams }: { searchParams: { month?: string } }) {
  const requested = searchParams.month && searchParams.month !== 'all' ? searchParams.month : null;
  const [overview, profile] = await Promise.all([getDepartmentOverview(requested), getCurrentProfile()]);
  const isAdmin = profile?.role === 'admin';
  const { linkedMonths, scopeMonths, byDepartment, bySegment, byLine, monthly, segmentMonthly, links, unlinkedMonths } =
    overview;

  if (!linkedMonths.length) {
    return (
      <>
        <div className="pagehead">
          <h1 className="pagetitle">Chronic vs Specialties</h1>
        </div>
        <div className="card" style={{ marginBottom: 20 }}>
          <p className="section-title">No month is linked yet</p>
          <p className="muted">
            This page splits every visit from {monthLabel(DEPARTMENTS_START)} onwards between the Chronic and
            Specialties departments. Family Medicine visits need the monthly appointment export to tell a Chronic Refill
            from Urgent Care, so a month appears here once its export has been linked
            {isAdmin ? ' below.' : ' by an administrator.'}
          </p>
        </div>
        {isAdmin && <LinkUploader />}
      </>
    );
  }

  const chronic = byDepartment.Chronic;
  const specialties = byDepartment.Specialties;
  const urgent = bySegment['Urgent Care'];
  const scopeLabel =
    scopeMonths.length === 1
      ? monthLabel(scopeMonths[0])
      : `${monthLabel(scopeMonths[0])} – ${monthLabel(scopeMonths[scopeMonths.length - 1])}`;

  const deptMonths = (department: 'Chronic' | 'Specialties') => monthly.filter((m) => m.department === department);
  const segMonths = (segment: SegmentMonthMetrics['segment']) => segmentMonthly.filter((m) => m.segment === segment);
  const shareTrend = linkedMonths.map((month) => {
    const c = monthly.find((m) => m.month === month && m.department === 'Chronic')?.visits ?? 0;
    const s = monthly.find((m) => m.month === month && m.department === 'Specialties')?.visits ?? 0;
    return c + s ? (100 * c) / (c + s) : 0;
  });

  const familySplit = [
    { label: 'Chronic Refill', value: chronic.visits },
    { label: 'Urgent Care', value: urgent.visits },
  ];
  const specialtyLines = byLine
    .filter((l) => l.department === 'Specialties')
    .map((l) => ({ label: l.serviceLine, value: l.visits }));

  const trends = [
    { title: 'Chronic', points: toTrend(deptMonths('Chronic')) },
    { title: 'Urgent Care', points: toTrend(segMonths('Urgent Care')) },
    { title: 'Other specialties', points: toTrend(segMonths('Other specialties')) },
    { title: 'Specialties total', points: toTrend(deptMonths('Specialties')) },
  ];

  const monthRows = monthly.map((m) => ({
    month: monthLabel(m.month),
    department: m.department,
    visits: m.visits,
    patients: m.patients,
    doctors: m.doctors,
    meds: Number(perVisit(m.meds, m.visits).toFixed(2)),
    labs: Number(perVisit(m.labs, m.visits).toFixed(2)),
    scans: Number(perVisit(m.scans, m.visits).toFixed(2)),
  }));

  const lineRows = byLine.map((l) => ({
    department: l.department,
    serviceLine: l.serviceLine,
    visits: l.visits,
    patients: l.patients,
    doctors: l.doctors,
    meds: Number(perVisit(l.meds, l.visits).toFixed(2)),
    labs: Number(perVisit(l.labs, l.visits).toFixed(2)),
    scans: Number(perVisit(l.scans, l.visits).toFixed(2)),
  }));

  // Advisories ship with the numbers: a department split that does not say what
  // it could not classify is a number nobody can defend.
  const notices: string[] = [];
  for (const u of unlinkedMonths) {
    notices.push(
      `${monthLabel(u.month)} has ${fmt(u.visits)} visits but no appointment export linked yet, so it is not on this page. ` +
        'Link the month once its export is complete.',
    );
  }
  for (const l of links) {
    if (l.visitsNow > l.visitsAtBuild) {
      notices.push(
        `${monthLabel(l.month)}: ${fmt(l.visitsNow - l.visitsAtBuild)} visits were imported after the month was linked. ` +
          'Their Family Medicine visits are left out until the export is uploaded again.',
      );
    }
    const lastDay = new Date(Date.UTC(Number(l.month.slice(0, 4)), Number(l.month.slice(5, 7)), 0)).getUTCDate();
    if (l.appointmentsTo < `${l.month}-${String(lastDay).padStart(2, '0')}`) {
      notices.push(
        `${monthLabel(l.month)} was linked from an export that ends on ${l.appointmentsTo}. ` +
          'Upload the full month to link the rest.',
      );
    }
  }
  for (const [name, m] of [
    ['Chronic', chronic],
    ['Specialties', specialties],
  ] as const) {
    if (m.visits > 0 && m.withMeds / m.visits < 0.5) {
      notices.push(
        `Only ${pct(m.withMeds, m.visits)} of ${name} visits have any medication row in the visits extract, so its ` +
          'Avg Meds / Visit reflects what the extract records, not everything prescribed. If these medications are ' +
          'dispensed or recorded through another channel, they are not in this figure.',
      );
    }
  }

  return (
    <>
      <div className="pagehead">
        <h1 className="pagetitle">Chronic vs Specialties</h1>
        <DepartmentMonthPicker
          months={linkedMonths}
          value={requested && scopeMonths.length === 1 ? requested : 'all'}
        />
      </div>

      <p className="muted" style={{ marginTop: -6, marginBottom: 16 }}>
        {scopeLabel} · completed consultations (visits). Chronic = Chronic Refill appointments. Specialties = every
        specialty, with Family Medicine&apos;s acute visits as Urgent Care.
      </p>

      <div className="cap-tile-row">
        <StatTile
          label="Chronic consultations"
          value={fmt(chronic.visits)}
          foot={`${fmt(chronic.patients)} patients · ${fmt(chronic.doctors)} doctors`}
          trend={deptMonths('Chronic').map((m) => m.visits)}
          color="var(--cap-completed)"
        />
        <StatTile
          label="Specialties consultations"
          value={fmt(specialties.visits)}
          foot={`${fmt(specialties.patients)} patients · ${fmt(specialties.doctors)} doctors`}
          trend={deptMonths('Specialties').map((m) => m.visits)}
          color="var(--cap-util)"
        />
        <StatTile
          label="Chronic share"
          value={pct(chronic.visits, chronic.visits + specialties.visits)}
          foot="of all consultations"
          trend={shareTrend}
          color="var(--cap-yield)"
        />
        <StatTile
          label="Urgent Care consultations"
          value={fmt(urgent.visits)}
          foot={`${fmt(urgent.patients)} patients · ${fmt(urgent.doctors)} doctors`}
          trend={segMonths('Urgent Care').map((m) => m.visits)}
          color="var(--cap-cancelled)"
        />
      </div>

      {notices.length > 0 && (
        <div className="card" style={{ marginBottom: 20 }}>
          <p className="section-title">Worth knowing about these numbers</p>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {notices.map((notice) => (
              <li key={notice} className="muted" style={{ marginBottom: 6 }}>
                {notice}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="card" style={{ marginBottom: 20 }}>
        <p className="section-title">Chronic vs Specialties vs Urgent Care · {scopeLabel}</p>
        <ComparisonTable
          columns={[
            { label: 'Chronic', m: bySegment.Chronic },
            {
              label: 'Other specialties',
              m: bySegment['Other specialties'],
            },
            { label: 'Urgent Care', m: bySegment['Urgent Care'] },
            { label: 'Specialties total', m: specialties, total: true },
          ]}
        />
        <p className="muted" style={{ marginTop: 10, marginBottom: 0 }}>
          Specialties total = Other specialties + Urgent Care. Family Medicine doctors see both Chronic Refill and
          Urgent Care visits, so they are counted in both. Consultations per doctor is each department&apos;s share of
          the work, not a doctor&apos;s full workload.
        </p>
      </div>

      <div className="grid two" style={{ marginBottom: 20 }}>
        {trends.map((t) => (
          <div className="card" key={t.title}>
            <p className="section-title">{t.title} · avg per visit by month</p>
            <TrendLine points={t.points} delta={delta(t.points)} />
          </div>
        ))}
      </div>

      <div className="grid lead" style={{ marginBottom: 20 }}>
        <div className="card">
          <p className="section-title">Specialties by service line · {scopeLabel}</p>
          <BarRank data={specialtyLines} />
        </div>
        <div className="card">
          <p className="section-title">Family Medicine split</p>
          <p className="muted" style={{ marginTop: -4, marginBottom: 8 }}>
            Family Medicine is not one department: Chronic Refill visits go to Chronic, the rest to Urgent Care.
          </p>
          <Donut data={familySplit} />
        </div>
      </div>

      <div className="card" style={{ marginBottom: 20 }}>
        <p className="section-title">By month</p>
        <DataTable
          rows={monthRows}
          columns={[
            { key: 'month', label: 'Month' },
            { key: 'department', label: 'Department' },
            { key: 'patients', label: 'Patients', num: true },
            { key: 'doctors', label: 'Doctors', num: true },
            { key: 'meds', label: 'Meds / visit', num: true, decimals: 2 },
            { key: 'labs', label: 'Labs / visit', num: true, decimals: 2 },
            { key: 'scans', label: 'Scans / visit', num: true, decimals: 2 },
            { key: 'visits', label: 'Consultations', num: true },
          ]}
        />
      </div>

      <div className="card" style={{ marginBottom: 20 }}>
        <p className="section-title">By service line · {scopeLabel}</p>
        <DataTable
          searchable
          searchKey="serviceLine"
          rows={lineRows}
          columns={[
            { key: 'department', label: 'Department' },
            { key: 'serviceLine', label: 'Service line' },
            { key: 'patients', label: 'Patients', num: true },
            { key: 'doctors', label: 'Doctors', num: true },
            { key: 'meds', label: 'Meds / visit', num: true, decimals: 2 },
            { key: 'labs', label: 'Labs / visit', num: true, decimals: 2 },
            { key: 'scans', label: 'Scans / visit', num: true, decimals: 2 },
            { key: 'visits', label: 'Consultations', num: true },
          ]}
        />
      </div>

      <div className="card" style={{ marginBottom: 20 }}>
        <p className="section-title">Link coverage</p>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Month</th>
                <th>Appointment days</th>
                <th className="num">Visits linked</th>
                <th className="num">Family Medicine linked</th>
                <th className="num">Linked to an open appointment</th>
                <th>Linked on</th>
              </tr>
            </thead>
            <tbody>
              {links.map((l) => (
                <tr key={l.month}>
                  <td>{monthLabel(l.month)}</td>
                  <td>
                    {l.appointmentsFrom} → {l.appointmentsTo}
                  </td>
                  <td className="num">{pct(l.stats.linked, l.stats.visits)}</td>
                  <td className="num">{pct(l.stats.familyMedicineLinked, l.stats.familyMedicineVisits)}</td>
                  <td className="num">{fmt(l.stats.linkedNotCompleted)}</td>
                  <td>{l.builtAt.slice(0, 10)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {isAdmin && <LinkUploader />}
    </>
  );
}
