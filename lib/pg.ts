// Server-side direct Postgres access to the Supabase database.
//
// Used by the query layer to run the Power BI metric SQL as PARAMETERISED,
// read-only queries against the Supabase Session Pooler over verified TLS
// (Supabase CA in certs/prod-ca-2021.crt; certificate verification stays on).
//
// This deliberately avoids an arbitrary-SQL RPC — every query is a fixed
// statement with positional bind parameters, so user input (month/specialty
// from the URL) can never be interpolated into SQL.
//
// Must never be imported from a client component (no 'use client' consumers).

import { Pool } from 'pg';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { recordLiveQuery, recordQueryFailure } from './data-source';

const url = process.env.DATABASE_URL;

function makePool(): Pool | null {
  if (!url) return null;
  const conn = new URL(url);
  conn.searchParams.delete('sslmode'); // explicit verified ssl:{ca} is authoritative
  let ca: string | undefined;
  try {
    ca = readFileSync(path.join(process.cwd(), 'certs', 'prod-ca-2021.crt'), 'utf8');
  } catch {
    ca = undefined;
  }
  // On Vercel every concurrent request is its own instance with its own pool, so
  // a long idle retention makes each one hoard pooler connections it is not
  // using; released quickly, they go back to the shared budget. A long-lived
  // local server benefits from the opposite.
  const serverless = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);

  // Serverless must use the TRANSACTION pooler (6543), never the session one.
  //
  // In session mode every client holds a dedicated Postgres connection for the
  // life of the session, and the project's ceiling is 15 of them in total.
  // Vercel runs each concurrent request in its own instance with its own pool,
  // so a handful of instances exhausts the whole budget and further
  // connections wait out connectionTimeoutMillis before failing. Asking for
  // one from here while production was serving returned, verbatim:
  //
  //   (EMAXCONNSESSION) max clients reached in session mode
  //   - max clients are limited to pool_size: 15
  //
  // That is what made pages take 9-16 seconds while a single warm endpoint
  // answered in 460ms, and it is why raising max from 4 to 10 made it far
  // worse rather than better. Transaction mode hands a connection back after
  // each transaction instead of holding it, which is the shape serverless
  // actually has. Measured against this database: a parameterised query takes
  // 73ms through 6543 and a twelve-way fan-out 596ms, with no limit hit.
  //
  // Supabase's own guidance: session mode for persistent clients, transaction
  // mode "for application traffic from temporary clients (for example,
  // serverless or edge functions)".
  if (serverless && conn.hostname.includes('pooler.supabase.com') && conn.port === '5432') {
    console.warn(
      '[pg] DATABASE_URL points at the SESSION pooler (port 5432) from a serverless runtime. ' +
        'That budget is 15 connections for the whole project and will be exhausted by a few ' +
        'concurrent instances. Change the port to 6543 (transaction pooler) in the deployment ' +
        'environment. See the Deploy section of README.md.',
    );
  }

  return new Pool({
    connectionString: conn.toString(),
    ssl: ca ? { ca } : undefined,
    // Four, deliberately. Raising this to ten alongside the shared cache was
    // part of a change that took Overview in production from ~10s to over 38s,
    // so both went back. Each serverless instance opens its OWN pool, so this
    // number is multiplied by however many instances Vercel is running, and
    // the Session Pooler's per-project budget is the real ceiling - not the
    // page's fan-out. Do not raise it without measuring against production.
    max: 4,
    idleTimeoutMillis: serverless ? 5_000 : 30_000,
    connectionTimeoutMillis: 10_000,
  });
}

// Reuse a single pool across hot reloads and requests.
const g = globalThis as unknown as { __hpPool?: Pool | null };
const pool = g.__hpPool ?? (g.__hpPool = makePool());

export const hasDb = Boolean(pool);

/** First meaningful line of a statement, for logs (never the bind parameters). */
function queryContext(text: string): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  return compact.length > 120 ? `${compact.slice(0, 120)}…` : compact;
}

/**
 * Connection-level failures worth one retry: the connection was lost, refused,
 * timed out, or the pooler was momentarily out of slots. A SQL error (bad syntax,
 * missing column, constraint violation) is deterministic and never retried.
 */
function isTransientConnectionError(error: unknown): boolean {
  const err = error as { code?: string; message?: string };
  const code = err?.code ?? '';
  if (['ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'ENOTFOUND', 'ECONNREFUSED', '57P01', '53300', '08006', '08003'].includes(code)) {
    return true;
  }
  const message = (err?.message ?? '').toLowerCase();
  return (
    message.includes('connection terminated') ||
    message.includes('connection ended') ||
    message.includes('too many clients') ||
    message.includes('timeout exceeded when trying to connect') ||
    message.includes('server closed the connection')
  );
}

export async function dbQuery<T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> {
  if (!pool) throw new Error('DATABASE_URL not configured');
  // Every live query reports its outcome here — the one place all the
  // snapshot-fallback sites in the query layer funnel through. The error is
  // logged with its context and then rethrown, so the existing fallbacks still
  // work but can no longer happen silently.
  //
  // One retry first: a page fires dozens of queries at once and a single
  // momentarily-unavailable connection would otherwise turn that page into
  // "cached snapshot". Only connection-level failures are retried.
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await pool.query(text, params);
      recordLiveQuery();
      return res.rows as T[];
    } catch (error) {
      if (attempt === 0 && isTransientConnectionError(error)) {
        console.warn(
          '[data-source] transient query failure, retrying once',
          JSON.stringify({ context: queryContext(text), reason: (error as Error).message }),
        );
        await new Promise((resolve) => setTimeout(resolve, 150));
        continue;
      }
      recordQueryFailure(queryContext(text), error);
      throw error;
    }
  }
}

/**
 * Is the database reachable right now? Used by /api/health so the dashboard can
 * tell live from cached without waiting for a page's queries to fail.
 */
export async function dbHealthCheck(timeoutMs = 4000): Promise<{ reachable: boolean; latencyMs: number; error?: string }> {
  const started = Date.now();
  if (!pool) return { reachable: false, latencyMs: 0, error: 'DATABASE_URL not configured' };
  try {
    await Promise.race([
      pool.query('select 1'),
      new Promise((_, reject) => setTimeout(() => reject(new Error(`health check timed out after ${timeoutMs}ms`)), timeoutMs)),
    ]);
    return { reachable: true, latencyMs: Date.now() - started };
  } catch (error) {
    return { reachable: false, latencyMs: Date.now() - started, error: (error as Error).message };
  }
}
