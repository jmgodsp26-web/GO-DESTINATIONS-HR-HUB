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

test('emergency, medical and unpaid leave are the case-by-case types', () => {
  assert.deepEqual([...CASE_BY_CASE_LEAVE], ['Emergency Leave', 'Medical Leave', 'Unpaid Leave']);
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
});

scenario('new employees in any country start with 0 emergency and 0 medical leave', d => {
  for (const country of ['Philippines', 'Canada', 'United States']) {
    const created = d.createEmployee({ full_name: `Synthetic ${country}`, email: `case-${country.replace(/\s/g, '').toLowerCase()}@example.test`, country }, admin);
    const balances = d.getLeaveBalances(created.id);
    for (const type of ['Emergency Leave', 'Medical Leave']) assert.equal(balances.find(b => b.leave_type === type).allocated_days, 0, `${type} in ${country}`);
  }
});

scenario('an employee cannot file emergency, medical or unpaid leave on their own', d => {
  for (const leave_type of ['Emergency Leave', 'Medical Leave', 'Unpaid Leave'])
    assert.throws(() => d.submitLeaveRequest(employee, leave({ leave_type })), new RegExp(`${leave_type} is arranged with HR case by case`));
  assert.equal(d.getLeaveRequests(admin, { employee: employee.id }).length, 0);
});

scenario('once HR assigns days, the employee can request that leave', d => {
  d.adjustLeaveBalance(employee.id, 'Emergency Leave', 2, admin);
  const request = d.submitLeaveRequest(employee, leave({ leave_type: 'Emergency Leave' }));
  assert.equal(request.status, 'Pending');
  assert.throws(() => d.submitLeaveRequest(employee, leave({ leave_type: 'Medical Leave', start_date: '2026-11-10', end_date: '2026-11-10' })), /arranged with HR case by case/);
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

test('employee screens use the shared rule; HR screens keep every leave type', () => {
  const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  assert.match(read('src/components/leave/LeaveRequestModal.tsx'), /employeeCanRequest\(lt\.name, balances\)/);
  assert.match(read('src/components/leave/LeaveHistory.tsx'), /LeaveBalanceGrid balances=\{employeeBalances\(balances\)\}/);
  assert.match(read('src/components/profile/EmployeeProfile.tsx'), /LeaveBalanceGrid balances=\{employeeBalances\(balances\)\}/);
  assert.doesNotMatch(read('src/components/admin/AddEmployeeLeave.tsx'), /employeeCanRequest|employeeBalances/);
  assert.doesNotMatch(read('src/components/settings/SettingsView.tsx'), /Emergency Leave Default/);
});
