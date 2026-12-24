import type { LeaveBalance, LeaveRequest, EmployeeEntry } from '../types';
import { csvRow } from './csv';
import type { ReportRange } from './reportPeriod';

/** Report categories: every type, paid only, unpaid only (UTO), or one leave type by name. */
export type LeaveCategory = 'all' | 'paid' | 'unpaid' | string;

export function matchesCategory(leaveType: string, category: LeaveCategory): boolean {
  if (category === 'all') return true;
  if (category === 'paid') return leaveType !== 'Unpaid Leave';
  if (category === 'unpaid') return leaveType === 'Unpaid Leave';
  return leaveType === category;
}

const round = (n: number) => Math.round(n * 100) / 100;
const chargedDates = (r: LeaveRequest) => (Array.isArray(r.working_dates) && r.working_dates.length ? r.working_dates : null);

/** The charged leave dates of a request that fall inside the range. */
export function datesInRange(r: LeaveRequest, range: ReportRange): string[] {
  const dates = chargedDates(r);
  if (!dates) return !range || (r.start_date >= range[0] && r.start_date <= range[1]) ? [r.start_date] : [];
  return range ? dates.filter(d => d >= range[0] && d <= range[1]) : dates;
}

/** Whether any part of a request falls inside the range. */
export function overlapsRange(r: LeaveRequest, range: ReportRange): boolean {
  if (!range) return true;
  const dates = chargedDates(r);
  return dates ? dates.some(d => d >= range[0] && d <= range[1]) : r.start_date >= range[0] && r.start_date <= range[1];
}

/**
 * Leave days of a request that fall inside the range. A request that crosses the range's edge is split,
 * so Dec 14–17 counts 2 days in Dec 1–15 and 2 days in Dec 16–31. Requests saved without their charged
 * dates count in full on their start date.
 */
export function daysInRange(r: LeaveRequest, range: ReportRange): number {
  const total = r.total_days || 0;
  if (!range) return total;
  const dates = chargedDates(r);
  if (!dates) return overlapsRange(r, range) ? total : 0;
  return round(datesInRange(r, range).length * total / dates.length);
}

/**
 * One row per employee with approved leave in the period: days by leave type, the total, and the dates.
 * Built for payroll, so only approved leave counts.
 */
export function employeeLeaveSummaryCsv(requests: LeaveRequest[], employees: (EmployeeEntry & { leave_balances?: LeaveBalance[] })[], range: ReportRange, types: string[]): string {
  const byId = new Map(employees.map(e => [e.id, e]));
  const rows = new Map<string, { req: LeaveRequest; days: Record<string, number>; dates: string[] }>();
  for (const r of requests) {
    if (r.status !== 'Approved') continue;
    const d = daysInRange(r, range); if (d <= 0) continue;
    const row = rows.get(r.employee_id) || { req: r, days: {}, dates: [] };
    row.days[r.leave_type] = round((row.days[r.leave_type] || 0) + d);
    const half = r.is_half_day ? ' (half day)' : '';
    row.dates.push(...datesInRange(r, range).map(date => `${date} ${r.leave_type.replace(/ Leave$/, '')}${half}`));
    rows.set(r.employee_id, row);
  }
  const headers = ['Employee ID', 'Full Name', 'Department', 'Country', 'Period Start', 'Period End', ...types.map(t => `${t} Days`), 'Total Days', 'Dates'];
  const body = [...rows.entries()].map(([id, row]) => {
    const e = byId.get(id);
    const total = round(Object.values(row.days).reduce((a, b) => a + b, 0));
    return [e?.employee_id || '', e?.full_name || row.req.employee_name, e?.department || row.req.employee_department, e?.country || '',
      range?.[0] || '', range?.[1] || '', ...types.map(t => String(row.days[t] || 0)), String(total), row.dates.sort().join('; ')];
  }).sort((a, b) => String(a[1]).localeCompare(String(b[1])));
  return '\uFEFF' + [headers, ...body].map(csvRow).join('\r\n');
}
