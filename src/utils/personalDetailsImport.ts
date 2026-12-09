/**
 * Import of employees' personal details (personal email, mobile, address, emergency contact,
 * date of birth) from a spreadsheet HR already keeps. Everything here is pure so it can be
 * tested with fictional data: reading the file, cleaning values, suggesting which HR Hub
 * employee each row belongs to, and working out what would change.
 */

export const PERSONAL_FIELDS = ['personal_email', 'personal_phone', 'home_address', 'emergency_contact_name', 'emergency_contact_phone', 'emergency_contact_relationship', 'date_of_birth'] as const;
export type PersonalField = typeof PERSONAL_FIELDS[number];
export type PersonalValues = Partial<Record<PersonalField, string>>;
export const PERSONAL_FIELD_LABELS: Record<PersonalField, string> = {
  personal_email: 'Personal email', personal_phone: 'Personal phone', home_address: 'Home address',
  emergency_contact_name: 'Emergency contact', emergency_contact_phone: 'Emergency number',
  emergency_contact_relationship: 'Relationship', date_of_birth: 'Date of birth',
};
export const MAX_IMPORT_ROWS = 300;

// ---------------------------------------------------------------- reading the file

/** Excel on Windows saves CSV as Windows-1252, so "Albaña" only reads correctly with the right decoder. */
export function decodeCsv(bytes: Uint8Array): string {
  const text = (() => { try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return new TextDecoder('windows-1252').decode(bytes); } })();
  return text.replace(/^﻿/, '');
}

/** RFC 4180 CSV: quoted fields may contain commas, quotes ("") and line breaks. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false; }
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(field); rows.push(row); row = []; field = ''; }
    else field += ch;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

const isoDate = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
/** A spreadsheet cell as text. Whole numbers keep every digit (an .xlsx keeps 639286383080, a CSV may not). */
export function cellText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? isoDate(value) : '';
  if (typeof value === 'number') return Number.isInteger(value) ? BigInt(value).toString() : String(value);
  return String(value);
}

type Column = 'name' | 'dob' | 'email' | 'mobile' | 'mobile2' | 'ecName' | 'ecPhone' | 'relationship' | 'address';
const COLUMN_TESTS: [Column, (h: string) => boolean][] = [
  ['ecPhone', h => /emergency/.test(h) && /(number|phone|mobile|contact no|tel)/.test(h)],
  ['ecName', h => /emergency/.test(h)],
  ['relationship', h => /relation/.test(h)],
  ['mobile2', h => /(mobile|phone|contact no|cell)/.test(h) && /(2|second|alternate|other)/.test(h)],
  ['mobile', h => /(mobile|phone|contact no|cell)/.test(h)],
  ['email', h => /e-?mail/.test(h)],
  ['dob', h => /birth|dob|birthday/.test(h)],
  ['address', h => /address/.test(h)],
  ['name', h => /^(full |employee |)name$/.test(h) || h === 'employee'],
];

export interface SourceRow { line: number; name: string; dob: string; email: string; mobile: string; mobile2: string; ecName: string; ecPhone: string; relationship: string; address: string; }

/** Finds the header row and the columns by their titles; extra columns (notes, totals) are ignored. */
export function readPersonalRows(grid: unknown[][]): SourceRow[] {
  const text = grid.map(r => (r || []).map(cellText));
  const headerAt = text.findIndex(r => r.some(c => /^(full |employee |)name$/i.test(c.trim())));
  if (headerAt < 0) throw new Error('No "Name" column was found. The first row of the file must contain the column titles.');
  const columns: Partial<Record<Column, number>> = {};
  text[headerAt].forEach((title, index) => {
    const h = title.trim().toLowerCase();
    if (!h) return;
    const hit = COLUMN_TESTS.find(([column, test]) => columns[column] === undefined && test(h));
    if (hit) columns[hit[0]] = index;
  });
  const get = (r: string[], c: Column) => columns[c] === undefined ? '' : (r[columns[c]!] || '').trim();
  const rows: SourceRow[] = [];
  text.slice(headerAt + 1).forEach((r, i) => {
    const name = get(r, 'name').replace(/\s+/g, ' ');
    if (!name || /^password\b/i.test(name)) return;
    rows.push({ line: headerAt + i + 2, name, dob: get(r, 'dob'), email: get(r, 'email'), mobile: get(r, 'mobile'), mobile2: get(r, 'mobile2'),
      ecName: get(r, 'ecName'), ecPhone: get(r, 'ecPhone'), relationship: get(r, 'relationship'), address: get(r, 'address') });
  });
  if (rows.length > MAX_IMPORT_ROWS) throw new Error(`The file has ${rows.length} people. Import up to ${MAX_IMPORT_ROWS} at a time.`);
  return rows;
}

