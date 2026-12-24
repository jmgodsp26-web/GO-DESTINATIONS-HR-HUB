import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HRDatabase, verifyPassword } from '../server/db.ts';
import { visibleCoverage } from '../server/coverage.ts';
import { administrationDashboard, personalDashboard } from '../server/dashboard.ts';
import { employeeChanges } from '../src/utils/employeeChanges.ts';
import { api } from '../src/services/api.ts';

process.env.INITIAL_ADMIN_EMAIL = 'safety-admin@example.test';
process.env.INITIAL_ADMIN_PASSWORD = 'Isolated-Safety-Temporary-552!';
const PHOTO = 'data:image/jpeg;base64,U3ludGhldGljLXBob3RvLW1hcmtlcg==', TEMPORARY = 'Isolated-Employee-Temp-552!';
const seed = HRDatabase.bootstrap();
const admin = seed.getAllEmployees()[0];
const person = (name, extra = {}) => seed.createEmployee({ full_name: `Synthetic ${name}`, email: `${name.toLowerCase()}@example.test`, phone: '', department: 'Technology', job_title: 'Employee', region: '',
  country: 'Philippines', date_joined: '2026-01-05', password: TEMPORARY, avatar_url: PHOTO, ...extra }, admin);
const ana = person('Ana'), ben = person('Ben', { country: 'Canada' });
const baseline = seed.exportState();
const scenario = (name, fn) => test(name, () => fn(new HRDatabase(baseline)));
const credit = (db, id) => { const row = db.getLeaveBalances(id).find(b => b.leave_type === 'Holiday Shift Credit'); return row ? row.allocated_days - row.used_days : 0; };
const holiday = (db, country, name = "New Year's Day") => db.addHoliday({ name, date: '2027-01-01', country, holiday_type: 'Public Holiday', scope: 'Country' }, admin);
const assign = (db, employee, day, status = 'Approved') => db.assignHolidayShift(admin, { employee_id: employee.id, holiday_id: day.id, working_hours: '9:00 AM – 5:00 PM', status });

// --- Holidays that share a date ---
scenario('deleting one country’s holiday keeps the shifts and credit of another country’s holiday that day', async db => {
  const philippines = holiday(db, 'Philippines'), canada = holiday(db, 'Canada');
  assign(db, ana, philippines); assign(db, ben, canada);
  assert.deepEqual([credit(db, ana.id), credit(db, ben.id)], [1, 1]);
  await db.deleteHoliday(canada.id, admin);
  assert.deepEqual([credit(db, ana.id), credit(db, ben.id)], [1, 0]);
  assert.deepEqual(db.getHolidayShifts().map(s => s.employee_id), [ana.id]);
  assert.deepEqual(db.getHolidays().map(h => h.id), [philippines.id]);
  // The kept shift survives saving and loading again.
  assert.deepEqual(new HRDatabase(db.exportState()).getHolidayShifts().map(s => s.employee_id), [ana.id]);
  assert.ok(db.exportState().deletedShiftIds.length === 1);
});

scenario('deleting an accidental duplicate of a holiday keeps the shifts on the original', async db => {
  const original = holiday(db, 'Philippines'), duplicate = holiday(db, 'Philippines');
  assign(db, ana, original);
  await db.deleteHoliday(duplicate.id, admin);
  assert.equal(credit(db, ana.id), 1); assert.equal(db.getHolidayShifts({ holiday_id: original.id }).length, 1);
});

scenario('each holiday counts only its own shifts, and credit already used still blocks deletion', async db => {
  const philippines = holiday(db, 'Philippines'), canada = holiday(db, 'Canada');
  assign(db, ana, philippines); assign(db, ben, philippines, 'Pending');
  const own = db.getHolidayStaffingCoverage(philippines.id), other = db.getHolidayStaffingCoverage(canada.id);
  assert.deepEqual([own.working_count, own.pending_shift_count], [1, 1]);
  assert.deepEqual([other.working_count, other.pending_shift_count], [0, 0]);
  assert.equal(other.all_employee_statuses.find(s => s.employee_id === ana.id).status, 'No Request');
  const state = db.exportState();
  state.leaveBalances = structuredClone(state.leaveBalances);
  state.leaveBalances.find(b => b.employee_id === ana.id && b.leave_type === 'Holiday Shift Credit').used_days = 1;
  const used = new HRDatabase(state);
  await assert.rejects(used.deleteHoliday(philippines.id, admin), /credit/i);
  await used.deleteHoliday(canada.id, admin);
  assert.equal(used.getHolidayShifts().length, 2);
});

