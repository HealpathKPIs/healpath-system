import 'server-only';

import { dbQuery, hasDb } from '@/lib/pg';
import { memoRead } from '@/lib/query-cache';

import { FAMILY_MEDICINE, type Department } from './link';
import { readMonthSummaries, type MonthSummary } from './store';

/** The tab reports from here on; earlier months were never linked. */
export const DEPARTMENTS_START = '2026-09';

export const DEPARTMENTS: Department[] = ['Chronic', 'Specialties', 'Unclassified'];

/**
 * Chronic, Specialties split in two: Urgent Care (Family Medicine's acute
 * visits) and every other specialty. Urgent Care + Other specialties = Specialties.
 */
export const SEGMENTS = ['Chronic', 'Urgent Care', 'Other specialties'] as const;
export type Segment = (typeof SEGMENTS)[number];

export interface Metrics {
  visits: number;
  patients: number;
  doctors: number;
  meds: number;
  labs: number;
  scans: number;
  /** Visits with at least one medication row: a low share means the meds are recorded somewhere else. */
  withMeds: number;
}

export interface LineMetrics extends Metrics {
  department: Department;
  serviceLine: string;
}

export interface MonthMetrics extends Metrics {
  month: string;
  department: Department;
}

export interface SegmentMonthMetrics extends Metrics {
  month: string;
  segment: Segment;
}

export type LinkMonth = Omit<MonthSummary, 'chronic' | 'urgentCare'> & { visitsNow: number };

export interface DepartmentOverview {
  linkedMonths: string[];
  scopeMonths: string[];
  /** Months from DEPARTMENTS_START that have visits but no link yet. */
  unlinkedMonths: { month: string; visits: number }[];
  byDepartment: Record<Department, Metrics>;
  bySegment: Record<Segment, Metrics>;
  byLine: LineMetrics[];
  monthly: MonthMetrics[];
  segmentMonthly: SegmentMonthMetrics[];
  links: LinkMonth[];
}

export const emptyMetrics = (): Metrics => ({ visits: 0, patients: 0, doctors: 0, meds: 0, labs: 0, scans: 0, withMeds: 0 });

/** Avg per visit, the DAX way: non-blank fact rows / distinct visits. */
export const perVisit = (n: number, visits: number) => (visits ? n / visits : 0);

interface Row {
  month: string | null;
  department: Department;
  service_line: string | null;
  all_months: number;
  all_lines: number;
  segment: string | null;
  all_segments: number;
  visits: number;
  patients: number;
  doctors: number;
  meds: number;
  labs: number;
  scans: number;
  with_meds: number;
}

/**
 * One pass over the visits of the given months, each visit classified by the
 * department rule (see classifyVisit in link.ts - the CASE below is the same
 * rule) and the three fact tables counted once per visit.
 *
 *   $1 months, $2 Chronic visit ids, $3 Urgent Care visit ids, $4 Family Medicine
 *
 * Patients and doctors are distinct counts and do not add up across months or
 * service lines, so every level the page shows is its own grouping set:
 * month x department (trends), month x department x line (one month picked),
 * department and department x line (all months). all_months / all_lines say
 * which level a row belongs to.
 */
export function departmentSql(): string {
  return `
    with ch as (select distinct unnest($2::text[]) as visit_id),
         ur as (select distinct unnest($3::text[]) as visit_id),
    base as (
      select v.visit_id, v.patient_id, v.practitioner_name, v.month_year,
             nullif(btrim(v.doctor_specialty), '') as spec,
             ch.visit_id is not null as is_chronic,
             ur.visit_id is not null as is_urgent
        from healpath.visits v
        left join ch on ch.visit_id = v.visit_id
        left join ur on ur.visit_id = v.visit_id
       where v.month_year = any($1::text[])
    ),
    cls as (
      select b.*,
             case when is_chronic then 'Chronic'
                  when spec = $4 then case when is_urgent then 'Specialties' else 'Unclassified' end
                  when spec is null then 'Unclassified'
                  else 'Specialties' end as department,
             case when is_chronic then 'Chronic Refill'
                  when spec = $4 then case when is_urgent then 'Urgent Care' else 'Family Medicine (not linked)' end
                  when spec is null then 'No specialty'
                  else spec end as service_line,
             case when is_chronic then 'Chronic'
                  when spec = $4 then case when is_urgent then 'Urgent Care' else 'Unclassified' end
                  when spec is null then 'Unclassified'
                  else 'Other specialties' end as segment
        from base b
    ),
    fd as (select f.visit_id, count(f.brand)::int as n from healpath.drug_fact f join cls c on c.visit_id = f.visit_id group by f.visit_id),
    fl as (select f.visit_id, count(f.tests)::int as n from healpath.lab_fact f join cls c on c.visit_id = f.visit_id group by f.visit_id),
    fs as (select f.visit_id, count(f.tests)::int as n from healpath.scan_fact f join cls c on c.visit_id = f.visit_id group by f.visit_id)
    select c.month_year as month,
           c.department,
           c.service_line,
           grouping(c.month_year)::int as all_months,
           grouping(c.service_line)::int as all_lines,
           c.segment,
           grouping(c.segment)::int as all_segments,
           count(*)::int as visits,
           count(distinct c.patient_id)::int as patients,
           count(distinct c.practitioner_name)::int as doctors,
           coalesce(sum(fd.n), 0)::int as meds,
           coalesce(sum(fl.n), 0)::int as labs,
           coalesce(sum(fs.n), 0)::int as scans,
           count(fd.visit_id)::int as with_meds
      from cls c
      left join fd on fd.visit_id = c.visit_id
      left join fl on fl.visit_id = c.visit_id
      left join fs on fs.visit_id = c.visit_id
     -- Unclassified (a Family Medicine visit with no matching appointment, or no
     -- specialty) is a handful of visits a month: left out of every figure.
     where c.department <> 'Unclassified'
     group by grouping sets (
       (c.month_year, c.department),
       (c.month_year, c.department, c.service_line),
       (c.department),
       (c.department, c.service_line),
       (c.month_year, c.segment),
       (c.segment)
     )`;
}

