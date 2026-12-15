'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';

import { monthLabel } from '@/lib/departments/format';

/** Month scope for the tiles and breakdowns. The trends always show every linked month. */
export default function DepartmentMonthPicker({ months, value }: { months: string[]; value: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();

  function set(month: string) {
    const next = new URLSearchParams(params.toString());
    next.set('month', month);
    router.replace(`${pathname}?${next.toString()}`, { scroll: false });
  }

  return (
    <div className="filters" aria-label="Department filters">
      <select aria-label="Month" value={value} onChange={(e) => set(e.target.value)}>
        <option value="all">All linked months</option>
        {months.map((m) => (
          <option key={m} value={m}>
            {monthLabel(m)}
          </option>
        ))}
      </select>
    </div>
  );
}
