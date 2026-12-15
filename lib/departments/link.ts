/**
 * Chronic vs Specialties: the visit <-> appointment link.
 *
 * Why a link at all
 * -----------------
 * A visit (healpath.visits) carries the doctor's specialty but not the kind of
 * encounter. Family Medicine doctors see two kinds of patient, and the business
 * rule attributes them to different departments:
 *
 *   Chronic Refill appointment            -> Chronic department
 *   Family Medicine, any other appointment -> Specialties, service line Urgent Care
 *   any other specialty                    -> Specialties, under that specialty
 *
 * Only the appointment export says which kind an encounter was, so every visit
 * is matched to the appointment it came from, and takes that appointment's id
 * and type.
 *
 * The key
 * -------
 * The export's "Insured Member" is the visit's patient_id (verified: MRN is a
 * different number and matches nothing). A visit matches an appointment for the
 * same patient, on the same calendar day, with the same doctor; inside that the
 * nearest appointment time wins. Completed appointments are preferred, but an
 * appointment left Pending / Waiting Room is still the encounter when the keys
 * agree - the visit exists, so the consultation happened and only the record
 * was left open. Each appointment backs at most one visit and each visit takes
 * at most one appointment.
 *
 * Doctors are compared by resolved practitioner id, never by name: the two
 * systems spell names differently (56% matched on names, 99.9% on ids). The
 * caller resolves both sides through the capacity alias table and passes keys.
 *
 * Visit times are stored as local clock time tagged UTC. Compare them as they
 * are stored; converting to Africa/Cairo shifts every visit by 2-3 hours and
 * drops evening visits onto the next day.
 *
 * PHI
 * ---
 * Only seven columns of the export are ever read, cell by cell, so no object
 * holding a patient's name, mobile, MRN or insurer is ever built. The patient
 * number is used in memory to match and is never part of the output.
 */

import * as XLSX from 'xlsx';

import { parseWhen } from '../capacity/appointment-parser';
import { normalizePersonName } from '../capacity/names';

export const FAMILY_MEDICINE = 'Family Medicine (Immediate Booking)';
export const CHRONIC_REFILL = 'Chronic Refill';

export type Department = 'Chronic' | 'Specialties' | 'Unclassified';

// ---------------------------------------------------------------------------
// Classification
// ---------------------------------------------------------------------------

export interface Classification {
  department: Department;
  serviceLine: string;
}

/**
 * The department rule, for one visit.
 *
 * `linkedType` is the type of the appointment the visit was matched to, or null
 * when it matched none. `linkedMonth` says whether the visit's month has been
 * linked at all - an unlinked month cannot tell Chronic from Urgent Care, so its
 * Family Medicine visits are Unclassified rather than guessed.
 *
 * The SQL in lib/departments/queries.ts applies the same rule to the sets this
 * module produces; tests/departments-link.test.ts pins both to these cases.
 */
export function classifyVisit(
  specialty: string | null | undefined,
  linkedType: string | null | undefined,
  linkedMonth = true,
): Classification {
  const spec = (specialty ?? '').trim();
  if (linkedType === CHRONIC_REFILL) return { department: 'Chronic', serviceLine: CHRONIC_REFILL };
  if (spec === FAMILY_MEDICINE) {
    if (linkedMonth && linkedType) return { department: 'Specialties', serviceLine: 'Urgent Care' };
    return { department: 'Unclassified', serviceLine: 'Family Medicine (not linked)' };
  }
  if (!spec) return { department: 'Unclassified', serviceLine: 'No specialty' };
  return { department: 'Specialties', serviceLine: spec };
}

// ---------------------------------------------------------------------------
// Reading the appointment export
// ---------------------------------------------------------------------------

export interface ExportAppointment {
  appointmentId: string;
  /** Digits of Insured Member, as written. Cleaned against known ids at match time. */
  patientDigits: string;
  date: string; // YYYY-MM-DD
  minute: number | null;
  doctorName: string;
  type: string | null;
  mode: string | null;
  status: string | null;
}

export interface ParsedExport {
  appointments: ExportAppointment[];
  months: string[];
  missingColumns: string[];
  rowsRead: number;
  rowsSkipped: number;
}

/** The only columns read. Everything else in the export is never touched. */
const COLUMNS = {
  appointmentId: ['appointment id'],
  patient: ['insured member'],
  when: ['appointment date'],
  doctor: ['practitioner name'],
  type: ['appointment type'],
  mode: ['appointment mode'],
  status: ['appointment status'],
} as const;

