/** Shared rules for HR policy documents (PDFs that HR publishes and every employee can read). */
export const MAX_POLICY_BYTES = 10 * 1024 * 1024;
export const MAX_POLICY_TITLE = 160;
export const POLICY_NEW_DAYS = 14;

/** A readable title from a file name: "Work_From_Home-Policy.pdf" → "Work From Home-Policy". */
export function titleFromFileName(name: string): string {
  return name.replace(/\.pdf$/i, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_POLICY_TITLE);
}

/** Trimmed, single-line title; throws a message HR can act on. */
export function cleanPolicyTitle(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Give the policy a title.');
  const title = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!title) throw new Error('Give the policy a title.');
  if (title.length > MAX_POLICY_TITLE) throw new Error(`Keep the title to ${MAX_POLICY_TITLE} characters or fewer.`);
  return title;
}

/** Safe download name: no folders or control characters, always ending in .pdf. */
export function cleanPolicyFileName(value: unknown, fallbackTitle: string): string {
  const raw = typeof value === 'string' ? value : '';
  const base = raw.split(/[\\/]/).pop()!.replace(/[\u0000-\u001f\u007f"<>|:*?]+/g, ' ').replace(/\s+/g, ' ').trim();
  const stem = (base.replace(/\.pdf$/i, '') || fallbackTitle).slice(0, 180).trim() || 'Policy';
  return stem + '.pdf';
}

/** A real PDF starts with "%PDF-" (allowing a little leading junk, as PDF readers do). */
export function looksLikePdf(bytes: Uint8Array): boolean {
  const head = Array.from(bytes.subarray(0, 1024), b => String.fromCharCode(b)).join('');
  return head.includes('%PDF-');
}

export function formatPolicySize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