// ---------------------------------------------------------------- cleaning values

/** Philippine mobiles become "+63 917 654 1502"; other numbers with a "+" are kept as written. */
export function cleanPhone(raw: string): { value?: string; warning?: string } {
  const v = raw.trim();
  if (!v) return {};
  if (/\d(\.\d+)?e\+?\d+/i.test(v)) return { warning: `"${v}" was changed by Excel and has lost digits. Type the full number again (or use the original .xlsx file).` };
  const digits = v.replace(/\D/g, '');
  const local = digits.length === 12 && digits.startsWith('639') ? digits.slice(2)
    : digits.length === 11 && digits.startsWith('09') ? digits.slice(1)
    : digits.length === 10 && digits.startsWith('9') ? digits : '';
  if (local) return { value: `+63 ${local.slice(0, 3)} ${local.slice(3, 6)} ${local.slice(6)}` };
  if (v.startsWith('+') && digits.length >= 8 && digits.length <= 15) return { value: v.replace(/\s+/g, ' ') };
  return { warning: `"${v}" doesn't look like a complete phone number.` };
}

/** Accepts M/D/YYYY (as Excel writes it), D/M/YYYY when the first number is over 12, and YYYY-MM-DD. */
export function cleanBirthDate(raw: string, today: string): { value?: string; warning?: string } {
  const v = raw.replace(/\s+/g, '');
  if (!v) return {};
  let y: number, m: number, d: number, match: RegExpMatchArray | null;
  if ((match = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/))) [y, m, d] = [+match[1], +match[2], +match[3]];
  else if ((match = v.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/))) {
    const [a, b] = [+match[1], +match[2]]; y = +match[3];
    [m, d] = a > 12 && b <= 12 ? [b, a] : [a, b];
  } else return { warning: `Date of birth "${raw.trim()}" isn't a date.` };
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return { warning: `Date of birth "${raw.trim()}" isn't a real date.` };
  const iso = isoDate(date), age = Number(today.slice(0, 4)) - y;
  if (iso > today || age < 15 || age > 100) return { warning: `Date of birth ${iso} looks wrong for an employee.` };
  return { value: iso };
}

const titleWords = (v: string) => v.toLowerCase().replace(/(^|[\s(/-])([a-z])/g, (_, a, b) => a + b.toUpperCase());

export interface CleanRow { source: SourceRow; values: PersonalValues; warnings: string[]; }
/** Cleans one row. companyDomains are the email domains HR Hub accounts use, so a work email is not saved as a personal one. */
export function cleanRow(source: SourceRow, today: string, companyDomains: string[]): CleanRow {
  const values: PersonalValues = {}, warnings: string[] = [];
  const dob = cleanBirthDate(source.dob, today);
  if (dob.value) values.date_of_birth = dob.value; else if (dob.warning) warnings.push(dob.warning);

  const emails = (source.email.match(/[^\s/,;<>]+@[^\s/,;<>]+\.[^\s/,;<>]+/g) || []).map(e => e.toLowerCase());
  const isCompany = (e: string) => companyDomains.some(domain => e.endsWith('@' + domain));
  const personal = emails.find(e => !isCompany(e));
  if (personal) values.personal_email = personal;
  else if (emails.length) warnings.push('Only a company email was given, so the personal email is left empty.');
  else if (source.email) warnings.push(`"${source.email}" isn't an email address.`);

  const phones = [source.mobile, source.mobile2].map(cleanPhone);
  phones.forEach(p => { if (p.warning) warnings.push('Mobile: ' + p.warning); });
  const mobile = [...new Set(phones.map(p => p.value).filter(Boolean))].join(' / ');
  if (mobile) values.personal_phone = mobile;

  const contact = source.ecName.replace(/\s+/g, ' ').trim();
  if (contact && /^[\d\s+().-]{7,}$/.test(contact)) {
    warnings.push('The emergency contact name is a phone number. The columns for this person look shifted, so their emergency contact is left out.');
  } else {
    if (contact) values.emergency_contact_name = /^[^a-z]+$/.test(contact) ? titleWords(contact) : contact;
    const ecPhone = cleanPhone(source.ecPhone);
    if (ecPhone.value) values.emergency_contact_phone = ecPhone.value; else if (ecPhone.warning) warnings.push('Emergency number: ' + ecPhone.warning);
    const relationship = source.relationship.replace(/\s+/g, ' ').trim();
    if (relationship && !/^(n\/?a|none|-+|nil)$/i.test(relationship)) values.emergency_contact_relationship = titleWords(relationship);
  }

  const address = source.address.split(/\r?\n/).map(line => line.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
  if (address.length > 500) warnings.push('The address is longer than 500 characters and is left out.');
  else if (address) values.home_address = address;
  return { source, values, warnings };
}

// ---------------------------------------------------------------- matching rows to employees

export interface DirectoryEntry { id: string; full_name: string; email: string; employee_id?: string; status?: string }
const SUFFIXES = new Set(['jr', 'sr', 'ii', 'iii', 'iv']);
/** "PIO LORENZO D. OSANO" → ["pio", "lorenzo", "osano"]; accents, initials and Jr./Sr. are ignored. */
export function nameTokens(name: string): string[] {
  return name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z\s-]/g, ' ').replace(/-/g, ' ')
    .split(/\s+/).filter(t => t.length > 1 && !SUFFIXES.has(t));
}

