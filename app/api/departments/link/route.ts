import { NextResponse, type NextRequest } from 'next/server';

import { requireAdminApi } from '@/lib/api-auth';
import { getCurrentProfile } from '@/lib/auth-server';
import { CapacityStorageError, assertObjectKey, downloadObject, removeObjects } from '@/lib/capacity/storage';
import { invalidateDashboardData } from '@/lib/data-refresh';
import { buildLinksFromExport } from '@/lib/departments/build';
import { parseAppointmentExport } from '@/lib/departments/link';
import { forgetMonthSummaries } from '@/lib/departments/store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/**
 * Link a month of visits to the appointment export.
 *
 * The browser uploads the export to storage through the existing
 * /api/capacity/uploads route (kind "appointments") and posts the object key
 * here. This route reads it, links every month it covers, saves the result and
 * deletes the upload. Nothing in the capacity tables or the visits table is
 * written.
 */
export async function POST(req: NextRequest) {
  const authError = await requireAdminApi();
  if (authError) return authError;

  let body: { objectKey?: string; fileName?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Expected a JSON body.' }, { status: 400 });
  }
  const objectKey = String(body.objectKey ?? '');
  const fileName = String(body.fileName ?? '').trim() || 'appointments.xlsx';

  try {
    assertObjectKey(objectKey, 'appointments');
  } catch {
    return NextResponse.json({ error: 'That upload reference is not valid.' }, { status: 400 });
  }

  try {
    const started = Date.now();
    const buffer = await downloadObject(objectKey);
    const parsed = parseAppointmentExport(buffer);
    if (parsed.missingColumns.length) {
      return NextResponse.json(
        { error: `This does not look like the appointment export. Missing columns: ${parsed.missingColumns.join(', ')}.` },
        { status: 400 },
      );
    }
    if (!parsed.appointments.length) {
      return NextResponse.json({ error: 'The file has no appointments with a readable date.' }, { status: 400 });
    }

    const profile = await getCurrentProfile();
    const months = await buildLinksFromExport(parsed, fileName, profile?.email ?? null);

    forgetMonthSummaries();
    invalidateDashboardData();

    return NextResponse.json({
      fileName,
      rowsRead: parsed.rowsRead,
      rowsSkipped: parsed.rowsSkipped,
      months,
      durationMs: Date.now() - started,
    });
  } catch (error) {
    if (error instanceof CapacityStorageError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error('departments link failed:', error);
    return NextResponse.json({ error: (error as Error).message }, { status: 500 });
  } finally {
    // The export carries patient names and phone numbers. It is not kept.
    await removeObjects([objectKey]);
  }
}
