import 'server-only';

import { dbQuery } from '@/lib/pg';

import {
  CHRONIC_REFILL,
  FAMILY_MEDICINE,
  cleanPatientId,
  matchVisits,
  type LinkAppointment,
  type LinkStats,
  type LinkVisit,
  type ParsedExport,
} from './link';
import { saveMonth, type LinkTraceRow, type MonthSummary } from './store';
import { normalizePersonName } from '../capacity/names';

/**
 * Folded doctor name -> practitioner id, from the capacity name tables.
 *
 * Every alias somebody confirmed on the Match Names page, plus each
 * practitioner's own key. Rejected aliases are "not the same person" and are
 * left out. Both sides of the match go through this one map.
 */
async function loadDoctorResolver(): Promise<Map<string, string>> {
  const rows = await dbQuery<{ k: string; p: string }>(`
    select alias_key as k, practitioner_id::text as p
      from healpath.capacity_practitioner_aliases
     where source <> 'rejected'
    union all
    select name_key, id::text from healpath.capacity_practitioners
  `);
  const map = new Map<string, string>();
  for (const row of rows) if (row.k && !map.has(row.k)) map.set(row.k, row.p);
  return map;
}

const resolveKey = (folded: string, resolver: Map<string, string>) => resolver.get(folded) ?? `name:${folded}`;

async function loadVisits(month: string, resolver: Map<string, string>): Promise<LinkVisit[]> {
  // Dates and minutes read as stored (local clock time tagged UTC). See link.ts.
  const rows = await dbQuery<{ visit_id: string; pid: string | null; d: string | null; m: number | null; dockey: string; spec: string | null }>(
    `select v.visit_id,
            v.patient_id::text as pid,
            to_char(v.prescription_date at time zone 'UTC', 'YYYY-MM-DD') as d,
            (extract(hour from v.prescription_date at time zone 'UTC') * 60
              + extract(minute from v.prescription_date at time zone 'UTC'))::int as m,
            healpath.capacity_name_key(v.practitioner_name) as dockey,
            v.doctor_specialty as spec
       from healpath.visits v
      where v.month_year = $1`,
    [month],
  );
  return rows
    .filter((r) => r.d)
    .map((r) => ({
      visitId: r.visit_id,
      patientId: r.pid,
      date: r.d as string,
      minute: r.m == null ? null : Number(r.m),
      doctorKey: resolveKey(r.dockey ?? '', resolver),
      specialty: r.spec,
    }));
}

export interface MonthBuildResult {
  month: string;
  status: 'linked' | 'skipped';
  reason?: string;
  appointments: number;
  appointmentsFrom?: string;
  appointmentsTo?: string;
  stats?: LinkStats;
}

/**
 * Build and save the link for every month the export covers.
 *
 * Each month is replaced whole, so uploading a full month over an earlier
 * partial one simply supersedes it. A month with no visits yet is skipped and
 * reported: link it again once the visits extract for that month is imported.
 */
export async function buildLinksFromExport(
  parsed: ParsedExport,
  sourceFile: string,
  builtBy: string | null,
): Promise<MonthBuildResult[]> {
  const { results, months } = await linkExport(parsed, sourceFile, builtBy);
  for (const { summary, trace } of months) await saveMonth(summary, trace);
  return results;
}

/** Everything buildLinksFromExport does except saving. Reads the database only. */
export async function linkExport(
  parsed: ParsedExport,
  sourceFile: string,
  builtBy: string | null,
): Promise<{ results: MonthBuildResult[]; months: { summary: MonthSummary; trace: LinkTraceRow[] }[] }> {
  const resolver = await loadDoctorResolver();
  const results: MonthBuildResult[] = [];
  const months: { summary: MonthSummary; trace: LinkTraceRow[] }[] = [];

  for (const month of parsed.months) {
    const monthAppointments = parsed.appointments.filter((a) => a.date.startsWith(month));
    const days = monthAppointments.map((a) => a.date).sort();
    const visits = await loadVisits(month, resolver);
    if (!visits.length) {
      results.push({
        month,
        status: 'skipped',
        reason: 'No visits are imported for this month yet. Import the visits extract, then upload this file again.',
        appointments: monthAppointments.length,
      });
      continue;
    }

    const knownIds = new Set(visits.map((v) => v.patientId).filter((p): p is string => Boolean(p)));
    const appointments: LinkAppointment[] = monthAppointments.map((a) => ({
      appointmentId: a.appointmentId,
      patientId: cleanPatientId(a.patientDigits, knownIds),
      date: a.date,
      minute: a.minute,
      doctorKey: resolveKey(normalizePersonName(a.doctorName), resolver),
      type: a.type,
      mode: a.mode,
      status: a.status,
    }));

    const { links, stats } = matchVisits(visits, appointments);

    const chronic: string[] = [];
    const urgentCare: string[] = [];
    const trace: LinkTraceRow[] = [];
    for (const v of visits) {
      const a = links.get(v.visitId);
      if (!a) continue;
      trace.push([v.visitId, a.appointmentId, a.type, a.mode, a.status]);
      if (a.type === CHRONIC_REFILL) chronic.push(v.visitId);
      else if ((v.specialty ?? '').trim() === FAMILY_MEDICINE) urgentCare.push(v.visitId);
    }

    const summary: MonthSummary = {
      version: 1,
      month,
      builtAt: new Date().toISOString(),
      builtBy,
      sourceFile,
      appointmentsFrom: days[0],
      appointmentsTo: days[days.length - 1],
      appointments: monthAppointments.length,
      visitsAtBuild: visits.length,
      stats,
      chronic,
      urgentCare,
    };
    months.push({ summary, trace });
    results.push({
      month,
      status: 'linked',
      appointments: monthAppointments.length,
      appointmentsFrom: summary.appointmentsFrom,
      appointmentsTo: summary.appointmentsTo,
      stats,
    });
  }
  return { results, months };
}
