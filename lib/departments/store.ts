import 'server-only';

import { hasSupabase, supabase } from '@/lib/supabase';

import type { LinkStats } from './link';

/**
 * Where the visit <-> appointment link is kept.
 *
 * Not in the database, on purpose: the link needs no migration and no change to
 * any importer. It lives as JSON in its own private storage bucket, one month
 * per object, written by POST /api/departments/link and read by the page.
 *
 * Two objects per month:
 *   months/YYYY-MM.json        the summary the page reads: the visit ids that are
 *                              Chronic, the Family Medicine visit ids that are
 *                              Urgent Care, and the match statistics. Small.
 *   links/YYYY-MM.json         the full trace, visit id -> appointment id, type
 *                              and mode, for anyone who needs to check a number.
 *
 * Neither holds a patient id, a name or anything else from the patient columns
 * of the export.
 *
 * The bucket is created on first write. It is private with no policies, like
 * capacity-imports: only the service role on the server reads or writes it.
 */

export const LINK_BUCKET = 'department-links';
const MONTH_RE = /^\d{4}-\d{2}$/;

export interface MonthSummary {
  version: 1;
  month: string;
  builtAt: string;
  builtBy: string | null;
  sourceFile: string;
  /** First and last appointment day in the export for this month: a short range means a partial month. */
  appointmentsFrom: string;
  appointmentsTo: string;
  appointments: number;
  /** Visits in the month when the link was built; more now means new visits arrived since. */
  visitsAtBuild: number;
  stats: LinkStats;
  chronic: string[];
  urgentCare: string[];
}

/** [visitId, appointmentId, type, mode, status] */
export type LinkTraceRow = [string, string, string | null, string | null, string | null];

export class LinkStoreError extends Error {}

function client() {
  if (!hasSupabase || !supabase) throw new LinkStoreError('Supabase storage is not configured.');
  return supabase;
}

let bucketReady = false;

async function ensureBucket(): Promise<void> {
  if (bucketReady) return;
  const storage = client().storage;
  const { data } = await storage.getBucket(LINK_BUCKET);
  if (!data) {
    const { error } = await storage.createBucket(LINK_BUCKET, {
      public: false,
      allowedMimeTypes: ['application/json'],
      fileSizeLimit: 20 * 1024 * 1024,
    });
    // Two first writes racing each other: the loser sees "already exists".
    if (error && !/exist/i.test(error.message)) throw new LinkStoreError(`Could not create the link bucket: ${error.message}`);
  }
  bucketReady = true;
}

async function putJson(path: string, value: unknown): Promise<void> {
  const body = Buffer.from(JSON.stringify(value), 'utf8');
  const { error } = await client().storage.from(LINK_BUCKET).upload(path, body, {
    contentType: 'application/json',
    upsert: true,
  });
  if (error) throw new LinkStoreError(`Could not save ${path}: ${error.message}`);
}

export async function saveMonth(summary: MonthSummary, trace: LinkTraceRow[]): Promise<void> {
  if (!MONTH_RE.test(summary.month)) throw new LinkStoreError(`Not a month: ${summary.month}`);
  await ensureBucket();
  // Trace first: a summary without its trace is worse than no summary.
  await putJson(`links/${summary.month}.json`, trace);
  await putJson(`months/${summary.month}.json`, summary);
  summaries = null;
}

// The page reads every summary on each render; they change only when somebody
// uploads, and that path clears this. The TTL bounds staleness across
// serverless instances, which do not share memory.
const TTL_MS = 60_000;
let summaries: { at: number; value: Promise<MonthSummary[]> } | null = null;

async function loadSummaries(): Promise<MonthSummary[]> {
  if (!hasSupabase || !supabase) return [];
  const storage = supabase.storage.from(LINK_BUCKET);
  const { data: listing, error } = await storage.list('months', { limit: 1000 });
  // No bucket yet simply means nothing has been linked.
  if (error || !listing) return [];
  const names = listing.map((o) => o.name).filter((n) => MONTH_RE.test(n.replace(/\.json$/, ''))).sort();
  const out = await Promise.all(
    names.map(async (name) => {
      const { data } = await storage.download(`months/${name}`);
      if (!data) return null;
      try {
        return JSON.parse(await data.text()) as MonthSummary;
      } catch {
        return null;
      }
    }),
  );
  return out.filter((s): s is MonthSummary => Boolean(s && s.version === 1 && MONTH_RE.test(s.month)));
}

export function readMonthSummaries(): Promise<MonthSummary[]> {
  const now = Date.now();
  if (summaries && now - summaries.at < TTL_MS) return summaries.value;
  const value = loadSummaries().catch((error) => {
    console.warn('departments: could not read link summaries:', (error as Error).message);
    summaries = null;
    return [] as MonthSummary[];
  });
  summaries = { at: now, value };
  return value;
}

export function forgetMonthSummaries(): void {
  summaries = null;
}
