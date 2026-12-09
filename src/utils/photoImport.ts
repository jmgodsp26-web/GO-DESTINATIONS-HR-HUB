// Bulk photo import: work out which employee each photo file belongs to from its file name.
import { matchScore, suggestMatches, type DirectoryEntry, type Suggestion } from './personalDetailsImport';

export const MAX_PHOTOS_PER_IMPORT = 300;
/** Photos sent to the server in one request. */
export const PHOTO_BATCH = 10;

const NOISE = new Set(['photo', 'photos', 'pic', 'pics', 'picture', 'profile', 'headshot', 'img', 'image', 'id', 'copy', 'final', 'edited', 'cropped', 'jpg', 'jpeg', 'png']);

/** "Team/2026/Maria Santos.JPG" → "Maria Santos" */
export function fileBase(fileName: string): string {
  return (fileName.split(/[\\/]/).pop() || '').replace(/\.(jpe?g|png|webp|heic|heif|gif|bmp|tiff?)$/i, '').trim();
}

/** The person's name as written in a file name: "Santos, Maria_Luisa (2)" → "Maria Luisa Santos". */
export function nameFromFile(fileName: string): string {
  let base = fileBase(fileName).replace(/\(\d+\)/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2');
  const comma = base.indexOf(',');
  if (comma > 0) base = `${base.slice(comma + 1)} ${base.slice(0, comma)}`;
  return base.replace(/[_.+,-]+/g, ' ').replace(/\d+/g, ' ').split(/\s+/).filter(t => t && !NOISE.has(t.toLowerCase())).join(' ');
}

/** True when the file name contains this employee ID as a whole ("HR-101.jpg", "hr101 Maria.png"), not as part of a longer one. */
export function fileHasEmployeeId(fileName: string, employeeId?: string): boolean {
  const parts = (employeeId || '').match(/[a-z]+|\d+/gi);
  if (!parts || !/\d/.test(employeeId || '') || parts.join('').length < 2) return false;
  return new RegExp(`(?<![a-z0-9])${parts.join('[^a-z0-9]*')}(?![a-z0-9])`, 'i').test(fileBase(fileName));
}

/** How likely a photo file is this employee (0–100): work email, employee ID, then the name. */
export function photoScore(fileName: string, employee: DirectoryEntry): number {
  const base = fileBase(fileName).toLowerCase();
  const email = (employee.email || '').toLowerCase();
  if (email && (base === email || base === email.split('@')[0])) return 100;
  if (fileHasEmployeeId(fileName, employee.employee_id)) return 100;
  return matchScore(nameFromFile(fileName), employee);
}

export function suggestPhotoMatches(fileNames: string[], directory: DirectoryEntry[]): Suggestion[] {
  return suggestMatches(fileNames.map(name => ({ name })), directory, photoScore);
}

/** A stored photo must be a small JPEG data URL, exactly what the import screen produces. */
export const IMPORTED_PHOTO_PATTERN = /^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/;