type ColumnKey = keyof typeof COLUMNS;

const foldHeader = (value: unknown) => String(value ?? '').toLowerCase().replace(/\s+/g, ' ').trim();

function cellText(sheet: XLSX.WorkSheet, r: number, c: number): string {
  const cell = sheet[XLSX.utils.encode_cell({ r, c })];
  if (!cell || cell.v == null) return '';
  return String(cell.w ?? cell.v).trim();
}

function cellValue(sheet: XLSX.WorkSheet, r: number, c: number): unknown {
  const cell = sheet[XLSX.utils.encode_cell({ r, c })];
  return cell ? cell.v : null;
}

export function parseAppointmentExport(buffer: Buffer | ArrayBuffer | Uint8Array): ParsedExport {
  const workbook = XLSX.read(buffer, { type: 'buffer', cellDates: false });
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  if (!sheet || !sheet['!ref']) {
    return { appointments: [], months: [], missingColumns: Object.keys(COLUMNS), rowsRead: 0, rowsSkipped: 0 };
  }
  const range = XLSX.utils.decode_range(sheet['!ref']);

  const index: Partial<Record<ColumnKey, number>> = {};
  for (let c = range.s.c; c <= range.e.c; c++) {
    const header = foldHeader(cellValue(sheet, range.s.r, c));
    for (const key of Object.keys(COLUMNS) as ColumnKey[]) {
      if (index[key] == null && (COLUMNS[key] as readonly string[]).includes(header)) index[key] = c;
    }
  }
  const required: ColumnKey[] = ['appointmentId', 'patient', 'when', 'doctor', 'type'];
  const missingColumns = required.filter((key) => index[key] == null).map((key) => COLUMNS[key][0]);
  if (missingColumns.length) {
    return { appointments: [], months: [], missingColumns, rowsRead: 0, rowsSkipped: 0 };
  }

  const appointments: ExportAppointment[] = [];
  const months = new Set<string>();
  let rowsRead = 0;
  let rowsSkipped = 0;
  for (let r = range.s.r + 1; r <= range.e.r; r++) {
    const appointmentId = cellText(sheet, r, index.appointmentId!);
    const whenValue = cellValue(sheet, r, index.when!);
    if (!appointmentId && whenValue == null) continue; // blank line
    rowsRead++;
    const when = parseWhen(whenValue, 'dmy');
    if (!appointmentId || !when) {
      rowsSkipped++;
      continue;
    }
    months.add(when.date.slice(0, 7));
    appointments.push({
      appointmentId,
      patientDigits: cellText(sheet, r, index.patient!).replace(/\D/g, ''),
      date: when.date,
      minute: when.min,
      doctorName: cellText(sheet, r, index.doctor!),
      type: cellText(sheet, r, index.type!) || null,
      mode: index.mode != null ? cellText(sheet, r, index.mode) || null : null,
      status: index.status != null ? cellText(sheet, r, index.status) || null : null,
    });
  }
  return { appointments, months: [...months].sort(), missingColumns: [], rowsRead, rowsSkipped };
}

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

export interface LinkVisit {
  visitId: string;
  patientId: string | null;
  date: string; // YYYY-MM-DD, as stored
  minute: number | null;
  doctorKey: string;
  specialty: string | null;
}

export interface LinkAppointment {
  appointmentId: string;
  patientId: string;
  date: string;
  minute: number | null;
  doctorKey: string;
  type: string | null;
  mode: string | null;
  status: string | null;
}

/**
 * Insured Member as a patient id.
 *
 * Written values carry stray dots and dashes ("12345678.", ".12345678") and a
 * few longer strings that contain the id. Digits only; when that is longer
 * than a known id, the 8-digit window that is a known patient wins.
 */
export function cleanPatientId(digits: string, knownIds?: Set<string>): string {
  if (!digits) return '';
  if (!knownIds || digits.length <= 8 || knownIds.has(digits)) return digits;
  for (let i = 0; i + 8 <= digits.length; i++) {
    const window = digits.slice(i, i + 8);
    if (knownIds.has(window)) return window;
  }
  return digits;
}

/** Doctor key: the resolved practitioner id when known, else the folded name. */
export function doctorKey(name: string | null | undefined, resolve: Map<string, string>): string {
  const folded = normalizePersonName(name);
  return resolve.get(folded) ?? `name:${folded}`;
}