scenario('someone working another holiday that day is not counted here, but HR is told', db => {
  const philippines = holiday(db, 'Philippines'), canada = holiday(db, 'Canada', 'Canada holiday');
  assign(db, ana, philippines); assign(db, ben, philippines, 'Pending');
  const statuses = db.getHolidayStaffingCoverage(canada.id).all_employee_statuses, of = id => statuses.find(s => s.employee_id === id);
  assert.equal(of(ana.id).other_shift, "Working New Year's Day (Philippines) on the same day"); assert.equal(of(ana.id).details, undefined);
  assert.equal(of(ben.id).other_shift, "Asked to work New Year's Day (Philippines) on the same day");
  assert.ok(!('other_shift' in of(admin.id)));
  assert.ok(db.getHolidayStaffingCoverage(philippines.id).all_employee_statuses.every(s => !('other_shift' in s)));
  // Colleagues who are not in HR do not receive it.
  const seen = visibleCoverage(db.getHolidayStaffingCoverage(canada.id), db.getProfile(ben.id)).all_employee_statuses.find(s => s.employee_id === ana.id);
  assert.ok(!JSON.stringify(seen).includes('same day'));
  for (const viewer of [ana.id, ben.id]) assert.ok(!JSON.stringify(visibleCoverage(db.getHolidayStaffingCoverage(canada.id), db.getProfile(viewer))).includes('same day'), 'not on their own row either');
});

scenario('an old shift saved without a holiday follows the date only when one holiday is on it', async db => {
  const philippines = holiday(db, 'Philippines'), canada = holiday(db, 'Canada');
  assign(db, ana, philippines, 'Pending');
  const state = structuredClone(db.exportState()); delete state.holidayShifts[0].holiday_id;
  const old = new HRDatabase(state);
  assert.equal(old.getHolidayStaffingCoverage(philippines.id).pending_shift_count, 0);
  await old.deleteHoliday(canada.id, admin);
  assert.equal(old.getHolidayShifts().length, 1, 'unclear which holiday it belongs to: keep it');
  assert.equal(old.getHolidayStaffingCoverage(philippines.id).pending_shift_count, 1);
  await old.deleteHoliday(philippines.id, admin);
  assert.equal(old.getHolidayShifts().length, 0);
});

// --- Photos ---
scenario('leave requests and shifts neither store nor send a copy of the photo, old copies included', db => {
  const day = holiday(db, 'Philippines');
  const request = db.submitLeaveRequest(db.getProfile(ana.id), { leave_type: 'Vacation Leave', start_date: '2027-01-04', end_date: '2027-01-04', reason: 'Synthetic' });
  db.submitHolidayShiftRequest(db.getProfile(ana.id), { holiday_id: day.id, working_hours: '9-5' }); assign(db, ben, day);
  assert.ok(!JSON.stringify([db.exportState().leaveRequests, db.exportState().holidayShifts]).includes(PHOTO));
  // Records from before this change still hold a copy.
  const state = structuredClone(db.exportState());
  for (const row of [...state.leaveRequests, ...state.holidayShifts]) row.employee_avatar = PHOTO;
  const old = new HRDatabase(state), hr = old.getProfile(admin.id), copies = value => JSON.stringify(value).split(PHOTO).length - 1;
  assert.equal(copies(old.getLeaveRequests(hr)), 0); assert.equal(copies(old.getHolidayShifts()), 0);
  assert.equal(old.getLeaveRequests(hr)[0].id, request.id); assert.equal(old.getLeaveRequests(hr)[0].schedule_changed, false);
  assert.equal(copies(personalDashboard(old, old.getProfile(ana.id))), 0);
  const dashboard = administrationDashboard(old, hr);
  assert.equal(copies(dashboard), 2, 'one photo for each of the two people'); assert.equal(copies(dashboard.requests), 0);
  const coverage = old.getHolidayStaffingCoverage(day.id);
  assert.equal(copies(coverage.working_shifts) + copies(coverage.pending_shifts), 0); assert.equal(copies(coverage), 2);
  assert.equal(coverage.all_employee_statuses.find(s => s.employee_id === ben.id).avatar_url, PHOTO);
  assert.equal(copies(visibleCoverage(coverage, old.getProfile(ana.id))), 2);
  // A disabled person is not in the active list: their photo comes with the shift, for HR only.
  const left = new HRDatabase(state); left.updateEmployee(ben.id, { status: 'disabled' }, admin);
  const team = left.getHolidayStaffingCoverage(day.id);
  assert.equal(team.working_shifts[0].employee_avatar, PHOTO); assert.equal(copies(team), 2);
  assert.ok(!('employee_avatar' in visibleCoverage(team, left.getProfile(ana.id)).working_shifts[0]));
  // Reading never changes the stored records themselves.
  assert.equal(copies(old.exportState().leaveRequests), 1);
});

