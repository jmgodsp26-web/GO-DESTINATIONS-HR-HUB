import test from 'node:test';
import assert from 'node:assert/strict';
import { OFFICIAL_DEPARTMENTS, DEPARTMENT_MASTER_DATA } from '../src/constants/masterData.ts';
import { validateAnnouncement, announcementAudience } from '../server/announcements.ts';

test('Business Research is an official department', () => {
  assert.ok(OFFICIAL_DEPARTMENTS.includes('Business Research'));
  assert.ok(DEPARTMENT_MASTER_DATA.some(d => d.name === 'Business Research' && d.is_active));
  assert.equal(new Set(OFFICIAL_DEPARTMENTS).size, OFFICIAL_DEPARTMENTS.length);
  assert.equal(new Set(DEPARTMENT_MASTER_DATA.map(d => d.id)).size, DEPARTMENT_MASTER_DATA.length);
  assert.deepEqual([...OFFICIAL_DEPARTMENTS].sort(), DEPARTMENT_MASTER_DATA.map(d => d.name).sort());
});

test('HR can send an announcement to Business Research, and only that team gets it', () => {
  const input = validateAnnouncement({ title: 'Team note', message: 'Test only', category: 'Company news', departments: ['Business Research'], countries: [], pinned: false, requires_acknowledgment: false, expires_at: null, status: 'published' });
  assert.deepEqual(input.departments, ['Business Research']);
  assert.equal(announcementAudience(input, { department: 'Business Research', country: 'Philippines', role: 'employee', status: 'active' }), true);
  assert.equal(announcementAudience(input, { department: 'Technology', country: 'Philippines', role: 'employee', status: 'active' }), false);
});
