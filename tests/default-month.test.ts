import test from 'node:test';
import assert from 'node:assert/strict';

import { resolveFilters } from '../lib/queries';
import { ALL_MONTHS } from '../lib/types';
import { currentReportingLabel, currentReportingMonth } from '../lib/export/constants';

/**
 * Every dashboard page now opens on the latest month the data holds instead of
 * on every month ever imported. That turns one parameter into three states, and
 * each way of confusing them shows the wrong numbers to somebody:
 *
 *   absent     -> the page default (latest month)
 *   'all'      -> every month, explicitly
 *   '2026-12'  -> that month
 *
 * The old behaviour - absent meaning every month - is the one that must NOT
 * come back, because it is indistinguishable from "I did not choose yet".
 */

const honour = { doctor: true, drug: true, disease: true };

test('a page with no month in the URL opens on the default month', () => {
  const f = resolveFilters({}, honour, { month: '2026-12' });
  assert.equal(f.month, '2026-12');
});

test('an explicit month always wins over the default', () => {
  const f = resolveFilters({ month: '2026-09' }, honour, { month: '2026-12' });
  assert.equal(f.month, '2026-09');
});

test('"all months" is every month, and the default does not override it', () => {
  const f = resolveFilters({ month: ALL_MONTHS }, honour, { month: '2026-12' });
  assert.equal(f.month, null, 'null is how the query layer says "no month filter"');
});

test('with no default available the page still falls back to every month', () => {
  // An empty database, or an enumeration that could not be read: showing
  // nothing would be worse than showing everything.
  assert.equal(resolveFilters({}, honour, { month: null }).month, null);
  assert.equal(resolveFilters({}, honour, {}).month, null);
  assert.equal(resolveFilters({}, honour).month, null);
});

test('the default month never leaks into the other filters', () => {
  const f = resolveFilters(
    { specialty: 'Internal Medicine', doctor: 'Dr Example', riskCarrier: 'Carrier' },
    honour,
    { month: '2026-12' },
  );
  assert.equal(f.month, '2026-12');
  assert.equal(f.specialty, 'Internal Medicine');
  assert.equal(f.doctor, 'Dr Example');
  assert.equal(f.riskCarrier, 'Carrier');
});

test('an export header never prints the raw "all" sentinel', () => {
  // ExportToolbar reads the same parameter. Before the helper was used for the
  // label, month=all put the literal word "all" where a reporting month goes.
  assert.equal(currentReportingLabel(ALL_MONTHS), 'All months');
  assert.equal(currentReportingMonth(ALL_MONTHS), 'all-months');
  assert.equal(currentReportingLabel('2026-12'), '2026-12');
  assert.equal(currentReportingMonth('2026-12'), '2026-12');
});

test('the sentinel cannot collide with a real month', () => {
  // month_year values are YYYY-MM, so 'all' can never be one of them.
  assert.ok(!/^\d{4}-\d{2}$/.test(ALL_MONTHS));
});
