/**
 * A short-lived memo for the expensive dashboard reads.
 *
 * Measured on the live database, the Overview page spent about 4.4 seconds in
 * Postgres per load and did it again on every navigation, because nothing was
 * cached anywhere: the pages are force-dynamic and next.config.js sets
 * staleTimes to zero. The SQL itself has already been cut back about as far as
 * it goes - getKpis now scans visits once instead of six times and getTrends
 * aggregates each fact table once instead of once per month - and the page
 * still took 4.4 seconds, because five queries fired at once into a pool of
 * four connections and the wall time was set by contention rather than by any
 * one query. The work that is left is not to make the queries faster but to
 * stop repeating them.
 *
 * This deliberately follows the pattern already established for the filter
 * enumerations further down lib/queries.ts rather than reaching for
 * unstable_cache, for four reasons:
 *
 *  1. It behaves identically in the RSC runtime, in dev, in the CLI importer and
 *     in tests. unstable_cache needs a request scope, so the importer and the
 *     test suite would have to special-case it - and it could not be measured
 *     from a script.
 *  2. Nothing touches the disk. Next's Data Cache persists to .next/cache, and
 *     a healthcare dashboard should not leave query results lying in a build
 *     directory even when they are aggregates.
 *  3. invalidateDashboardData() already exists and every import route already
 *     calls it, so the invalidation contract is a one-line addition rather than
 *     a new mechanism.
 *  4. The existing enumeration cache solves the same problem the same way, with
 *     the same TTL-plus-generation safety, so there is one idea here, not two.
 *
 * The trade-off is that the memo is per-process: on Vercel each concurrent
 * instance warms its own, and a restart clears it. Cross-instance caching is a
 * separate change, and `unstable_cache` over this same key space is the natural
 * way to add it later.
 *
 * Correctness notes:
 *
 *  - A value is only reused inside its TTL, so an import this process did not
 *    make still surfaces on its own, exactly as the enumeration cache does.
 *  - The generation counter means an invalidation that lands while a read is
 *    already in flight cannot write a pre-import value back into the memo.
 *  - Concurrent callers for the same key share one promise, so a page that asks
 *    four components for the same figure issues one query.
 *  - A rejected read is never cached, and the entry is dropped so the next
 *    caller retries.
 *  - Only a clean live read is kept. The query functions fall back to the
 *    bundled snapshot internally rather than throwing, so a read taken during
 *    an outage returns successfully and used to be memoised like any other -
 *    which meant a snapshot value could be served, with no fallback recorded on
 *    the hits, behind a badge that still said Live. The memo now reads
 *    lib/data-source's outcome markers either side of the call and stores the
 *    result only if the database was actually reached AND nothing degraded. A
 *    degraded read is returned to its caller and then forgotten, so the next
 *    request tries the database again.
 *
 * One contract for callers: a memoised result is SHARED, so treat what comes
 * back as immutable. Sort or splice a copy, never the array you were handed, or
 * the next reader of that entry gets your edit. Every current caller already
 * does this (`[...rows].sort()`, `.slice()`, `.flatMap()`); a new one that does
 * not would corrupt the entry for everybody until its TTL expired.
 */

import { unstable_cache } from 'next/cache';

import { readOutcomeMarker, recordMemoryCacheRead } from './data-source';

/** 60s: long enough to cover somebody clicking between pages, short enough that
 *  any value in here is still recognisably current. */
export const QUERY_TTL_MS = 60_000;

/**
 * The shared layer.
 *
 * The memo above is per-process, and on Vercel that is per instance: measured
 * against production, four calls to /api/trends landing on one warm instance
 * went 4,085 -> 417 ms, while repeat page loads - which tend to get a fresh
 * instance - saw no benefit at all. Next's Data Cache is shared across
 * instances and survives a restart, so it is what makes a cache hit likely for
 * the second person to open a page rather than only for the second click of
 * the first person.
 *
 * Five minutes rather than the memo's sixty seconds: an import calls
 * invalidateDashboardData(), which expires this tag outright, so the TTL is
 * only a backstop for writes this deployment did not make (the CLI importer).
 */
export const SHARED_TTL_SECONDS = 300;

/** Expired by invalidateDashboardData() the moment an import commits. */
export const DATA_TAG = 'healpath-data';

/** Entries are small, but the key space is filter combinations, so it is bounded. */
const MAX_ENTRIES = 240;

interface Entry {
  value: unknown;
  storedAt: number;
  generation: number;
}

const entries = new Map<string, Entry>();
const inFlight = new Map<string, Promise<unknown>>();
let generation = 0;

/**
 * Key order has to be stable or `{...f, month}` and `{month, ...f}` would be two
 * entries for one question. Objects are serialised with their keys sorted.
 */
