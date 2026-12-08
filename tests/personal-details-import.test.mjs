import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeCsv, parseCsv, readPersonalRows, cleanPhone, cleanBirthDate, cleanRow, nameTokens, matchScore, suggestMatches, planChanges, cellText } from '../src/utils/personalDetailsImport.ts';
import { HRDatabase } from '../server/db.ts';
import { writeTablesFor } from '../server/read-plan.ts';

// Fictional people only.
const HEADER = 'Name,Date of Birth,Email Address,Mobile Number,Mobile Number 2,Emergency Contact Person,Emergency Contact Number,Relationship to GO Employee,Address,,Notes,,';
const today = '2026-12-08';

test('Excel CSVs are read in the right text encoding, with quoted commas and line breaks', () => {
  const cp1252 = Uint8Array.from([...Buffer.from('Name\nRosa Pe'), 0xF1, ...Buffer.from('a\n')]);
  assert.equal(decodeCsv(cp1252), 'Name\nRosa Peña\n');
  assert.equal(decodeCsv(new Uint8Array([0xEF, 0xBB, 0xBF, ...Buffer.from('Name\nJosé\n')])), 'Name\nJosé\n');
  assert.deepEqual(parseCsv('a,"b, c","line 1\nline 2","say ""hi"""\r\nx,y\n'), [['a', 'b, c', 'line 1\nline 2', 'say "hi"'], ['x', 'y']]);
  assert.equal(cellText(639171234567), '639171234567', 'an .xlsx number keeps every digit');
  assert.equal(cellText(new Date(Date.UTC(1990, 5, 7))), '1990-06-07');
});

test('the header row decides the columns; notes, blank rows and a password line are ignored', () => {
  const grid = parseCsv([HEADER,
    'Maria Luisa D. Santos,8/25/1984,maria.sample@example.test,9171234567,,Juan Santos,9181234567,Spouse,"12 Sample St\nBrgy. Uno, Iloilo City",,PTO note,,',
    ',,,,,,,,,,,,',
    'Password: Do-Not-Keep-This-Here,,,,,,,,,,,,'].join('\n'));
  const rows = readPersonalRows(grid);
  assert.equal(rows.length, 1);
  assert.deepEqual({ ...rows[0] }, { line: 2, name: 'Maria Luisa D. Santos', dob: '8/25/1984', email: 'maria.sample@example.test', mobile: '9171234567', mobile2: '',
    ecName: 'Juan Santos', ecPhone: '9181234567', relationship: 'Spouse', address: '12 Sample St\nBrgy. Uno, Iloilo City' });
  assert.throws(() => readPersonalRows([['First', 'Last'], ['a', 'b']]), /Name/);
});

test('phone numbers become +63 numbers; numbers Excel damaged are flagged, not saved', () => {
  for (const raw of ['9171234567', '09171234567', '639171234567', '+63 917 123 4567', '(+63)9171234567', '0917 123 4567'])
    assert.equal(cleanPhone(raw).value, '+63 917 123 4567', raw);
  assert.match(cleanPhone('6.39286E+11').warning, /Excel/);
  assert.equal(cleanPhone('6.39286E+11').value, undefined);
  assert.match(cleanPhone('967504097').warning, /complete/);
  assert.equal(cleanPhone('+1 415 555 0100').value, '+1 415 555 0100');
  assert.deepEqual(cleanPhone('  '), {});
});