// --- Saving only what HR changed ---
const listed = (db, id) => structuredClone(db.getAllEmployees().find(e => e.id === id));
const save = (db, opened, edited, unsure) => { const { changes, ...compare } = employeeChanges(opened, edited, unsure); return db.updateEmployee(opened.id, JSON.parse(JSON.stringify({ ...changes, ...compare })), admin); };

scenario('the edit form sends only the fields HR changed', db => {
  const opened = listed(db, ana.id);
  assert.deepEqual(employeeChanges(opened, { ...opened }), { changes: {}, original: {} });
  assert.deepEqual(employeeChanges(opened, { ...opened, department: 'Revenue', phone: '  ' }), { changes: { department: 'Revenue' }, original: { department: 'Technology' } });
  assert.deepEqual(employeeChanges(opened, { ...opened, hire_date: '2026-02-01', date_joined: '2026-02-01' }).changes, { hire_date: '2026-02-01', date_joined: '2026-02-01' });
  assert.deepEqual(employeeChanges(opened, { ...opened, is_pc_override: true }), { changes: { is_pc: true }, original: { is_pc: null } });
  assert.deepEqual(employeeChanges({ ...opened, is_pc_override: true }, { ...opened, is_pc_override: null }).changes, { is_pc: null });
  // The photo is large: its old value is not sent back, and it is only sent when it changed.
  assert.deepEqual(employeeChanges(opened, { ...opened, avatar_url: '' }), { changes: { avatar_url: '' }, original: {} });
});

scenario('saving one field keeps what someone else changed in another field', db => {
  const opened = listed(db, ana.id);
  db.updateEmployee(ana.id, { status: 'disabled', job_title: 'Senior Employee' }, admin);
  db.importEmployeePhotos([{ employee_id: ben.id, avatar_url: 'data:image/jpeg;base64,' + Buffer.concat([Buffer.from([255, 216, 255]), Buffer.alloc(120, 1)]).toString('base64') }], admin);
  const saved = save(db, opened, { ...opened, department: 'Revenue' });
  assert.deepEqual([saved.department, saved.status, saved.job_title, saved.avatar_url], ['Revenue', 'disabled', 'Senior Employee', PHOTO]);
});

scenario('two people changing the same field: the second save is refused and nothing of it is kept', db => {
  const opened = listed(db, ana.id);
  db.updateEmployee(ana.id, { department: 'Audit' }, admin);
  assert.throws(() => save(db, opened, { ...opened, department: 'Revenue', job_title: 'Changed title' }),
    error => error.status === 409 && /someone else changed the department while you were editing/.test(error.message));
  assert.deepEqual([db.getProfile(ana.id).department, db.getProfile(ana.id).job_title], ['Audit', 'Employee']);
  // Both chose the same value, or the form was opened again: nothing to protect.
  assert.equal(save(db, opened, { ...opened, department: 'Audit' }).department, 'Audit');
  const reopened = listed(db, ana.id);
  assert.equal(save(db, reopened, { ...reopened, department: 'Revenue' }).department, 'Revenue');
});

