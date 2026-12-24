import fs from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { getFirestoreDb } from './firestore.js';
import { HRDatabase } from './db.js';
import type { Firestore } from 'firebase-admin/firestore';
import type { OwnTable, ReadPlan } from './read-plan.js';

export interface PersistentData {
  celebrationPreferences?: import('./celebrations.js').CelebrationPreference[];
  celebrationReactions?: import('./celebrations.js').CelebrationReaction[];
  onboardingTemplates?: import('../src/types/onboarding.js').OnboardingTemplate[];
  onboardingPlans?: import('../src/types/onboarding.js').OnboardingPlan[];
  onboardingFiles?: import('../src/types/onboarding.js').OnboardingFile[];
  onboardingMessages?: import('../src/types/onboarding.js').OnboardingMessage[];
  nextEmployeeNumber?: number;
  leaveAttachments?: any[];
  users?: any[];
  employees: any[];
  leaveBalances: any[];
  leaveRequests: any[];
  leaveTransactions?: any[];
  holidays: any[];
  holidayShifts: any[];
  auditLogs: any[];
  notifications?: any[];
  announcements?: any[];
  announcementImages?: import('./announcements.js').AnnouncementImage[];
  announcementReceipts?: any[];
  employeeDocuments?: any[];
  hrPolicies?: import('../src/types.js').HrPolicy[];
  companySettings?: Record<string, any>;
  sessions?: [string, any][];
  loginAttempts?: any[];
  deletedEmployeeIds?: string[];
  deletedHolidayIds?: string[];
  deletedShiftIds?: string[];
}
// A new namespace deliberately leaves the former project's collections untouched.
const PREFIX = 'hr_v2_';
const TABLES = ['celebrationPreferences', 'celebrationReactions', 'users', 'leaveAttachments', 'leaveBalances', 'leaveRequests', 'leaveTransactions', 'holidays', 'holidayShifts', 'auditLogs', 'announcements', 'announcementImages', 'announcementReceipts', 'notifications', 'employeeDocuments', 'hrPolicies', 'sessions', 'loginAttempts', 'onboardingTemplates', 'onboardingPlans', 'onboardingFiles', 'onboardingMessages'] as const;
const DOCUMENT_FIELDS = ['id', 'employee_id', 'name', 'category', 'file_size', 'uploaded_at', 'uploaded_by_name', 'file_available', 'mime_type'];
const clean = (value: any) => JSON.parse(JSON.stringify(value));
// Firestore may return the fields of a record in another order than they were
// saved in. That is not a change, and must not turn a page read into a write.
const unchanged = (before: any, after: any) => before !== undefined &&
  (isDeepStrictEqual(before, after) || isDeepStrictEqual(clean(before), clean(after)));
const rows = (data: PersistentData, table: typeof TABLES[number]): Map<string, any> => new Map(
  table === 'sessions' ? (data.sessions || []).map(([id, value]) => [id, value]) : ((data as any)[table] || []).map((row: any) => [row.id, row])
);
function metadata(data: PersistentData) {
  return clean({ nextEmployeeNumber: data.nextEmployeeNumber, companySettings: data.companySettings || {}, deletedEmployeeIds: data.deletedEmployeeIds || [], deletedHolidayIds: data.deletedHolidayIds || [], deletedShiftIds: data.deletedShiftIds || [] });
}

