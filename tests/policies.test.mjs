import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { mkdtemp, readdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import { HRDatabase } from '../server/db.ts';
import { folderPolicyFiles, firestorePolicyFiles, POLICY_CHUNK_BYTES, PolicyError } from '../server/policy-files.ts';
import { titleFromFileName, cleanPolicyTitle, cleanPolicyFileName, looksLikePdf, formatPolicySize, MAX_POLICY_BYTES } from '../src/utils/policies.ts';
import { readPlanFor, writeTablesFor } from '../server/read-plan.ts';
import { navigateWorkspace } from '../src/utils/workspace.ts';
import { auditTone } from '../src/utils/auditDisplay.ts';

/** A small but genuine PDF, padded to the size wanted. */
const pdf = (size = 2000, tag = 'A') => {
  const head = Buffer.from(`%PDF-1.4\n% synthetic policy ${tag}\n`);
  const body = Buffer.alloc(Math.max(0, size - head.length - 6), tag.charCodeAt(0));
  return Buffer.concat([head, body, Buffer.from('\n%%EOF')]);
};

test('titles and file names are tidied, and only real PDFs are accepted', () => {
  assert.equal(titleFromFileName('Work_From_Home (WFH) Policy.pdf'), 'Work From Home (WFH) Policy');
  assert.equal(cleanPolicyTitle('  Maternity\n Leave   Policy '), 'Maternity Leave Policy');
  assert.throws(() => cleanPolicyTitle('   '), /title/);
  assert.throws(() => cleanPolicyTitle('x'.repeat(161)), /160/);
  assert.equal(cleanPolicyFileName('C:\\Users\\hr\\"Handbook"<2025>.PDF', 'Handbook'), 'Handbook 2025.pdf');
  assert.equal(cleanPolicyFileName('../../etc/passwd', 'Leave Policy'), 'passwd.pdf');
  assert.equal(cleanPolicyFileName('', 'Leave Policy'), 'Leave Policy.pdf');
  assert.equal(looksLikePdf(pdf()), true);
  assert.equal(looksLikePdf(Buffer.from('<html><script>alert(1)</script></html>')), false);
  assert.equal(formatPolicySize(2_500_000), '2.4 MB');
  assert.equal(formatPolicySize(700), '1 KB');
});

test('policies have their own page for everyone, a light read plan and admin-only writes', () => {
  assert.deepEqual(navigateWorkspace('employee', 'personal', 'policies'), { mode: 'personal', tab: 'policies' });
  assert.deepEqual(navigateWorkspace('admin', 'administration', 'policies'), { mode: 'administration', tab: 'policies' });
  assert.deepEqual(readPlanFor('GET', '/policies', 'token').tables, ['users', 'sessions', 'hrPolicies']);
  assert.deepEqual(writeTablesFor('PATCH', '/policies/policy-1'), ['users', 'sessions', 'hrPolicies', 'auditLogs']);
  assert.equal(auditTone('HR policy deleted').color, 'bad');
  assert.equal(auditTone('HR policy published').icon, 'document');
});

function setup() {
  process.env.INITIAL_ADMIN_EMAIL = 'policy-admin@example.test';
  process.env.INITIAL_ADMIN_PASSWORD = 'Synthetic-Policy-Admin-517!';
  const db = HRDatabase.bootstrap();
  const admin = db.getAllEmployees()[0];
  const employee = db.createEmployee({ full_name: 'Policy Reader', email: 'reader@example.test', password: 'Synthetic-Policy-User-517!', phone: '', department: 'Technology', job_title: 'Developer', country: 'Philippines', date_joined: '2026-01-05', role: 'employee' }, admin);
  return { db, admin, employee };
}
const stored = (n = 1) => ({ file_id: `0000000${n}-0000-4000-8000-000000000000`, file_size: 2000, sha256: 'a'.repeat(64), chunk_count: 1 });

test('only HR administrators can publish, rename, replace and delete; everyone can read', () => {
  const { db, admin, employee } = setup();
  const policy = db.addPolicy(admin, { title: 'Work From Home (WFH) Policy', file_name: 'WFH.pdf', file: stored(1), notify: true });
  db.addPolicy(admin, { title: '2025 Company Handbook', file_name: 'Handbook.pdf', file: stored(2) });
  assert.deepEqual(db.listPolicies(employee).map(p => p.title), ['2025 Company Handbook', 'Work From Home (WFH) Policy']);
  assert.equal(db.listPolicies(employee)[1].file_url, `/api/policies/${policy.id}/file/WFH.pdf`);
  assert.equal(db.policyFile(employee, policy.id).file_id, stored(1).file_id);

  for (const attempt of [
    () => db.addPolicy(employee, { title: 'Sneaky', file_name: 'x.pdf', file: stored(3) }),
    () => db.renamePolicy(employee, policy.id, 'Renamed'),
    () => db.replacePolicyFile(employee, policy.id, { file_name: 'x.pdf', file: stored(3) }),
    () => db.removePolicy(employee, policy.id),
    () => db.assertPolicyUpload(employee, 'Anything'),
  ]) assert.throws(attempt, e => e instanceof PolicyError && e.status === 403);

  assert.throws(() => db.addPolicy(admin, { title: 'work from home (wfh) policy', file_name: 'dup.pdf', file: stored(3) }), e => e.status === 409);
  assert.throws(() => db.assertPolicyUpload(admin, '2025 company handbook'), e => e.status === 409);
  assert.throws(() => db.policyFile(employee, 'policy-missing'), e => e.status === 404);

  // the employee was told about the new policy; the admin who published it was not
  const state = db.exportState();
  assert.equal(state.notifications.filter(n => n.link_tab === 'policies' && n.user_id === employee.id).length, 1);
  assert.equal(state.notifications.filter(n => n.link_tab === 'policies' && n.user_id === admin.id).length, 0);

  const { policy: replaced, previous } = db.replacePolicyFile(admin, policy.id, { file_name: 'WFH v2.pdf', file: stored(4) });
  assert.equal(previous.file_id, stored(1).file_id);
  assert.equal(replaced.file_id, stored(4).file_id);
  assert.equal(replaced.file_name, 'WFH v2.pdf');
  assert.equal(db.renamePolicy(admin, policy.id, 'Remote Work Policy').title, 'Remote Work Policy');
  assert.equal(db.removePolicy(admin, policy.id).file_id, stored(4).file_id);
  assert.deepEqual(db.listPolicies(employee).map(p => p.title), ['2025 Company Handbook']);
  const actions = db.getAuditLogs().filter(l => l.target_type === 'hr_policy').map(l => l.action);
  assert.deepEqual(actions.slice(0, 4), ['HR policy deleted', 'HR policy renamed', 'HR policy file replaced', 'HR policy published']);

  // survives a save and reload
  const reloaded = new HRDatabase(db.exportState());
  assert.deepEqual(reloaded.listPolicies(employee).map(p => p.title), ['2025 Company Handbook']);
});

test('the folder store keeps each PDF whole and refuses anything else', async () => {
  const dir = await mkdtemp(tmpdir() + '/hr-policy-files-');
  try {
    const store = folderPolicyFiles(dir);
    const bytes = pdf(1_234_567, 'B');
    const file = await store.put(bytes);
    assert.equal(file.file_size, bytes.length);
    assert.equal(file.chunk_count, 2);
    assert.ok((await store.get(file)).equals(bytes));
    await assert.rejects(store.put(Buffer.from('not a pdf at all')), e => e.status === 415);
    await assert.rejects(store.put(Buffer.alloc(0)), /Choose a PDF/);
    await assert.rejects(store.put(pdf(MAX_POLICY_BYTES + 1)), e => e.status === 413);
    // a file that was changed on disk is caught, not served
    await writeFile(`${dir}/${file.file_id}.pdf`, pdf(1_234_567, 'C'));
    await assert.rejects(store.get(file), /damaged/);
    await store.remove(file.file_id, file.chunk_count);
    assert.deepEqual(await readdir(dir), []);
    await assert.rejects(store.get({ ...file, file_id: '../../store' }), e => e.status === 404);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('in Firestore a PDF is split into chunks under 1 MiB and put back together exactly', async () => {
  const docs = new Map();
  const ref = path => ({ path, id: path.split('/').pop(), set: async value => { docs.set(path, structuredClone(value)); } });
  const firestore = {
    collection: name => ({ doc: id => ref(`${name}/${id}`) }),
    getAll: async (...refs) => refs.map(r => ({ exists: docs.has(r.path), data: () => docs.get(r.path) })),
    batch: () => { const ops = []; return { delete: r => ops.push(r.path), commit: async () => { for (const p of ops) docs.delete(p); } }; },
  };
  const store = firestorePolicyFiles(firestore);
  const bytes = pdf(Math.round(POLICY_CHUNK_BYTES * 2.5), 'D');
  const file = await store.put(bytes);
  assert.equal(file.chunk_count, 3);
  assert.equal(docs.size, 3);
  for (const value of docs.values()) assert.ok(Buffer.from(value.data).length <= POLICY_CHUNK_BYTES && POLICY_CHUNK_BYTES < 1024 * 1024 - 4096);
  assert.ok((await store.get(file)).equals(bytes));
  docs.delete(`hr_v2_policyFileChunks/${file.file_id}-1`);
  await assert.rejects(store.get(file), /damaged/);
  await store.remove(file.file_id, file.chunk_count);
  assert.equal(docs.size, 0);
});

test('over HTTP: HR uploads, employees read, nobody else changes anything', async () => {
  const repo = fileURLToPath(new URL('..', import.meta.url));
  const dir = await mkdtemp(tmpdir() + '/hr-http-policies-');
  const socket = createServer(); await new Promise(r => socket.listen(0, '127.0.0.1', r)); const port = socket.address().port; await new Promise(r => socket.close(r));
  const child = spawn(process.execPath, ['build/server.cjs'], { cwd: repo, env: { ...process.env, NODE_ENV: 'test', HR_TEST_STORE: dir + '/store.json', PORT: String(port), INITIAL_ADMIN_EMAIL: 'admin@example.test', INITIAL_ADMIN_PASSWORD: 'Isolated-Policy-Temporary-517!' }, stdio: 'ignore' });
  const base = `http://127.0.0.1:${port}`;
  const call = async (path, { method = 'GET', body, cookie, type = 'application/json', headers = {} } = {}) => {
    const r = await fetch(base + path, { method, headers: { ...(type ? { 'Content-Type': type } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers }, body: body === undefined ? undefined : Buffer.isBuffer(body) ? body : JSON.stringify(body) });
    const bytes = Buffer.from(await r.arrayBuffer());
    let data = null; try { data = JSON.parse(bytes.toString()); } catch {}
    return { status: r.status, headers: r.headers, bytes, data, cookie: r.headers.get('set-cookie')?.split(';')[0] };
  };
  const sign = async (email, password) => { const r = await call('/api/auth/login', { method: 'POST', body: { identifier: email, password } }); assert.equal(r.status, 200); return r.cookie; };
  const upload = (cookie, bytes, title, extra = {}) => call('/api/policies', { method: 'POST', body: bytes, cookie, type: 'application/pdf', headers: { 'X-Policy-Title': encodeURIComponent(title), 'X-File-Name': encodeURIComponent(title + '.pdf'), ...extra } });
  const files = async () => (await readdir(dir + '/store.json.policy-files').catch(() => [])).sort();
  try {
    for (let i = 0; i < 100; i++) { try { if ((await call('/api/health')).status === 200) break; } catch {} await new Promise(r => setTimeout(r, 100)); }
    let admin = await sign('admin@example.test', 'Isolated-Policy-Temporary-517!');
    await call('/api/auth/change-password', { method: 'POST', body: { new_password: 'Personal-Policy-Admin-517!' }, cookie: admin });
    admin = await sign('admin@example.test', 'Personal-Policy-Admin-517!');
    const made = await call('/api/employees', { method: 'POST', cookie: admin, body: { full_name: 'Synthetic Reader', email: 'reader@example.test', password: 'Isolated-Reader-Temp-517!', department: 'Technology', job_title: 'Developer', country: 'Philippines' } });
    assert.equal(made.status, 201);
    let reader = await sign('reader@example.test', 'Isolated-Reader-Temp-517!');
    // a temporary password must be changed before policies can be read
    assert.equal((await call('/api/policies', { cookie: reader })).status, 403);
    await call('/api/auth/change-password', { method: 'POST', body: { new_password: 'Personal-Reader-Pass-517!' }, cookie: reader });
    reader = await sign('reader@example.test', 'Personal-Reader-Pass-517!');

    const handbook = pdf(3_456_789, 'H');
    const created = await upload(admin, handbook, '2025 Company Handbook', { 'X-Notify': '1' });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    assert.equal(created.data.file_size, handbook.length);
    assert.equal((await files()).length, 1);

    const list = await call('/api/policies', { cookie: reader });
    assert.equal(list.status, 200);
    assert.deepEqual(list.data.map(p => p.title), ['2025 Company Handbook']);
    const opened = await call(list.data[0].file_url, { cookie: reader, type: null });
    assert.equal(opened.status, 200);
    assert.equal(opened.headers.get('content-type'), 'application/pdf');
    assert.match(opened.headers.get('content-disposition'), /^inline; filename\*=UTF-8''2025%20Company%20Handbook\.pdf$/);
    assert.equal(opened.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(opened.bytes.equals(handbook), 'the employee gets exactly the uploaded PDF');
    assert.match((await call(list.data[0].file_url + '?download=1', { cookie: reader, type: null })).headers.get('content-disposition'), /^attachment;/);
    const notes = await call('/api/notifications', { cookie: reader });
    assert.ok(notes.data.some(n => n.link_tab === 'policies' && /2025 Company Handbook/.test(n.message)));

    // refused: employees, signed-out callers, other sites, wrong types, oversized files
    const fileCount = (await files()).length;
    assert.equal((await upload(reader, pdf(), 'Sneaky')).status, 403);
    assert.equal((await upload(null, pdf(), 'Anonymous')).status, 401);
    assert.equal((await call('/api/policies', { type: null })).status, 401);
    assert.equal((await call(list.data[0].file_url, { type: null })).status, 401);
    assert.equal((await upload(admin, pdf(), 'Elsewhere', { Origin: 'https://evil.example' })).status, 403);
    assert.equal((await call('/api/policies', { method: 'POST', cookie: admin, body: { title: 'JSON' } })).status, 415);
    assert.equal((await upload(admin, Buffer.from('<html><script>alert(1)</script></html>'), 'Not a PDF')).status, 415);
    assert.equal((await upload(admin, pdf(MAX_POLICY_BYTES + 10), 'Too Big')).status, 413);
    assert.equal((await upload(admin, pdf(), '2025 company handbook')).status, 409);
    assert.equal((await call(`/api/policies/${created.data.id}`, { method: 'PATCH', cookie: reader, body: { title: 'Hacked' } })).status, 403);
    assert.equal((await call(`/api/policies/${created.data.id}`, { method: 'DELETE', cookie: reader })).status, 403);
    assert.equal((await call(`/api/policies/${created.data.id}/file`, { method: 'PUT', body: pdf(), cookie: reader, type: 'application/pdf' })).status, 403);
    assert.equal((await files()).length, fileCount, 'refused uploads leave no file behind');

    // HR renames, replaces (old file removed) and deletes (file removed)
    const renamed = await call(`/api/policies/${created.data.id}`, { method: 'PATCH', cookie: admin, body: { title: 'Company Handbook 2026' } });
    assert.equal(renamed.status, 200); assert.equal(renamed.data.title, 'Company Handbook 2026');
    const before = await files();
    const v2 = pdf(5000, 'V');
    const replaced = await call(`/api/policies/${created.data.id}/file`, { method: 'PUT', body: v2, cookie: admin, type: 'application/pdf', headers: { 'X-File-Name': encodeURIComponent('Handbook v2.pdf') } });
    assert.equal(replaced.status, 200, JSON.stringify(replaced.data));
    const after = await files();
    assert.equal(after.length, 1); assert.notDeepEqual(after, before);
    assert.ok((await call(created.data.file_url, { cookie: reader, type: null })).bytes.equals(v2));
    assert.equal((await call(`/api/policies/${created.data.id}`, { method: 'DELETE', cookie: admin })).status, 200);
    assert.deepEqual(await files(), []);
    assert.equal((await call(created.data.file_url, { cookie: reader, type: null })).status, 404);
    assert.deepEqual((await call('/api/policies', { cookie: reader })).data, []);
    const audit = await call('/api/audit-logs', { cookie: admin });
    for (const action of ['HR policy published', 'HR policy renamed', 'HR policy file replaced', 'HR policy deleted']) assert.ok(audit.data.some(l => l.action === action), action);
  } finally {
    child.kill();
    await rm(dir, { recursive: true, force: true });
  }
});