function stableKey(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableKey).join(',')}]`;
  const object = value as Record<string, unknown>;
  const keys = Object.keys(object).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableKey(object[key])}`).join(',')}}`;
}

/** Oldest-first eviction. The map preserves insertion order, so this is cheap. */
function evictIfFull(): void {
  while (entries.size >= MAX_ENTRIES) {
    const oldest = entries.keys().next();
    if (oldest.done) return;
    entries.delete(oldest.value);
  }
}

/**
 * Drop every memoised read. Called from invalidateDashboardData(), so an import
 * is visible on the very next render rather than up to one TTL later.
 */
export function invalidateQueryCache(): void {
  entries.clear();
  inFlight.clear();
  generation += 1;
}

/** How many entries are warm. Exposed for diagnostics and tests, not for pages. */
export function queryCacheSize(): number {
  return entries.size;
}

/**
 * A read that did not come cleanly from the database, carried out of the shared
 * cache by throwing.
 *
 * This is the whole reason the shared layer is safe. unstable_cache stores
 * whatever its function RETURNS, and our query functions return the bundled
 * snapshot instead of throwing when the database is unreachable - so returning
 * a degraded value would write it into a cache every instance reads, behind a
 * badge that says Live, for the full TTL. Throwing means there is no return
 * value to store: nothing is written, the caller still gets its answer from
 * `value`, and the next request tries the database again.
 */
class DegradedRead extends Error {
  constructor(readonly value: unknown) {
    super('read did not reach the database cleanly');
    this.name = 'DegradedRead';
  }
}

/**
 * Run the read and decide whether it may be cached, by reading lib/data-source's
 * outcome markers either side of it. Clean means the database was actually
 * reached and nothing fell back, failed or came back uncovered.
 */
async function runAndJudge<T>(run: () => Promise<T>): Promise<{ value: T; clean: boolean }> {
  const before = readOutcomeMarker();
  const value = await run();
  const after = readOutcomeMarker();
  return {
    value,
    clean: after.live > before.live && after.degraded === before.degraded,
  };
}

/**
 * Next's cache needs a request scope. The CLI importer, the test suite and the
 * benchmark scripts have none, and there the shared layer is simply skipped -
 * the memo still works, so behaviour is the same everywhere, only the sharing
 * is missing. NEXT_RUNTIME is set by Next itself and by nothing else.
 */
const inNextRuntime = () => Boolean(process.env.NEXT_RUNTIME);

/**
 * The read, through the shared cache when there is one to go through.
 *
 * The wrapper is built per call rather than kept in a registry: its cache key
 * comes from the key parts, so a fresh wrapper for the same key reads the same
 * entry, and nothing accumulates. Worst case a wrapper misses, which costs one
 * query and never returns a wrong answer.
 */
async function readThroughShared<T>(
  key: string,
  run: () => Promise<T>,
): Promise<{ value: T; clean: boolean; fromShared: boolean }> {
  if (!inNextRuntime()) {
    const judged = await runAndJudge(run);
    return { ...judged, fromShared: false };
  }

  // Set the moment our own function starts, so a failure can be attributed:
  // if it never ran, the cache layer itself refused (no request scope, for
  // instance) and the read should simply go direct. The shared layer is an
  // optimisation and must never be the reason a page cannot load.
  let ran = false;

  const cached = unstable_cache(
    async () => {
      ran = true;
      const { value, clean } = await runAndJudge(run);
      if (!clean) throw new DegradedRead(value);
      return { value, producedAt: Date.now() };
    },
    [key],
    { tags: [DATA_TAG], revalidate: SHARED_TTL_SECONDS },
  );

  try {
    const payload = await cached();
    // A hit is anything the shared cache did not produce in this call. The
    // timestamp is what distinguishes the two, and it is only ever used to say
    // so - never to decide whether the value may be used.
    const fromShared = Date.now() - payload.producedAt > 250;
    return { value: payload.value as T, clean: true, fromShared };
  } catch (error) {
    if (error instanceof DegradedRead) {
      return { value: error.value as T, clean: false, fromShared: false };
    }
    if (!ran) {
      const judged = await runAndJudge(run);
      return { ...judged, fromShared: false };
    }
    throw error;
  }
}

/**
 * Memoise one read.
 *
 * `name` namespaces the entry and `args` are what the read varies by - pass the
 * same values the wrapped function receives, and nothing else.
 */
export async function memoRead<T>(
  name: string,
  args: unknown[],
  run: () => Promise<T>,
  ttlMs: number = QUERY_TTL_MS,
): Promise<T> {
  const key = `${name}|${stableKey(args)}`;
  const now = Date.now();

  const hit = entries.get(key);
  if (hit && hit.generation === generation && now - hit.storedAt < ttlMs) {
    // Say so. Without this the request looks like it read nothing at all, and
    // classifyDataSource would fall through to 'live' for a request that never
    // touched the database.
    recordMemoryCacheRead(name, `Served from the in-process memo, read ${Math.round((now - hit.storedAt) / 1000)}s ago.`);
    return hit.value as T;
  }

  const pending = inFlight.get(key);
  if (pending) return pending as Promise<T>;

  const startedAtGeneration = generation;
  const promise = (async () => {
    try {
      const { value, clean, fromShared } = await readThroughShared(key, run);

      // Two conditions, both required: no invalidation landed while this was in
      // flight, and the read was clean. A degraded read is returned to its
      // caller and kept nowhere, so the next request tries the database again.
      if (clean && generation === startedAtGeneration) {
        evictIfFull();
        entries.set(key, { value, storedAt: Date.now(), generation });
      }
      // A value that came from the shared cache was not read in this request
      // either, so it is reported exactly like a memo hit. Without this the
      // request would look like it queried the database and the badge would
      // say Live for a page that never touched it.
      if (fromShared) recordMemoryCacheRead(name, 'Served from the shared data cache.');
      return value;
    } finally {
      inFlight.delete(key);
    }
  })();

  inFlight.set(key, promise);
  return promise;
}
