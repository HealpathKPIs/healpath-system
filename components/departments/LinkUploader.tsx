'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

interface MonthResult {
  month: string;
  status: 'linked' | 'skipped';
  reason?: string;
  appointments: number;
  appointmentsFrom?: string;
  appointmentsTo?: string;
  stats?: {
    visits: number;
    linked: number;
    familyMedicineVisits: number;
    familyMedicineLinked: number;
    chronic: number;
    urgentCare: number;
  };
}

type Phase = 'idle' | 'uploading' | 'linking' | 'done' | 'error';

const pct = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(1)}%` : '—');

/** Upload one file straight to storage. XHR, because fetch cannot report progress. */
function putToStorage(signedUrl: string, file: File, onProgress: (ratio: number) => void) {
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', signedUrl);
    xhr.setRequestHeader('x-upsert', 'false');
    if (file.type) xhr.setRequestHeader('content-type', file.type);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total);
    };
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`Upload failed (HTTP ${xhr.status}).`)));
    xhr.onerror = () => reject(new Error('Upload failed. Check your connection and try again.'));
    xhr.send(file);
  });
}

/**
 * Admin-only: link visits to the monthly appointment export.
 *
 * The same file the Capacity import takes. It goes to storage through the
 * capacity upload route, is read by /api/departments/link, and is deleted once
 * the link is built. Re-uploading a month replaces that month's link.
 */
export default function LinkUploader() {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>('idle');
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<MonthResult[]>([]);

  async function run(file: File) {
    setError(null);
    setResults([]);
    setPhase('uploading');
    setProgress(0);
    try {
      const signResponse = await fetch('/api/capacity/uploads', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind: 'appointments', fileName: file.name, fileSize: file.size }),
      });
      const signed = await signResponse.json().catch(() => null);
      if (!signResponse.ok) throw new Error(signed?.error ?? 'Could not prepare the upload.');
      await putToStorage(signed.signedUrl, file, setProgress);

      setPhase('linking');
      const linkResponse = await fetch('/api/departments/link', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ objectKey: signed.objectKey, fileName: file.name }),
      });
      const body = await linkResponse.json().catch(() => null);
      if (!linkResponse.ok) throw new Error(body?.error ?? `Linking failed (HTTP ${linkResponse.status}).`);
      setResults(body.months as MonthResult[]);
      setPhase('done');
      router.refresh();
    } catch (e) {
      setError((e as Error).message);
      setPhase('error');
    }
  }

  const busy = phase === 'uploading' || phase === 'linking';

  return (
    <div className="card">
      <p className="section-title">Link a month · appointment export</p>
      <p className="muted" style={{ marginTop: -4, marginBottom: 14 }}>
        Upload the monthly appointment export — the same file the Capacity import takes, every
        status and type, for whole months. Each visit is matched to its appointment by patient,
        day, doctor and nearest time, and takes that appointment&apos;s type. Uploading a month
        again replaces it. The file is deleted once the link is built; no patient detail is kept.
      </p>
      <input
        type="file"
        accept=".xlsx,.xls"
        disabled={busy}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void run(file);
          e.target.value = '';
        }}
      />
      {phase === 'uploading' && <p className="muted">Uploading… {Math.round(progress * 100)}%</p>}
      {phase === 'linking' && <p className="muted">Linking visits to appointments… this takes about 15 seconds a month.</p>}
      {error && (
        <p className="muted" style={{ color: 'var(--danger, #d92d20)' }}>
          {error}
        </p>
      )}
      {results.length > 0 && (
        <div className="table-wrap" style={{ marginTop: 12 }}>
          <table>
            <thead>
              <tr>
                <th>Month</th>
                <th>Appointment days</th>
                <th className="num">Visits linked</th>
                <th className="num">Family Medicine linked</th>
                <th className="num">Chronic</th>
                <th className="num">Urgent Care</th>
              </tr>
            </thead>
            <tbody>
              {results.map((r) => (
                <tr key={r.month}>
                  <td>{r.month}</td>
                  {r.status === 'skipped' || !r.stats ? (
                    <td colSpan={5}>{r.reason}</td>
                  ) : (
                    <>
                      <td>
                        {r.appointmentsFrom} → {r.appointmentsTo}
                      </td>
                      <td className="num">{pct(r.stats.linked, r.stats.visits)}</td>
                      <td className="num">{pct(r.stats.familyMedicineLinked, r.stats.familyMedicineVisits)}</td>
                      <td className="num">{r.stats.chronic.toLocaleString()}</td>
                      <td className="num">{r.stats.urgentCare.toLocaleString()}</td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