const isCompleted = (status: string | null) => /^completed$/i.test((status ?? '').trim());

/** Ranks a candidate pair: any Completed appointment beats every other status. */
const STATUS_PENALTY = 100_000;
/** A missing time still lets the keys match, but loses to any timed candidate. */
const UNTIMED_GAP = 24 * 60;

export interface LinkStats {
  visits: number;
  linked: number;
  linkedNotCompleted: number;
  unlinkedNoPatient: number;
  unlinkedSameDayOtherDoctor: number;
  unlinkedNoAppointment: number;
  familyMedicineVisits: number;
  familyMedicineLinked: number;
  chronic: number;
  urgentCare: number;
  appointmentsCompleted: number;
  completedWithVisit: number;
}

export interface LinkResult {
  /** visitId -> the appointment it came from. */
  links: Map<string, LinkAppointment>;
  stats: LinkStats;
}

export function matchVisits(visits: LinkVisit[], appointments: LinkAppointment[]): LinkResult {
  const key = (patient: string, date: string, doctor: string) => `${patient}|${date}|${doctor}`;

  const byKey = new Map<string, LinkAppointment[]>();
  const patientDays = new Set<string>();
  for (const a of appointments) {
    if (!a.patientId) continue;
    const k = key(a.patientId, a.date, a.doctorKey);
    const list = byKey.get(k);
    if (list) list.push(a);
    else byKey.set(k, [a]);
    patientDays.add(`${a.patientId}|${a.date}`);
  }

  const visitsByKey = new Map<string, LinkVisit[]>();
  for (const v of visits) {
    if (!v.patientId) continue;
    const k = key(v.patientId, v.date, v.doctorKey);
    const list = visitsByKey.get(k);
    if (list) list.push(v);
    else visitsByKey.set(k, [v]);
  }

  const links = new Map<string, LinkAppointment>();
  const used = new Set<string>();
  for (const [k, group] of visitsByKey) {
    const candidates = byKey.get(k);
    if (!candidates) continue;
    const pairs: [number, LinkVisit, LinkAppointment][] = [];
    for (const v of group) {
      for (const a of candidates) {
        const gap = v.minute == null || a.minute == null ? UNTIMED_GAP : Math.abs(a.minute - v.minute);
        pairs.push([gap + (isCompleted(a.status) ? 0 : STATUS_PENALTY), v, a]);
      }
    }
    // Smallest gap first; ties broken by ids so a rerun gives the same link.
    pairs.sort((p, q) => p[0] - q[0] || p[1].visitId.localeCompare(q[1].visitId) || p[2].appointmentId.localeCompare(q[2].appointmentId));
    for (const [, v, a] of pairs) {
      if (links.has(v.visitId) || used.has(a.appointmentId)) continue;
      links.set(v.visitId, a);
      used.add(a.appointmentId);
    }
  }

  const stats: LinkStats = {
    visits: visits.length,
    linked: links.size,
    linkedNotCompleted: 0,
    unlinkedNoPatient: 0,
    unlinkedSameDayOtherDoctor: 0,
    unlinkedNoAppointment: 0,
    familyMedicineVisits: 0,
    familyMedicineLinked: 0,
    chronic: 0,
    urgentCare: 0,
    appointmentsCompleted: 0,
    completedWithVisit: 0,
  };
  for (const a of links.values()) if (!isCompleted(a.status)) stats.linkedNotCompleted++;
  for (const v of visits) {
    const a = links.get(v.visitId);
    if (!a) {
      if (!v.patientId) stats.unlinkedNoPatient++;
      else if (patientDays.has(`${v.patientId}|${v.date}`)) stats.unlinkedSameDayOtherDoctor++;
      else stats.unlinkedNoAppointment++;
    }
    const c = classifyVisit(v.specialty, a?.type ?? null);
    if (c.department === 'Chronic') stats.chronic++;
    if (c.serviceLine === 'Urgent Care') stats.urgentCare++;
    if ((v.specialty ?? '').trim() === FAMILY_MEDICINE) {
      stats.familyMedicineVisits++;
      if (a) stats.familyMedicineLinked++;
    }
  }
  for (const a of appointments) {
    if (!isCompleted(a.status)) continue;
    stats.appointmentsCompleted++;
    if (used.has(a.appointmentId)) stats.completedWithVisit++;
  }
  return { links, stats };
}
