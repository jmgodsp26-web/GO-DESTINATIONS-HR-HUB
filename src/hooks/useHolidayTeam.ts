import { useCallback, useEffect, useState } from 'react';
import { api } from '../services/api';
import type { HolidayStaffingCoverage } from '../types';

/**
 * The holiday list carries staffing counts only. The full team for one holiday
 * (who is working, on leave or pending) is loaded here when it is opened, and
 * again whenever `reload` is called after a change.
 */
export function useHolidayTeam(holidayId: string | null) {
  const [coverage, setCoverage] = useState<HolidayStaffingCoverage | null>(null);
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);
  useEffect(() => {
    setError('');
    if (!holidayId) { setCoverage(null); return; }
    let active = true;
    api.getHolidayCoverageById(holidayId)
      .then(loaded => { if (active) setCoverage(loaded); })
      .catch(e => { if (active) { setCoverage(null); setError((e as Error).message || 'Could not load the team for this holiday.'); } });
    return () => { active = false; };
  }, [holidayId, version]);
  const reload = useCallback(() => setVersion(v => v + 1), []);
  return { coverage: coverage && coverage.holiday.id === holidayId ? coverage : null, loading: Boolean(holidayId) && !error && coverage?.holiday.id !== holidayId, error, reload };
}
