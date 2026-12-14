import type { LeaveBalance } from '../types';

/**
 * Leave that HR grants case by case. Nobody starts with an allowance, and an
 * employee is shown these only once HR has given them days or recorded some.
 */
export const CASE_BY_CASE_LEAVE: readonly string[] = ['Emergency Leave', 'Medical Leave', 'Unpaid Leave'];

/** Unpaid leave has no allowance to grant, so only HR can enter it. */
export const HR_ONLY_LEAVE = 'Unpaid Leave';

const caseByCase = (leaveType: string) => CASE_BY_CASE_LEAVE.includes(leaveType);

/** The balances an employee is shown: case-by-case leave appears only when it is in use. */
export function employeeBalances<T extends Pick<LeaveBalance, 'leave_type' | 'allocated_days' | 'used_days'>>(balances: T[]): T[] {
  return balances.filter(b => !caseByCase(b.leave_type) || b.allocated_days > 0 || b.used_days > 0);
}

/** Whether an employee may choose this leave type when requesting time off. */
export function employeeCanRequest(leaveType: string, balances: Pick<LeaveBalance, 'leave_type' | 'allocated_days'>[]): boolean {
  if (leaveType === HR_ONLY_LEAVE) return false;
  if (!caseByCase(leaveType)) return true;
  return balances.some(b => b.leave_type === leaveType && b.allocated_days > 0);
}