scenario('a country that was never set can be set, and is not filled in by other saves', db => {
  const state = structuredClone(db.exportState()); state.users.find(u => u.id === ana.id).profile.country = '';
  const old = new HRDatabase(state), opened = listed(old, ana.id);
  assert.deepEqual(employeeChanges(opened, { ...opened, phone: '555' }).changes, { phone: '555' });
  assert.deepEqual(employeeChanges(opened, { ...opened, country: 'United States' }), { changes: { country: 'United States' }, original: { country: '' } });
  assert.equal(save(old, opened, { ...opened, country: 'United States' }).country, 'United States');
});

scenario('a person’s own earlier save is never reported as someone else’s', db => {
  // The reply was lost, so HR presses Save again. Addresses are stored in lower case.
  const opened = listed(db, ana.id), edited = { ...opened, email: ' New.Ana@Example.test ', phone: '555' };
  assert.equal(save(db, opened, edited).email, 'new.ana@example.test');
  assert.equal(save(db, opened, edited).email, 'new.ana@example.test');
  // An older record without a holiday calendar gets one from any save. That is not a change by someone.
  const state = structuredClone(db.exportState()), profile = state.users.find(u => u.id === ana.id).profile;
  delete profile.holiday_calendar; delete profile.holiday_region;
  const direct = new HRDatabase(state), first = listed(direct, ana.id);
  assert.equal(save(direct, first, { ...first, holiday_calendar: 'Canada', holiday_region: '' }).holiday_calendar, 'Canada', 'no other save in between');
  const old = new HRDatabase(state), form = listed(old, ana.id);
  old.updateEmployee(ana.id, { phone: '777' }, admin);
  assert.equal(save(old, form, { ...form, holiday_calendar: 'Canada', holiday_region: '' }).holiday_calendar, 'Canada');
  // A real change of the calendar is still noticed.
  assert.throws(() => save(old, form, { ...form, holiday_calendar: 'Argentina', holiday_region: '' }), error => error.status === 409 && /holiday calendar/.test(error.message));
});

test('a list that is cut off while loading is an error, never an empty answer', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response('[{"id":"1","full_na', { status: 200 }));
  await assert.rejects(api.getAllEmployees(), /connection dropped while loading/);
  await assert.rejects(api.getAnnouncements(), /connection dropped while loading/);
  // The server did answer that this change went through.
  await api.updateEmployee('1', { phone: '5' });
});

// The connection dropped during a save: it may or may not have been stored.
const sentBy = (opened, edited, unsure) => employeeChanges(opened, edited, unsure).changes;
scenario('after a dropped save HR can press Save again, correct a value or put it back', db => {
  const opened = listed(db, ana.id), edited = { ...opened, status: 'disabled', phone: ' 111 ', email: 'Ana.New@Example.test', date_of_birth: '1990-02-03', birthday: '1990-02-03', is_pc_override: true };
  const unsure = [sentBy(opened, edited)];
  for (const stored of [true, false]) {
    const start = new HRDatabase(structuredClone(db.exportState())), copy = () => new HRDatabase(structuredClone(start.exportState()));
    if (stored) save(start, opened, edited);
    const again = save(copy(), opened, edited, unsure);
    assert.deepEqual([again.status, again.phone, again.email, again.is_pc, again.date_of_birth], ['disabled', '111', 'ana.new@example.test', true, '1990-02-03']);
    // Everything put back on the same form, or closed and opened from a list that is not up to date: what the form shows is what is stored.
    const back = save(copy(), opened, { ...opened, phone: '113' }, unsure);
    assert.deepEqual([back.status, back.phone, back.email, back.is_pc, back.date_of_birth || ''], ['active', '113', opened.email, undefined, opened.date_of_birth || '']);
    // A second save drops too, and only the first one was stored.
    const second = { ...edited, phone: '112', status: 'active' };
    assert.deepEqual((p => [p.phone, p.status])(save(copy(), opened, { ...second, phone: '114' }, [...unsure, sentBy(opened, second, unsure)])), ['114', 'active']);
    // Opened again from the latest list.
    const latest = copy(), reopened = listed(latest, ana.id);
    assert.deepEqual((p => [p.job_title, p.status])(save(latest, reopened, { ...reopened, job_title: 'Senior Employee' }, unsure)), ['Senior Employee', stored ? 'disabled' : 'active']);
    // Someone else changed the same field after the dropped save: still refused. Their changes to other fields are kept.
    const other = copy(); other.updateEmployee(ana.id, { phone: '999', department: 'Audit' }, admin);
    assert.throws(() => save(other, opened, { ...edited, phone: '112' }, unsure), error => error.status === 409 && /work phone/.test(error.message));
    assert.equal(other.getProfile(ana.id).phone, '999');
    assert.equal(save(other, opened, { ...edited, phone: '999' }, unsure).department, 'Audit');
  }
  assert.ok(!('sent_before' in db.getProfile(ana.id)));
  for (const sent_before of [null, 'text', [], { phone: '111' }, { phone: null }]) assert.throws(() => db.updateEmployee(ana.id, { phone: '5', original: { phone: 'other' }, sent_before }, admin), error => error.status === 409);
});

