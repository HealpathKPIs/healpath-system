import test from 'node:test';
import assert from 'node:assert/strict';

import * as XLSX from 'xlsx';

import {
  CHRONIC_REFILL,
  FAMILY_MEDICINE,
  classifyVisit,
  cleanPatientId,
  doctorKey,
  matchVisits,
  parseAppointmentExport,
  type LinkAppointment,
  type LinkVisit,
} from '../lib/departments/link';

const visit = (over: Partial<LinkVisit> & { visitId: string }): LinkVisit => ({
  patientId: '50000001',
  date: '2026-10-05',
  minute: 600,
  doctorKey: '7',
  specialty: FAMILY_MEDICINE,
  ...over,
});

const appt = (over: Partial<LinkAppointment> & { appointmentId: string }): LinkAppointment => ({
  patientId: '50000001',
  date: '2026-10-05',
  minute: 600,
  doctorKey: '7',
  type: 'Normal',
  mode: 'Phone Call',
  status: 'Completed',
  ...over,
});

test('classify: Chronic Refill is Chronic whatever the specialty', () => {
  assert.deepEqual(classifyVisit(FAMILY_MEDICINE, CHRONIC_REFILL), { department: 'Chronic', serviceLine: CHRONIC_REFILL });
  assert.deepEqual(classifyVisit('Internal Medicine', CHRONIC_REFILL), { department: 'Chronic', serviceLine: CHRONIC_REFILL });
});

test('classify: Family Medicine on a Normal appointment is Urgent Care under Specialties', () => {
  assert.deepEqual(classifyVisit(FAMILY_MEDICINE, 'Normal'), { department: 'Specialties', serviceLine: 'Urgent Care' });
});

test('classify: unlinked Family Medicine is Unclassified, never guessed', () => {
  assert.equal(classifyVisit(FAMILY_MEDICINE, null).department, 'Unclassified');
  assert.equal(classifyVisit(FAMILY_MEDICINE, 'Normal', false).department, 'Unclassified');
});

test('classify: other specialties are Specialties under their own name, linked or not', () => {
  assert.deepEqual(classifyVisit('Orthopedics', null), { department: 'Specialties', serviceLine: 'Orthopedics' });
  assert.deepEqual(classifyVisit('Orthopedics', 'Normal'), { department: 'Specialties', serviceLine: 'Orthopedics' });
  assert.equal(classifyVisit(null, null).department, 'Unclassified');
  assert.equal(classifyVisit('  ', 'Normal').department, 'Unclassified');
});

test('patient id: stray punctuation is already gone, long values resolve to a known 8-digit id', () => {
  const known = new Set(['51234567']);
  assert.equal(cleanPatientId('51234567', known), '51234567');
  assert.equal(cleanPatientId('0051234567999', known), '51234567');
  assert.equal(cleanPatientId('99999999999', known), '99999999999');
  assert.equal(cleanPatientId('', known), '');
});

test('doctor key: resolved through the alias map, folded name otherwise', () => {
  const resolve = new Map([['salma elshamy', '12']]);
  assert.equal(doctorKey('Dr. Salma  Elshamy', resolve), '12');
  assert.equal(doctorKey('Someone Else', resolve), 'name:someone else');
});

test('match: patient + day + doctor, nearest time wins', () => {
  const { links } = matchVisits(
    [visit({ visitId: 'v1', minute: 610 })],
    [appt({ appointmentId: 'a-far', minute: 480 }), appt({ appointmentId: 'a-near', minute: 600, type: CHRONIC_REFILL })],
  );
  assert.equal(links.get('v1')?.appointmentId, 'a-near');
});

test('match: a Completed appointment beats a closer Pending one', () => {
  const { links, stats } = matchVisits(
    [visit({ visitId: 'v1', minute: 600 })],
    [appt({ appointmentId: 'pending', minute: 600, status: 'Pending' }), appt({ appointmentId: 'done', minute: 700 })],
  );
  assert.equal(links.get('v1')?.appointmentId, 'done');
  assert.equal(stats.linkedNotCompleted, 0);
});

test('match: a Pending appointment still links when it is the only one, and keeps its type', () => {
  const { links, stats } = matchVisits(
    [visit({ visitId: 'v1' })],
    [appt({ appointmentId: 'p', status: 'Pending', type: CHRONIC_REFILL })],
  );
  assert.equal(links.get('v1')?.type, CHRONIC_REFILL);
  assert.equal(stats.linkedNotCompleted, 1);
  assert.equal(stats.chronic, 1);
});