// Test-only file persistence exercises restarts without cloud credentials. Never enabled in production.
let testQueue = Promise.resolve();
type Operation<T> = (database: HRDatabase) => Promise<{ result: T; commit: boolean }>;
interface TransactionOptions {
  onboardingFileId?: string; announcementImageId?: string;
  employeeDocumentId?: string; leaveAttachmentId?: string; legacyDocuments?: boolean;
  writeSessionId?: string; writeLeaveRequestId?: string; writeEmployeeId?: string;
  /** Session digest that must exist before any HR collection is read. */
  authSessionId?: string;
  readPlan?: ReadPlan; writeTables?: readonly typeof TABLES[number][];
  /** Tables of which only the signed-in person's own rows are loaded (see ownTablesFor). */
  ownTables?: readonly OwnTable[];
}
export async function transact<T>(operation: Operation<T>, options: TransactionOptions = {}): Promise<T> {
  if (process.env.HR_TEST_STORE) {
    if (process.env.NODE_ENV !== 'test') throw new Error('Test storage is forbidden outside NODE_ENV=test.');
    const previous = testQueue;
    let release!: () => void;
    testQueue = new Promise<void>(resolve => { release = resolve; });
    await previous;
    try {
      let before: PersistentData | undefined;
      try { before = JSON.parse(await fs.readFile(process.env.HR_TEST_STORE, 'utf8')); }
      catch (error: any) { if (error.code !== 'ENOENT') throw error; }
      const database = before ? new HRDatabase(before) : HRDatabase.bootstrap();
      const outcome = await operation(database);
      if (!before || outcome.commit) {
        await fs.mkdir(path.dirname(process.env.HR_TEST_STORE), { recursive: true, mode: 0o700 });
        const tmp = process.env.HR_TEST_STORE + '.tmp';
        await fs.writeFile(tmp, JSON.stringify(database.exportState()), { mode: 0o600 });
        await fs.rename(tmp, process.env.HR_TEST_STORE);
      }
      return outcome.result;
    } finally { release(); }
  }
  const firestore = getFirestoreDb();
  if (!firestore) throw new Error('Persistent database unavailable.');
  return transactFirestore(firestore, operation, options);
}

const READ_ATTEMPTS = 4;
// The gRPC codes the Firestore library itself treats as worth another try.
const TEMPORARY_ERRORS = [1, 2, 4, 8, 10, 13, 14, 16];
// Someone who is active is saved as active at most this often. The two-hour idle
// sign-out is therefore accurate to within these few minutes.
const SESSION_TOUCH_MS = 5 * 60 * 1000;
const savedActivity = new WeakMap<Firestore, Map<string, number>>();
/**
 * Saved on its own so page reads stay free of locks. update() changes only a
 * session that still exists: it cannot bring back one that was signed out.
 */
async function saveActivity(firestore: Firestore, { id, lastActivityAt }: { id: string; lastActivityAt: number }) {
  // Requests sent together all saw the old time. One of them saves the new one.
  if (!savedActivity.has(firestore)) savedActivity.set(firestore, new Map());
  const saved = savedActivity.get(firestore)!;
  for (const [key, at] of saved) if (lastActivityAt - at > SESSION_TOUCH_MS) saved.delete(key);
  if (saved.has(id)) return;
  saved.set(id, lastActivityAt);
  try { await firestore.collection(PREFIX + 'sessions').doc(id).update({ lastActivityAt }); }
  catch { saved.delete(id); /* Signed out meanwhile, or a brief outage: the next page read tries again. */ }
}
/** A page read that really has to save something: onboarding reminders, or notes on old documents. */
class NeedsWrite extends Error {}

/** Which sessions a page read should mark as active. Anything else that changed needs a normal write. */
function readOutcome(before: PersistentData, after: PersistentData, tables: readonly typeof TABLES[number][]) {
  if (!unchanged(metadata(before), metadata(after))) throw new NeedsWrite();
  const active: { id: string; lastActivityAt: number }[] = [];
  for (const table of tables) {
    const oldRows = rows(before, table), newRows = rows(after, table);
    if (table === 'sessions') {
      for (const [id, { lastActivityAt }] of newRows) {
        if (lastActivityAt - (oldRows.get(id)?.lastActivityAt || 0) > SESSION_TOUCH_MS) active.push({ id, lastActivityAt });
      }
    } else if (oldRows.size !== newRows.size || [...newRows].some(([id, value]) => !unchanged(oldRows.get(id), value))) throw new NeedsWrite();
  }
  return active;
}

// Export the real Firestore adapter so regression tests can verify reads and
// writes without touching production or using cloud credentials.
export async function transactFirestore<T>(firestore: Firestore, operation: Operation<T>, options: TransactionOptions = {}): Promise<T> {
  // One page asks for several things at once. Read-only transactions take no
  // locks, so those requests never cancel each other or delay someone saving.
  for (let attempt = 1; options.readPlan; attempt++) {
    try { return await runTransaction(firestore, operation, options, true); }
    catch (error: any) {
      if (error instanceof NeedsWrite) break;
      // The library retries only read-write transactions after a brief outage.
      if (attempt === READ_ATTEMPTS || !TEMPORARY_ERRORS.includes(error?.code)) throw error;
      await new Promise(resolve => setTimeout(resolve, 100 * 2 ** attempt));
    }
  }
  return runTransaction(firestore, operation, options, false);
}

