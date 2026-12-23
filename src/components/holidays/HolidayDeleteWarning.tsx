import React from 'react';
import type { HolidayStaffingCoverage } from '../../types';

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** What deleting a holiday really removes. The counts are left out when that holiday's team is not loaded. */
export function HolidayDeleteWarning({ coverage }: { coverage?: HolidayStaffingCoverage }) {
  const approved = coverage?.working_count ?? 0, pending = coverage?.pending_shift_count ?? 0;
  const shifts = [approved && count(approved, 'approved shift', 'approved shifts'), pending && count(pending, 'pending shift request', 'pending shift requests')].filter(Boolean).join(' and ');
  return (
    <div className="go-delete-warning" role="note">
      <p>{coverage && !shifts
        ? <strong>No one has a shift on this holiday.</strong>
        : <><strong>This also removes {shifts || 'any shifts on this holiday'}</strong>{(approved > 0 || !coverage) && ', and takes back the holiday credit people earned from them'}.</>}</p>
      <p>Holidays of other countries on the same day keep their shifts. This cannot be undone. To keep the shifts and credit, switch the holiday to Inactive on the Holidays page instead.</p>
    </div>
  );
}
