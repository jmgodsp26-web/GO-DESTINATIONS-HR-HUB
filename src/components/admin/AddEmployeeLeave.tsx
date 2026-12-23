import React, { useEffect, useState } from 'react';
import { CalendarPlus } from 'lucide-react';
import { Dialog } from '../common/Dialog';
import { useUnsavedChanges } from '../../hooks/useUnsavedChanges';
import { api } from '../../services/api';
import { easternDate } from '../../utils/easternTime';
import { employeeCalendar } from '../../utils/employeeCalendar';
import { workingDays } from '../../utils/workingDays';
import { scheduleLabel } from '../../utils/workSchedule';
import { formatDayCount } from '../../utils/brandDisplay';
import { LEAVE_TYPE_MASTER_DATA, isPaidLeaveType, type HalfDayPeriod, type Holiday, type LeaveBalance, type LeaveRequest, type LeaveType, type EmployeeEntry } from '../../types';
import type { WorkScheduleView } from '../../types/workSchedule';

type Employee = EmployeeEntry & { leave_balances: LeaveBalance[] };

/**
 * HR enters leave that was agreed outside HR Hub (by email, on paper, or
 * before the company moved here). It is saved as approved, so it shows on the
 * calendar and comes off the balance without the employee filing it again.
 */
export function AddEmployeeLeave({ employees, currentUserId, onClose, onSaved }: {
  employees: Employee[];
  currentUserId?: string;
  onClose: () => void;
  onSaved: (request: LeaveRequest, employee: Employee) => void;
}) {
  const today = easternDate();
  const people = employees.filter(e => e.id !== currentUserId && e.status !== 'disabled').sort((a, b) => a.full_name.localeCompare(b.full_name));
  const [employeeId, setEmployeeId] = useState('');
  const [leaveType, setLeaveType] = useState<LeaveType>('Vacation Leave');
  const [start, setStart] = useState(today), [end, setEnd] = useState(today);
  const [half, setHalf] = useState(false), [period, setPeriod] = useState<HalfDayPeriod>('morning');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [holidays, setHolidays] = useState<Holiday[] | null>(null);
  const [schedule, setSchedule] = useState<WorkScheduleView | null>(null);
  const [loadError, setLoadError] = useState('');
  const canClose = useUnsavedChanges(Boolean(employeeId || reason.trim()), busy);
  const close = () => { if (canClose()) onClose(); };

  useEffect(() => {
    let active = true;
    api.getHolidays({ is_active: true }).then(data => { if (active) setHolidays(data); }).catch(e => { if (active) setLoadError((e as Error).message); });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    setSchedule(null); setError('');
    if (!employeeId) return;
    let active = true;
    api.getWorkSchedule(employeeId).then(view => { if (active) setSchedule(view); }).catch(e => { if (active) setLoadError((e as Error).message); });
    return () => { active = false; };
  }, [employeeId]);

  const employee = people.find(e => e.id === employeeId);
  const lastDay = half ? start : end;
  const calendar = schedule?.holiday_calendar || (employee ? employeeCalendar(employee) : { country: '', region: '' });
  const ready = Boolean(employee && holidays && schedule);
  let days = 0, dateError = '';
  if (ready && start && lastDay) {
    if (lastDay < start) dateError = 'The last day cannot be before the first day.';
    else try {
      const eligible = workingDays(start, lastDay, holidays!, calendar.country, calendar.region, schedule!.company_workweek, schedule!.schedule);
      days = half && eligible > 0 ? 0.5 : eligible;
      if (!days) dateError = 'These dates have no scheduled working days for this employee. Days off and holidays are not charged.';
    } catch (e) { dateError = (e as Error).message; }
  }
  const paid = isPaidLeaveType(leaveType);
  const balance = employee?.leave_balances.find(b => b.leave_type === leaveType);
  const remaining = balance ? balance.allocated_days - balance.used_days : 0;
  const short = ready && paid && days > 0 && days > remaining;
  const canSave = ready && days > 0 && !dateError && !short && reason.trim().length > 0 && !busy;

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!canSave || !employee) return;
    setBusy(true); setError('');
    try {
      const saved = await api.addLeaveForEmployee({ employee_id: employee.id, leave_type: leaveType, start_date: start, end_date: lastDay, reason: reason.trim(), is_half_day: half, half_day_period: half ? period : undefined });
      onSaved(saved, employee);
    } catch (e) { setError((e as Error).message); setBusy(false); }
  }

  return <Dialog title="Add leave for an employee" onClose={close} busy={busy}>
    <form className="go-dialog-body go-add-leave" onSubmit={save} noValidate>
      <p className="go-add-leave-intro">Use this for leave that was agreed outside HR Hub. It is saved as <strong>approved</strong> right away: it shows on the calendar, comes off the balance, and the employee is notified. They do not need to file it again.</p>
      <fieldset disabled={busy} className="go-add-leave-fields">
        <label className="go-workflow-label is-wide">Employee
          <select className="go-filter-input" value={employeeId} onChange={e => setEmployeeId(e.target.value)} required>
            <option value="">Choose an employee…</option>
            {people.map(e => <option key={e.id} value={e.id}>{e.full_name}{e.department ? ` · ${e.department}` : ''}</option>)}
          </select>
        </label>
        <label className="go-workflow-label is-wide">Leave type
          <select className="go-filter-input" value={leaveType} onChange={e => setLeaveType(e.target.value as LeaveType)}>
            {LEAVE_TYPE_MASTER_DATA.filter(t => t.is_active).map(t => <option key={t.name} value={t.name}>{t.name}</option>)}
          </select>
        </label>
        <label className="go-workflow-label">{half ? 'Date' : 'First day'}
          <input type="date" className="go-filter-input" value={start} onChange={e => { setStart(e.target.value); if (!end || end < e.target.value) setEnd(e.target.value); }} required />
        </label>
        {!half && <label className="go-workflow-label">Last day
          <input type="date" className="go-filter-input" value={end} min={start} onChange={e => setEnd(e.target.value)} required />
        </label>}
        {half && <label className="go-workflow-label">Half of the day
          <select className="go-filter-input" value={period} onChange={e => setPeriod(e.target.value as HalfDayPeriod)}><option value="morning">Morning</option><option value="afternoon">Afternoon</option></select>
        </label>}
        <label className="go-add-leave-check is-wide"><input type="checkbox" checked={half} onChange={e => setHalf(e.target.checked)} />Half day only</label>
        <label className="go-workflow-label is-wide">Reason
          <textarea className="go-filter-input" rows={2} maxLength={500} value={reason} onChange={e => setReason(e.target.value)} placeholder="Example: Approved by email before HR Hub." required />
        </label>
      </fieldset>

      <div className="go-live-audience go-add-leave-summary" aria-live="polite">
        {!employee ? <p>Choose an employee to see the days and balance.</p>
          : !ready ? <p>{loadError ? `Could not load the schedule: ${loadError}` : 'Checking the schedule…'}</p>
          : dateError ? <p className="go-field-error">{dateError}</p>
          : <>
            <p><strong>{formatDayCount(days)} of {leaveType}</strong> for {employee.full_name}{start < today ? ' · past dates' : ''}</p>
            <p className="text-sm">{calendar.country} holiday calendar · {scheduleLabel(schedule!.schedule, schedule!.company_workweek)}. Days off and holidays are not charged.</p>
            {paid ? <p className={short ? 'go-field-error' : 'text-sm'}>{short
              ? `Not enough balance: ${formatDayCount(remaining)} left. Raise the allowance in Employees first, or choose Unpaid Leave.`
              : `Balance: ${formatDayCount(remaining)} left now, ${formatDayCount(remaining - days)} left after this.`}</p>
              : <p className="text-sm">Unpaid leave does not change any balance.</p>}
          </>}
      </div>
      {error && <p className="go-field-error" role="alert">{error}</p>}
      <div className="go-dialog-actions go-add-leave-actions">
        <button type="button" className="go-button go-button-secondary" onClick={close} disabled={busy}>Cancel</button>
        <button type="submit" className="go-button go-button-primary" disabled={!canSave}><CalendarPlus size={16} aria-hidden="true" />{busy ? 'Saving…' : 'Add as approved leave'}</button>
      </div>
    </form>
  </Dialog>;
}