async function runTransaction<T>(firestore: Firestore, operation: Operation<T>, options: TransactionOptions, readOnly: boolean): Promise<T> {
  let active: { id: string; lastActivityAt: number }[] = [];
  const result = await firestore.runTransaction(async tx => {
    const metaRef = firestore.doc(PREFIX + 'meta/state');
    const sessionRef = (id: string) => firestore.collection(PREFIX + 'sessions').doc(id);
    const authSessionId = options.authSessionId;
    const separateAuthRead = authSessionId && authSessionId !== options.writeSessionId;
    const [meta, writeSession, writeRequest, authSessionRead] = await Promise.all([
      tx.get(metaRef),
      options.writeSessionId ? tx.get(sessionRef(options.writeSessionId)) : undefined,
      options.writeLeaveRequestId ? tx.get(firestore.collection(PREFIX + 'leaveRequests').doc(options.writeLeaveRequestId)) : undefined,
      separateAuthRead ? tx.get(sessionRef(authSessionId)) : undefined,
    ]);
    const authSession = separateAuthRead ? authSessionRead : authSessionId ? writeSession : undefined;
    // A cookie that names no stored session can only receive 401. Do not load
    // the HR dataset for it: unauthenticated traffic must stay cheap.
    const unknownSession = Boolean(authSessionId) && !authSession?.exists;
    const tables = unknownSession ? [] : options.readPlan?.tables || options.writeTables || TABLES;
    const ownerId = (authSession || writeSession)?.data()?.userId || '';
    const leaveEmployeeId = options.writeEmployeeId || writeRequest?.data()?.employee_id || writeSession?.data()?.userId;
    if ((options.readPlan || options.writeTables || unknownSession) && !meta.exists) throw new Error('Database initialization marker missing.');
    const documentBackfills: { id: string; file_available: boolean; mime_type?: string }[] = [];
    // Onboarding blobs are fetched only for an explicit file request. Ordinary
    // HR transactions read metadata, keeping file bytes out of every page load.
    const snapshots = await Promise.all(tables.map(async table => {
      if (table === 'sessions' && options.writeSessionId) return { docs: writeSession?.exists ? [writeSession] : [], empty: !writeSession?.exists };
      if (table === 'sessions' && options.readPlan) {
        const session = authSession && authSessionId === options.readPlan.sessionId ? authSession : await tx.get(sessionRef(options.readPlan.sessionId));
        return { docs: session.exists ? [session] : [], empty: !session.exists };
      }
      if ((options.ownTables as readonly string[] | undefined)?.includes(table)) return tx.get(firestore.collection(PREFIX + table).where('user_id', '==', ownerId));
      if (options.writeTables) {
        // Reviewed handlers only append these records. No history read is
        // necessary, and diffing an empty input cannot delete older entries.
        if (['auditLogs', 'leaveTransactions', 'leaveAttachments'].includes(table)) return { docs: [], empty: true };
        if (table === 'leaveRequests' && options.writeLeaveRequestId) return { docs: writeRequest?.exists ? [writeRequest] : [], empty: !writeRequest?.exists };
        if (leaveEmployeeId && (table === 'leaveRequests' || table === 'leaveBalances')) return tx.get(firestore.collection(PREFIX + table).where('employee_id', '==', leaveEmployeeId));
      }
      if (table === 'employeeDocuments' && options.employeeDocumentId) {
        const file = await tx.get(firestore.collection(PREFIX + table).doc(options.employeeDocumentId));
        return { docs: file.exists ? [file] : [], empty: !file.exists };
      }
      if (table === 'announcementImages' && options.announcementImageId) {
        const image = await tx.get(firestore.collection(PREFIX + table).doc(options.announcementImageId));
        return { docs: image.exists ? [image] : [], empty: !image.exists };
      }
      if (table === 'leaveAttachments') {
        if (options.leaveAttachmentId) {
          const file = await tx.get(firestore.collection(PREFIX + table).doc(options.leaveAttachmentId));
          return { docs: file.exists ? [file] : [], empty: !file.exists };
        }
        return tx.get(firestore.collection(PREFIX + table).select('id', 'employee_id', 'name'));
      }
      if (table === 'employeeDocuments' && !options.legacyDocuments) {
        const list = await tx.get(firestore.collection(PREFIX + table).select(...DOCUMENT_FIELDS));
        const docs = await Promise.all(list.docs.map(async doc => {
          const data = doc.data();
          if (typeof data.file_available === 'boolean') return doc;
          // Old records are annotated on their first successful read. Merge only
          // availability/MIME fields; the original confidential bytes stay intact.
          const original = (await tx.get(doc.ref)).data();
          const file_available = Boolean(original?.file_data);
          const mime_type = typeof original?.file_data === 'string' ? original.file_data.match(/^data:([^;]+);/)?.[1] : undefined;
          documentBackfills.push({ id: doc.id, file_available, ...(mime_type ? { mime_type } : {}) });
          return { id: doc.id, data: () => ({ ...data, file_available, ...(mime_type ? { mime_type } : {}) }) };
        }));
        return { docs, empty: list.empty };
      }
      return tx.get(table === 'onboardingFiles'
      ? firestore.collection(PREFIX + table).select('id', 'plan_id', 'task_id', 'name', 'mime_type', 'uploaded_at', 'uploaded_by')
      : table === 'announcementImages' ? firestore.collection(PREFIX + table).select('id')
      : firestore.collection(PREFIX + table));
    }));
    const requestedFile = options.onboardingFileId ? await tx.get(firestore.collection(PREFIX + 'onboardingFiles').doc(options.onboardingFileId)) : undefined;
    let before: PersistentData | undefined;
    if (meta.exists) {
      before = { ...meta.data(), employees: [] } as PersistentData;
      tables.forEach((table, i) => {
        (before as any)[table] = table === 'sessions'
          ? snapshots[i].docs.map(doc => [doc.id, doc.data()])
          : snapshots[i].docs.map(doc => doc.data());
      });
      if (requestedFile?.exists) {
        const index = before.onboardingFiles?.findIndex(f => f.id === requestedFile.id) ?? -1;
        if (index >= 0) before.onboardingFiles![index] = requestedFile.data() as any;
      }
    } else if (snapshots.some(snapshot => !snapshot.empty)) {
      throw new Error('Database initialization marker missing; refusing to overwrite records.');
    }
    const database = before ? new HRDatabase(before) : HRDatabase.bootstrap();
    const outcome = await operation(database);
    if (readOnly) {
      if (outcome.commit) {
        if (documentBackfills.length) throw new NeedsWrite();
        active = readOutcome(before!, database.exportState(), tables);
      }
      return outcome.result;
    }
    if (!before || outcome.commit) {
      const after = database.exportState();
      // Business writes keep the existing serialization barrier. A page read, or a
      // change to someone's own notifications and receipts, must not queue behind
      // everybody else: the records it reads and writes are already protected.
      if (!(options.readPlan || options.ownTables?.length) || !before || !unchanged(metadata(before), metadata(after))) {
        tx.set(metaRef, metadata(after));
      }
      // Only diff collections actually loaded. Omitted data is never deleted.
      for (const table of tables) {
        const oldRows = before ? rows(before, table) : new Map<string, any>();
        const newRows = rows(after, table);
        for (const [id, value] of newRows) {
          if (!unchanged(oldRows.get(id), value)) tx.set(firestore.collection(PREFIX + table).doc(id), clean(value));
        }
        for (const id of oldRows.keys()) if (!newRows.has(id)) tx.delete(firestore.collection(PREFIX + table).doc(id));
      }
      const retainedDocuments = rows(after, 'employeeDocuments');
      for (const { id, ...fields } of documentBackfills.slice(0, 100)) {
        if (retainedDocuments.has(id)) tx.set(firestore.collection(PREFIX + 'employeeDocuments').doc(id), fields, { merge: true });
      }
    }
    return outcome.result;
  }, readOnly ? { readOnly: true } : undefined);
  await Promise.all(active.map(session => saveActivity(firestore, session)));
  return result;
}
export async function initializeDatabase() {
  // A warm-up must not download every HR record and attachment. Existing
  // databases only need their marker checked; creation still uses the guarded
  // transaction below, which refuses to overwrite collections without a marker.
  if (!process.env.HR_TEST_STORE) {
    const firestore = getFirestoreDb();
    if (!firestore) throw new Error('Persistent database unavailable.');
    if ((await firestore.doc(PREFIX + 'meta/state').get()).exists) return;
  }
  await transact(async () => ({ result: undefined, commit: false }));
}