/** How likely a row is this employee (0–100). Company emails like "lherrera@" or "mfalbana@" also count. */
export function matchScore(rowName: string, employee: DirectoryEntry): number {
  const r = nameTokens(rowName), e = nameTokens(employee.full_name);
  if (!r.length || !e.length) return 0;
  const rLast = r[r.length - 1], eLast = e[e.length - 1], rGiven = r.slice(0, -1), eGiven = e.slice(0, -1);
  if (r.join(' ') === e.join(' ') || (r.length === e.length && r.every(t => e.includes(t)))) return 100;
  const local = (employee.email || '').split('@')[0].toLowerCase().replace(/[^a-z]/g, '');
  const sameLast = rLast === eLast || r.includes(eLast) || e.includes(rLast);
  if (sameLast && rGiven[0] && rGiven[0] === eGiven[0]) return 95;
  if (sameLast && local && (local === rGiven.map(t => t[0]).join('') + rLast || local === (rGiven[0] || '')[0] + rLast || local === (rGiven[0] || '') + rLast)) return 90;
  if (sameLast && rGiven.some(t => eGiven.includes(t))) return 85;
  if (sameLast) return 60;
  if (rGiven.length >= 2 && rGiven.slice(0, 2).every(t => eGiven.includes(t))) return 60;   // e.g. a changed last name
  return 0;
}

export type MatchState = 'matched' | 'check' | 'none';
export interface Suggestion { employeeId: string | null; state: MatchState; score: number; }
/** Best employee for every row. A strong, clear match is ready; a weaker or shared one asks HR to confirm. */
export function suggestMatches(rows: { name: string }[], directory: DirectoryEntry[], score: (name: string, employee: DirectoryEntry) => number = matchScore): Suggestion[] {
  const people = directory.filter(e => e.status !== 'disabled');
  const picks = rows.map(row => {
    const scored = people.map(e => ({ e, s: score(row.name, e) })).filter(x => x.s > 0).sort((a, b) => b.s - a.s);
    const [best, next] = scored;
    if (!best || best.s < 60) return { employeeId: null, state: 'none' as MatchState, score: 0 };
    const clear = best.s >= 85 && (!next || next.s < best.s);
    return { employeeId: best.e.id, state: (clear ? 'matched' : 'check') as MatchState, score: best.s };
  });
  // Two rows pointing at the same person: neither is ready until HR decides.
  const counts = new Map<string, number>();
  picks.forEach(p => { if (p.employeeId) counts.set(p.employeeId, (counts.get(p.employeeId) || 0) + 1); });
  return picks.map(p => p.employeeId && counts.get(p.employeeId)! > 1 ? { ...p, state: 'check' } : p);
}

// ---------------------------------------------------------------- what would change

export type FillMode = 'empty' | 'replace';
export interface FieldChange { field: PersonalField; from: string; to: string; }
/** The fields to save for one employee, and the file values left alone because HR Hub already has a different value. */
export function planChanges(current: Partial<Record<PersonalField | 'birthday', string>>, values: PersonalValues, mode: FillMode): { changes: FieldChange[]; kept: FieldChange[] } {
  const changes: FieldChange[] = [], kept: FieldChange[] = [];
  for (const field of PERSONAL_FIELDS) {
    const to = values[field];
    if (!to) continue;
    const from = (field === 'date_of_birth' ? current.date_of_birth || current.birthday : current[field]) || '';
    if (from.trim() === to.trim()) continue;
    if (from.trim() && mode === 'empty') kept.push({ field, from, to });
    else changes.push({ field, from, to });
  }
  return { changes, kept };
}