scenario('a dropped save never moves the holiday calendar of an older record', db => {
  const state = structuredClone(db.exportState()), profile = state.users.find(u => u.id === ana.id).profile;
  Object.assign(profile, { country: 'Philippines', region: 'Manila' }); delete profile.holiday_calendar; delete profile.holiday_region;
  for (const stored of [true, false]) {
    const old = new HRDatabase(structuredClone(state)), opened = listed(old, ana.id);
    // The form keeps the calendar that applies when HR changes the country.
    const edited = { ...opened, holiday_calendar: 'Philippines', holiday_region: 'Manila', country: 'Canada' };
    if (stored) save(old, opened, edited);
    const saved = save(old, opened, edited, [sentBy(opened, edited)]);
    assert.deepEqual([saved.country, saved.holiday_calendar, saved.holiday_region], ['Canada', 'Philippines', 'Manila']);
  }
});

scenario('records with missing details and pages opened before the update can still be saved', db => {
  const state = structuredClone(db.exportState()), profile = state.users.find(u => u.id === ana.id).profile;
  for (const field of ['updated_at', 'hire_date', 'date_of_birth', 'birthday', 'phone', 'region', 'timezone']) delete profile[field];
  const old = new HRDatabase(state), opened = listed(old, ana.id);
  const saved = save(old, opened, { ...opened, date_of_birth: '1990-02-03', birthday: '1990-02-03', phone: '555' });
  assert.deepEqual([saved.date_of_birth, saved.birthday, saved.phone], ['1990-02-03', '1990-02-03', '555']);
  // A detail stored as nothing at all does not block other changes.
  const empty = structuredClone(state); Object.assign(empty.users.find(u => u.id === ana.id).profile, { timezone: null, phone: null, date_of_birth: null });
  const blank = new HRDatabase(empty), form = listed(blank, ana.id);
  assert.equal(save(blank, form, { ...form, job_title: 'Senior Employee' }).job_title, 'Senior Employee');
  // An older page sends everything and no original values.
  assert.equal(old.updateEmployee(ana.id, { full_name: 'Synthetic Ana', department: 'Revenue', role: 'employee', status: 'active' }, admin).department, 'Revenue');
  for (const original of [null, 'text', [], 7]) assert.equal(old.updateEmployee(ana.id, { department: 'Audit', original }, admin).department, 'Audit');
  assert.ok(!('original' in old.getProfile(ana.id)));
});

// --- Temporary passwords ---
scenario('the temporary password from HR cannot be kept as the personal one', db => {
  assert.equal(db.requiresPasswordChange(ana.id), true);
  for (const typed of ['', TEMPORARY]) for (const next of [TEMPORARY, ` ${TEMPORARY} `]) assert.throws(() => db.changePassword(ana.id, typed, next), /different from the one HR gave you/);
  assert.equal(db.requiresPasswordChange(ana.id), true);
  assert.equal(db.changePassword(ana.id, '', 'A-Personal-Password-552!'), true);
  assert.equal(db.requiresPasswordChange(ana.id), false);
  assert.throws(() => db.changePassword(ana.id, 'A-Personal-Password-552!', 'A-Personal-Password-552!'), /different from your current one/);
  assert.ok(verifyPassword('A-Personal-Password-552!', db.exportState().users.find(u => u.id === ana.id).passwordHash));
});