test('dates of birth are read as M/D/YYYY (or D/M when the day is over 12) and checked', () => {
  assert.equal(cleanBirthDate('8/25/1984', today).value, '1984-08-25');
  assert.equal(cleanBirthDate('25/8/1984', today).value, '1984-08-25');
  assert.equal(cleanBirthDate('\n6/7/1990', today).value, '1990-06-07');
  assert.equal(cleanBirthDate('1990-06-07', today).value, '1990-06-07');
  assert.match(cleanBirthDate('8/16/2022', today).warning, /looks wrong/);
  assert.match(cleanBirthDate('2/30/1990', today).warning, /real date/);
  assert.match(cleanBirthDate('soon', today).warning, /isn't a date/);
});

test('each row is cleaned: personal email chosen, shifted columns and N/A values left out', () => {
  const row = { line: 5, name: 'ANA SOFIA DIZON', dob: '3/9/1990', email: 'asdizon@godest.example / ana.sample@example.test', mobile: '9171234567', mobile2: '639181234567',
    ecName: 'LUZ DIZON', ecPhone: '6.39177E+11', relationship: 'mother', address: '  7 Sample Road,\n  Davao City  ' };
  const clean = cleanRow(row, today, ['godest.example']);
  assert.deepEqual(clean.values, { date_of_birth: '1990-03-09', personal_email: 'ana.sample@example.test', personal_phone: '+63 917 123 4567 / +63 918 123 4567',
    emergency_contact_name: 'Luz Dizon', emergency_contact_relationship: 'Mother', home_address: '7 Sample Road,\nDavao City' });
  assert.equal(clean.warnings.length, 1); assert.match(clean.warnings[0], /Emergency number/);
  const company = cleanRow({ ...row, email: 'asdizon@godest.example' }, today, ['godest.example']);
  assert.equal(company.values.personal_email, undefined); assert.match(company.warnings.join(' '), /company email/);
  const shifted = cleanRow({ ...row, ecName: '9159567873', ecPhone: '9772655441', relationship: 'Website Coordinator' }, today, []);
  assert.equal(shifted.values.emergency_contact_name, undefined); assert.equal(shifted.values.emergency_contact_relationship, undefined);
  assert.match(shifted.warnings.join(' '), /shifted/);
  assert.equal(cleanRow({ ...row, relationship: 'N/A' }, today, []).values.emergency_contact_relationship, undefined);
});

test('rows are matched to employees despite middle names, initials, accents and nicknames', () => {
  const directory = [
    { id: 'e1', full_name: 'Maria Luisa Santos', email: 'msantos@godest.example' },
    { id: 'e2', full_name: 'Ana Dizon', email: 'adizon@godest.example' },
    { id: 'e3', full_name: 'Kat Ramos', email: 'kat@godest.example' },
    { id: 'e4', full_name: 'Rosa Mae Villanueva', email: 'rosa@godest.example' },
    { id: 'e5', full_name: 'Jose Peña', email: 'jpena@godest.example' },
    { id: 'e6', full_name: 'Disabled Person', email: 'gone@godest.example', status: 'disabled' },
  ];
  assert.deepEqual(nameTokens('MARIA LUISA D. SANTOS Jr.'), ['maria', 'luisa', 'santos']);
  assert.equal(matchScore('JOSE PENA', directory[4]), 100, 'accents and capitals do not matter');
  const s = suggestMatches(['MARIA LUISA D. SANTOS', 'Ana Sofia Dizon', 'Katrina Joy C. Ramos', 'Rosa Mae Cruz', 'Somebody Else', 'Disabled Person'].map(name => ({ name })), directory);
  assert.deepEqual(s.map(x => [x.employeeId, x.state]), [['e1', 'matched'], ['e2', 'matched'], ['e3', 'check'], ['e4', 'check'], [null, 'none'], [null, 'none']]);
  const twice = suggestMatches([{ name: 'Ana Dizon' }, { name: 'Ana S. Dizon' }], directory);
  assert.deepEqual(twice.map(x => x.state), ['check', 'check'], 'two rows for one person both need a decision');
  assert.equal(matchScore('Luis Herrera', { id: 'x', full_name: 'Lou Herrera', email: 'lherrera@godest.example' }), 90, 'company email pattern helps');
});

test('by default only empty fields are filled; "replace" overwrites, and equal values are skipped', () => {
  const current = { personal_phone: '+63 999 000 0000', home_address: '', birthday: '1990-06-07' };
  const values = { personal_phone: '+63 917 123 4567', home_address: '1 New St', date_of_birth: '1990-06-07', emergency_contact_relationship: 'Spouse' };
  const keep = planChanges(current, values, 'empty');
  assert.deepEqual(keep.changes.map(c => c.field), ['home_address', 'emergency_contact_relationship']);
  assert.deepEqual(keep.kept.map(c => c.field), ['personal_phone']);
  assert.deepEqual(planChanges(current, values, 'replace').changes.map(c => c.field), ['personal_phone', 'home_address', 'emergency_contact_relationship']);
});

test('the server saves all rows or none, only for HR, only personal fields, and logs fields not values', () => {
  process.env.INITIAL_ADMIN_EMAIL = 'import-admin@example.test';
  process.env.INITIAL_ADMIN_PASSWORD = 'Synthetic-Import-Admin-433!';
  const db = HRDatabase.bootstrap();
  const admin = db.getAllEmployees()[0];
  const make = name => db.createEmployee({ full_name: name, email: name.split(' ')[1].toLowerCase() + '@example.test', password: 'Synthetic-Import-User-433!', phone: '', department: 'Technology', job_title: 'Developer', country: 'Philippines', date_joined: '2026-01-05', role: 'employee' }, admin);
  const a = make('Sample Alpha'), b = make('Sample Beta');
  const good = { employee_id: a.id, fields: { personal_email: 'alpha.private@example.test', personal_phone: '+63 917 123 4567', emergency_contact_name: 'Sample Guardian', emergency_contact_relationship: 'Sister', date_of_birth: '1991-04-02', home_address: '1 Sample St\nIloilo City' } };
  assert.throws(() => db.importPersonalDetails([good], db.getProfile(b.id)), /Administrator/);
  assert.throws(() => db.importPersonalDetails([good, { employee_id: b.id, fields: { personal_email: 'not-an-email' } }], admin), /Sample Beta: Enter a valid personal email/);
  assert.equal(db.getProfile(a.id).personal_email, undefined, 'one bad row saves nothing');
  assert.throws(() => db.importPersonalDetails([good, good], admin), /appears twice/);
  assert.throws(() => db.importPersonalDetails([{ employee_id: a.id, fields: { role: 'admin' } }], admin), /cannot be imported/);
  assert.throws(() => db.importPersonalDetails([{ employee_id: a.id, fields: { date_of_birth: '2999-01-01' } }], admin), /date of birth/);
  assert.throws(() => db.importPersonalDetails([], admin), /between 1 and/);
  assert.deepEqual(db.importPersonalDetails([good, { employee_id: b.id, fields: { emergency_contact_relationship: 'Father' } }], admin), { updated: 2 });
  const saved = db.getProfile(a.id);
  for (const [k, v] of Object.entries(good.fields)) assert.equal(saved[k], v, k);
  assert.equal(saved.birthday, '1991-04-02', 'birthday follows the date of birth');
  assert.equal(saved.role, 'employee');
  const logs = db.getAuditLogs().filter(l => l.action === 'Employee personal details imported');
  assert.equal(logs.length, 2);
  assert.ok(logs.every(l => !/alpha\.private|917 123|Guardian|Iloilo|1991/.test(l.details)), 'values are not copied into the Activity Log');
  assert.deepEqual(writeTablesFor('POST', '/employees/personal-details/import'), ['users', 'sessions', 'auditLogs']);
  // the relationship can also be edited by hand
  assert.equal(db.updateEmployee(b.id, { emergency_contact_relationship: 'Brother' }, admin).emergency_contact_relationship, 'Brother');
});
