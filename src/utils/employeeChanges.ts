import type { UserProfile } from '../types';
import { employeeCalendar } from './employeeCalendar';

/** The values the Edit employee form would save for a record. */
function formValues(employee: UserProfile) {
  const text = (value?: string) => value?.trim() ?? '';
  const calendar = employeeCalendar(employee);
  const started = employee.hire_date || employee.date_joined, born = employee.date_of_birth || employee.birthday;
  return {
    full_name: employee.full_name,
    email: employee.email,
    phone: text(employee.phone),
    personal_email: text(employee.personal_email),
    personal_phone: text(employee.personal_phone),
    home_address: text(employee.home_address),
    emergency_contact_name: text(employee.emergency_contact_name),
    emergency_contact_phone: text(employee.emergency_contact_phone),
    emergency_contact_relationship: text(employee.emergency_contact_relationship),
    department: employee.department,
    job_title: employee.job_title,
    country: employee.country || '',
    holiday_calendar: calendar.country,
    holiday_region: calendar.region,
    region: employee.region || '',
    timezone: employee.timezone || '',
    avatar_url: employee.avatar_url,
    hire_date: started,
    date_joined: started,
    date_of_birth: born,
    birthday: born,
    role: employee.role,
    status: employee.status,
    is_pc: employee.is_pc_override ?? null,
  };
}
type FormValues = ReturnType<typeof formValues>;
export type EmployeeChanges = { [K in keyof FormValues]?: FormValues[K] };

/**
 * Only what HR changed on the form, so saving never puts back an older value of
 * another field. `original` holds what those fields were when the form opened:
 * the server refuses the save if someone else changed one of them since.
 */
export function employeeChanges(opened: UserProfile, edited: UserProfile): { changes: EmployeeChanges; original: Record<string, unknown> } {
  const before = formValues(opened), after = formValues(edited);
  const fields = (Object.keys(after) as (keyof FormValues)[]).filter(field => before[field] !== after[field]);
  // An older record may not have its own holiday calendar yet: compare the one that applies.
  const stored = { ...opened, holiday_calendar: before.holiday_calendar, holiday_region: before.holiday_region, is_pc: before.is_pc } as unknown as Record<string, unknown>;
  return {
    changes: Object.fromEntries(fields.map(field => [field, after[field]])),
    original: Object.fromEntries(fields.filter(field => field !== 'avatar_url').map(field => [field, stored[field] ?? null])),
  };
}
