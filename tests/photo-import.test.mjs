import test from 'node:test';
import assert from 'node:assert/strict';
import { fileBase, nameFromFile, fileHasEmployeeId, photoScore, suggestPhotoMatches, PHOTO_BATCH } from '../src/utils/photoImport.ts';
import { HRDatabase } from '../server/db.ts';
import { writeTablesFor } from '../server/read-plan.ts';

// Fictional people only.
const directory = [
  { id: 'e1', full_name: 'Maria Luisa Santos', email: 'msantos@godest.example', employee_id: 'HR-101' },
  { id: 'e2', full_name: 'Ana Dizon', email: 'ana.dizon@godest.example', employee_id: 'HR-102' },
  { id: 'e3', full_name: 'Kat Ramos', email: 'kat@godest.example', employee_id: 'HR-10' },
  { id: 'e4', full_name: 'Jose Peña', email: 'jpena@godest.example', employee_id: 'HR-104' },
  { id: 'e5', full_name: 'Maria Cruz', email: 'mcruz@godest.example', employee_id: 'HR-105' },
  { id: 'e6', full_name: 'Disabled Person', email: 'gone@godest.example', employee_id: 'HR-106', status: 'disabled' },
];

test('a photo file name is read as a name, whatever the folder, extension or separators', () => {
  assert.equal(fileBase('Team/2026/Maria Santos.JPG'), 'Maria Santos');
  assert.equal(fileBase('C:\\Photos\\ana.dizon@godest.example.png'), 'ana.dizon@godest.example');
  assert.equal(nameFromFile('Santos, Maria_Luisa (2).jpeg'), 'Maria Luisa Santos');
  assert.equal(nameFromFile('MariaLuisaSantos-photo-2026.jpg'), 'Maria Luisa Santos');
  assert.equal(nameFromFile('jose_peña profile pic.webp'), 'jose peña');
});

test('an employee ID in the file name must be whole, not part of a longer ID', () => {
  assert.ok(fileHasEmployeeId('HR-101.jpg', 'HR-101'));
  assert.ok(fileHasEmployeeId('hr101 Maria.png', 'HR-101'));
  assert.ok(fileHasEmployeeId('Photo_HR 101_final.jpg', 'HR-101'));
  assert.ok(!fileHasEmployeeId('HR-101.jpg', 'HR-10'), 'HR-10 is not HR-101');
  assert.ok(!fileHasEmployeeId('HR-1010.jpg', 'HR-101'));
  assert.ok(!fileHasEmployeeId('Maria.jpg', ''));
  assert.ok(!fileHasEmployeeId('Maria.jpg', 'STAFF'), 'an ID without digits is never guessed');
});

test('photos are matched by work email, employee ID, then name; unsure ones need confirming', () => {
  assert.equal(photoScore('ana.dizon@godest.example.jpg', directory[1]), 100);
  assert.equal(photoScore('msantos.png', directory[0]), 100, 'the part of the email before @');
  assert.equal(photoScore('HR-104.jpg', directory[3]), 100);
  assert.equal(photoScore('JOSE PENA.JPG', directory[3]), 100, 'accents and capitals do not matter');
  const s = suggestPhotoMatches(['Santos, Maria Luisa.jpg', 'HR-102.png', 'HR-10.jpg', 'Katrina Ramos.jpg', 'IMG_4821.jpg', 'Disabled Person.jpg'], directory);
  assert.deepEqual(s.map(x => [x.employeeId, x.state]), [['e1', 'matched'], ['e2', 'matched'], ['e3', 'check'], ['e3', 'check'], [null, 'none'], [null, 'none']],
    'two photos for one person both need a decision; camera names and former employees are not matched');
  assert.equal(suggestPhotoMatches(['Maria.jpg'], directory)[0].state, 'check', 'a first name alone is only a suggestion');
  assert.deepEqual(suggestPhotoMatches(['HR-10.jpg'], directory).map(x => [x.employeeId, x.state]), [['e3', 'matched']]);
});

test('the server saves all photos or none, only for HR, only small JPEG images, and logs it', () => {
  process.env.INITIAL_ADMIN_EMAIL = 'photo-admin@example.test';
  process.env.INITIAL_ADMIN_PASSWORD = 'Synthetic-Photo-Admin-433!';
  const db = HRDatabase.bootstrap();
  const admin = db.getAllEmployees()[0];
  const make = name => db.createEmployee({ full_name: name, email: name.split(' ')[1].toLowerCase() + '@example.test', password: 'Synthetic-Photo-User-433!', phone: '', department: 'Technology', job_title: 'Developer', country: 'Philippines', date_joined: '2026-01-05', role: 'employee' }, admin);
  const a = make('Sample Alpha'), b = make('Sample Beta');
  const jpeg = fill => 'data:image/jpeg;base64,' + Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF, 0xE0]), Buffer.alloc(400, fill)]).toString('base64');
  const good = { employee_id: a.id, avatar_url: jpeg(1) };
  assert.throws(() => db.importEmployeePhotos([good], db.getProfile(b.id)), /Administrator/);
  assert.throws(() => db.importEmployeePhotos([], admin), /between 1 and/);
  assert.throws(() => db.importEmployeePhotos(Array(PHOTO_BATCH + 1).fill(good), admin), /between 1 and/);
  assert.throws(() => db.importEmployeePhotos([good, good], admin), /two photos/);
  assert.throws(() => db.importEmployeePhotos([{ employee_id: 'nobody', avatar_url: jpeg(1) }], admin), /no longer exists/);
  for (const bad of ['https://example.test/a.jpg', 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=', 'data:image/jpeg;base64,' + Buffer.alloc(400, 7).toString('base64'),
    'data:image/jpeg;base64,' + 'A'.repeat(300 * 1024), '', 42]) {
    assert.throws(() => db.importEmployeePhotos([good, { employee_id: b.id, avatar_url: bad }], admin), /Sample Beta: the photo is not a valid image/);
  }
  assert.equal(db.getProfile(a.id).avatar_url, '', 'one bad photo saves nothing');
  assert.deepEqual(db.importEmployeePhotos([good, { employee_id: b.id, avatar_url: jpeg(2) }], admin), { updated: 2 });
  assert.equal(db.getProfile(a.id).avatar_url, good.avatar_url);
  assert.equal(db.getProfile(a.id).full_name, 'Sample Alpha', 'nothing else on the profile changes');
  db.importEmployeePhotos([{ employee_id: a.id, avatar_url: jpeg(3) }], admin);
  const logs = db.getAuditLogs().filter(l => l.action === 'Employee photo imported');
  assert.equal(logs.length, 3);
  assert.ok(logs.some(l => /Added a profile photo for Sample Alpha/.test(l.details)) && logs.some(l => /Replaced the profile photo for Sample Alpha/.test(l.details)));
  assert.ok(logs.every(l => !l.details.includes('base64')), 'the picture itself is not copied into the Activity Log');
  assert.deepEqual(writeTablesFor('POST', '/employees/photos/import'), ['users', 'sessions', 'auditLogs']);
});
