'use client';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { Suspense, type ReactNode } from 'react';

import { logout } from '@/app/auth-actions';
import { isAdminOnlyPath, type UserProfile } from '@/lib/rbac';

const ICONS: Record<string, ReactNode> = {
  '/': (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /></svg>
  ),
  '/diseases': (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M22 12h-4l-3 9L9 3l-3 9H2" /></svg>
  ),
  '/pharmacy': (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m10.5 20.5-7-7a4.95 4.95 0 1 1 7-7l7 7a4.95 4.95 0 1 1-7 7Z" /><path d="m8.5 8.5 7 7" /></svg>
  ),
  '/doctors': (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" /><circle cx="12" cy="7" r="4" /></svg>
  ),
  '/diagnostics': (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M9 2v6.5L4.4 17a2 2 0 0 0 1.7 3h11.8a2 2 0 0 0 1.7-3L15 8.5V2" /><path d="M8 2h8" /><path d="M7 14h10" /></svg>
  ),
  '/trends': (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="22 7 13.5 15.5 8.5 10.5 2 17" /><polyline points="16 7 22 7 22 13" /></svg>
  ),
  '/performance': (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /></svg>
  ),
  '/patient-explorer': (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M10 18a8 8 0 1 1 5.3-2" /><path d="m21 21-5.7-5.7" /><path d="M8 9h5" /><path d="M8 12h3" /></svg>
  ),
  '/patient-360': (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v2" /><circle cx="9.5" cy="7" r="4" /><path d="M19 8v6" /><path d="M22 11h-6" /></svg>
  ),
  '/chronic': (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.6l-1-1a5.5 5.5 0 0 0-7.8 7.8l1 1L12 21l7.8-7.6 1-1a5.5 5.5 0 0 0 0-7.8Z" /><path d="M3.5 12H8l1.5-3 3 6 1.5-3h6.5" /></svg>
  ),
  '/admin/import': (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="17 8 12 3 7 8" /><line x1="12" y1="3" x2="12" y2="15" /></svg>
  ),
  '/admin/patient-master': (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M19 8v8" /><path d="M22 11h-6" /><path d="M22 15h-6" /></svg>
  ),
  '/admin/data-trust': (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" /><path d="m9 12 2 2 4-4" /></svg>
  ),
  '/admin/import-history': (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 5h18M3 12h18M3 19h18" /><circle cx="7" cy="5" r="1" /><circle cx="7" cy="12" r="1" /><circle cx="7" cy="19" r="1" /></svg>
  ),
  '/settings': (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.09a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.09a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.09a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" /></svg>
  ),
  '/users': (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="M19 8v6M22 11h-6" /></svg>
  ),
  '/capacity': (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
  ),
  '/capacity/import': (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><path d="M7 10l5 5 5-5" /><path d="M12 15V3" /></svg>
  ),
  '/departments': (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="4" width="7" height="16" rx="1.5" /><rect x="14" y="4" width="7" height="16" rx="1.5" /><path d="M10 12h4" /></svg>
  ),
  '/capacity/names': (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" /><circle cx="9" cy="7" r="4" /><path d="m16 11 2 2 4-4" /></svg>
  ),
};

const LINKS = [
  { href: '/', label: 'Overview' },
  { href: '/diseases', label: 'Disease & Diagnosis' },
  { href: '/pharmacy', label: 'Pharmacy' },
  { href: '/doctors', label: 'Doctor & Specialty' },
  { href: '/diagnostics', label: 'Labs & Scans' },
  { href: '/trends', label: 'Trends' },
  { href: '/chronic', label: 'Chronic Care' },
  { href: '/departments', label: 'Chronic vs Specialties' },
  { href: '/patient-explorer', label: 'Patient Explorer' },
  { href: '/patient-360', label: 'Patient 360' },
  { href: '/performance', label: 'Performance Matrix' },
  { href: '/capacity', label: 'Capacity' },
  { href: '/capacity/import', label: 'Capacity Import' },
  { href: '/capacity/names', label: 'Match Names' },
  { href: '/admin/import', label: 'Data Import' },
  { href: '/admin/patient-master', label: 'Patient Master' },
  { href: '/admin/data-trust', label: 'Data Trust' },
  { href: '/admin/import-history', label: 'Import History' },
  { href: '/settings', label: 'Settings' },
  { href: '/users', label: 'Users' },
];

function NavLinks({ path, query = '', role }: { path: string; query?: string; role: UserProfile['role'] }) {
  const visibleLinks = role === 'admin' ? LINKS : LINKS.filter((link) => !isAdminOnlyPath(link.href));

  return (
    <>
      {visibleLinks.map((l) => (
        <Link key={l.href} href={`${l.href}${query ? `?${query}` : ''}`} className={`navlink ${path === l.href ? 'active' : ''}`} aria-current={path === l.href ? 'page' : undefined}>
          <span className="nav-icon">{ICONS[l.href]}</span>
          <span className="nav-label">{l.label}</span>
        </Link>
      ))}
    </>
  );
}

function PreservedNavLinks({ path, role }: { path: string; role: UserProfile['role'] }) {
  const params = useSearchParams();
  const preserve = new URLSearchParams();
  // Carry the executive filter context across dashboards so nothing is lost on
  // navigation (Sprint 45 QA: month / doctor / specialty / compare mode).
  ['month', 'specialty', 'doctor', 'riskCarrier', 'sel', 'selv', 'compare', 'comparison', 'mode'].forEach((key) => {
    const value = params.get(key);
    if (value) preserve.set(key, value);
  });
  const query = preserve.toString();
  return <NavLinks path={path} query={query} role={role} />;
}

function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase())
    .join('') || 'HP';
}

export default function Nav({ profile }: { profile: UserProfile }) {
  const path = usePathname();
  return (
    <nav className="nav">
      <div className="brand">Heal<span>Path</span><span className="nav-badge">BI</span></div>
      <button
        type="button"
        aria-label="Open command palette"
        onClick={() => window.dispatchEvent(new Event('healpath:command-open'))}
        style={{ display: 'flex', alignItems: 'center', gap: 9, width: '100%', margin: '4px 0 8px', padding: '9px 12px', border: '1px solid var(--border)', borderRadius: 10, background: 'var(--surface-2)', color: 'var(--text-muted)', cursor: 'pointer', font: 'inherit', fontSize: 13, fontWeight: 500, boxShadow: 'var(--shadow-xs)' }}
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="11" cy="11" r="7" /><line x1="21" y1="21" x2="16.65" y2="16.65" /></svg>
        <span style={{ flex: 1, textAlign: 'left' }}>Search…</span>
        <kbd style={{ fontSize: 11, fontWeight: 700, color: 'var(--text-soft)', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 6, padding: '2px 6px' }}>Ctrl K</kbd>
      </button>
      <div className="nav-section">Analytics</div>
      <div className="nav-scroll">
        <Suspense fallback={<NavLinks path={path} role={profile.role} />}>
          <PreservedNavLinks path={path} role={profile.role} />
        </Suspense>
      </div>
      <div className="nav-account">
        <span className="nav-avatar" aria-hidden="true">{initials(profile.fullName)}</span>
        <span className="nav-account-copy">
          <b>{profile.fullName}</b>
          <small>{profile.role === 'admin' ? 'Administrator' : 'Viewer'}</small>
        </span>
        <form action={logout}>
          <button type="submit" className="nav-signout" aria-label="Sign out" title="Sign out">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M10 17l5-5-5-5M15 12H3" /><path d="M15 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4" /></svg>
          </button>
        </form>
      </div>
    </nav>
  );
}
