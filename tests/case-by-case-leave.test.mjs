import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { HRDatabase } from '../server/db.ts';
import { CASE_BY_CASE_LEAVE, employeeBalances, employeeCanRequest } from '../src/utils/leaveVisibility.ts';

process.env.INITIAL_ADMIN_EMAIL = 'case-admin@example.test';
process.env.INITIAL_ADMIN_PASSWORD = 'Isolated-Case-Temporary-664!';
const seed = HRDatabase.bootstrap();
const admin = seed.getAllEmployees()[0];
const person = input => seed.createEmployee({ phone: '', department: 'Technology', job_title: 'Employee', region: '', date_joined: '2026-01-05', password: 'Isolated-Employee-Temp-664!', ...input }, admin);
const employee = person({ full_name: 'Synthetic Case Employee', email: 'case-employee@example.test', country: 'Canada' });
const baseline = seed.exportState();
const scenario = (name, fn) => test(name, () => fn(new HRDatabase(baseline)));
const leave = (overrides = {}) => ({ leave_type: 'Vacation Leave', start_date: '2026-11-09', end_date: '2026-11-09', reason: 'Synthetic case-by-case check', ...overrides });
const row = (leave_type, allocated_days = 0, used_days = 0) => ({ leave_type, allocated_days, used_days });

test('emergency, medical, other and unpaid leave are the case-by-case types', () => {
  assert.deepEqual([...CASE_BY_CASE_LEAVE], ['Emergency Leave', 'Medical Leave', 'Other Leave', 'Unpaid Leave']);
});

test('an employee is shown case-by-case leave only once HR has assigned or recorded days', () => {
  const shown = employeeBalances([row('Vacation Leave', 20), row('Sick Leave'), row('Emergency Leave'), row('Medical Leave', 3), row('Unpaid Leave')]);
  assert.deepEqual(shown.map(b => b.leave_type), ['Vacation Leave', 'Sick Leave', 'Medical Leave']);
  // Days HR recorded stay visible even if the allowance was later set back to 0.
  assert.deepEqual(employeeBalances([row('Emergency Leave', 0, 2)]).map(b => b.leave_type), ['Emergency Leave']);
});

test('an employee can request case-by-case leave only with an allowance, and never unpaid leave', () => {
  const none = [row('Vacation Leave', 20), row('Emergency Leave'), row('Medical Leave')];
  assert.equal(employeeCanRequest('Vacation Leave', none), true);
  assert.equal(employeeCanRequest('Sick Leave', none), true);
  assert.equal(employeeCanRequest('Holiday Shift Credit', none), true);
  assert.equal(employeeCanRequest('Emergency Leave', none), false);
  assert.equal(employeeCanRequest('Medical Leave', none), false);
  assert.equal(employeeCanRequest('Unpaid Leave', none), false);
  assert.equal(employeeCanRequest('Medical Leave', [row('Medical Leave', 5)]), true);
  assert.equal(employeeCanRequest('Unpaid Leave', [row('Unpaid Leave', 5)]), false);
  // Granted days that are all taken: the next request is a new case for HR.
  assert.equal(employeeCanRequest('Medical Leave', [row('Medical Leave', 5, 5)]), false);
  assert.equal(employeeCanRequest('Medical Leave', [row('Medical Leave', 5, 4.5)]), true);
});

scenario('new employees in any country start with 0 emergency and 0 medical leave', d => {
  for (const country of ['Philippines', 'Canada', 'United States']) {
    const created = d.createEmployee({ full_name: `Synthetic ${country}`, email: `case-${country.replace(/\s/g, '').toLowerCase()}@example.test`, country }, admin);
    const balances = d.getLeaveBalances(created.id);
    for (const type of ['Emergency Leave', 'Medical Leave', 'Other Leave']) assert.equal(balances.find(b => b.leave_type === type).allocated_days, 0, `${type} in ${country}`);
  }
});

scenario('an employee cannot file emergency, medical or unpaid leave on their own', d => {
  for (const leave_type of ['Emergency Leave', 'Medical Leave', 'Other Leave', 'Unpaid Leave'])
    assert.throws(() => d.submitLeaveRequest(employee, leave({ leave_type })), new RegExp(`${leave_type} is arranged with HR case by case`));
  assert.equal(d.getLeaveRequests(admin, { employee: employee.id }).length, 0);
});

scenario('once HR assigns days, the employee can request that leave', d => {
  d.adjustLeaveBalance(employee.id, 'Emergency Leave', 2, admin);
  const request = d.submitLeaveRequest(employee, leave({ leave_type: 'Emergency Leave' }));
  assert.equal(request.status, 'Pending');
  assert.throws(() => d.submitLeaveRequest(employee, leave({ leave_type: 'Medical Leave', start_date: '2026-11-10', end_date: '2026-11-10' })), /arranged with HR case by case/);
});

