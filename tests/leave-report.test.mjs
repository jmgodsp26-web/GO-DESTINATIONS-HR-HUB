import test from 'node:test';
import assert from 'node:assert/strict';
import { reportRange, recentPayPeriods, payPeriodOf, rangeLabel } from '../src/utils/reportPeriod.ts';
import { matchesCategory, daysInRange, datesInRange, overlapsRange, employeeLeaveSummaryCsv } from '../src/utils/leaveReport.ts';

const req = (o) => ({ id: 'r', employee_id: 'u1', employee_name: 'Sample One', employee_email: 'one@example.test', employee_department: 'HR', leave_type: 'Vacation Leave', start_date: '2026-12-14', end_date: '2026-12-17', total_days: 4, working_dates: ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17'], reason: '', status: 'Approved', submitted_at: '', ...o });

test('pay periods are the 1st–15th and 16th–end of each month', () => {
  assert.deepEqual(reportRange('pay:2026-12:1', '2026-12-17'), ['2026-12-01', '2026-12-15']);
  assert.deepEqual(reportRange('pay:2026-12:2', '2026-12-17'), ['2026-12-16', '2026-12-31']);
  assert.deepEqual(reportRange('pay:2028-02:2', '2028-02-20'), ['2028-02-16', '2028-02-29']);
  assert.deepEqual(reportRange('pay:2027-02:2', '2027-02-20'), ['2027-02-16', '2027-02-28']);
  assert.equal(payPeriodOf('2026-12-15'), 'pay:2026-12:1');
  assert.equal(payPeriodOf('2026-12-16'), 'pay:2026-12:2');
  assert.deepEqual(recentPayPeriods('2027-01-05', 4).map(p => p.label), ['Jan 1–15, 2027', 'Dec 16–31, 2026', 'Dec 1–15, 2026', 'Nov 16–30, 2026']);
});

test('custom dates give an inclusive range, swapped if entered backwards, and bad input is ignored', () => {
  assert.deepEqual(reportRange('custom:2026-12-05:2026-12-20', '2026-12-17'), ['2026-12-05', '2026-12-20']);
  assert.deepEqual(reportRange('custom:2026-12-20:2026-12-05', '2026-12-17'), ['2026-12-05', '2026-12-20']);
  assert.equal(reportRange('custom:2026-12:2026-12-05', '2026-12-17'), null);
  assert.equal(rangeLabel(['2026-12-01', '2026-12-15']), 'Dec 1, 2026 – Dec 15, 2026');
  assert.equal(rangeLabel(null), 'All dates');
});

test('leave crossing a pay period is split by the dates it falls on', () => {
  const r = req({});
  assert.equal(daysInRange(r, ['2026-12-01', '2026-12-15']), 2);
  assert.equal(daysInRange(r, ['2026-12-16', '2026-12-31']), 2);
  assert.deepEqual(datesInRange(r, ['2026-12-16', '2026-12-31']), ['2026-12-16', '2026-12-17']);
  assert.equal(daysInRange(r, null), 4);
  assert.equal(overlapsRange(r, ['2026-12-18', '2026-12-31']), false);
  // weekends and holidays are not charged, so they never count
  const withWeekend = req({ start_date: '2026-12-11', end_date: '2026-12-15', total_days: 3, working_dates: ['2026-12-11', '2026-12-14', '2026-12-15'] });
  assert.equal(daysInRange(withWeekend, ['2026-12-12', '2026-12-13']), 0);
  assert.equal(overlapsRange(withWeekend, ['2026-12-12', '2026-12-13']), false);
  // half day
  assert.equal(daysInRange(req({ total_days: 0.5, is_half_day: true, start_date: '2026-12-15', end_date: '2026-12-15', working_dates: ['2026-12-15'] }), ['2026-12-01', '2026-12-15']), 0.5);
  // older requests without saved dates count on their start date
  const old = req({ working_dates: undefined });
  assert.equal(daysInRange(old, ['2026-12-01', '2026-12-15']), 4);
  assert.equal(daysInRange(old, ['2026-12-16', '2026-12-31']), 0);
});

test('categories: all, paid, unpaid (UTO) and one type', () => {
  assert.equal(matchesCategory('Unpaid Leave', 'unpaid'), true);
  assert.equal(matchesCategory('Vacation Leave', 'unpaid'), false);
  assert.equal(matchesCategory('Unpaid Leave', 'paid'), false);
  assert.equal(matchesCategory('Holiday Shift Credit', 'paid'), true);
  assert.equal(matchesCategory('Sick Leave', 'Sick Leave'), true);
  assert.equal(matchesCategory('Vacation Leave', 'Sick Leave'), false);
  assert.equal(matchesCategory('Medical Leave', 'all'), true);
});

test('summary per employee counts approved days in the period by type, with dates', () => {
  const requests = [
    req({ leave_type: 'Unpaid Leave' }),
    req({ id: 'r2', leave_type: 'Unpaid Leave', start_date: '2026-12-03', end_date: '2026-12-03', total_days: 0.5, is_half_day: true, working_dates: ['2026-12-03'] }),
    req({ id: 'r3', leave_type: 'Unpaid Leave', status: 'Pending', start_date: '2026-12-04', end_date: '2026-12-04', total_days: 1, working_dates: ['2026-12-04'] }),
    req({ id: 'r4', employee_id: 'u2', employee_name: 'Sample Two', leave_type: 'Unpaid Leave', start_date: '2026-12-20', end_date: '2026-12-21', total_days: 2, working_dates: ['2026-12-21'] }),
  ];
  const employees = [{ id: 'u1', employee_id: 'HR-201', full_name: 'Sample One', department: 'HR', country: 'Philippines', email: '', role: 'employee', status: 'active' }];
  const csv = employeeLeaveSummaryCsv(requests, employees, ['2026-12-01', '2026-12-15'], ['Unpaid Leave']);
  const lines = csv.replace('\uFEFF', '').split('\r\n');
  assert.equal(lines[0], '"Employee ID","Full Name","Department","Country","Period Start","Period End","Unpaid Leave Days","Total Days","Dates"');
  assert.equal(lines.length, 2, 'pending leave and leave outside the period are left out');
  assert.equal(lines[1], '"HR-201","Sample One","HR","Philippines","2026-12-01","2026-12-15","2.5","2.5","2026-12-03 Unpaid (half day); 2026-12-14 Unpaid; 2026-12-15 Unpaid"');
});
