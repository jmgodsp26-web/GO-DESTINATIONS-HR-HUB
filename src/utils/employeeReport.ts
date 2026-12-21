import type { LeaveBalance, UserProfile } from '../types';
import { csvRow } from './csv';
import { employeeCalendar } from './employeeCalendar';

/** Leave columns in the export: days left for each allowance, and days taken for unpaid leave. */
const REMAINING_TYPES = ['Vacation Leave', 'Sick Leave', 'Emergency Leave', 'Medical Leave', 'Other Leave', 'Holiday Shift Credit'] as const;

function balanceFor(balances: LeaveBalance[] | undefined, type: string): LeaveBalance | undefined {
  return balances?.find(b => b.leave_type === type) || (type === 'Vacation Leave' ? balances?.find(b => (b.leave_type as string) === 'Annual Leave') : undefined);
}
const days = (value: number) => String(Math.round(value * 100) / 100);

/** Explicit columns prevent credentials or private document data entering exports. */
export function employeeReportCsv(employees: (UserProfile & { leave_balances?: LeaveBalance[] })[]): string {
  const headers = ['Employee ID', 'Full Name', 'Email', 'Department', 'Job Title', 'Country', 'Region', 'Holiday Calendar', 'Holiday Region', 'Hire Date', 'Role', 'Status',
    ...REMAINING_TYPES.map(type => `${type} Remaining`), 'Unpaid Leave Taken'];
  return '\uFEFF' + [headers, ...employees.map(employee => {
    const calendar = employeeCalendar(employee);
    // Same figure as "days left" in the app: allowance minus days used or booked. Blank when no allowance record exists for that type.
    // Holiday shift credits are earned and Other Leave starts at 0, so no record simply means none yet.
    const remaining = REMAINING_TYPES.map(type => { const b = balanceFor(employee.leave_balances, type); return b ? days(Math.max(0, b.allocated_days - b.used_days)) : type === 'Holiday Shift Credit' || type === 'Other Leave' ? '0' : ''; });
    const unpaid = balanceFor(employee.leave_balances, 'Unpaid Leave');
    return [employee.employee_id, employee.full_name, employee.email, employee.department,
      employee.job_title, employee.country, employee.region, calendar.country || 'Company-wide only',
      calendar.region, employee.hire_date || employee.date_joined, employee.role, employee.status,
      ...remaining, unpaid ? days(unpaid.used_days) : '0'];
  })].map(csvRow).join('\r\n');
}