scenario('Other Leave starts at 0 and works like paid leave once HR adds days', d => {
  assert.equal(d.getLeaveBalances(employee.id).find(b => b.leave_type === 'Other Leave').allocated_days, 0);
  assert.equal(employeeCanRequest('Other Leave', d.getLeaveBalances(employee.id)), false);
  assert.equal(employeeBalances(d.getLeaveBalances(employee.id)).some(b => b.leave_type === 'Other Leave'), false);
  d.adjustLeaveBalance(employee.id, 'Other Leave', 2, admin);
  const other = () => d.getLeaveBalances(employee.id).find(b => b.leave_type === 'Other Leave');
  assert.deepEqual([other().allocated_days, other().used_days], [2, 0]);
  assert.equal(employeeBalances(d.getLeaveBalances(employee.id)).some(b => b.leave_type === 'Other Leave'), true);
  const request = d.submitLeaveRequest(employee, leave({ leave_type: 'Other Leave', start_date: '2026-11-09', end_date: '2026-11-10' }));
  d.reviewLeaveRequest(request.id, 'Approved', admin);
  assert.deepEqual([other().allocated_days, other().used_days], [2, 2]);
  // All granted days used: the next case goes through HR again.
  assert.throws(() => d.submitLeaveRequest(employee, leave({ leave_type: 'Other Leave', start_date: '2026-11-12', end_date: '2026-11-12' })), /Other Leave is arranged with HR case by case/);
  // HR adds a day for the new case and records it; it is paid, so it needs days like Medical Leave.
  assert.throws(() => d.addLeaveForEmployee(employee.id, leave({ leave_type: 'Other Leave', start_date: '2026-11-12', end_date: '2026-11-12' }), admin), /Insufficient Other Leave balance/);
  d.adjustLeaveBalance(employee.id, 'Other Leave', 3, admin);
  assert.equal(d.addLeaveForEmployee(employee.id, leave({ leave_type: 'Other Leave', start_date: '2026-11-12', end_date: '2026-11-12' }), admin).status, 'Approved');
  assert.deepEqual([other().allocated_days, other().used_days], [3, 3]);
});

test('accounts from before Other Leave existed read as 0, and HR can still add days', () => {
  const state = structuredClone(baseline);
  state.leaveBalances = state.leaveBalances.filter(b => b.leave_type !== 'Other Leave');
  const d = new HRDatabase(state);
  assert.equal(d.getLeaveBalances(employee.id).some(b => b.leave_type === 'Other Leave'), false);
  assert.throws(() => d.submitLeaveRequest(employee, leave({ leave_type: 'Other Leave' })), /Other Leave is arranged with HR case by case/);
  d.adjustLeaveBalance(employee.id, 'Other Leave', 1.5, admin);
  assert.equal(d.getLeaveBalances(employee.id).find(b => b.leave_type === 'Other Leave').allocated_days, 1.5);
  assert.equal(d.submitLeaveRequest(employee, leave({ leave_type: 'Other Leave' })).status, 'Pending');
});

scenario('the Settings reset for Emergency and Medical never removes Other Leave HR added', d => {
  d.adjustLeaveBalance(employee.id, 'Other Leave', 3, admin);
  d.adjustLeaveBalance(employee.id, 'Emergency Leave', 5, admin);
  assert.deepEqual(d.caseByCaseAllowances(admin).rows.map(r => r.leave_type), ['Emergency Leave']);
  d.resetCaseByCaseAllowances(admin, 1);
  assert.equal(d.getLeaveBalances(employee.id).find(b => b.leave_type === 'Other Leave').allocated_days, 3);
});

scenario('unpaid leave stays HR-only even if an allowance row exists', d => {
  assert.throws(() => d.submitLeaveRequest(employee, leave({ leave_type: 'Unpaid Leave' })), /Unpaid Leave is arranged with HR case by case/);
  const added = d.addLeaveForEmployee(employee.id, leave({ leave_type: 'Unpaid Leave' }), admin);
  assert.equal(added.status, 'Approved');
  assert.equal(added.leave_type, 'Unpaid Leave');
});

scenario('HR can still add medical leave for an employee after assigning the days', d => {
  d.adjustLeaveBalance(employee.id, 'Medical Leave', 3, admin);
  const added = d.addLeaveForEmployee(employee.id, leave({ leave_type: 'Medical Leave' }), admin);
  assert.equal(added.status, 'Approved');
  assert.equal(d.getLeaveBalances(employee.id).find(b => b.leave_type === 'Medical Leave').used_days, 1);
});