const toMetrics = (r: Row): Metrics => ({
  visits: Number(r.visits),
  patients: Number(r.patients),
  doctors: Number(r.doctors),
  meds: Number(r.meds),
  labs: Number(r.labs),
  scans: Number(r.scans),
  withMeds: Number(r.with_meds),
});

async function overviewUncached(requested: string | null): Promise<DepartmentOverview> {
  const summaries = (await readMonthSummaries()).filter((s) => s.month >= DEPARTMENTS_START);
  const linkedMonths = summaries.map((s) => s.month).sort();
  const scopeMonths = requested && linkedMonths.includes(requested) ? [requested] : linkedMonths;

  const chronic = summaries.flatMap((s) => s.chronic);
  const urgentCare = summaries.flatMap((s) => s.urgentCare);

  const byDepartment = Object.fromEntries(DEPARTMENTS.map((d) => [d, emptyMetrics()])) as Record<Department, Metrics>;
  const bySegment = Object.fromEntries(SEGMENTS.map((g) => [g, emptyMetrics()])) as Record<Segment, Metrics>;
  const byLine: LineMetrics[] = [];
  const monthly: MonthMetrics[] = [];
  const segmentMonthly: SegmentMonthMetrics[] = [];
  let unlinkedMonths: { month: string; visits: number }[] = [];
  const visitsNow = new Map<string, number>();

  if (hasDb) {
    // One read serves every month choice: the selected month is picked out of
    // its per-month rows, "all" out of the all-month rows. Keyed on when each
    // month was linked, so re-linking a month is a new key.
    const version = summaries.map((s) => `${s.month}@${s.builtAt}`);
    const [rows, visitMonths] = await Promise.all([
      linkedMonths.length
        ? memoRead('departmentRows', version, () =>
            dbQuery<Row>(departmentSql(), [linkedMonths, chronic, urgentCare, FAMILY_MEDICINE]),
          )
        : Promise.resolve([] as Row[]),
      dbQuery<{ month: string; visits: number }>(
        `select month_year as month, count(*)::int as visits from healpath.visits where month_year >= $1 group by 1 order by 1`,
        [DEPARTMENTS_START],
      ),
    ]);

    const single = scopeMonths.length === 1 && linkedMonths.length > 1 ? scopeMonths[0] : null;
    for (const r of rows) {
      const allMonths = Number(r.all_months) === 1;
      const allLines = Number(r.all_lines) === 1;
      if (Number(r.all_segments) === 0) {
        if (!allMonths) segmentMonthly.push({ month: r.month as string, segment: r.segment as Segment, ...toMetrics(r) });
        const inScope = single ? !allMonths && r.month === single : allMonths;
        if (inScope) bySegment[r.segment as Segment] = toMetrics(r);
        continue;
      }
      if (!allMonths && allLines) monthly.push({ month: r.month as string, department: r.department, ...toMetrics(r) });
      const inScope = single ? !allMonths && r.month === single : allMonths;
      if (!inScope) continue;
      if (allLines) byDepartment[r.department] = toMetrics(r);
      else byLine.push({ department: r.department, serviceLine: r.service_line as string, ...toMetrics(r) });
    }
    monthly.sort((a, b) => a.month.localeCompare(b.month) || a.department.localeCompare(b.department));
    segmentMonthly.sort((a, b) => a.month.localeCompare(b.month));
    byLine.sort((a, b) => b.visits - a.visits);

    for (const m of visitMonths) visitsNow.set(m.month, Number(m.visits));
    unlinkedMonths = visitMonths
      .filter((m) => !linkedMonths.includes(m.month))
      .map((m) => ({ month: m.month, visits: Number(m.visits) }));
  }

  const links: LinkMonth[] = summaries.map(({ chronic: _c, urgentCare: _u, ...rest }) => ({
    ...rest,
    visitsNow: visitsNow.get(rest.month) ?? rest.visitsAtBuild,
  }));

  return { linkedMonths, scopeMonths, unlinkedMonths, byDepartment, bySegment, byLine, monthly, segmentMonthly, links };
}

export function getDepartmentOverview(month: string | null): Promise<DepartmentOverview> {
  return overviewUncached(month);
}
