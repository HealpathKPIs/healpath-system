// Shared types for the HealPath BI dashboard.

export type MonthYear = string; // 'YYYY-MM'

/**
 * The `month` URL parameter is tri-state, and collapsing it loses a meaning.
 *
 *   absent        -> the dashboard's default, which is the latest month the
 *                    data holds. This is what makes a page open on the current
 *                    reporting month instead of on every month ever imported.
 *   ALL_MONTHS    -> explicitly every month. It needs a value of its own now:
 *                    "no month in the URL" used to mean this, and now means
 *                    the default, so an empty parameter could no longer say it.
 *   a month       -> that month.
 *
 * Shared by the server resolver and the client filter bar, which is why it
 * lives here rather than in lib/queries.ts - that module pulls in `pg`.
 */
export const ALL_MONTHS = 'all';

export interface Filters {
  month?: MonthYear | null;   // null = all months
  specialty?: string | null;  // null = all specialties
  doctor?: string | null;     // null = all doctors (practitioner_name)
  drug?: string | null;       // null = all; else visits containing this active ingredient/brand
  disease?: string | null;    // null = all; else visits containing this ICD block
  riskCarrier?: string | null; // null = all risk carriers
  search?: string | null;     // null = none; else a case-insensitive partial term (Sprint 19)
  /** Compare-window support: include only visits whose prescription_date day-of-month <= this. */
  dayThrough?: number | null;
}

export interface Kpis {
  visits: number;
  patients: number;
  doctors: number;
  specialties: number;
  avgMeds: number;
  avgLabs: number;
  avgScans: number;
}

export interface RankRow {
  label: string;
  value: number;
}

export interface TrendPoint {
  month: MonthYear;
  meds: number;
  labs: number;
  scans: number;
  visits?: number; // present in live data (from the trend query); absent in the snapshot fallback
  risk_carrier?: string | null;
}

export interface TrendResponse {
  points: TrendPoint[];
  delta: {
    meds: number;
    labs: number;
    scans: number;
  };
  arrows: {
    meds: TrendArrow;
    labs: TrendArrow;
    scans: TrendArrow;
  };
}

export type TrendArrow = '▲ Increase' | '▼ Decrease' | '▬ No Change';

export interface DoctorRow {
  practitioner: string;
  specialty: string;
  visits: number;
  medsPerVisit: number;
  labsPerVisit: number;
  risk_carrier?: string | null;
}