const emergency = (d, id) => d.getLeaveBalances(id).find(b => b.leave_type === 'Emergency Leave');
const medical = (d, id) => d.getLeaveBalances(id).find(b => b.leave_type === 'Medical Leave');
// Employees created under the old defaults (Emergency 5, Medical 10), one of whom has taken a day.
function oldDefaults(d) {
  const second = d.createEmployee({ full_name: 'Synthetic Second Employee', email: 'case-second@example.test', country: 'Canada' }, admin);
  for (const id of [employee.id, second.id]) { d.adjustLeaveBalance(id, 'Emergency Leave', 5, admin); d.adjustLeaveBalance(id, 'Medical Leave', 10, admin); }
  d.addLeaveForEmployee(employee.id, leave({ leave_type: 'Emergency Leave' }), admin);
  d.submitLeaveRequest(second, leave({ leave_type: 'Medical Leave' }));
  return second;
}

scenario('HR sees which employees still hold unused emergency or medical days', d => {
  assert.deepEqual(d.caseByCaseAllowances(admin), { rows: [], pending_requests: 0 });
  const second = oldDefaults(d);
  const { rows, pending_requests } = d.caseByCaseAllowances(admin);
  assert.equal(rows.length, 4);
  assert.equal(pending_requests, 1);
  assert.deepEqual(rows.map(r => [r.employee_id, r.leave_type, r.allocated_days, r.used_days]), [
    [employee.id, 'Emergency Leave', 5, 1], [employee.id, 'Medical Leave', 10, 0],
    [second.id, 'Emergency Leave', 5, 0], [second.id, 'Medical Leave', 10, 0]]);
  assert.throws(() => d.caseByCaseAllowances(employee), /Administrator access required/);
});

scenario('one reset leaves every employee with 0 emergency and medical days, keeping days already taken', d => {
  const second = oldDefaults(d);
  const vacation = id => d.getLeaveBalances(id).find(b => b.leave_type === 'Vacation Leave').allocated_days;
  const vacationBefore = [vacation(employee.id), vacation(second.id)];
  assert.throws(() => d.resetCaseByCaseAllowances(employee, 4), /Administrator access required/);
  assert.throws(() => d.resetCaseByCaseAllowances(admin, 3), /list of balances has changed/);
  assert.equal(emergency(d, second.id).allocated_days, 5);
  assert.deepEqual(d.resetCaseByCaseAllowances(admin, 4), { balances: 4, employees: 2, days: 4 + 10 + 5 + 10 });
  for (const id of [employee.id, second.id]) for (const b of [emergency(d, id), medical(d, id)]) assert.equal(b.allocated_days - b.used_days, 0);
  // The day already taken stays on record; nothing else is touched.
  assert.deepEqual([emergency(d, employee.id).allocated_days, emergency(d, employee.id).used_days], [1, 1]);
  assert.equal(emergency(d, second.id).allocated_days, 0);
  assert.deepEqual([vacation(employee.id), vacation(second.id)], vacationBefore);
  const ledger = d.getLeaveTransactions(second.id).filter(t => /granted case by case/.test(t.description));
  assert.deepEqual(ledger.map(t => [t.leave_type, t.amount, t.balance_after]).sort(), [['Emergency Leave', -5, 0], ['Medical Leave', -10, 0]]);
  assert.equal(d.getAuditLogs().filter(l => l.action === 'Emergency and medical allowances reset').length, 1);
  // Afterwards employees can no longer request these types, and there is nothing left to reset.
  assert.throws(() => d.submitLeaveRequest(second, leave({ leave_type: 'Emergency Leave', start_date: '2026-11-12', end_date: '2026-11-12' })), /arranged with HR case by case/);
  assert.throws(() => d.submitLeaveRequest(employee, leave({ leave_type: 'Emergency Leave', start_date: '2026-11-12', end_date: '2026-11-12' })), /arranged with HR case by case/);
  assert.deepEqual(d.caseByCaseAllowances(admin).rows, []);
  assert.deepEqual(d.resetCaseByCaseAllowances(admin, 0), { balances: 0, employees: 0, days: 0 });
  assert.equal(d.getAuditLogs().filter(l => l.action === 'Emergency and medical allowances reset').length, 1);
});

test('employee screens use the shared rule; HR screens keep every leave type', () => {
  const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  assert.match(read('src/components/leave/LeaveRequestModal.tsx'), /employeeCanRequest\(lt\.name, balances\)/);
  assert.match(read('src/components/leave/LeaveHistory.tsx'), /LeaveBalanceGrid balances=\{employeeBalances\(balances\)\}/);
  assert.match(read('src/components/profile/EmployeeProfile.tsx'), /LeaveBalanceGrid balances=\{employeeBalances\(balances\)\}/);
  assert.doesNotMatch(read('src/components/admin/AddEmployeeLeave.tsx'), /employeeCanRequest|employeeBalances/);
  assert.doesNotMatch(read('src/components/settings/SettingsView.tsx'), /Emergency Leave Default/);
});