test('match: one appointment backs one visit only', () => {
  const { links } = matchVisits(
    [visit({ visitId: 'v1', minute: 600 }), visit({ visitId: 'v2', minute: 605 })],
    [appt({ appointmentId: 'only' })],
  );
  assert.equal(links.size, 1);
  assert.equal(links.get('v1')?.appointmentId, 'only');
});

test('match: another doctor, another day or another patient never link', () => {
  const { links, stats } = matchVisits(
    [
      visit({ visitId: 'other-doctor', doctorKey: '8' }),
      visit({ visitId: 'other-day', date: '2026-10-06' }),
      visit({ visitId: 'other-patient', patientId: '50000002' }),
      visit({ visitId: 'no-patient', patientId: null }),
    ],
    [appt({ appointmentId: 'a' })],
  );
  assert.equal(links.size, 0);
  assert.equal(stats.unlinkedSameDayOtherDoctor, 1);
  assert.equal(stats.unlinkedNoAppointment, 2);
  assert.equal(stats.unlinkedNoPatient, 1);
});

test('match: stats split Family Medicine into Chronic and Urgent Care', () => {
  const { stats } = matchVisits(
    [
      visit({ visitId: 'c', patientId: '1' }),
      visit({ visitId: 'u', patientId: '2' }),
      visit({ visitId: 'x', patientId: '3' }),
      visit({ visitId: 'o', patientId: '4', specialty: 'Dermatology' }),
    ],
    [
      appt({ appointmentId: 'ac', patientId: '1', type: CHRONIC_REFILL }),
      appt({ appointmentId: 'au', patientId: '2' }),
      appt({ appointmentId: 'ao', patientId: '4' }),
    ],
  );
  assert.equal(stats.familyMedicineVisits, 3);
  assert.equal(stats.familyMedicineLinked, 2);
  assert.equal(stats.chronic, 1);
  assert.equal(stats.urgentCare, 1);
});

function workbook(rows: unknown[][]): Buffer {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), 'ExportAppointment');
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

test('export: reads the seven columns, dd/mm/yyyy dates, and ignores the rest', () => {
  const parsed = parseAppointmentExport(
    workbook([
      ['Appointment Id', 'Patient Name', 'Appointment Date', 'Practitioner Name', 'Appointment Status', 'Appointment Type', 'Appointment Mode', 'Patient MRN', 'Insured Member'],
      [101, 'Somebody', '05/10/2026 - 09:45 PM', 'Dr Salma', 'Completed', 'Chronic Refill', 'Phone Call', 1234, '51234567.'],
      [102, 'Somebody', '01/11/2026 - 12:05 AM', 'Dr Salma', 'Pending', 'Normal', 'Video', 1235, '.51234568'],
      [null, null, null, null, null, null, null, null, null],
      [103, 'Somebody', 'not a date', 'Dr Salma', 'Completed', 'Normal', 'Video', 1236, '51234569'],
    ]),
  );
  assert.deepEqual(parsed.missingColumns, []);
  assert.deepEqual(parsed.months, ['2026-10', '2026-11']);
  assert.equal(parsed.rowsRead, 3);
  assert.equal(parsed.rowsSkipped, 1);
  assert.deepEqual(parsed.appointments[0], {
    appointmentId: '101',
    patientDigits: '51234567',
    date: '2026-10-05',
    minute: 21 * 60 + 45,
    doctorName: 'Dr Salma',
    type: 'Chronic Refill',
    mode: 'Phone Call',
    status: 'Completed',
  });
  assert.equal(parsed.appointments[1].minute, 5);
  // Nothing from the patient columns other than the id digits is carried.
  assert.ok(!JSON.stringify(parsed).includes('Somebody'));
});

test('export: names the missing columns instead of guessing', () => {
  const parsed = parseAppointmentExport(workbook([['Appointment Id', 'Appointment Date'], [1, '05/10/2026 - 09:45 PM']]));
  assert.deepEqual(parsed.missingColumns, ['insured member', 'practitioner name', 'appointment type']);
  assert.equal(parsed.appointments.length, 0);
});
