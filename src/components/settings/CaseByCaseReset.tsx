import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, RotateCcw } from 'lucide-react';
import { Dialog } from '../common/Dialog';
import { useToast } from '../../context/ToastContext';
import { api } from '../../services/api';
import { formatDayCount } from '../../utils/brandDisplay';
import type { CaseByCaseAllowances } from '../../types';

/**
 * Emergency and Medical Leave are granted case by case, so nobody should hold
 * days by default. HR sees who still has unused days and can set them all to 0.
 */
export function CaseByCaseReset() {
  const { showToast } = useToast();
  const [data, setData] = useState<CaseByCaseAllowances | null>(null);
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const load = useCallback(() => api.getCaseByCaseAllowances().then(setData).catch(() => setData(null)), []);
  useEffect(() => { load(); }, [load]);
  if (!data) return null;

  const { rows, pending_requests } = data;
  const people = new Set(rows.map(r => r.employee_id)).size;
  const kept = rows.filter(r => r.used_days > 0).length;
  const close = () => { if (!busy) { setOpen(false); setError(''); } };
  const reset = async () => {
    setBusy(true); setError('');
    try {
      const done = await api.resetCaseByCaseAllowances(rows.length);
      setOpen(false);
      showToast({ type: 'success', title: 'Set to 0', message: `Emergency and Medical Leave are now at 0 for ${done.employees} ${done.employees === 1 ? 'employee' : 'employees'}.` });
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); load(); }
  };

  if (!rows.length) return <p className="go-case-reset is-clear"><CheckCircle2 size={16} aria-hidden="true" />Every employee is at 0 days of Emergency and Medical Leave.</p>;
  return <div className="go-case-reset">
    <div>
      <strong>{people} {people === 1 ? 'employee still has' : 'employees still have'} Emergency or Medical Leave days</strong>
      <p>These come from the old defaults, or from days HR assigned for a specific case. Review the list before setting them to 0.</p>
    </div>
    <button type="button" className="go-button go-button-secondary" onClick={() => setOpen(true)}><RotateCcw size={16} aria-hidden="true" />Review and set to 0</button>
    {open && <Dialog title="Set Emergency and Medical Leave to 0" onClose={close} busy={busy}>
      <div className="go-dialog-body go-case-reset-dialog">
        <p>This removes the unused Emergency and Medical Leave days below. Afterwards these employees no longer see or request these leave types until HR assigns days for a specific case.</p>
        <ul className="go-case-reset-list" aria-label="Balances that will be set to 0">
          {rows.map(r => <li key={r.balance_id}>
            <span><strong>{r.employee_name}</strong> {r.leave_type}</span>
            <span>{formatDayCount(r.allocated_days - r.used_days)} left → 0{r.used_days > 0 ? ` · ${formatDayCount(r.used_days)} already taken` : ''}</span>
          </li>)}
        </ul>
        {kept > 0 && <p className="text-sm">Days already taken stay on record; only the unused days are removed.</p>}
        {pending_requests > 0 && <p className="text-sm">{pending_requests} pending {pending_requests === 1 ? 'request uses' : 'requests use'} these leave types. To approve one afterwards, assign days to that employee first.</p>}
        <p className="text-sm">Employees are not notified. Each change is recorded in the employee’s balance history and the audit log.</p>
        {error && <p className="go-field-error" role="alert">{error}</p>}
        <div className="go-dialog-actions go-add-leave-actions">
          <button type="button" className="go-button go-button-secondary" onClick={close} disabled={busy}>Cancel</button>
          <button type="button" className="go-button go-button-primary" onClick={reset} disabled={busy}>{busy ? 'Saving…' : `Set ${rows.length} ${rows.length === 1 ? 'balance' : 'balances'} to 0`}</button>
        </div>
      </div>
    </Dialog>}
  </div>;
}
