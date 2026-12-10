import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HRDatabase } from '../server/db.ts';
import { writeTablesFor } from '../server/read-plan.ts';

process.env.INITIAL_ADMIN_EMAIL = 'leave-admin@example.test';
process.env.INITIAL_ADMIN_PASSWORD = 'Isolated-Leave-Temporary-551!';
const seed = HRDatabase.bootstrap();
const admin = seed.getAllEmployees()[0];
const person = input => seed.createEmployee({ phone: '', department: 'Technology', job_title: 'Employee', country: 'Philippines', region: 'Metro Manila', date_joined: '2026-01-05', password: 'Isolated-Employee-Temp-551!', ...input }, admin);
const employee = person({ full_name: 'Synthetic Leave Employee', email: 'leave-employee@example.test' });
const baseline = seed.exportState();
const scenario = (name, fn) => test(name, () => fn(new HRDatabase(baseline)));
const leave = (overrides = {}) => ({ leave_type: 'Vacation Leave', start_date: '2026-11-09', end_date: '2026-11-11', reason: 'Approved by email before the system', ...overrides });
const balance = (d, type = 'Vacation Leave') => d.getLeaveBalances(employee.id).find(b => b.leave_type === type);
const requestsOf = d => d.getLeaveRequests(admin, { employee: employee.id });

scenario('HR adds leave and it is approved, deducted and announced in one step', d => {
  const before = balance(d).used_days;
  const added = d.addLeaveForEmployee(employee.id, leave(), admin);
  assert.equal(added.status, 'Approved');
  assert.equal(added.employee_id, employee.id);
  assert.equal(added.total_days, 3);
  assert.equal(added.reviewed_by, admin.id);
  assert.match(added.admin_note, /Added by HR/);
  assert.equal(balance(d).used_days, before + 3);
  const notes = d.getNotifications(employee.id).filter(n => n.request_id === added.id);
  assert.equal(notes.length, 1);
  assert.equal(notes[0].title, 'Leave Added by HR');
  assert.match(notes[0].message, /do not need to submit it again/);
  // No administrator is asked to review something HR entered itself.
  assert.equal(d.getNotifications(admin.id).some(n => n.request_id === added.id), false);
  const tx = d.getLeaveTransactions(employee.id).find(t => t.reference_id === added.id);
  assert.equal(tx.amount, -3);
});

scenario('past dates and half days are accepted', d => {
  const past = d.addLeaveForEmployee(employee.id, leave({ start_date: '2026-02-02', end_date: '2026-02-03' }), admin);
  assert.equal(past.total_days, 2);
  const half = d.addLeaveForEmployee(employee.id, leave({ start_date: '2026-02-05', end_date: '2026-02-09', is_half_day: true, half_day_period: 'afternoon' }), admin);
  assert.equal(half.total_days, 0.5);
  assert.equal(half.end_date, '2026-02-05');
});

scenario('unpaid leave is recorded without touching a balance', d => {
  const used = balance(d).used_days;
  const added = d.addLeaveForEmployee(employee.id, leave({ leave_type: 'Unpaid Leave' }), admin);
  assert.equal(added.status, 'Approved');
  assert.equal(balance(d).used_days, used);
});

scenario('only an administrator can add leave, and not for themselves', d => {
  assert.throws(() => d.addLeaveForEmployee(employee.id, leave(), employee), /Administrator access required/);
  assert.throws(() => d.addLeaveForEmployee(admin.id, leave(), admin), /yourself/);
  assert.throws(() => d.addLeaveForEmployee('nobody', leave(), admin), /Employee not found/);
  assert.equal(requestsOf(d).length, 0);
});

scenario('bad input is refused and leaves nothing behind', d => {
  const used = balance(d).used_days, notes = d.getNotifications(employee.id).length;
  assert.throws(() => d.addLeaveForEmployee(employee.id, leave({ reason: '  ' }), admin), /required/);
  assert.throws(() => d.addLeaveForEmployee(employee.id, leave({ start_date: '11/09/2026' }), admin), /valid leave dates/);
  assert.throws(() => d.addLeaveForEmployee(employee.id, leave({ end_date: '2026-11-01' }), admin), /before the first day/);
  assert.throws(() => d.addLeaveForEmployee(employee.id, leave({ leave_type: 'Made Up Leave' }), admin), /valid leave type/);
  assert.throws(() => d.addLeaveForEmployee(employee.id, leave({ start_date: '2026-11-07', end_date: '2026-11-08' }), admin), /no scheduled working days/);
  assert.throws(() => d.addLeaveForEmployee(employee.id, leave({ end_date: '2027-11-09' }), admin), /Insufficient/);
  assert.throws(() => d.addLeaveForEmployee(employee.id, null, admin), /required/);
  assert.equal(requestsOf(d).length, 0);
  assert.equal(balance(d).used_days, used);
  assert.equal(d.getNotifications(employee.id).length, notes);
});

scenario('the same dates cannot be added twice, or over a request the employee filed', d => {
  d.addLeaveForEmployee(employee.id, leave(), admin);
  assert.throws(() => d.addLeaveForEmployee(employee.id, leave(), admin), /overlap/);
  d.submitLeaveRequest(employee, leave({ start_date: '2026-11-16', end_date: '2026-11-16' }));
  assert.throws(() => d.addLeaveForEmployee(employee.id, leave({ start_date: '2026-11-16', end_date: '2026-11-17' }), admin), /overlap/);
  assert.equal(requestsOf(d).length, 2);
});

scenario('leave added by HR can be cancelled by HR, which restores the balance', d => {
  const before = balance(d).used_days;
  const added = d.addLeaveForEmployee(employee.id, leave(), admin);
  d.cancelLeaveRequest(added.id, admin, '2026-10-01', 'Entered by mistake');
  assert.equal(balance(d).used_days, before);
});

scenario('a disabled employee cannot be given leave', d => {
  d.updateEmployee(employee.id, { status: 'disabled' }, admin);
  assert.throws(() => d.addLeaveForEmployee(employee.id, leave(), admin), /disabled/);
});

test('the save loads the same tables as a normal leave request', () => {
  assert.deepEqual(writeTablesFor('POST', '/admin/leave-requests'), writeTablesFor('POST', '/leave-requests'));
  assert.ok(writeTablesFor('POST', '/admin/leave-requests').includes('leaveBalances'));
});
