import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import { getFirestoreDb } from './firestore.js';
import { MAX_POLICY_BYTES, looksLikePdf } from '../src/utils/policies.js';

/**
 * Storage for HR policy PDFs. A Firestore document holds at most 1 MiB, so each PDF is
 * split across several documents. Chunks are written before the policy record that
 * points to them is committed, so a half-finished upload is never visible.
 */
export const POLICY_CHUNK_BYTES = 900_000;
const COLLECTION = 'hr_v2_policyFileChunks';
const FILE_ID = /^[a-f0-9-]{36}$/;

export class PolicyError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

export interface StoredPolicyFile { file_id: string; file_size: number; sha256: string; chunk_count: number; }
export interface PolicyFileStore {
  put(bytes: Buffer): Promise<StoredPolicyFile>;
  get(file: StoredPolicyFile): Promise<Buffer>;
  remove(fileId: string, chunkCount: number): Promise<void>;
}

export function checkPolicyPdf(bytes: Buffer): void {
  if (!bytes.length) throw new PolicyError('Choose a PDF file to upload.');
  if (bytes.length > MAX_POLICY_BYTES) throw new PolicyError('The PDF is larger than 10 MB. Please compress it and try again.', 413);
  if (!looksLikePdf(bytes)) throw new PolicyError('Only PDF files can be uploaded as HR policies.', 415);
}

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const chunksOf = (bytes: Buffer) => Array.from({ length: Math.ceil(bytes.length / POLICY_CHUNK_BYTES) }, (_, i) => bytes.subarray(i * POLICY_CHUNK_BYTES, (i + 1) * POLICY_CHUNK_BYTES));
function verified(file: StoredPolicyFile, bytes: Buffer): Buffer {
  if (bytes.length !== file.file_size || sha256(bytes) !== file.sha256) throw new PolicyError('This policy file is damaged or incomplete. Please ask HR to upload it again.', 500);
  return bytes;
}

export function firestorePolicyFiles(firestore: Firestore): PolicyFileStore {
  const ref = (fileId: string, index: number) => firestore.collection(COLLECTION).doc(`${fileId}-${index}`);
  return {
    async put(bytes) {
      checkPolicyPdf(bytes);
      const file_id = randomUUID(), parts = chunksOf(bytes);
      try {
        for (let i = 0; i < parts.length; i += 4) {
          await Promise.all(parts.slice(i, i + 4).map((part, j) => ref(file_id, i + j).set({ file_id, index: i + j, data: Buffer.from(part) })));
        }
      } catch (error) {
        await this.remove(file_id, parts.length).catch(() => {});
        throw error;
      }
      return { file_id, file_size: bytes.length, sha256: sha256(bytes), chunk_count: parts.length };
    },
    async get(file) {
      if (!FILE_ID.test(file.file_id)) throw new PolicyError('Policy file not found.', 404);
      const docs = await firestore.getAll(...Array.from({ length: file.chunk_count }, (_, i) => ref(file.file_id, i)));
      if (docs.some(doc => !doc.exists)) throw new PolicyError('This policy file is damaged or incomplete. Please ask HR to upload it again.', 500);
      return verified(file, Buffer.concat(docs.map(doc => Buffer.from(doc.data()!.data))));
    },
    async remove(fileId, chunkCount) {
      if (!FILE_ID.test(fileId)) return;
      const batch = firestore.batch();
      for (let i = 0; i < chunkCount; i++) batch.delete(ref(fileId, i));
      await batch.commit();
    },
  };
}

/** Test-only store: one file per PDF next to the test database file. */
export function folderPolicyFiles(folder: string): PolicyFileStore {
  const where = (fileId: string) => { if (!FILE_ID.test(fileId)) throw new PolicyError('Policy file not found.', 404); return path.join(folder, fileId + '.pdf'); };
  return {
    async put(bytes) {
      checkPolicyPdf(bytes);
      const file_id = randomUUID();
      await fs.mkdir(folder, { recursive: true, mode: 0o700 });
      await fs.writeFile(where(file_id), bytes, { mode: 0o600 });
      return { file_id, file_size: bytes.length, sha256: sha256(bytes), chunk_count: chunksOf(bytes).length };
    },
    async get(file) {
      try { return verified(file, await fs.readFile(where(file.file_id))); }
      catch (error: any) { if (error.code === 'ENOENT') throw new PolicyError('This policy file is damaged or incomplete. Please ask HR to upload it again.', 500); throw error; }
    },
    async remove(fileId) { await fs.rm(where(fileId), { force: true }); },
  };
}

export function policyFiles(): PolicyFileStore {
  if (process.env.HR_TEST_STORE) {
    if (process.env.NODE_ENV !== 'test') throw new Error('Test storage is forbidden outside NODE_ENV=test.');
    return folderPolicyFiles(process.env.HR_TEST_STORE + '.policy-files');
  }
  const firestore = getFirestoreDb();
  if (!firestore) throw new Error('Persistent database unavailable.');
  return firestorePolicyFiles(firestore);
}
