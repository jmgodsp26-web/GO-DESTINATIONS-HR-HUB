import { easternDate } from '../src/utils/easternTime.js';
import { celebrationsFor, REACTIONS, type CelebrationPreference, type CelebrationReaction } from './celebrations.js';
import { importErrors, importPreview, type ImportEmployee } from '../src/utils/employeeImport.js';
import { MAX_IMPORT_ROWS, PERSONAL_FIELDS, PERSONAL_FIELD_LABELS, type PersonalField } from '../src/utils/personalDetailsImport.js';
import { IMPORTED_PHOTO_PATTERN, PHOTO_BATCH } from '../src/utils/photoImport.js';
import { MAX_PROFILE_PHOTO_BYTES } from '../src/utils/profilePhoto.js';
import { employeeCanRequest, GRANTED_CASE_BY_CASE_LEAVE } from '../src/utils/leaveVisibility.js';
import type { CaseByCaseAllowances, CaseByCaseReset } from '../src/types.js';
import { AnnouncementError, announcementAudience, announcementVisible, validateAnnouncement, decodeAnnouncementImage, type AnnouncementImage } from './announcements.js';
import { OnboardingService, type OnboardingState } from './onboarding.js';
import type { Announcement, AnnouncementView, AnnouncementReceipt, AnnouncementReport } from '../src/types.js';
import { validateProfileStorage } from './profile-validation.js';
import { employeeCalendar } from '../src/utils/employeeCalendar.js';
import { isProgramCoordinator } from '../src/utils/programCoordinator.js';
import { cleanPolicyTitle, cleanPolicyFileName } from '../src/utils/policies.js';
import { PolicyError, type StoredPolicyFile } from './policy-files.js';
import type { WorkScheduleRules, WorkScheduleUpdate, WorkScheduleView } from '../src/types/workSchedule.js';
import { validateWorkSchedule } from '../src/utils/workSchedule.js';
import { workingDates, workingDays, holidayApplies } from '../src/utils/workingDays.js';
import { decodeUpload } from './files.js';
import {
  UserProfile,
  LeaveBalance,
  LeaveRequest,
  LeaveTransaction,
  Holiday,
  HolidayType,
  HolidayScope,
  AuditLog,
  NotificationItem,
  UserRole,
  LeaveType,
  EmployeeDocument,
  HrPolicy,
  HolidayShiftRequest,
  HolidayShiftStatus,
  HolidayStaffingCoverage,
  HolidayEmployeeStatus,
  isPaidLeaveType,
  OFFICIAL_DEPARTMENTS,
  LEAVE_TYPE_MASTER_DATA,
  LEAVE_TYPE_CONFIGS,
} from '../src/types.js';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { PersistentData } from './persistence.js';
import { currentDatabase } from './request-context.js';

const BCRYPT_SALT_ROUNDS = 12;
const FAILED_SIGNIN_AUDIT_PER_NETWORK = 25;
const MAX_LEAVE_REASON_LENGTH = 5000;
// Profile fields an administrator may edit. Unknown keys are ignored so older
// clients keep working, but they are never stored on the employee record.
const EDITABLE_PROFILE_FIELDS = ['personal_email', 'personal_phone', 'home_address', 'emergency_contact_name', 'emergency_contact_phone', 'emergency_contact_relationship', 'full_name', 'email', 'phone', 'department', 'job_title', 'country', 'holiday_calendar',
  'holiday_region', 'region', 'timezone', 'date_joined', 'hire_date', 'date_of_birth', 'birthday', 'avatar_url', 'role', 'status', 'is_pc'];
const CHANGED_FIELD_NAMES: Record<string, string> = { hire_date: 'start date', date_joined: 'start date', birthday: 'date of birth', status: 'account status',
  is_pc: 'program coordinator setting', phone: 'work phone' };
const isIsoDate = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && Number.isFinite(Date.parse(value + 'T00:00:00Z')) && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;

export function hashPassword(plain: string): string {
  return bcrypt.hashSync(plain.trim(), BCRYPT_SALT_ROUNDS);
}

export function verifyPassword(plain: string, hashedOrPlain: string): boolean {
  if (!plain || !hashedOrPlain) return false;
  if (hashedOrPlain.startsWith('$2a$') || hashedOrPlain.startsWith('$2b$')) {
    try {
      return bcrypt.compareSync(plain.trim(), hashedOrPlain.trim());
    } catch {
      return false;
    }
  }
  // Graceful migration comparison for legacy unhashed strings
  return plain.trim() === hashedOrPlain.trim();
}

interface UserCredentials {
  id: string;
  email: string;
  passwordHash: string;
  passwordCustomized?: boolean;
  mustChangePassword?: boolean;
  profile: UserProfile;
}

interface SessionRecord {
  userId: string;
  createdAt: number;
  lastActivityAt: number;
  expiresAt: number;
}

/** The address ends with the file name, so a browser tab or download shows it instead of "file". */
export const policyFileUrl = (p: { id: string; file_name: string }) => `/api/policies/${encodeURIComponent(p.id)}/file/${encodeURIComponent(p.file_name)}`;
const policyTitle = (value: unknown) => { try { return cleanPolicyTitle(value); } catch (error) { throw new PolicyError((error as Error).message); } };
/** Older requests and shifts carry a copy of the person's photo. It is never sent: screens show the current photo. */
const withoutPhoto = <T extends { employee_avatar?: string }>({ employee_avatar: _photo, ...row }: T) => row;
// Who counts as a Program Coordinator lives in one place, shared with the HR screens.
export { isProgramCoordinator };

export class HRDatabase {
  private onboardingState: OnboardingState = { templates: [], plans: [], files: [], messages: [] };
  public onboarding(actor: UserProfile) {
    return new OnboardingService(this.onboardingState, this.users.map(u => u.profile), actor, { audit: entry => this.logAudit(entry), notifications: this.notifications });
  }
  private users: UserCredentials[] = [];
  private leaveBalances: LeaveBalance[] = [];
  private leaveTransactions: LeaveTransaction[] = [];
  private leaveRequests: LeaveRequest[] = [];
  private holidays: Holiday[] = [];
  private holidayShifts: HolidayShiftRequest[] = [];
  private auditLogs: AuditLog[] = [];
  private celebrationPreferences: CelebrationPreference[] = [];
  private celebrationReactions: CelebrationReaction[] = [];
  private notifications: NotificationItem[] = [];
  private announcements: Announcement[] = [];
  private announcementImages: AnnouncementImage[] = [];
  private announcementReceipts: AnnouncementReceipt[] = [];
  private employeeDocuments: EmployeeDocument[] = [];
  private hrPolicies: HrPolicy[] = [];
  private sessions: Map<string, SessionRecord> = new Map();
  private loginAttempts: { id: string; count: number; expiresAt: number }[] = [];
  private nextEmployeeNumber = 100;
  private leaveAttachments: {id: string; employee_id: string; name: string; data: string}[] = [];
  private deletedEmployeeIds: Set<string> = new Set();
  private deletedHolidayIds: Set<string> = new Set();
  private deletedShiftIds: Set<string> = new Set();
  private readonly SESSION_ABSOLUTE_TTL = 8 * 60 * 60 * 1000; // 8 hours absolute lifetime
  private readonly SESSION_IDLE_TTL = 2 * 60 * 60 * 1000; // 2 hours idle timeout

  constructor(data?: PersistentData) {
    // Keep the transaction input immutable so newly inserted/updated rows are detected.
    if (data) this.hydrateFromStore(structuredClone(data));
  }

  public static bootstrap(): HRDatabase {
    const instance = new HRDatabase();
    const email = (process.env.INITIAL_ADMIN_EMAIL || '').trim().toLowerCase();
    const password = process.env.INITIAL_ADMIN_PASSWORD || '';
    const full_name = process.env.INITIAL_ADMIN_NAME || 'HR Administrator';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.trim().length < 12) {
      throw new Error('A new database requires INITIAL_ADMIN_EMAIL and INITIAL_ADMIN_PASSWORD (at least 12 characters).');
    }
    const actor = { id: 'setup', full_name, role: 'admin' } as UserProfile;
    instance.createEmployee({ full_name, email, password, phone: '', department: 'Leadership', job_title: 'HR Administrator', date_joined: easternDate(), role: 'admin' }, actor);
    return instance;
  }

  public cleanupExpiredSessions() {
    const now = Date.now();
    for (const [token, session] of this.sessions.entries()) {
      if (now > session.expiresAt || (now - session.lastActivityAt) > this.SESSION_IDLE_TTL) {
        this.sessions.delete(token);
      }
    }
  }

  public exportState(): PersistentData {
    return {
      onboardingTemplates: this.onboardingState.templates,
      onboardingPlans: this.onboardingState.plans,
      onboardingFiles: this.onboardingState.files,
      onboardingMessages: this.onboardingState.messages,
      nextEmployeeNumber: this.nextEmployeeNumber,
      leaveAttachments: this.leaveAttachments,
      users: this.users,
      employees: this.users.map((u) => u.profile),
      leaveBalances: this.leaveBalances,
      leaveRequests: this.leaveRequests,
      leaveTransactions: this.leaveTransactions,
      holidays: this.holidays,
      holidayShifts: this.holidayShifts,
      auditLogs: this.auditLogs,
      celebrationPreferences: this.celebrationPreferences,
      celebrationReactions: this.celebrationReactions,
      notifications: this.notifications,
      announcements: this.announcements,
      announcementImages: this.announcementImages,
      announcementReceipts: this.announcementReceipts,
      employeeDocuments: this.employeeDocuments,
      hrPolicies: this.hrPolicies,
      companySettings: this.companySettings,
      sessions: Array.from(this.sessions.entries()),
      loginAttempts: this.loginAttempts,
      deletedEmployeeIds: Array.from(this.deletedEmployeeIds),
      deletedHolidayIds: Array.from(this.deletedHolidayIds),
      deletedShiftIds: Array.from(this.deletedShiftIds),
    };

  }

  private hydrateFromStore(data: PersistentData) {
    this.onboardingState = { templates: data.onboardingTemplates || [], plans: data.onboardingPlans || [], files: data.onboardingFiles || [], messages: data.onboardingMessages || [] };
    this.leaveAttachments = data.leaveAttachments || [];
    this.announcements = data.announcements || [];
    this.announcementImages = data.announcementImages || [];
    this.announcementReceipts = data.announcementReceipts || [];
    this.loginAttempts = (data.loginAttempts || []).filter(row => row.expiresAt > Date.now());
    this.nextEmployeeNumber = Math.max(data.nextEmployeeNumber || 100, ...((data.users || []).map(u => Number(u.profile?.employee_id?.replace('HR-', '')) + 1).filter(Number.isFinite)));

    for (const [hash, session] of data.sessions || []) {
      if (Date.now() < session.expiresAt && Date.now() - session.lastActivityAt < this.SESSION_IDLE_TTL) this.sessions.set(hash, session);
    }
    if (data.deletedEmployeeIds && Array.isArray(data.deletedEmployeeIds)) {
      this.deletedEmployeeIds = new Set(data.deletedEmployeeIds);
    }
    if (data.deletedHolidayIds && Array.isArray(data.deletedHolidayIds)) {
      this.deletedHolidayIds = new Set(data.deletedHolidayIds);
    }
    if (data.deletedShiftIds && Array.isArray(data.deletedShiftIds)) {
      this.deletedShiftIds = new Set(data.deletedShiftIds);
    }
    if (data.users && data.users.length > 0) {
      this.users = data.users.filter((u) => !this.deletedEmployeeIds.has(u.id)).map((u) => ({
        ...u, passwordHash: u.passwordHash && !/^\$2[ab]\$/.test(u.passwordHash) ? hashPassword(u.passwordHash) : u.passwordHash,
      }));
    }
    if (data.leaveBalances) {
      this.leaveBalances = data.leaveBalances;
    }
    if (data.leaveRequests) {
      this.leaveRequests = data.leaveRequests;
    }
    if (data.leaveTransactions) {
      this.leaveTransactions = data.leaveTransactions;
    }
    if (data.holidays) {
      this.holidays = data.holidays.filter((h) => !this.deletedHolidayIds.has(h.id));
    }
    if (data.holidayShifts) {
      this.holidayShifts = data.holidayShifts.filter(
        (s) => !this.deletedShiftIds.has(s.id) && !this.deletedHolidayIds.has(s.holiday_id)
      );
    }
    if (data.auditLogs) {
      this.auditLogs = data.auditLogs;
    }
    this.celebrationPreferences = data.celebrationPreferences || [];
    this.celebrationReactions = data.celebrationReactions || [];
    if (data.notifications) {
      this.notifications = data.notifications;
    }
    if (data.employeeDocuments) {
      this.employeeDocuments = data.employeeDocuments;
    }
    this.hrPolicies = data.hrPolicies || [];
    if (data.companySettings) {
      this.companySettings = {
        ...this.companySettings,
        ...data.companySettings,
      };
    }
    this.syncCoordinatorFlags();
  }

  // --- AUTH METHODS ---
  public authenticate(
    identifier: string,
    password?: string,
    callerIp = 'unknown'
  ): { token: string; user: UserProfile; mustChangePassword: boolean } {
    const cleanId = (identifier || '').trim().toLowerCase();
    const now = Date.now();
    this.loginAttempts = this.loginAttempts.filter(row => row.expiresAt > now);
    const fingerprint = (value: string) => crypto.createHash('sha256').update(value).digest('hex');
    const accountKey = fingerprint('account:' + cleanId);
    const limits = [{ id: accountKey, max: 20 }, { id: fingerprint('ip:' + callerIp), max: 1000 }];
    // These counters are committed through the same Firestore serialization
    // barrier as sessions, including failed logins, across all Cloud Run instances.
    for (const limit of limits) {
      if ((this.loginAttempts.find(row => row.id === limit.id)?.count || 0) >= limit.max) {
        throw Object.assign(new Error('Too many login attempts. Please wait 15 minutes before trying again.'), { code: 'LOGIN_THROTTLED' });
      }
    }
    for (const limit of limits) {
      const row = this.loginAttempts.find(row => row.id === limit.id);
      if (row) row.count++;
      else this.loginAttempts.push({ id: limit.id, count: 1, expiresAt: now + 15 * 60 * 1000 });
    }
    const user = this.users.find(u => u.email.toLowerCase() === cleanId);
    if (!user || user.profile.status !== 'active' || !['admin', 'employee'].includes(user.profile.role) || !verifyPassword(password || '', user.passwordHash)) {
      // Bound audit growth from unauthenticated traffic: record the first failure
      // per account and network in each 15-minute window, and when an account
      // reaches its lockout limit, rather than one row for every attempt.
      const accountCount = this.loginAttempts.find(row => row.id === accountKey)?.count || 0;
      const networkCount = this.loginAttempts.find(row => row.id === limits[1].id)?.count || 0;
      const audit = (details: string) => this.logAudit({ action: 'Sign-in failed', user_id: 'anonymous', user_name: 'Unauthenticated', user_role: 'employee', target_type: 'security', target_id: accountKey, details });
      if (accountCount === limits[0].max) audit(`Sign-in attempts reached the limit (${limits[0].max} in 15 minutes); this account is temporarily locked. Account fingerprint: ${accountKey.slice(0, 12)}`);
      else if (accountCount === 1 && networkCount <= FAILED_SIGNIN_AUDIT_PER_NETWORK) audit('A sign-in attempt failed. Account fingerprint: ' + accountKey.slice(0, 12));
      else if (networkCount === FAILED_SIGNIN_AUDIT_PER_NETWORK + 1) audit(`More than ${FAILED_SIGNIN_AUDIT_PER_NETWORK} failed sign-in attempts from one network address within 15 minutes; further failures from it in this window are not logged individually.`);
      throw new Error('Wrong password or account not found. Please try again or contact HR.');
    }
    // Successful sign-in clears the account failure budget, not the IP budget.
    this.loginAttempts = this.loginAttempts.filter(row => row.id !== accountKey);
    const token = 'hr_sess_' + crypto.randomBytes(32).toString('hex');
    this.sessions.set(fingerprint(token), {
      userId: user.id, createdAt: now, lastActivityAt: now,
      expiresAt: now + this.SESSION_ABSOLUTE_TTL,
    });
    this.logAudit({ action: 'Signed in', user_id: user.id, user_name: user.profile.full_name, user_role: user.profile.role, target_type: 'security', target_id: user.id, details: 'Account signed in successfully.' });
    return { token, user: user.profile, mustChangePassword: this.requiresPasswordChange(user.id) };
  }

  public requiresPasswordChange(userId: string): boolean {
    const user = this.users.find((u) => u.id === userId);
    return Boolean(user && (user.mustChangePassword || !user.passwordCustomized));
  }

  public getUserByToken(token: string): UserProfile | null {
    if (!token) return null;
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const session = this.sessions.get(tokenHash);
    if (!session) return null;

    const now = Date.now();
    // Validate absolute expiration and idle timeout
    if (now > session.expiresAt || (now - session.lastActivityAt) > this.SESSION_IDLE_TTL) {
      this.sessions.delete(tokenHash);

      return null;
    }

    session.lastActivityAt = now;
    const user = this.users.find((u) => u.id === session.userId);
    return user && user.profile.status === 'active' && ['admin', 'employee'].includes(user.profile.role) ? user.profile : null;
  }

  public logout(token: string) {
    if (token) {
      this.sessions.delete(crypto.createHash('sha256').update(token).digest('hex'));

    }
  }

  /** A new temporary password from HR should work immediately, even after failed attempts. */
  private clearSignInLockout(email: string) {
    const accountKey = crypto.createHash('sha256').update('account:' + email.trim().toLowerCase()).digest('hex');
    this.loginAttempts = this.loginAttempts.filter(row => row.id !== accountKey);
  }

  public revokeAllSessionsForUser(userId: string) {
    let changed = false;
    for (const [token, session] of this.sessions.entries()) {
      if (session.userId === userId) {
        this.sessions.delete(token);
        changed = true;
      }
    }
    if (changed) {

    }
  }

  // --- EMPLOYEE PROFILE & MANAGEMENT METHODS ---
  /** Holiday shifts carry a copy of the PC flag; keep it in step with the employee's current status. */
  private syncCoordinatorFlags(employeeId?: string) {
    const byId = new Map(this.users.map((u) => [u.id, u.profile]));
    for (const shift of this.holidayShifts) {
      if (employeeId && shift.employee_id !== employeeId) continue;
      const profile = byId.get(shift.employee_id);
      if (profile) shift.is_pc = isProgramCoordinator(profile);
    }
  }

  public getProfile(userId: string): UserProfile | null {
    const user = this.users.find((u) => u.id === userId);
    return user ? user.profile : null;
  }

  public getAllEmployees(): (UserProfile & { leave_balances: LeaveBalance[]; is_pc: boolean; is_pc_override: boolean | null })[] {
    return this.users.map((u) => {
      const balances = this.leaveBalances.filter((b) => b.employee_id === u.id);
      return {
        ...u.profile,
        is_pc: isProgramCoordinator(u.profile),
        is_pc_override: typeof u.profile.is_pc === 'boolean' ? u.profile.is_pc : null,
        leave_balances: balances,
      };
    });
  }

  public getCelebrations(actor: UserProfile) {
    const data=celebrationsFor(this.users.map(u=>u.profile),this.celebrationPreferences,this.celebrationReactions,actor);
    return {...data,...(actor.role==='admin'?{visibility_settings:this.users.filter(u=>u.profile.status==='active').map(u=>({id:u.id,name:u.profile.full_name,visible:this.celebrationPreferences.find(p=>p.id===u.id)?.birthday_visible!==false}))}:{})};
  }
  public setBirthdayVisibility(actor:UserProfile, employeeId:string, visible:boolean) {
    if (actor.id!==employeeId && actor.role!=='admin') throw new Error('Access denied.');
    if(typeof visible!=='boolean' || !this.users.some(u=>u.id===employeeId)) throw new Error('Invalid employee or visibility.');
    this.celebrationPreferences=this.celebrationPreferences.filter(p=>p.id!==employeeId);
    this.celebrationPreferences.push({id:employeeId,birthday_visible:visible});
    return {success:true};
  }
  public reactToCelebration(actor:UserProfile, celebrationId:string, emoji:string|null) {
    if(emoji!==null && !(REACTIONS as readonly string[]).includes(emoji))throw new Error('Choose an available reaction.');
    const celebration=this.getCelebrations(actor).items.find(c=>c.id===celebrationId && c.days_until===0);
    if(!celebration) throw new Error('This celebration is not available for reactions today.');
    const id=celebrationId+':'+actor.id;
    this.celebrationReactions=this.celebrationReactions.filter(r=>r.id!==id);
    if(emoji) this.celebrationReactions.push({id,celebration_id:celebrationId,user_id:actor.id,emoji});
    const noticeId='celebration:'+celebration.employee_id+':'+celebration.date;
    if(emoji && actor.id!==celebration.employee_id && !this.notifications.some(n=>n.id===noticeId))this.notifications.unshift({id:noticeId,user_id:celebration.employee_id,title:'Your team is celebrating you!',message:'Your teammates sent celebration reactions. Open My Workspace to see them.',type:'system',read:false,created_at:new Date().toISOString(),link_tab:'dashboard'});
    return this.getCelebrations(actor);
  }

  /**
   * Saves personal details for many employees at once (HR's "Import personal details").
   * Every row is checked before anything is saved, so a bad row changes nobody.
   * The Activity Log names the fields that changed, never their values.
   */
  public importPersonalDetails(updates: unknown, actor: UserProfile): { updated: number } {
    if (actor.role !== 'admin') throw new Error('Administrator access required.');
    if (!Array.isArray(updates) || updates.length < 1 || updates.length > MAX_IMPORT_ROWS) throw new Error(`Send between 1 and ${MAX_IMPORT_ROWS} employees.`);
    const seen = new Set<string>();
    const planned = updates.map((update: any, index) => {
      const where = `Row ${index + 1}`;
      if (!update || typeof update !== 'object' || typeof update.employee_id !== 'string') throw new Error(`${where}: choose an employee.`);
      const user = this.users.find(u => u.id === update.employee_id);
      if (!user) throw new Error(`${where}: this employee no longer exists. Reload the file and try again.`);
      if (seen.has(user.id)) throw new Error(`${user.profile.full_name} appears twice. Keep one row for each employee.`);
      seen.add(user.id);
      const fields = update.fields && typeof update.fields === 'object' ? update.fields : {};
      const keys = Object.keys(fields);
      if (!keys.length) throw new Error(`${where}: nothing to save for ${user.profile.full_name}.`);
      for (const key of keys) {
        if (!(PERSONAL_FIELDS as readonly string[]).includes(key)) throw new Error(`${where}: "${key}" cannot be imported.`);
        if (typeof fields[key] !== 'string') throw new Error(`${where}: ${key} must be text.`);
      }
      const clean = Object.fromEntries(keys.map(k => [k, fields[k].trim()]));
      if (clean.date_of_birth && (!isIsoDate(clean.date_of_birth) || clean.date_of_birth > easternDate())) throw new Error(`${user.profile.full_name}: the date of birth is not valid.`);
      try { validateProfileStorage({ ...user.profile, ...clean }); }
      catch (error) { throw new Error(`${user.profile.full_name}: ${(error as Error).message}`); }
      return { user, clean, keys };
    });
    const now = new Date().toISOString();
    for (const { user, clean, keys } of planned) {
      const dates = clean.date_of_birth !== undefined ? { birthday: clean.date_of_birth } : {};
      user.profile = { ...user.profile, ...clean, ...dates, updated_at: now };
      this.logAudit({ action: 'Employee personal details imported', user_id: actor.id, user_name: actor.full_name, user_role: actor.role,
        target_type: 'employee', target_id: user.id,
        details: `Imported ${keys.map(k => PERSONAL_FIELD_LABELS[k as PersonalField].toLowerCase()).join(', ')} for ${user.profile.full_name} from a file.` });
    }
    return { updated: planned.length };
  }

  /**
   * Save profile photos chosen on the Import Photos screen. Every photo is checked before any is saved.
   * Only small JPEG images are accepted, which is what the screen produces after resizing.
   */
  public importEmployeePhotos(updates: unknown, actor: UserProfile): { updated: number } {
    if (actor.role !== 'admin') throw new Error('Administrator access required.');
    if (!Array.isArray(updates) || updates.length < 1 || updates.length > PHOTO_BATCH) throw new Error(`Send between 1 and ${PHOTO_BATCH} photos at a time.`);
    const seen = new Set<string>();
    const planned = updates.map((update: any, index) => {
      const where = `Photo ${index + 1}`;
      if (!update || typeof update !== 'object' || typeof update.employee_id !== 'string') throw new Error(`${where}: choose an employee.`);
      const user = this.users.find(u => u.id === update.employee_id);
      if (!user) throw new Error(`${where}: this employee no longer exists. Choose the photos again.`);
      const name = user.profile.full_name;
      if (seen.has(user.id)) throw new Error(`${name} has two photos. Keep one photo for each employee.`);
      seen.add(user.id);
      const photo = update.avatar_url;
      const match = typeof photo === 'string' && photo.length <= MAX_PROFILE_PHOTO_BYTES ? IMPORTED_PHOTO_PATTERN.exec(photo) : null;
      const bytes = match ? Buffer.from(match[1], 'base64') : null;
      if (!bytes || bytes.length < 100 || bytes[0] !== 0xFF || bytes[1] !== 0xD8 || bytes[2] !== 0xFF || bytes.toString('base64') !== match![1]) {
        throw new Error(`${name}: the photo is not a valid image. Choose it again.`);
      }
      try { validateProfileStorage({ ...user.profile, avatar_url: photo }); }
      catch (error) { throw new Error(`${name}: ${(error as Error).message}`); }
      return { user, photo: photo as string };
    });
    const now = new Date().toISOString();
    for (const { user, photo } of planned) {
      const replaced = Boolean(user.profile.avatar_url?.trim());
      user.profile = { ...user.profile, avatar_url: photo, updated_at: now };
      this.logAudit({ action: 'Employee photo imported', user_id: actor.id, user_name: actor.full_name, user_role: actor.role,
        target_type: 'employee', target_id: user.id,
        details: `${replaced ? 'Replaced the profile photo' : 'Added a profile photo'} for ${user.profile.full_name} from a file.` });
    }
    return { updated: planned.length };
  }

  public importEmployees(rows: ImportEmployee[], password: string, actor: UserProfile) {
    if (actor.role !== 'admin') throw new Error('Administrator access required.');
    if (!Array.isArray(rows) || rows.length < 1 || rows.length > 5) throw new Error('Import batches must contain 1–5 employees.');
    if (typeof password !== 'string' || password.trim().length < 12 || Buffer.byteLength(password.trim(), 'utf8') > 72) throw new Error('Temporary password must contain at least 12 characters and at most 72 bytes.');
    // Whitelist fields: never accept credential hashes, IDs, status or other stored internals.
    const keys = ['full_name','email','department','job_title','country','holiday_calendar','phone','date_joined','date_of_birth','role','annual_leave_days','sick_leave_days'] as const;
    const clean = rows.map(row => {
      if (!row || typeof row !== 'object') throw new Error('Invalid employee row.');
      const value = Object.fromEntries(keys.map(key => [key, typeof row[key] === 'string' ? (row[key] as string).trim() : row[key]])) as unknown as ImportEmployee;
      if (typeof value.email === 'string') value.email = value.email.toLowerCase();
      // Validate the full batch before making any mutations.
      const errors = importErrors(value);
      if (errors.length) throw new Error(errors.join('; '));
      return value;
    });
    const preview = importPreview(clean, this.users.map(u => u.profile));
    return preview.map(({row,skip}) => {
      if (skip) return { email:row.email, full_name:row.full_name, status:'skipped' as const, message:skip };
      const profile = this.createEmployee({...row, password}, actor);
      return { email:profile.email, full_name:profile.full_name, status:'created' as const, employee_id:profile.employee_id };
    });
  }

  public createEmployee(
    data: {
      full_name: string;
      email: string;
      password?: string;
      phone: string;
      department: string;
      job_title: string;
      holiday_calendar?: string;
      holiday_region?: string;
      country?: string;
      region?: string;
      timezone?: string;
      date_joined: string;
      hire_date?: string;
      date_of_birth?: string;
      birthday?: string;
      avatar_url?: string;
      annual_leave_days?: number;
      sick_leave_days?: number;
      role?: UserRole;
      is_pc?: boolean;
    },
    adminUser: UserProfile
  ): UserProfile {
    for (const field of ['holiday_calendar', 'holiday_region'] as const) {
      if (data[field] !== undefined && (typeof data[field] !== 'string' || data[field].length > 100)) throw new Error('Invalid holiday calendar setting.');
    }
    validateProfileStorage(data);
    if (data.role !== undefined && !['admin', 'employee'].includes(data.role)) throw new Error('Role must be admin or employee.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email || '')) throw new Error('A valid company email is required.');
    if (!data.full_name?.trim()) throw new Error('Employee name is required.');
    if (data.password && data.password.trim().length < 12) throw new Error('Temporary password must be at least 12 characters.');
    if (data.email && this.users.some((u) => u.email && u.email.toLowerCase() === data.email.toLowerCase())) {
      throw new Error('An employee with this email already exists.');
    }

    for (const allocation of [data.annual_leave_days, data.sick_leave_days]) {
      if (allocation !== undefined && (typeof allocation !== 'number' || !Number.isFinite(allocation) || allocation < 0 || allocation > 366)) throw new Error('Leave allocation must be between 0 and 366 days.');
    }
    const newId = 'usr-' + Math.random().toString(36).substring(2, 9);
    const employeeId = 'HR-' + this.nextEmployeeNumber++;
    const joined = data.hire_date || data.date_joined || easternDate();

    const profile: UserProfile = {
      id: newId,
      user_id: newId,
      employee_id: employeeId,
      full_name: data.full_name,
      email: data.email.trim().toLowerCase(),
      phone: data.phone || '',
      department: data.department || '',
      job_title: data.job_title || (data.role === 'admin' ? 'Administrator' : 'Employee'),
      country: data.country || '',
      holiday_calendar: data.holiday_calendar ?? data.country ?? '',
      holiday_region: data.holiday_region ?? (data.holiday_calendar === undefined ? data.region ?? '' : ''),
      region: data.region || '',
      timezone: data.timezone || '',
      date_joined: joined,
      hire_date: joined,
      date_of_birth: data.date_of_birth || data.birthday || '',
      birthday: data.date_of_birth || data.birthday || '',
      avatar_url: data.avatar_url || '',
      role: data.role || 'employee',
      status: 'active',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    this.users.push({
      id: newId,
      email: data.email.trim().toLowerCase(),
      passwordHash: hashPassword(data.password || crypto.randomBytes(32).toString('hex')),
      passwordCustomized: false,
      mustChangePassword: true,
      profile,
    });

    this.leaveBalances.push({
      id: 'bal-' + Math.random().toString(36).substring(2, 9),
      employee_id: newId,
      leave_type: 'Vacation Leave',
      allocated_days: data.annual_leave_days ?? this.companySettings.annual_leave_default,
      used_days: 0,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });

    this.leaveBalances.push({
      id: 'bal-' + Math.random().toString(36).substring(2, 9),
      employee_id: newId,
      leave_type: 'Sick Leave',
      allocated_days: profile.country.trim().toLowerCase() === 'philippines' ? 0 : (data.sick_leave_days ?? this.companySettings.sick_leave_default),
      used_days: 0,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });

    this.leaveBalances.push({
      id: 'bal-' + Math.random().toString(36).substring(2, 9),
      employee_id: newId,
      leave_type: 'Emergency Leave',
      // Granted case by case: nobody starts with an allowance. HR assigns days when needed.
      allocated_days: 0,
      used_days: 0,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });

    this.leaveBalances.push({
      id: 'bal-' + Math.random().toString(36).substring(2, 9),
      employee_id: newId,
      leave_type: 'Medical Leave',
      allocated_days: 0,
      used_days: 0,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });

    this.leaveBalances.push({
      id: 'bal-' + Math.random().toString(36).substring(2, 9),
      employee_id: newId,
      leave_type: 'Other Leave',
      allocated_days: 0,
      used_days: 0,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });

    this.logAudit({
      action: 'Employee created',
      user_id: adminUser.id,
      user_name: adminUser.full_name,
      user_role: adminUser.role,
      target_type: 'employee',
      target_id: newId,
      details: `Created employee record for ${profile.full_name} (${profile.employee_id}) with ${profile.role} role.`,
    });

    // Cloud Firestore persistence

    return profile;
  }

  /**
   * The edit form sends what each changed field was when the form was opened. If
   * someone else has changed one of those fields since, nothing is saved. After a
   * save whose answer was lost, it also sends the values it tried to save then:
   * finding one of those is HR's own change, not someone else's.
   */
  private assertNotChangedMeanwhile(profile: UserProfile, { original, sent_before, ...changes }: Record<string, unknown>) {
    if (!original || typeof original !== 'object') return;
    const calendar = employeeCalendar(profile);
    const current = { ...profile, holiday_calendar: calendar.country, holiday_region: calendar.region } as unknown as Record<string, unknown>;
    // An email address is stored in lower case, however it was typed.
    if (typeof changes.email === 'string') changes.email = changes.email.trim().toLowerCase();
    const same = (a: unknown, b: unknown) => (a ?? '') === (b ?? '');
    const own = (field: string) => { const values = sent_before && typeof sent_before === 'object' && Object.hasOwn(sent_before, field) ? (sent_before as Record<string, unknown>)[field] : []; return Array.isArray(values) ? values : []; };
    const fields = EDITABLE_PROFILE_FIELDS.filter(field => field in changes && Object.hasOwn(original, field)
      && !same(current[field], (original as Record<string, unknown>)[field]) && !same(current[field], changes[field])
      && !own(field).some(value => same(current[field], value)));
    if (!fields.length) return;
    const names = [...new Set(fields.map(field => CHANGED_FIELD_NAMES[field] || field.replaceAll('_', ' ')))];
    throw Object.assign(new Error(`Nothing was saved: someone else changed the ${names.join(', ')} while you were editing. Close this window and open it again to see the latest details.`), { status: 409 });
  }

  public updateEmployee(
    employeeId: string,
    updates: Partial<UserProfile> & { password?: string; original?: unknown; sent_before?: unknown },
    adminUser: UserProfile
  ): UserProfile {
    const user = this.users.find((u) => u.id === employeeId);
    if (!user) throw new Error('Employee not found');
    this.assertNotChangedMeanwhile(user.profile, updates || {});

    if (updates.role !== undefined && !['admin', 'employee'].includes(updates.role)) throw new Error('Role must be admin or employee.');
    if (updates.status !== undefined && !['active', 'disabled'].includes(updates.status)) throw new Error('Status must be active or disabled.');
    for (const key of ['work_schedule', 'id', 'user_id', 'employee_id', 'passwordHash', 'passwordCustomized', 'mustChangePassword', 'created_at']) {
      if (key in updates) throw new Error('This account field cannot be changed.');
    }
    updates = Object.fromEntries(Object.entries(updates || {}).filter(([key]) => key === 'password' || EDITABLE_PROFILE_FIELDS.includes(key))) as typeof updates;
    if (updates.is_pc !== undefined && updates.is_pc !== null && typeof updates.is_pc !== 'boolean') throw new Error('Invalid program coordinator setting.');
    const previousCoordinator = isProgramCoordinator(user.profile);
    for (const field of ['holiday_calendar', 'holiday_region'] as const) {
      if (updates[field] !== undefined && (typeof updates[field] !== 'string' || updates[field].length > 100)) throw new Error('Invalid holiday calendar setting.');
    }
    // Freeze legacy calendar before changing physical location.
    const previousCalendar = employeeCalendar(user.profile);
    updates = { ...updates, holiday_calendar: updates.holiday_calendar ?? previousCalendar.country,
      holiday_region: updates.holiday_region ?? (updates.holiday_calendar !== undefined && updates.holiday_calendar !== previousCalendar.country ? '' : previousCalendar.region) };
    // An empty detail that was already stored must not block saving something else.
    validateProfileStorage({ ...Object.fromEntries(Object.entries(user.profile).filter(([, value]) => value !== null)), ...updates });
    const previousRole = user.profile.role;
    const previousStatus = user.profile.status;

    // Sole active administrator protection: Cannot demote or deactivate the last admin
    if (
      user.profile.role === 'admin' &&
      ((updates.role && updates.role !== 'admin') || (updates.status && updates.status !== 'active'))
    ) {
      const otherActiveAdmins = this.users.filter(
        (u) => u.profile.role === 'admin' && u.profile.status === 'active' && u.id !== employeeId
      );
      if (otherActiveAdmins.length === 0) {
        throw new Error('Action blocked: Cannot demote or deactivate the organization\'s sole active administrator.');
      }
    }

    if (updates.email !== undefined) {
      const email = updates.email.trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('A valid company email is required.');
      if (this.users.some(u => u.id !== employeeId && u.email === email)) throw new Error('This company email is already registered.');
      user.email = email;
      updates = { ...updates, email };
    }

    if (updates.password && updates.password.trim().length < 12) throw new Error('Temporary password must be at least 12 characters.');
    if (updates.password !== undefined && updates.password.trim()) {
      user.passwordHash = hashPassword(updates.password.trim());
      user.passwordCustomized = false;
      user.mustChangePassword = true;
      this.revokeAllSessionsForUser(employeeId);
      this.clearSignInLockout(user.email);
    }

    const { password: _password, ...profileUpdates } = updates;
    user.profile = {
      ...user.profile,
      ...profileUpdates,
      updated_at: new Date().toISOString(),
    };
    if ((user.profile as { is_pc?: boolean | null }).is_pc === null) delete user.profile.is_pc;   // automatic again
    this.syncCoordinatorFlags(user.id);
    const coordinatorNow = isProgramCoordinator(user.profile);

    let details = `Updated profile information for ${user.profile.full_name}.`;
    if (updates.status && updates.status !== previousStatus) {
      details = `Changed account status of ${user.profile.full_name} to ${updates.status}.`;
      if (updates.status === 'disabled') {
        this.revokeAllSessionsForUser(employeeId);
      }
    }
    if (updates.role && updates.role !== previousRole) {
      details = `Changed role of ${user.profile.full_name} from ${previousRole} to ${updates.role}.`;
    }
    if (updates.password !== undefined && updates.password.trim()) {
      details += ` Reset credentials/password.`;
    }
    if (coordinatorNow !== previousCoordinator) {
      details += coordinatorNow ? ' Now counts as a Program Coordinator.' : ' No longer counts as a Program Coordinator.';
    }

    this.logAudit({
      action: updates.status === 'disabled' ? 'Employee disabled' : 'Employee updated',
      user_id: adminUser.id,
      user_name: adminUser.full_name,
      user_role: adminUser.role,
      target_type: 'employee',
      target_id: employeeId,
      details,
    });

    // Cloud Firestore persistence (strictly clean of any credentials)

    return user.profile;
  }

  public changePassword(userId: string, currentPassword: string, newPassword: string): boolean {
    const user = this.users.find((u) => u.id === userId);
    if (!user) throw new Error('User account not found.');

    const cleanCurrent = (currentPassword || '').trim();
    const cleanNew = (newPassword || '').trim();
    const storedPass = (user.passwordHash || '').trim();

    // Verify current password using cryptographic comparison
    const isMatch = verifyPassword(cleanCurrent, storedPass);
    if (!isMatch && !(this.requiresPasswordChange(userId) && !cleanCurrent)) {
      throw new Error('Current password does not match our records.');
    }

    if (!cleanNew || cleanNew.length < 12) {
      throw new Error('New password must be at least 12 characters long.');
    }
    // Compared with the stored password: the first sign-in screen does not send the current one.
    if (verifyPassword(cleanNew, storedPass)) {
      throw new Error(this.requiresPasswordChange(userId) ? 'Choose a password different from the one HR gave you.' : 'Choose a password different from your current one.');
    }

    user.passwordHash = hashPassword(cleanNew);
    user.passwordCustomized = true;
    user.mustChangePassword = false;

    // Revoke all sessions on password change
    this.revokeAllSessionsForUser(userId);

    this.logAudit({
      action: 'Password updated',
      user_id: user.id,
      user_name: user.profile.full_name,
      user_role: user.profile.role,
      target_type: 'employee',
      target_id: user.id,
      details: `Account password was updated for ${user.profile.full_name}.`,
    });

    return true;
  }

  public adminResetPassword(employeeId: string, temporaryPassword: string, adminUser: UserProfile): boolean {
    const user = this.users.find((u) => u.id === employeeId);
    if (!user) throw new Error('Employee not found.');

    const cleanTemp = (temporaryPassword || '').trim();
    if (!cleanTemp || cleanTemp.length < 12) {
      throw new Error('Temporary password must be at least 12 characters long.');
    }

    user.passwordHash = hashPassword(cleanTemp);
    user.passwordCustomized = false;
    user.mustChangePassword = true;

    this.revokeAllSessionsForUser(employeeId);
    this.clearSignInLockout(user.email);

    this.logAudit({
      action: 'Admin password reset',
      user_id: adminUser.id,
      user_name: adminUser.full_name,
      user_role: adminUser.role,
      target_type: 'employee',
      target_id: user.id,
      details: `Admin ${adminUser.full_name} issued a temporary credential reset for ${user.profile.full_name} (${user.profile.employee_id}).`,
    });

    return true;
  }

  public async deleteEmployee(employeeId: string, adminUser: UserProfile): Promise<boolean> {
    const userIdx = this.users.findIndex((u) => u.id === employeeId);
    if (userIdx === -1) throw new Error('Employee not found');

    const targetUser = this.users[userIdx];
    const name = targetUser.profile.full_name;
    const empId = targetUser.profile.employee_id;

    if (targetUser.id === adminUser.id) {
      throw new Error('You cannot delete your own account while logged in.');
    }

    // Sole active administrator protection
    if (targetUser.profile.role === 'admin') {
      const otherActiveAdmins = this.users.filter(
        (u) => u.profile.role === 'admin' && u.profile.status === 'active' && u.id !== employeeId
      );
      if (otherActiveAdmins.length === 0) {
        throw new Error('Action blocked: Cannot delete the organization\'s sole active administrator.');
      }
    }

    // 1. Remove employee from memory list
    this.users.splice(userIdx, 1);

    // 2. Add tombstone to prevent resurrection from cloud or caches
    this.deletedEmployeeIds.add(employeeId);

    // 3. Remove associated balances
    const removedBalances = this.leaveBalances.filter((b) => b.employee_id === employeeId);
    this.leaveBalances = this.leaveBalances.filter((b) => b.employee_id !== employeeId);

    // 4. Remove associated leave requests
    const removedRequests = this.leaveRequests.filter((r) => r.employee_id === employeeId);
    this.leaveRequests = this.leaveRequests.filter((r) => r.employee_id !== employeeId);

    // 5. Remove associated shifts, documents and private attachments.
    const removedShifts = this.holidayShifts.filter(s => s.employee_id === employeeId);
    this.holidayShifts = this.holidayShifts.filter(s => s.employee_id !== employeeId);
    for (const shift of removedShifts) this.deletedShiftIds.add(shift.id);
    this.employeeDocuments = this.employeeDocuments.filter(d => d.employee_id !== employeeId);
    this.leaveAttachments = this.leaveAttachments.filter(f => f.employee_id !== employeeId);
    const onboardingIds = new Set(this.onboardingState.plans.filter(p => p.employee_id === employeeId).map(p => p.id));
    this.onboardingState.plans = this.onboardingState.plans.filter(p => !onboardingIds.has(p.id));
    this.onboardingState.files = this.onboardingState.files.filter(f => !onboardingIds.has(f.plan_id));
    this.onboardingState.messages = this.onboardingState.messages.filter(m => !onboardingIds.has(m.plan_id));
    this.notifications = this.notifications.filter(n => n.user_id !== employeeId && (!n.onboarding_id || !onboardingIds.has(n.onboarding_id)));
    // Personal records with no remaining purpose once the account is deleted.
    // The leave ledger and audit log are retained as HR history.
    this.celebrationPreferences = this.celebrationPreferences.filter(p => p.id !== employeeId);
    this.celebrationReactions = this.celebrationReactions.filter(r => r.user_id !== employeeId && !r.celebration_id.startsWith(employeeId + ':'));
    this.announcementReceipts = this.announcementReceipts.filter(r => r.user_id !== employeeId);

    // 6. Terminate all active sessions immediately
    this.revokeAllSessionsForUser(employeeId);

    // 7. Audit log
    this.logAudit({
      action: 'Employee deleted',
      user_id: adminUser.id,
      user_name: adminUser.full_name,
      user_role: adminUser.role,
      target_type: 'employee',
      target_id: employeeId,
      details: `Permanently deleted employee account for ${name} (${empId}) and purged associated balances and requests.`,
    });

    // 8. Authoritative local persistence and cloud tombstone save

    return true;
  }

  // --- LEAVE BALANCES METHODS ---
  public getLeaveBalances(employeeId: string): LeaveBalance[] {
    return this.leaveBalances.filter((b) => b.employee_id === employeeId);
  }

  public adjustLeaveBalance(
    employeeId: string,
    leaveType: LeaveType,
    allocatedDays: number,
    adminUser: UserProfile
  ): LeaveBalance {
    if (!Object.hasOwn(LEAVE_TYPE_CONFIGS, leaveType) || !Number.isFinite(allocatedDays) || allocatedDays < 0 || allocatedDays > 366) throw new Error('Enter a valid leave allocation between 0 and 366.');
    const balance = this.leaveBalances.find(b => b.employee_id === employeeId && b.leave_type === leaveType);
    if (balance && allocatedDays < balance.used_days) throw new Error('Allocation cannot be less than already used leave.');
    if (balance?.allocated_days === allocatedDays) return balance;
    if (!balance && allocatedDays === 0) {
      if (!this.getProfile(employeeId)) throw new Error('Employee not found.');
      const empty: LeaveBalance = {id: crypto.randomUUID(), employee_id: employeeId, leave_type: leaveType, allocated_days: 0, used_days: 0, created_at: new Date().toISOString(), updated_at: new Date().toISOString()};
      this.leaveBalances.push(empty);
      return empty;
    }
    return this.manualBalanceAdjustment(employeeId, leaveType, allocatedDays - (balance?.allocated_days || 0), 'Updated leave allocation', adminUser).balance;
  }

  /**
   * Emergency and medical days employees can still use. These are granted case
   * by case, so anything listed here is either an old default or a grant HR made.
   */
  public caseByCaseAllowances(adminUser: UserProfile): CaseByCaseAllowances {
    if (adminUser.role !== 'admin') throw new Error('Administrator access required.');
    const rows = this.leaveBalances
      .filter(b => GRANTED_CASE_BY_CASE_LEAVE.includes(b.leave_type) && b.allocated_days > b.used_days)
      .flatMap(b => {
        const employee = this.getProfile(b.employee_id);
        return employee ? [{ balance_id: b.id, employee_id: b.employee_id, employee_name: employee.full_name,
          leave_type: b.leave_type, allocated_days: b.allocated_days, used_days: b.used_days }] : [];
      })
      .sort((a, b) => a.employee_name.localeCompare(b.employee_name) || a.leave_type.localeCompare(b.leave_type));
    const pending_requests = this.leaveRequests.filter(r => r.status === 'Pending' && GRANTED_CASE_BY_CASE_LEAVE.includes(r.leave_type)).length;
    return { rows, pending_requests };
  }

  /**
   * Removes every unused emergency and medical day, for all employees at once.
   * Days already taken stay on record, so each balance ends with 0 days left.
   * `expectedBalances` is the number HR was shown; a mismatch means the list changed.
   */
  public resetCaseByCaseAllowances(adminUser: UserProfile, expectedBalances: number): CaseByCaseReset {
    const { rows } = this.caseByCaseAllowances(adminUser);
    if (expectedBalances !== rows.length) throw new Error('The list of balances has changed. Close this window and open it again before resetting.');
    if (!rows.length) return { balances: 0, employees: 0, days: 0 };
    const now = new Date().toISOString();
    let days = 0;
    for (const row of rows) {
      const balance = this.leaveBalances.find(b => b.id === row.balance_id)!;
      const removed = balance.allocated_days - balance.used_days;
      balance.allocated_days = balance.used_days;
      balance.updated_at = now;
      days += removed;
      this.leaveTransactions.unshift({ id: crypto.randomUUID(), employee_id: row.employee_id, employee_name: row.employee_name,
        leave_type: row.leave_type, amount: -removed, balance_after: 0,
        transaction_type: 'admin_adjustment', reference_type: 'admin_adjustment',
        description: `${row.leave_type} is now granted case by case: unused allowance removed by ${adminUser.full_name} (-${removed} days).`,
        performed_by_id: adminUser.id, performed_by_name: adminUser.full_name, created_at: now });
    }
    const employees = new Set(rows.map(r => r.employee_id)).size;
    this.logAudit({ action: 'Emergency and medical allowances reset', user_id: adminUser.id, user_name: adminUser.full_name,
      user_role: adminUser.role, target_type: 'leave_balance', target_id: 'case-by-case-leave',
      details: `Set unused Emergency and Medical Leave to 0 for ${employees} employee(s): ${rows.length} balance(s), ${days} day(s) removed. Days already taken were kept on record.` });
    return { balances: rows.length, employees, days };
  }

  public recordHistoricalLeaveUsage(employeeId: string, leaveType: LeaveType, allocatedDays: number,
    days: number, reason: string, expected: {allocated_days: number; used_days: number}, adminUser: UserProfile): LeaveBalance {
    if (adminUser.role !== 'admin') throw new Error('Administrator access required.');
    const employee = this.getProfile(employeeId);
    const balance = this.leaveBalances.find(b => b.employee_id === employeeId && b.leave_type === leaveType);
    if (!employee || !balance || !Object.hasOwn(LEAVE_TYPE_CONFIGS, leaveType)) throw new Error('Employee leave balance not found.');
    if (![allocatedDays, days].every(n => typeof n === 'number' && Number.isFinite(n) && Number.isInteger(n * 2)) ||
        allocatedDays < 0 || allocatedDays > 366 || days <= 0 || days > 366) throw new Error('Use valid half-day increments.');
    if (typeof reason !== 'string' || !reason.trim() || reason.length > 1000) throw new Error('Provide a correction reason (up to 1000 characters).');
    if (!expected || expected.allocated_days !== balance.allocated_days || expected.used_days !== balance.used_days)
      throw new Error('This balance has changed. Close this form and reopen it before correcting it.');
    const before = {allocated_days: balance.allocated_days, used_days: balance.used_days};
    const used = before.used_days + days;
    if (used > allocatedDays) throw new Error('Total allowance cannot be less than total used leave.');
    balance.allocated_days = allocatedDays;
    balance.used_days = used;
    balance.updated_at = new Date().toISOString();
    const remaining = allocatedDays - used;
    const description = `Historical usage correction: ${reason.trim()}. Total ${before.allocated_days} → ${allocatedDays}; used ${before.used_days} → ${used}; remaining ${remaining}. No leave request or date was created.`;
    this.leaveTransactions.unshift({id: crypto.randomUUID(), employee_id: employeeId, employee_name: employee.full_name,
      leave_type: leaveType, amount: remaining - (before.allocated_days - before.used_days), balance_after: remaining,
      transaction_type: 'admin_adjustment', reference_type: 'admin_adjustment', description,
      performed_by_id: adminUser.id, performed_by_name: adminUser.full_name, created_at: balance.updated_at});
    this.logAudit({action: 'Historical leave usage recorded', user_id: adminUser.id, user_name: adminUser.full_name,
      user_role: adminUser.role, target_type: 'leave_balance', target_id: balance.id, details: description});
    this.notifications.unshift({id: crypto.randomUUID(), user_id: employeeId, title: 'Leave Balance Corrected',
      message: `${leaveType}: ${allocatedDays} total, ${used} used, ${remaining} remaining. Reason: ${reason.trim()}`,
      type: 'system', read: false, created_at: balance.updated_at, link_tab: 'leave'});
    return balance;
  }

  public getWorkSchedule(employeeId: string, viewer: UserProfile): WorkScheduleView {
    if (viewer.role !== 'admin' && viewer.id !== employeeId) throw new Error('Access denied. You can only view your own work schedule.');
    const employee = this.getProfile(employeeId);
    if (!employee) throw new Error('Employee not found.');
    return { schedule: employee.work_schedule || null, company_workweek: this.companySettings.workweek,
      holiday_calendar: employeeCalendar(employee) };
  }

  private employeeWorkingDates(employee: UserProfile, start: string, end: string, schedule = employee.work_schedule as WorkScheduleRules | undefined): string[] {
    const calendar = employeeCalendar(employee);
    return workingDates(start, end, this.holidays, calendar.country, calendar.region, this.companySettings.workweek, schedule);
  }

  private leaveScheduleChanged(request: LeaveRequest): boolean {
    const employee = this.getProfile(request.employee_id);
    if (!employee) return true;
    try {
      const dates = this.employeeWorkingDates(employee, request.start_date, request.end_date);
      const duration = request.is_half_day && dates.length ? 0.5 : dates.length;
      return duration !== request.total_days || (Array.isArray(request.working_dates) && JSON.stringify(dates) !== JSON.stringify(request.working_dates));
    } catch { return true; }
  }

  public updateWorkSchedule(employeeId: string, input: WorkScheduleUpdate, admin: UserProfile): WorkScheduleView & { pending_requests_affected: number } {
    if (admin.role !== 'admin') throw new Error('Administrator access is required to change work schedules.');
    const user = this.users.find(u => u.id === employeeId);
    if (!user) throw new Error('Employee not found.');
    const rules = validateWorkSchedule(input);
    if (input.expected_revision !== (user.profile.work_schedule?.revision || null) || input.expected_workweek !== this.companySettings.workweek) {
      throw new Error('The schedule changed while you were editing. Close and reopen Work schedule before saving again.');
    }
    if (typeof input.reason !== 'string' || !input.reason.trim() || input.reason.length > 500) throw new Error('Add a short reason for the schedule change (up to 500 characters).');
    const previous = user.profile.work_schedule || null;
    // Existing approved requests retain their original days and deductions.
    for (const request of this.leaveRequests.filter(r => r.employee_id === employeeId && r.status === 'Approved')) {
      const before = this.employeeWorkingDates(user.profile, request.start_date, request.end_date);
      const after = this.employeeWorkingDates(user.profile, request.start_date, request.end_date, rules);
      if (JSON.stringify(before) !== JSON.stringify(after)) {
        throw new Error(`This change affects approved leave on ${request.start_date} to ${request.end_date}. Keep those dates unchanged, or cancel that leave before changing the schedule and submit it again.`);
      }
    }
    const now = new Date().toISOString();
    const schedule = { ...rules, revision: crypto.randomUUID(), updated_at: now, updated_by: admin.full_name };
    validateProfileStorage({ ...user.profile, work_schedule: schedule });
    user.profile = { ...user.profile, work_schedule: schedule, updated_at: now };
    const pending = this.leaveRequests.filter(r => r.employee_id === employeeId && r.status === 'Pending' && this.leaveScheduleChanged(r));
    this.logAudit({ action: 'Work schedule updated', user_id: admin.id, user_name: admin.full_name, user_role: admin.role,
      target_type: 'employee', target_id: employeeId,
      details: `Updated work schedule for ${user.profile.full_name}. Reason: ${input.reason.trim()}. Before: ${JSON.stringify(previous ? { regular_days: previous.regular_days, exceptions: previous.exceptions } : { regular_days: null, exceptions: [] })}. After: ${JSON.stringify(rules)}. Pending requests needing resubmission: ${pending.length}.` });
    this.notifications.unshift({ id: 'notif-' + crypto.randomUUID(), user_id: employeeId, title: 'Work schedule updated',
      message: `HR updated your work schedule. Open a new leave request to see the latest working days.${pending.length ? ' Your schedule changed for a pending request. Cancel and resubmit the affected request so its days can be checked again.' : ''}`,
      type: 'system', read: false, created_at: now, link_tab: 'leave' });
    return { ...this.getWorkSchedule(employeeId, admin), pending_requests_affected: pending.length };
  }

  // --- LEAVE REQUESTS METHODS ---
  public getLeaveRequests(
    user: UserProfile,
    filters?: { status?: string; employee?: string; leave_type?: string; date?: string }
  ): LeaveRequest[] {
    if (!['admin', 'employee'].includes(user.role)) throw new Error('Access denied. Unknown account role.');
    let requests = [...this.leaveRequests];

    if (user.role !== 'admin') {
      requests = requests.filter((r) => r.employee_id === user.id);
    } else if (filters?.employee) {
      requests = requests.filter((r) => r.employee_id === filters.employee);
    }

    if (filters?.status && filters.status !== 'All') {
      requests = requests.filter((r) => r.status === filters.status);
    }

    if (filters?.leave_type && filters.leave_type !== 'All') {
      requests = requests.filter((r) => r.leave_type === filters.leave_type);
    }

    if (filters?.date) {
      requests = requests.filter(
        (r) => r.start_date <= filters.date! && r.end_date >= filters.date!
      );
    }

    return requests.map(withoutPhoto).map(r => r.status === 'Pending' ? { ...r, schedule_changed: this.leaveScheduleChanged(r) } : r)
      .sort((a, b) => new Date(b.submitted_at).getTime() - new Date(a.submitted_at).getTime());
  }

  public calculateWorkingDays(
    startDateStr: string,
    endDateStr: string,
    employeeCountry?: string,
    employeeRegion?: string
  ): number {
    return workingDays(startDateStr, endDateStr, this.holidays, employeeCountry, employeeRegion, this.companySettings.workweek);
  }

  public calculateDurationInDays(startDateStr: string, endDateStr: string): number {
    return this.calculateWorkingDays(startDateStr, endDateStr);
  }

  public submitLeaveRequest(
    user: UserProfile,
    data: {
      leave_type: LeaveType;
      start_date: string;
      end_date: string;
      reason: string;
      is_half_day?: boolean;
      half_day_period?: 'morning' | 'afternoon';
      attachment_name?: string;
      attachment_url?: string;
      attachment_data?: string;
      expected_schedule_revision?: string | null;
      expected_workweek?: string;
    },
    /** Set when HR enters the leave for the employee; HR may use every leave type. */
    enteredByHr = false
  ): LeaveRequest {
    if (!data.leave_type || !data.start_date || typeof data.reason !== 'string' || !data.reason.trim()) {
      throw new Error('Please fill in all required fields.');
    }
    if (data.reason.length > MAX_LEAVE_REASON_LENGTH) throw new Error(`Please keep the reason under ${MAX_LEAVE_REASON_LENGTH} characters.`);
    if (data.attachment_name !== undefined && typeof data.attachment_name !== 'string') throw new Error('Invalid attachment file name.');
    const attachmentName = data.attachment_name?.slice(0, 200);

    if (!Object.hasOwn(LEAVE_TYPE_CONFIGS, data.leave_type)) throw new Error('Select a valid leave type.');
    // Emergency, medical, other and unpaid leave are granted case by case: an employee can
    // request them only once HR has assigned days, and unpaid leave is entered by HR.
    if (!enteredByHr && !employeeCanRequest(data.leave_type, this.leaveBalances.filter(b => b.employee_id === user.id)))
      throw new Error(`${data.leave_type} is arranged with HR case by case. Please contact HR to request it.`);
    if (data.is_half_day !== undefined && typeof data.is_half_day !== 'boolean') throw new Error('Invalid half-day selection.');
    if (data.is_half_day && data.half_day_period !== undefined && !['morning', 'afternoon'].includes(data.half_day_period)) throw new Error('Choose morning or afternoon.');
    if (data.attachment_data) decodeUpload(data.attachment_data);
    if (data.attachment_name && !data.attachment_data) throw new Error('Please upload the supporting attachment again.');
    const isHalfDay = Boolean(data.is_half_day);
    const halfDayPeriod = isHalfDay ? (data.half_day_period || 'morning') : undefined;
    const startDate = data.start_date;
    const endDate = isHalfDay ? data.start_date : (data.end_date || data.start_date);

    const employee = this.getProfile(user.id);
    if (!employee) throw new Error('Employee not found.');
    if (('expected_schedule_revision' in data && data.expected_schedule_revision !== (employee.work_schedule?.revision || null)) ||
        ('expected_workweek' in data && data.expected_workweek !== this.companySettings.workweek)) {
      throw new Error('Your work schedule changed. Close and reopen this form to review your updated leave days.');
    }
    const chargedDates = this.employeeWorkingDates(employee, startDate, endDate);
    const eligibleDays = chargedDates.length;
    const calculatedWorkingDays = isHalfDay && eligibleDays > 0 ? 0.5 : eligibleDays;

    if (calculatedWorkingDays === 0) {
      throw new Error('The selected dates contain no scheduled working days. Days off and applicable public holidays are excluded.');
    }
    const totalDays = calculatedWorkingDays;

    // Prevent duplicate or overlapping requests across both Pending and Approved states
    const existingConflicts = this.leaveRequests.filter(
      (r) =>
        r.employee_id === user.id &&
        (r.status === 'Approved' || r.status === 'Pending') &&
        (Array.isArray(r.working_dates) ? chargedDates.some(date => r.working_dates!.includes(date)) : !(endDate < r.start_date || startDate > r.end_date))
    );

    if (existingConflicts.length > 0) {
      if (isHalfDay) {
        const hasConflict = existingConflicts.some(
          (r) => !r.is_half_day || r.half_day_period === halfDayPeriod
        );
        if (hasConflict) {
          throw new Error(`These dates overlap with an existing approved or pending leave on ${startDate}.`);
        }
      } else {
        throw new Error('These dates overlap with an existing approved or pending leave request.');
      }
    }

    const isPaid = isPaidLeaveType(data.leave_type) || data.leave_type === 'Holiday Shift Credit';
    if (isPaid) {
      const balance = this.leaveBalances.find(
        (b) =>
          b.employee_id === user.id &&
          (b.leave_type === data.leave_type ||
            (data.leave_type === 'Vacation Leave' && (b.leave_type as string) === 'Annual Leave'))
      );
      const remaining = balance ? balance.allocated_days - balance.used_days : 0;
      if (totalDays > remaining) {
        throw new Error(`Insufficient ${data.leave_type} balance. You have ${remaining} day(s) remaining.`);
      }
    }

    const attachmentId = data.attachment_data ? crypto.randomUUID() : undefined;
    if (attachmentId) this.leaveAttachments.push({id: attachmentId, employee_id: user.id, name: attachmentName || 'attachment', data: data.attachment_data!});
    const newRequest: LeaveRequest = {
      id: 'req-' + Math.random().toString(36).substring(2, 9),
      employee_id: user.id,
      employee_name: user.full_name,
      employee_email: user.email,
      employee_department: user.department,
      leave_type: data.leave_type,
      start_date: startDate,
      end_date: endDate,
      total_days: totalDays,
      working_dates: chargedDates,
      is_half_day: isHalfDay,
      half_day_period: halfDayPeriod,
      reason: data.reason.trim(),
      attachment_name: attachmentName,
      attachment_url: attachmentId ? '/api/leave-attachments/' + attachmentId : undefined,
      status: 'Pending',
      submitted_at: new Date().toISOString(),
    };

    this.leaveRequests.unshift(newRequest);

    const halfDayLabel = isHalfDay ? ` (Half-Day ${halfDayPeriod === 'morning' ? 'Morning' : 'Afternoon'})` : '';

    const admins = this.users.filter((u) => u.profile.role === 'admin');
    for (const admin of admins) {
      const notifItem: NotificationItem = {
        id: 'notif-' + Math.random().toString(36).substring(2, 9),
        user_id: admin.id,
        title: 'New Leave Request',
        message: `${user.full_name} submitted a request for ${totalDays} day(s)${halfDayLabel} of ${data.leave_type} (${startDate}${startDate !== endDate ? ' to ' + endDate : ''}).`,
        type: 'new_request',
        read: false,
        created_at: new Date().toISOString(),
        link_tab: 'leave-requests',
        request_id: newRequest.id,
      };
      this.notifications.unshift(notifItem);

    }

    return newRequest;
  }

  public cancelLeaveRequest(requestId: string, user: UserProfile, today = easternDate(), reason?: unknown): LeaveRequest {
    if (reason !== undefined && reason !== null && (typeof reason !== 'string' || reason.length > 1000)) throw new Error('Cancellation reason must be 1000 characters or fewer.');
    const cancellationReason = typeof reason === 'string' ? reason.trim() : '';
    const request = this.leaveRequests.find((r) => r.id === requestId);
    if (!request) {
      throw new Error('Leave request not found.');
    }

    if (user.role !== 'admin' && request.employee_id !== user.id) {
      throw new Error('Unauthorized to cancel this leave request.');
    }

    if (request.status === 'Cancelled') {
      throw new Error('This leave request has already been cancelled.');
    }

    if (request.status === 'Rejected') {
      throw new Error('Cannot cancel a leave request that has already been rejected.');
    }

    const wasApproved = request.status === 'Approved';
    // Approved leave that has started (or already been taken) cannot be refunded
    // by the employee. HR can still cancel or correct it from Administration.
    if (wasApproved && user.role !== 'admin' && request.start_date <= today) {
      throw new Error('This approved leave has already started, so it can no longer be cancelled here. Please contact HR if it needs to be changed.');
    }
    request.status = 'Cancelled';
    request.updated_at = new Date().toISOString();
    request.cancelled_at = request.updated_at;
    request.cancelled_by = user.id;
    request.cancelled_by_name = user.full_name;
    if (cancellationReason) request.cancellation_reason = cancellationReason;
    const refundedDays = wasApproved && (isPaidLeaveType(request.leave_type) || request.leave_type === 'Holiday Shift Credit') ? request.total_days : 0;

    // If the request was already approved, restore the deducted days to the balance atomically
    if (wasApproved) {
      const isPaid = isPaidLeaveType(request.leave_type) || request.leave_type === 'Holiday Shift Credit';
      if (isPaid) {
        const balance = this.leaveBalances.find(
          (b) =>
            b.employee_id === request.employee_id &&
            (b.leave_type === request.leave_type ||
              (request.leave_type === 'Vacation Leave' && (b.leave_type as string) === 'Annual Leave'))
        );
        if (balance) {
          balance.used_days = Math.max(0, balance.used_days - request.total_days);
          balance.updated_at = new Date().toISOString();

          const reversalTx: LeaveTransaction = {
            id: 'tx-' + Math.random().toString(36).substring(2, 9),
            employee_id: request.employee_id,
            employee_name: request.employee_name,
            leave_type: request.leave_type,
            amount: request.total_days,
            balance_after: balance.allocated_days - balance.used_days,
            transaction_type: 'leave_deduction',
            reference_type: 'leave_request',
            reference_id: request.id,
            description: `Leave cancelled: Restored ${request.total_days} day(s) to ${request.leave_type} balance.`,
            performed_by_id: user.id,
            performed_by_name: user.full_name,
            created_at: new Date().toISOString(),
          };
          this.leaveTransactions.unshift(reversalTx);

        }
      }
    }

    this.logAudit({
      action: 'Leave request cancelled',
      user_id: user.id,
      user_name: user.full_name,
      user_role: user.role,
      target_type: 'leave_request',
      target_id: request.id,
      details: `Cancelled ${wasApproved ? 'approved' : 'pending'} leave request for ${request.employee_name} (${request.leave_type}, ${request.total_days} days).${wasApproved ? ' Restored balance in ledger.' : ''}${cancellationReason ? ` Reason: "${cancellationReason}"` : ''}`,
    });

    // When HR cancels someone else's leave, tell the employee what changed.
    if (request.employee_id !== user.id) {
      const dates = request.start_date + (request.start_date !== request.end_date ? ' to ' + request.end_date : '');
      this.notifications.unshift({
        id: 'notif-' + crypto.randomUUID(),
        user_id: request.employee_id,
        title: 'Leave Cancelled by HR',
        message: `Your ${wasApproved ? 'approved' : 'pending'} ${request.leave_type} (${dates}) was cancelled by ${user.full_name}.${refundedDays ? ` ${refundedDays} day(s) were returned to your balance.` : ''}${cancellationReason ? ` Reason: ${cancellationReason}` : ''}`,
        type: 'system',
        read: false,
        created_at: new Date().toISOString(),
        link_tab: 'leave',
        request_id: request.id,
      });
    }

    // HR should know when previously approved time off is withdrawn.
    if (wasApproved) {
      for (const admin of this.users.filter(u => u.profile.role === 'admin' && u.profile.status === 'active' && u.id !== user.id)) {
        this.notifications.unshift({
          id: 'notif-' + crypto.randomUUID(),
          user_id: admin.id,
          title: 'Approved Leave Cancelled',
          message: `${user.full_name} cancelled ${request.employee_id === user.id ? 'their' : request.employee_name + "'s"} approved ${request.leave_type} (${request.start_date}${request.start_date !== request.end_date ? ' to ' + request.end_date : ''}, ${request.total_days} day(s)).`,
          type: 'system',
          read: false,
          created_at: new Date().toISOString(),
          link_tab: 'leave-requests',
          request_id: request.id,
        });
      }
    }

    return request;
  }

  /**
   * HR enters leave for an employee and it is saved as approved straight away:
   * leave agreed outside the system (by email, on paper, before HR Hub was in
   * use). It goes through the same checks as a normal request, so the working
   * days, overlaps and balance are all enforced, and it is all-or-nothing.
   */
  public addLeaveForEmployee(employeeId: string, data: {
    leave_type: LeaveType; start_date: string; end_date?: string; reason: string;
    is_half_day?: boolean; half_day_period?: 'morning' | 'afternoon';
  }, adminUser: UserProfile): LeaveRequest {
    if (adminUser.role !== 'admin') throw new Error('Administrator access required.');
    const employee = typeof employeeId === 'string' ? this.getProfile(employeeId) : undefined;
    if (!employee) throw new Error('Employee not found.');
    if (employee.id === adminUser.id) throw new Error('You cannot add approved leave for yourself. Ask another administrator.');
    if (employee.status === 'disabled') throw new Error('This employee account is disabled. Reactivate it before adding leave.');
    if (!data || typeof data !== 'object') throw new Error('Please fill in all required fields.');
    const isDate = (value: unknown) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value + 'T00:00:00Z'));
    if (!isDate(data.start_date) || (data.end_date !== undefined && data.end_date !== '' && !isDate(data.end_date))) throw new Error('Enter valid leave dates.');
    if (data.end_date && data.end_date < data.start_date) throw new Error('The last day cannot be before the first day.');
    const request = this.submitLeaveRequest(employee, {
      leave_type: data.leave_type, start_date: data.start_date, end_date: data.end_date || data.start_date, reason: data.reason,
      is_half_day: data.is_half_day, half_day_period: data.half_day_period,
    }, true);
    // HR entered it, so nobody needs a "new request to review" alert.
    this.notifications = this.notifications.filter(n => !(n.type === 'new_request' && n.request_id === request.id));
    try {
      this.reviewLeaveRequest(request.id, 'Approved', adminUser, 'Added by HR on the employee’s behalf.');
    } catch (error) {
      this.leaveRequests = this.leaveRequests.filter(r => r.id !== request.id);
      throw error;
    }
    const span = `${request.start_date}${request.start_date !== request.end_date ? ' to ' + request.end_date : ''}`;
    const approved = this.notifications.find(n => n.type === 'leave_approved' && n.request_id === request.id);
    if (approved) {
      approved.title = 'Leave Added by HR';
      approved.message = `${adminUser.full_name} added your ${request.leave_type} (${span}, ${request.total_days} day(s)) to HR Hub as approved leave. You do not need to submit it again.`;
    }
    this.logAudit({
      action: 'Leave added by HR', user_id: adminUser.id, user_name: adminUser.full_name, user_role: adminUser.role,
      target_type: 'leave_request', target_id: request.id,
      details: `Entered ${request.leave_type} (${request.total_days} day(s), ${span}) for ${employee.full_name} as approved leave. Reason: ${request.reason}`,
    });
    return request;
  }

  public reviewLeaveRequest(
    requestId: string,
    action: 'Approved' | 'Rejected',
    adminUser: UserProfile,
    adminNote?: string
  ): LeaveRequest {
    const request = this.leaveRequests.find((r) => r.id === requestId);
    if (!request) {
      throw new Error('Leave request not found.');
    }

    if (request.status !== 'Pending') {
      throw new Error(`This request has already been ${request.status.toLowerCase()}.`);
    }

    // Segregation of duties violation check
    if (action === 'Approved' && request.employee_id === adminUser.id) {
      throw new Error('Segregation of duties violation: Administrators are not permitted to approve their own leave requests.');
    }

    const employee = this.getProfile(request.employee_id);
    const employeeName = employee ? employee.full_name : request.employee_name;

    if (action === 'Approved') {
      if (this.leaveScheduleChanged(request)) throw new Error('The work schedule or holiday calendar changed for this request. Cancel and resubmit it to review the correct days before approval.');
      const isPaid = isPaidLeaveType(request.leave_type) || request.leave_type === 'Holiday Shift Credit';
      let balance = this.leaveBalances.find(
        (b) =>
          b.employee_id === request.employee_id &&
          (b.leave_type === request.leave_type ||
            (request.leave_type === 'Vacation Leave' && (b.leave_type as string) === 'Annual Leave'))
      );

      if (isPaid) {
        const remaining = balance ? balance.allocated_days - balance.used_days : 0;
        if (request.total_days > remaining) {
          throw new Error(
            `Cannot approve. Employee only has ${remaining} day(s) of ${request.leave_type} remaining.`
          );
        }

        if (balance) {
          balance.used_days += request.total_days;
          balance.updated_at = new Date().toISOString();

        }
      }

      const balanceRemaining = balance ? balance.allocated_days - balance.used_days : 0;
      const periodDesc = request.is_half_day
        ? ` (Half-Day ${request.half_day_period === 'morning' ? 'Morning 9AM–1PM' : 'Afternoon 1PM–5PM'})`
        : '';

      // Record Leave Deduction Transaction (or unpaid leave record)
      const deductionTx: LeaveTransaction = {
        id: 'tx-' + Math.random().toString(36).substring(2, 9),
        employee_id: request.employee_id,
        employee_name: employeeName,
        leave_type: request.leave_type,
        amount: isPaid ? -request.total_days : 0,
        balance_after: isPaid ? balanceRemaining : 0,
        transaction_type: 'leave_deduction',
        reference_type: 'leave_request',
        reference_id: request.id,
        description: isPaid
          ? `Leave deduction for ${request.total_days} day(s)${periodDesc} of ${request.leave_type} (${request.start_date}${request.start_date !== request.end_date ? ' to ' + request.end_date : ''})`
          : `Approved unpaid leave for ${request.total_days} day(s)${periodDesc} (${request.start_date}${request.start_date !== request.end_date ? ' to ' + request.end_date : ''})`,
        performed_by_id: adminUser.id,
        performed_by_name: adminUser.full_name,
        created_at: new Date().toISOString(),
      };
      this.leaveTransactions.unshift(deductionTx);

      request.status = 'Approved';
      request.admin_note = adminNote || undefined;
      request.reviewed_at = new Date().toISOString();
      request.reviewed_by = adminUser.id;
      request.reviewed_by_name = adminUser.full_name;

      this.logAudit({
        action: 'Leave approved',
        user_id: adminUser.id,
        user_name: adminUser.full_name,
        user_role: adminUser.role,
        target_type: 'leave_request',
        target_id: request.id,
        details: `Approved ${request.leave_type} (${request.total_days} days${periodDesc}) for ${employeeName} on ${request.start_date}${request.start_date !== request.end_date ? ' to ' + request.end_date : ''}.`,
      });

      const approvedNotif: NotificationItem = {
        id: 'notif-' + Math.random().toString(36).substring(2, 9),
        user_id: request.employee_id,
        title: 'Leave Approved',
        message: `Your ${request.leave_type} request for ${request.total_days} day(s)${periodDesc} (${request.start_date}${request.start_date !== request.end_date ? ' to ' + request.end_date : ''}) has been approved by ${adminUser.full_name}.`,
        type: 'leave_approved',
        read: false,
        created_at: new Date().toISOString(),
        link_tab: 'leave',
        request_id: request.id,
      };
      this.notifications.unshift(approvedNotif);

    } else {
      request.status = 'Rejected';
      request.admin_note = adminNote || undefined;
      request.reviewed_at = new Date().toISOString();
      request.reviewed_by = adminUser.id;
      request.reviewed_by_name = adminUser.full_name;

      this.logAudit({
        action: 'Leave rejected',
        user_id: adminUser.id,
        user_name: adminUser.full_name,
        user_role: adminUser.role,
        target_type: 'leave_request',
        target_id: request.id,
        details: `Rejected ${request.leave_type} (${request.total_days} days) for ${employeeName}.${adminNote ? ` Reason: "${adminNote}"` : ''}`,
      });

      const rejectedNotif: NotificationItem = {
        id: 'notif-' + Math.random().toString(36).substring(2, 9),
        user_id: request.employee_id,
        title: 'Leave Request Rejected',
        message: `Your ${request.leave_type} request for ${request.start_date} to ${request.end_date} was rejected.${adminNote ? ` Note: "${adminNote}"` : ''}`,
        type: 'leave_rejected',
        read: false,
        created_at: new Date().toISOString(),
        link_tab: 'leave',
        request_id: request.id,
      };
      this.notifications.unshift(rejectedNotif);

    }

    return request;
  }

  public getTodayDateString(): string {
    return easternDate();
  }

  // --- HOLIDAYS METHODS ---
  public getHolidays(filters?: {
    country?: string;
    year?: string;
    holiday_type?: string;
    scope?: string;
    is_active?: boolean;
    upcoming_only?: boolean;
    reference_date?: string;
  }): Holiday[] {
    let list = [...this.holidays];

    if (filters?.country && filters.country !== 'All') {
      const c = filters.country.trim().toLowerCase();
      if (c === 'company-wide' || c === 'global' || c === 'all') {
        list = list.filter(
          (h) =>
            h.scope === 'Company-wide' ||
            h.country.toLowerCase() === 'company-wide' ||
            h.country.toLowerCase() === 'global' ||
            h.country.toLowerCase() === 'all'
        );
      } else {
        list = list.filter(
          (h) =>
            h.country.toLowerCase() === c ||
            h.scope === 'Company-wide' ||
            h.country.toLowerCase() === 'company-wide' ||
            h.country.toLowerCase() === 'global' ||
            h.country.toLowerCase() === 'all'
        );
      }
    }

    if (filters?.year && filters.year !== 'All') {
      list = list.filter((h) => h.date.startsWith(filters.year!));
    }

    if (filters?.holiday_type && filters.holiday_type !== 'All') {
      list = list.filter((h) => h.holiday_type === filters.holiday_type);
    }

    if (filters?.scope && filters.scope !== 'All') {
      list = list.filter((h) => h.scope === filters.scope);
    }

    if (filters?.is_active !== undefined) {
      list = list.filter((h) => h.is_active === filters.is_active);
    }

    if (filters?.upcoming_only) {
      const todayStr = filters.reference_date || this.getTodayDateString();
      // Today counts: HR still needs to schedule and approve shifts on the holiday itself.
      list = list.filter((h) => h.date >= todayStr);
    }

    return list.sort((a, b) => a.date.localeCompare(b.date));
  }

  public addHoliday(
    data: {
      name: string;
      date: string;
      country: string;
      region?: string;
      holiday_type?: HolidayType;
      scope?: HolidayScope;
      description?: string;
      is_active?: boolean;
    },
    adminUser: UserProfile
  ): Holiday {
    if (typeof data.name !== 'string' || !data.name.trim() || !data.date) {
      throw new Error('Please provide both holiday name and date.');
    }
    this.validateHolidayInput(data);

    const country = (data.country || 'United States').trim();
    const scope: HolidayScope =
      data.scope ||
      (country.toLowerCase() === 'company-wide' || country.toLowerCase() === 'global'
        ? 'Company-wide'
        : 'Country-specific');
    const holidayType: HolidayType =
      data.holiday_type || (scope === 'Company-wide' ? 'Company Holiday' : 'Public Holiday');

    const holiday: Holiday = {
      id: 'hol-' + Math.random().toString(36).substring(2, 9),
      name: data.name.trim(),
      date: data.date,
      country,
      region: data.region?.trim() || 'All',
      holiday_type: holidayType,
      scope,
      description: data.description?.trim() || undefined,
      is_active: data.is_active !== undefined ? data.is_active : true,
      created_by: adminUser.full_name,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    this.holidays.push(holiday);

    this.logAudit({
      action: 'Holiday created',
      user_id: adminUser.id,
      user_name: adminUser.full_name,
      user_role: adminUser.role,
      target_type: 'holiday',
      target_id: holiday.id,
      details: `Added holiday: ${holiday.name} on ${holiday.date} (${holiday.country} • ${holiday.holiday_type}).`,
    });

    return holiday;
  }

  public updateHoliday(
    id: string,
    data: Partial<Holiday>,
    adminUser: UserProfile
  ): Holiday {
    const holiday = this.holidays.find((h) => h.id === id);
    if (!holiday) throw new Error('Holiday not found');
    if (data.name !== undefined && (typeof data.name !== 'string' || !data.name.trim())) throw new Error('Please provide a holiday name.');
    // Existing records keep working when re-saved unchanged; only new values are checked.
    this.validateHolidayInput({ ...data, date: data.date !== holiday.date ? data.date : undefined });

    if (data.name !== undefined) holiday.name = data.name.trim();
    if (data.date !== undefined) holiday.date = data.date;
    if (data.country !== undefined) holiday.country = data.country.trim();
    if (data.region !== undefined) holiday.region = data.region.trim();
    if (data.holiday_type !== undefined) holiday.holiday_type = data.holiday_type;
    if (data.scope !== undefined) holiday.scope = data.scope;
    if (data.description !== undefined) holiday.description = data.description.trim() || undefined;
    if (data.is_active !== undefined) holiday.is_active = data.is_active;
    holiday.updated_at = new Date().toISOString();

    // Keep shift requests date synchronized
    for (const shift of this.holidayShifts) {
      if (shift.holiday_id === id) {
        shift.holiday_name = holiday.name;
        shift.holiday_date = holiday.date;

      }
    }

    this.logAudit({
      action: 'Holiday updated',
      user_id: adminUser.id,
      user_name: adminUser.full_name,
      user_role: adminUser.role,
      target_type: 'holiday',
      target_id: holiday.id,
      details: `Updated holiday: ${holiday.name} (${holiday.date}, ${holiday.country}).`,
    });

    return holiday;
  }

  public toggleHolidayActive(id: string, adminUser: UserProfile): Holiday {
    const holiday = this.holidays.find((h) => h.id === id);
    if (!holiday) throw new Error('Holiday not found');

    holiday.is_active = !holiday.is_active;
    holiday.updated_at = new Date().toISOString();

    this.logAudit({
      action: 'Holiday status toggled',
      user_id: adminUser.id,
      user_name: adminUser.full_name,
      user_role: adminUser.role,
      target_type: 'holiday',
      target_id: holiday.id,
      details: `Changed status of holiday ${holiday.name} to ${holiday.is_active ? 'Active' : 'Inactive'}.`,
    });

    return holiday;
  }

  private validateHolidayInput(data: Partial<Record<'name' | 'date' | 'country' | 'region' | 'holiday_type' | 'scope' | 'description', unknown>> & { is_active?: unknown }) {
    if (data.date !== undefined && !isIsoDate(data.date)) throw new Error('Please enter a valid holiday date (YYYY-MM-DD).');
    if (data.is_active !== undefined && typeof data.is_active !== 'boolean') throw new Error('Invalid holiday status.');
    for (const [field, max] of [['name', 200], ['country', 100], ['region', 100], ['holiday_type', 100], ['scope', 100], ['description', 2000]] as const) {
      if (data[field] !== undefined && (typeof data[field] !== 'string' || (data[field] as string).length > max)) throw new Error(`Holiday ${field} must be text of ${max} characters or fewer.`);
    }
  }

  public async deleteHoliday(id: string, adminUser: UserProfile): Promise<boolean> {
    const index = this.holidays.findIndex((h) => h.id === id);
    if (index === -1) throw new Error('Holiday not found');
    const removed = this.holidays[index];
    // Only this holiday's shifts: another country's holiday on the same day keeps its own.
    const removedShifts = this.shiftsForHoliday(removed);
    this.assertCreditCanBeReversed(removedShifts);
    this.holidays.splice(index, 1);
    this.deletedHolidayIds.add(id);

    // Returns any credit and removes each shift.
    for (const s of removedShifts) this.cancelHolidayShiftRequest(s.id, adminUser);

    this.logAudit({
      action: 'Holiday deleted',
      user_id: adminUser.id,
      user_name: adminUser.full_name,
      user_role: adminUser.role,
      target_type: 'holiday',
      target_id: id,
      details: `Deleted holiday: ${removed.name} (${removed.date}, ${removed.country}) and cleared associated coverage shifts.`,
    });

    return true;
  }

  // --- HOLIDAY SHIFTS & COVERAGE METHODS ---
  public getHolidayShifts(filters?: {
    holiday_id?: string;
    holiday_date?: string;
    employee_id?: string;
    status?: string;
  }): HolidayShiftRequest[] {
    let list = [...this.holidayShifts];

    if (filters?.holiday_id) {
      list = list.filter((s) => s.holiday_id === filters.holiday_id);
    }
    if (filters?.holiday_date) {
      list = list.filter((s) => s.holiday_date === filters.holiday_date);
    }
    if (filters?.employee_id) {
      list = list.filter((s) => s.employee_id === filters.employee_id);
    }
    if (filters?.status && filters.status !== 'All') {
      list = list.filter((s) => s.status === filters.status);
    }

    return list.map(withoutPhoto).sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  }

  /**
   * The shifts that belong to one holiday. The date alone is not enough: several
   * countries can have a holiday on the same day. Only an old shift saved without
   * a holiday is matched by date, and only when no other holiday shares that date.
   */
  private shiftsForHoliday(holiday: Holiday): HolidayShiftRequest[] {
    const onlyOne = this.holidays.filter(h => h.date === holiday.date).length === 1;
    return this.holidayShifts.filter(s => s.holiday_id ? s.holiday_id === holiday.id : onlyOne && s.holiday_date === holiday.date);
  }

  public submitHolidayShiftRequest(
    user: UserProfile,
    data: {
      holiday_id: string;
      working_hours: string;
      shift_days?: 0.5 | 1;
      reason?: string;
    }
  ): HolidayShiftRequest {
    if (data.shift_days !== undefined && data.shift_days !== 0.5 && data.shift_days !== 1) throw new Error('Choose a full-day or half-day holiday shift.');
    const holiday = this.holidays.find((h) => h.id === data.holiday_id);
    if (!holiday) {
      throw new Error('Holiday not found.');
    }

    // Check if user already has an active shift request for this holiday
    const existingShift = this.holidayShifts.find(
      (s) => s.employee_id === user.id && s.holiday_id === holiday.id && s.status !== 'Rejected' && s.status !== 'Cancelled'
    );
    if (existingShift) {
      throw new Error('You already have a shift request submitted for this holiday.');
    }

    const isPc = isProgramCoordinator(user);

    const newShift: HolidayShiftRequest = {
      id: 'shift-' + Math.random().toString(36).substring(2, 9),
      employee_id: user.id,
      employee_name: user.full_name,
      employee_email: user.email,
      employee_department: user.department,
      job_title: user.job_title,
      is_pc: isPc,
      holiday_id: holiday.id,
      holiday_name: holiday.name,
      holiday_date: holiday.date,
      shift_days: data.shift_days ?? 1,
      working_hours: data.working_hours || '9:00 AM – 5:00 PM',
      reason: data.reason || 'Requested holiday working shift.',
      status: 'Pending',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    this.holidayShifts.unshift(newShift);

    // Notify admins
    const admins = this.users.filter((u) => u.profile.role === 'admin');
    for (const admin of admins) {
      const notifItem: NotificationItem = {
        id: 'notif-' + Math.random().toString(36).substring(2, 9),
        user_id: admin.id,
        title: 'New Holiday Shift Request',
        message: `${user.full_name} (${user.department}${isPc ? ' • PC' : ''}) requested to work on ${holiday.name} (${holiday.date}).`,
        type: 'new_request',
        read: false,
        created_at: new Date().toISOString(),
        link_tab: 'admin-dashboard',
      };
      this.notifications.unshift(notifItem);

    }

    return newShift;
  }

  public assignHolidayShift(
    adminUser: UserProfile,
    data: {
      employee_id: string;
      holiday_id: string;
      working_hours: string;
      status?: 'Approved' | 'Pending';
      admin_note?: string;
    }
  ): HolidayShiftRequest {
    const employee = this.getProfile(data.employee_id);
    if (!employee) throw new Error('Employee not found');

    const holiday = this.holidays.find((h) => h.id === data.holiday_id);
    if (!holiday) throw new Error('Holiday not found');

    const isPc = isProgramCoordinator(employee);
    const status = data.status || 'Approved';

    // Check if shift exists, update or add
    let shift = this.holidayShifts.find(
      (s) => s.employee_id === employee.id && s.holiday_id === holiday.id
    );

    if (shift) {
      if (status !== 'Approved') this.assertCreditCanBeReversed([shift]);
      shift.working_hours = data.working_hours || '9:00 AM – 5:00 PM';
      shift.status = status;
      shift.admin_note = data.admin_note;
      shift.approved_by = status === 'Approved' ? adminUser.id : undefined;
      shift.approved_by_name = status === 'Approved' ? adminUser.full_name : undefined;
      shift.approved_at = status === 'Approved' ? new Date().toISOString() : undefined;
      shift.updated_at = new Date().toISOString();
    } else {
      shift = {
        id: 'shift-' + Math.random().toString(36).substring(2, 9),
        employee_id: employee.id,
        employee_name: employee.full_name,
        employee_email: employee.email,
        employee_department: employee.department,
        job_title: employee.job_title,
        is_pc: isPc,
        holiday_id: holiday.id,
        holiday_name: holiday.name,
        holiday_date: holiday.date,
        working_hours: data.working_hours || '9:00 AM – 5:00 PM',
        status,
        admin_note: data.admin_note || 'Directly scheduled by HR Administrator',
        approved_by: status === 'Approved' ? adminUser.id : undefined,
        approved_by_name: status === 'Approved' ? adminUser.full_name : undefined,
        approved_at: status === 'Approved' ? new Date().toISOString() : undefined,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      this.holidayShifts.unshift(shift);
    }

    if (status !== 'Approved' && this.outstandingHolidayCredit(shift.id) > 0) {
      shift.status = 'Approved';
      this.reviewHolidayShiftRequest(shift.id, 'Rejected', adminUser);
    }
    shift.status = status;
    // Award holiday work credit if Approved and not already credited
    if (status === 'Approved') {
      const existingCredit = this.outstandingHolidayCredit(shift!.id);
      if (!existingCredit) {
        let creditBal = this.leaveBalances.find(
          (b) => b.employee_id === employee.id && b.leave_type === 'Holiday Shift Credit'
        );
        if (!creditBal) {
          creditBal = {
            id: 'bal-hol-' + employee.id,
            employee_id: employee.id,
            leave_type: 'Holiday Shift Credit',
            allocated_days: 0,
            used_days: 0,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          };
          this.leaveBalances.push(creditBal);
        }
        creditBal.allocated_days += this.holidayShiftCredit(shift);
        creditBal.updated_at = new Date().toISOString();

        const remaining = creditBal.allocated_days - creditBal.used_days;

        const creditTx: LeaveTransaction = {
          id: 'tx-hol-' + Math.random().toString(36).substring(2, 9),
          employee_id: employee.id,
          employee_name: employee.full_name,
          leave_type: 'Holiday Shift Credit',
          amount: this.holidayShiftCredit(shift),
          balance_after: remaining,
          transaction_type: 'holiday_credit',
          reference_type: 'holiday_shift',
          reference_id: shift.id,
          holiday_date: holiday.date,
          holiday_name: holiday.name,
          description: `Holiday shift credit awarded for assignment on ${holiday.name} (${holiday.date})`,
          performed_by_id: adminUser.id,
          performed_by_name: adminUser.full_name,
          created_at: new Date().toISOString(),
        };
        this.leaveTransactions.unshift(creditTx);

      }
    }

    this.logAudit({
      action: 'Holiday shift assigned',
      user_id: adminUser.id,
      user_name: adminUser.full_name,
      user_role: adminUser.role,
      target_type: 'leave_request',
      target_id: shift.id,
      details: `Assigned holiday working shift (${shift.working_hours}) to ${employee.full_name} for ${holiday.name} (${holiday.date}).`,
    });

    const notifItem: NotificationItem = {
      id: 'notif-' + Math.random().toString(36).substring(2, 9),
      user_id: employee.id,
      title: 'Holiday Shift Scheduled',
      message: `You are scheduled to work on ${holiday.name} (${holiday.date}) from ${shift.working_hours}. ${this.holidayShiftCredit(shift)} Holiday Work Credit awarded.`,
      type: 'system',
      read: false,
      created_at: new Date().toISOString(),
      link_tab: 'holidays',
    };
    this.notifications.unshift(notifItem);

    return shift;
  }

  public reviewHolidayShiftRequest(
    requestId: string,
    action: 'Approved' | 'Rejected',
    adminUser: UserProfile,
    adminNote?: string
  ): HolidayShiftRequest {
    const shift = this.holidayShifts.find((s) => s.id === requestId);
    if (!shift) {
      throw new Error('Holiday shift request not found.');
    }

    if (action === 'Rejected') this.assertCreditCanBeReversed([shift]);
    const previousStatus = shift.status;
    shift.status = action;
    shift.admin_note = adminNote || undefined;
    shift.updated_at = new Date().toISOString();

    const employee = this.getProfile(shift.employee_id);
    const employeeName = employee ? employee.full_name : shift.employee_name;

    if (action === 'Approved') {
      shift.approved_by = adminUser.id;
      shift.approved_by_name = adminUser.full_name;
      shift.approved_at = new Date().toISOString();

      // DUPLICATE CREDIT CHECK
      const existingCredit = this.outstandingHolidayCredit(shift.id);

      if (!existingCredit) {
        let creditBal = this.leaveBalances.find(
          (b) => b.employee_id === shift.employee_id && b.leave_type === 'Holiday Shift Credit'
        );
        if (!creditBal) {
          creditBal = {
            id: 'bal-hol-' + shift.employee_id,
            employee_id: shift.employee_id,
            leave_type: 'Holiday Shift Credit',
            allocated_days: 0,
            used_days: 0,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          };
          this.leaveBalances.push(creditBal);
        }

        creditBal.allocated_days += this.holidayShiftCredit(shift);
        creditBal.updated_at = new Date().toISOString();

        const currentRemaining = creditBal.allocated_days - creditBal.used_days;

        const creditTx: LeaveTransaction = {
          id: 'tx-hol-' + Math.random().toString(36).substring(2, 9),
          employee_id: shift.employee_id,
          employee_name: employeeName,
          leave_type: 'Holiday Shift Credit',
          amount: this.holidayShiftCredit(shift),
          balance_after: currentRemaining,
          transaction_type: 'holiday_credit',
          reference_type: 'holiday_shift',
          reference_id: shift.id,
          holiday_date: shift.holiday_date,
          holiday_name: shift.holiday_name,
          description: `Holiday shift credit awarded for working ${shift.holiday_name} (${shift.holiday_date})`,
          performed_by_id: adminUser.id,
          performed_by_name: adminUser.full_name,
          created_at: new Date().toISOString(),
        };
        this.leaveTransactions.unshift(creditTx);

      }

      this.logAudit({
        action: 'Holiday shift approved',
        user_id: adminUser.id,
        user_name: adminUser.full_name,
        user_role: adminUser.role,
        target_type: 'leave_request',
        target_id: shift.id,
        details: `Approved holiday shift for ${shift.employee_name} on ${shift.holiday_name} (${shift.holiday_date}). ${this.holidayShiftCredit(shift)} Holiday Work Credit awarded.`,
      });

      const approvedNotif: NotificationItem = {
        id: 'notif-' + Math.random().toString(36).substring(2, 9),
        user_id: shift.employee_id,
        title: 'Holiday Shift Approved',
        message: `Your shift request for ${shift.holiday_name} (${shift.holiday_date}) was approved by ${adminUser.full_name}. ${this.holidayShiftCredit(shift)} Holiday Work Credit has been added to your ledger.`,
        type: 'leave_approved',
        read: false,
        created_at: new Date().toISOString(),
        link_tab: 'leave',
      };
      this.notifications.unshift(approvedNotif);

    } else {

      // If previously approved, reverse credit
      if (previousStatus === 'Approved') {
        const creditTx = this.outstandingHolidayCredit(shift.id);
        if (creditTx) {
          const creditBal = this.leaveBalances.find(
            (b) => b.employee_id === shift.employee_id && b.leave_type === 'Holiday Shift Credit'
          );
          if (creditBal) {
            creditBal.allocated_days = creditBal.allocated_days - creditTx;
            creditBal.updated_at = new Date().toISOString();

          }

          const currentRemaining = creditBal ? creditBal.allocated_days - creditBal.used_days : 0;

          const revTx: LeaveTransaction = {
            id: 'tx-rev-' + Math.random().toString(36).substring(2, 9),
            employee_id: shift.employee_id,
            employee_name: employeeName,
            leave_type: 'Holiday Shift Credit',
            amount: -creditTx,
            balance_after: currentRemaining,
            transaction_type: 'holiday_credit_reversal',
            reference_type: 'holiday_shift',
            reference_id: shift.id,
            holiday_date: shift.holiday_date,
            holiday_name: shift.holiday_name,
            description: `Reversal of holiday shift credit due to rejection for ${shift.holiday_name} (${shift.holiday_date})`,
            performed_by_id: adminUser.id,
            performed_by_name: adminUser.full_name,
            created_at: new Date().toISOString(),
          };
          this.leaveTransactions.unshift(revTx);

        }
      }

      this.logAudit({
        action: 'Holiday shift rejected',
        user_id: adminUser.id,
        user_name: adminUser.full_name,
        user_role: adminUser.role,
        target_type: 'leave_request',
        target_id: shift.id,
        details: `Rejected holiday shift for ${shift.employee_name} on ${shift.holiday_name} (${shift.holiday_date}).${adminNote ? ` Reason: "${adminNote}"` : ''}`,
      });

      const rejectedNotif: NotificationItem = {
        id: 'notif-' + Math.random().toString(36).substring(2, 9),
        user_id: shift.employee_id,
        title: 'Holiday Shift Rejected',
        message: `Your shift request for ${shift.holiday_name} (${shift.holiday_date}) was rejected.${adminNote ? ` Note: "${adminNote}"` : ''}`,
        type: 'leave_rejected',
        read: false,
        created_at: new Date().toISOString(),
        link_tab: 'holidays',
      };
      this.notifications.unshift(rejectedNotif);

    }

    return shift;
  }

  public cancelHolidayShiftRequest(requestId: string, user: UserProfile): boolean {
    const shift = this.holidayShifts.find((s) => s.id === requestId);
    if (!shift) throw new Error('Shift request not found.');
    if (user.role !== 'admin' && shift.employee_id !== user.id) {
      throw new Error('Unauthorized to cancel this shift.');
    }

    this.assertCreditCanBeReversed([shift]);
    const wasApproved = shift.status === 'Approved';

    if (wasApproved) {
      const creditTx = this.outstandingHolidayCredit(shift.id);
      if (creditTx) {
        const creditBal = this.leaveBalances.find(
          (b) => b.employee_id === shift.employee_id && b.leave_type === 'Holiday Shift Credit'
        );
        if (creditBal) {
          creditBal.allocated_days = creditBal.allocated_days - creditTx;
          creditBal.updated_at = new Date().toISOString();

        }

        const currentRemaining = creditBal ? creditBal.allocated_days - creditBal.used_days : 0;

        const revTx: LeaveTransaction = {
          id: 'tx-rev-' + Math.random().toString(36).substring(2, 9),
          employee_id: shift.employee_id,
          employee_name: shift.employee_name,
          leave_type: 'Holiday Shift Credit',
          amount: -creditTx,
          balance_after: currentRemaining,
          transaction_type: 'holiday_credit_reversal',
          reference_type: 'holiday_shift',
          reference_id: shift.id,
          holiday_date: shift.holiday_date,
          holiday_name: shift.holiday_name,
          description: `Holiday shift credit reversal for cancelled shift on ${shift.holiday_name} (${shift.holiday_date})`,
          performed_by_id: user.id,
          performed_by_name: user.full_name,
          created_at: new Date().toISOString(),
        };
        this.leaveTransactions.unshift(revTx);

      }
    }

    this.logAudit({
      action: user.role === 'admin' ? 'Holiday shift deleted' : 'Holiday shift cancelled',
      user_id: user.id,
      user_name: user.full_name,
      user_role: user.role,
      target_type: 'leave_request',
      target_id: shift.id,
      details: `${user.role === 'admin' ? 'Permanently removed' : 'Cancelled'} holiday shift on ${shift.holiday_name} (${shift.holiday_date}) for ${shift.employee_name}.`,
    });

    if (user.role === 'admin') {
      const idx = this.holidayShifts.findIndex((s) => s.id === requestId);
      if (idx !== -1) {
        this.holidayShifts.splice(idx, 1);
      }
      this.deletedShiftIds.add(requestId);

    } else {
      shift.status = 'Cancelled';
      shift.updated_at = new Date().toISOString();

    }

    return true;
  }

  public resolveHolidayConflict(
    employeeId: string,
    holidayDate: string,
    resolution: 'keep_shift' | 'keep_leave',
    adminUser: UserProfile
  ) {
    const employee = this.getProfile(employeeId);
    if (!employee) throw new Error('Employee not found.');

    const shifts = this.holidayShifts.filter(
      (s) => s.employee_id === employeeId && s.holiday_date === holidayDate && s.status === 'Approved'
    );
    const leaves = this.leaveRequests.filter(
      (r) =>
        r.employee_id === employeeId &&
        r.status === 'Approved' &&
        r.start_date <= holidayDate &&
        r.end_date >= holidayDate
    );

    if (!['keep_shift', 'keep_leave'].includes(resolution)) throw new Error('Choose a valid conflict resolution.');
    if (resolution === 'keep_leave') this.assertCreditCanBeReversed(shifts);
    if (resolution === 'keep_shift') {
      // Cancel the approved leave on this date, restore deducted balance
      for (const l of leaves) {
        l.status = 'Rejected';
        l.admin_note = 'Cancelled by Admin in favor of approved holiday working shift.';
        l.reviewed_at = new Date().toISOString();
        l.reviewed_by = adminUser.id;
        l.reviewed_by_name = adminUser.full_name;

        // Restore balance
        const bal = this.leaveBalances.find(
          (b) => b.employee_id === employeeId && b.leave_type === l.leave_type
        );
        if (bal) {
          bal.used_days = Math.max(0, bal.used_days - l.total_days);
          bal.updated_at = new Date().toISOString();

        }

        const currentRem = bal ? bal.allocated_days - bal.used_days : 0;

        // Record reversal transaction
        const revTx: LeaveTransaction = {
          id: 'tx-rev-leave-' + Math.random().toString(36).substring(2, 9),
          employee_id: employeeId,
          employee_name: employee.full_name,
          leave_type: l.leave_type,
          amount: l.total_days,
          balance_after: currentRem,
          transaction_type: 'leave_reversal',
          reference_type: 'leave_request',
          reference_id: l.id,
          description: `Restored ${l.total_days} day(s) of ${l.leave_type} due to holiday conflict resolution (kept working shift)`,
          performed_by_id: adminUser.id,
          performed_by_name: adminUser.full_name,
          created_at: new Date().toISOString(),
        };
        this.leaveTransactions.unshift(revTx);

      }

      // Ensure shift has holiday credit
      for (const s of shifts) {

        const existingCredit = this.outstandingHolidayCredit(s.id);
        if (!existingCredit) {
          let creditBal = this.leaveBalances.find(
            (b) => b.employee_id === employeeId && b.leave_type === 'Holiday Shift Credit'
          );
          if (!creditBal) {
            creditBal = {
              id: 'bal-hol-' + employeeId,
              employee_id: employeeId,
              leave_type: 'Holiday Shift Credit',
              allocated_days: 0,
              used_days: 0,
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
            };
            this.leaveBalances.push(creditBal);
          }
          creditBal.allocated_days += this.holidayShiftCredit(s);
          creditBal.updated_at = new Date().toISOString();

          const creditTx: LeaveTransaction = {
            id: 'tx-hol-' + Math.random().toString(36).substring(2, 9),
            employee_id: employeeId,
            employee_name: employee.full_name,
            leave_type: 'Holiday Shift Credit',
            amount: this.holidayShiftCredit(s),
            balance_after: creditBal.allocated_days - creditBal.used_days,
            transaction_type: 'holiday_credit',
            reference_type: 'holiday_shift',
            reference_id: s.id,
            holiday_date: s.holiday_date,
            holiday_name: s.holiday_name,
            description: `Holiday shift credit awarded for working ${s.holiday_name} (${s.holiday_date})`,
            performed_by_id: adminUser.id,
            performed_by_name: adminUser.full_name,
            created_at: new Date().toISOString(),
          };
          this.leaveTransactions.unshift(creditTx);

        }
      }
    } else {
      // Keep leave: cancel shift and reverse any shift credit
      for (const s of shifts) {
        s.status = 'Cancelled';
        s.admin_note = 'Cancelled by Admin in favor of approved leave request.';
        s.updated_at = new Date().toISOString();

        const creditTx = this.outstandingHolidayCredit(s.id);
        if (creditTx) {
          const creditBal = this.leaveBalances.find(
            (b) => b.employee_id === employeeId && b.leave_type === 'Holiday Shift Credit'
          );
          if (creditBal) {
            creditBal.allocated_days = creditBal.allocated_days - creditTx;
            creditBal.updated_at = new Date().toISOString();

          }

          const rem = creditBal ? creditBal.allocated_days - creditBal.used_days : 0;

          const revTx: LeaveTransaction = {
            id: 'tx-rev-' + Math.random().toString(36).substring(2, 9),
            employee_id: employeeId,
            employee_name: employee.full_name,
            leave_type: 'Holiday Shift Credit',
            amount: -creditTx,
            balance_after: rem,
            transaction_type: 'holiday_credit_reversal',
            reference_type: 'holiday_shift',
            reference_id: s.id,
            holiday_date: s.holiday_date,
            holiday_name: s.holiday_name,
            description: `Holiday shift credit reversal due to conflict resolution (kept leave) on ${s.holiday_name} (${s.holiday_date})`,
            performed_by_id: adminUser.id,
            performed_by_name: adminUser.full_name,
            created_at: new Date().toISOString(),
          };
          this.leaveTransactions.unshift(revTx);

        }
      }
    }

    this.logAudit({
      action: 'Holiday conflict resolved',
      user_id: adminUser.id,
      user_name: adminUser.full_name,
      user_role: adminUser.role,
      target_type: 'leave_request',
      target_id: employeeId,
      details: `Resolved holiday conflict for ${employee.full_name} on ${holidayDate} by keeping ${resolution === 'keep_shift' ? 'Working Shift' : 'Leave'}.`,
    });

    const conflictNotif: NotificationItem = {
      id: 'notif-' + Math.random().toString(36).substring(2, 9),
      user_id: employeeId,
      title: 'Holiday Schedule Conflict Resolved',
      message: `Your schedule conflict for ${holidayDate} was resolved by Admin: ${resolution === 'keep_shift' ? 'Working Shift Approved' : 'Leave Approved'}.`,
      type: 'system',
      read: false,
      created_at: new Date().toISOString(),
      link_tab: resolution === 'keep_shift' ? 'holidays' : 'leave',
    };
    this.notifications.unshift(conflictNotif);

    return { success: true };
  }

  private assertCreditCanBeReversed(shifts: HolidayShiftRequest[]) {
    const totals = new Map<string, number>();
    for (const shift of shifts) totals.set(shift.employee_id, (totals.get(shift.employee_id) || 0) + this.outstandingHolidayCredit(shift.id));
    for (const [employee, amount] of totals) {
      const balance = this.leaveBalances.find(b => b.employee_id === employee && b.leave_type === 'Holiday Shift Credit');
      if (amount > 0 && (!balance || balance.allocated_days - balance.used_days < amount)) throw new Error('This holiday credit has already been used. Cancel the approved credit leave before reversing the shift.');
    }
  }

  private holidayShiftCredit(shift: HolidayShiftRequest): number {
    return this.companySettings.holiday_credit_rate * (shift.shift_days === 0.5 ? 0.5 : 1);
  }

  private outstandingHolidayCredit(shiftId: string): number {
    return this.leaveTransactions.filter(t => t.reference_id === shiftId && ['holiday_credit', 'holiday_credit_reversal'].includes(t.transaction_type)).reduce((sum, t) => sum + t.amount, 0);
  }

  public getLeaveAttachment(id: string, user: UserProfile) {
    const file = this.leaveAttachments.find(f => f.id === id);
    if (!file || (user.role !== 'admin' && file.employee_id !== user.id)) throw new Error('Attachment not found.');
    return {...decodeUpload(file.data), name: file.name};
  }

  // --- LEAVE TRANSACTIONS & MANUAL ADJUSTMENTS ---
  public getLeaveTransactions(employeeId?: string): LeaveTransaction[] {
    if (employeeId) {
      return this.leaveTransactions
        .filter((t) => t.employee_id === employeeId)
        .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
    }
    return [...this.leaveTransactions].sort(
      (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
    );
  }

  public manualBalanceAdjustment(
    employeeId: string,
    leaveType: LeaveType,
    amount: number,
    reason: string,
    adminUser: UserProfile
  ): { success: boolean; transaction: LeaveTransaction; balance: LeaveBalance } {
    const employee = this.getProfile(employeeId);
    if (!employee) throw new Error('Employee not found.');
    if (!Object.hasOwn(LEAVE_TYPE_CONFIGS, leaveType)) throw new Error('Select a valid leave type.');
    if (!reason || !reason.trim()) throw new Error('Please provide a reason for the manual balance adjustment.');
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount === 0) {
      throw new Error('Please enter a valid non-zero adjustment amount.');
    }

    let balance = this.leaveBalances.find(
      (b) => b.employee_id === employeeId && b.leave_type === leaveType
    );

    if (!balance) {
      balance = {
        id: 'bal-' + Math.random().toString(36).substring(2, 9),
        employee_id: employeeId,
        leave_type: leaveType,
        allocated_days: 0,
        used_days: 0,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      this.leaveBalances.push(balance);
    }

    const previousAllocation = balance.allocated_days;
    balance.allocated_days = Math.max(balance.used_days, balance.allocated_days + amount);
    amount = balance.allocated_days - previousAllocation;
    balance.updated_at = new Date().toISOString();

    const remaining = balance.allocated_days - balance.used_days;

    const transaction: LeaveTransaction = {
      id: 'tx-adj-' + Math.random().toString(36).substring(2, 9),
      employee_id: employeeId,
      employee_name: employee.full_name,
      leave_type: leaveType,
      amount: amount,
      balance_after: remaining,
      transaction_type: 'admin_adjustment',
      reference_type: 'admin_adjustment',
      description: `Manual adjustment by ${adminUser.full_name}: ${reason.trim()} (${amount >= 0 ? '+' : ''}${amount} days)`,
      performed_by_id: adminUser.id,
      performed_by_name: adminUser.full_name,
      created_at: new Date().toISOString(),
    };

    this.leaveTransactions.unshift(transaction);

    this.logAudit({
      action: 'Leave balance adjusted',
      user_id: adminUser.id,
      user_name: adminUser.full_name,
      user_role: adminUser.role,
      target_type: 'leave_balance',
      target_id: balance.id,
      details: `Adjusted ${leaveType} balance for ${employee.full_name} by ${amount >= 0 ? '+' : ''}${amount} days. Reason: "${reason.trim()}". New allocated balance: ${balance.allocated_days} days.`,
    });

    const notifItem: NotificationItem = {
      id: 'notif-' + Math.random().toString(36).substring(2, 9),
      user_id: employeeId,
      title: 'Leave Balance Adjusted',
      message: `Your ${leaveType} balance was adjusted by ${amount >= 0 ? '+' : ''}${amount} day(s) by ${adminUser.full_name}. Reason: ${reason.trim()}`,
      type: 'system',
      read: false,
      created_at: new Date().toISOString(),
      link_tab: 'leave',
    };
    this.notifications.unshift(notifItem);

    return { success: true, transaction, balance };
  }

  // Calculate full coverage metrics for a holiday
  public getHolidayStaffingCoverage(holidayId: string): HolidayStaffingCoverage {
    const holiday = this.holidays.find((h) => h.id === holidayId);
    if (!holiday) throw new Error('Holiday not found.');

    const holidayDate = holiday.date;
    const allEmployees = this.getAllEmployees().filter((e) => e.status === 'active');
    const totalEmployees = allEmployees.length;

    // Working: Approved holiday shifts only
    // Photos come with the list of active employees; a disabled person keeps theirs on the shift.
    const active = new Set(allEmployees.map(e => e.id));
    const holidayShifts = this.shiftsForHoliday(holiday).map(withoutPhoto).map(s => active.has(s.employee_id) ? s : { ...s, employee_avatar: this.getProfile(s.employee_id)?.avatar_url });
    const approvedShifts = holidayShifts.filter((s) => s.status === 'Approved');

    // Shifts on another holiday of the same date do not count here, but HR must see
    // them: working both would earn two holiday credits for one day.
    const ownShifts = new Set(holidayShifts.map(s => s.id));
    const otherShifts = this.holidayShifts.filter(s => s.holiday_date === holidayDate && !ownShifts.has(s.id));
    const otherShiftOf = (employeeId: string) => {
      const shift = (['Approved', 'Pending'] as const).map(status => otherShifts.find(s => s.employee_id === employeeId && s.status === status)).find(Boolean);
      if (!shift) return undefined;
      const other = this.holidays.find(h => h.id === shift.holiday_id);
      return `${shift.status === 'Approved' ? 'Working' : 'Asked to work'} ${other ? other.name + (other.country ? ` (${other.country})` : '') : shift.holiday_name || 'another holiday'} on the same day`;
    };

    // Leave: Approved leave requests covering this date
    const leaveOnDate = this.leaveRequests.filter((r) => r.start_date <= holidayDate && r.end_date >= holidayDate).map(withoutPhoto);
    const approvedLeaves = leaveOnDate.filter((r) => r.status === 'Approved');

    // Pending Shifts
    const pendingShifts = holidayShifts.filter((s) => s.status === 'Pending');

    // Pending Leaves
    const pendingLeaves = leaveOnDate.filter((r) => r.status === 'Pending');

    // Detect Conflicts (employees with both approved shift and approved leave on this holiday)
    const shiftEmpIds = new Set(approvedShifts.map((s) => s.employee_id));
    const leaveEmpIds = new Set(approvedLeaves.map((l) => l.employee_id));
    const conflictEmpIds = new Set([...shiftEmpIds].filter((id) => leaveEmpIds.has(id)));

    // Count Program Coordinators Working (Approved shifts by PCs, excluding conflicts if any)
    const pcsWorking = approvedShifts.filter((s) => s.is_pc);
    const pcsWorkingCount = pcsWorking.length;
    const pcsRequired = 2;

    const workingCount = approvedShifts.length;
    const leaveCount = approvedLeaves.length;
    const pendingShiftCount = pendingShifts.length;
    const pendingLeaveCount = pendingLeaves.length;
    const totalPendingCount = pendingShiftCount + pendingLeaveCount;

    // Unaccounted = total employees - (working + leave + pending shifts + pending leaves - overlapping)
    const accountedEmpIds = new Set<string>();
    approvedShifts.forEach((s) => accountedEmpIds.add(s.employee_id));
    approvedLeaves.forEach((l) => accountedEmpIds.add(l.employee_id));
    pendingShifts.forEach((s) => accountedEmpIds.add(s.employee_id));
    pendingLeaves.forEach((l) => accountedEmpIds.add(l.employee_id));

    const unaccountedCount = Math.max(0, totalEmployees - accountedEmpIds.size);

    // Coverage status
    let coverageStatus: 'Good' | 'PC Coverage Needed' | 'Understaffed' = 'Good';
    if (pcsWorkingCount < pcsRequired) {
      coverageStatus = 'PC Coverage Needed';
    } else if (workingCount < 4) {
      coverageStatus = 'Understaffed';
    }

    // Build all employee statuses list
    const allStatuses: HolidayEmployeeStatus[] = allEmployees.map((emp) => {
      const isPc = emp.is_pc;
      const approvedShift = approvedShifts.find((s) => s.employee_id === emp.id);
      const approvedLeave = approvedLeaves.find((l) => l.employee_id === emp.id);
      const pendingShift = pendingShifts.find((s) => s.employee_id === emp.id);
      const pendingLeave = pendingLeaves.find((l) => l.employee_id === emp.id);
      const rejectedShift = holidayShifts.find((s) => s.employee_id === emp.id && s.status === 'Rejected');
      const rejectedLeave = leaveOnDate.find((r) => r.employee_id === emp.id && r.status === 'Rejected');

      let status: any = 'No Request';
      let statusLabel = 'No Request';
      let details: string | undefined = undefined;

      if (approvedShift && approvedLeave) {
        status = 'Conflict';
        statusLabel = '⚠️ Conflict (Shift & Leave Approved)';
        details = `Approved shift (${approvedShift.working_hours}) and approved leave (${approvedLeave.leave_type}).`;
      } else if (approvedShift) {
        status = 'Working';
        statusLabel = '🟢 Working – Shift Approved';
        details = `${approvedShift.working_hours} • Approved by ${approvedShift.approved_by_name || 'HR Admin'}`;
      } else if (approvedLeave) {
        status = 'On Leave';
        statusLabel = '🔵 On Leave – Leave Approved';
        details = `${approvedLeave.leave_type} (${approvedLeave.start_date} to ${approvedLeave.end_date})`;
      } else if (pendingShift) {
        status = 'Holiday Shift Pending';
        statusLabel = '🟡 Holiday Shift Pending';
        details = `Requested hours: ${pendingShift.working_hours}`;
      } else if (pendingLeave) {
        status = 'Leave Pending';
        statusLabel = '🟡 Leave Pending';
        details = `${pendingLeave.leave_type} (${pendingLeave.start_date} to ${pendingLeave.end_date})`;
      } else if (rejectedShift || rejectedLeave) {
        status = 'Request Rejected';
        statusLabel = '🔴 Request Rejected';
        details = rejectedShift ? 'Shift request rejected' : 'Leave request rejected';
      }
      const otherShift = otherShiftOf(emp.id);

      return {
        employee_id: emp.id,
        employee_name: emp.full_name,
        employee_email: emp.email,
        department: emp.department,
        job_title: emp.job_title,
        is_pc: isPc,
        avatar_url: emp.avatar_url,
        status,
        status_label: statusLabel,
        details,
        ...(otherShift ? { other_shift: otherShift } : {}),
        shift_request: approvedShift || pendingShift || rejectedShift,
        leave_request: approvedLeave || pendingLeave || rejectedLeave,
      };
    });

    const onLeaveRecords = approvedLeaves.map((l) => {
      const emp = allEmployees.find((e) => e.id === l.employee_id);
      return {
        employee_id: l.employee_id,
        employee_name: l.employee_name,
        employee_email: l.employee_email,
        department: l.employee_department,
        avatar_url: this.getProfile(l.employee_id)?.avatar_url || '',
        job_title: emp?.job_title || 'Staff Member',
        is_pc: emp ? emp.is_pc : false,
        leave_request: l,
      };
    });

    const pendingLeaveRecords = pendingLeaves.map((l) => {
      const emp = allEmployees.find((e) => e.id === l.employee_id);
      return {
        employee_id: l.employee_id,
        employee_name: l.employee_name,
        employee_email: l.employee_email,
        department: l.employee_department,
        avatar_url: this.getProfile(l.employee_id)?.avatar_url || '',
        job_title: emp?.job_title || 'Staff Member',
        is_pc: emp ? emp.is_pc : false,
        leave_request: l,
      };
    });

    return {
      holiday,
      total_employees: totalEmployees,
      working_count: workingCount,
      leave_count: leaveCount,
      pending_leave_count: pendingLeaveCount,
      pending_shift_count: pendingShiftCount,
      total_pending_count: totalPendingCount,
      unaccounted_count: unaccountedCount,
      pcs_working_count: pcsWorkingCount,
      pcs_required: pcsRequired,
      coverage_status: coverageStatus,
      conflicts_count: conflictEmpIds.size,
      working_shifts: approvedShifts,
      on_leave_records: onLeaveRecords,
      pending_shifts: pendingShifts,
      pending_leaves: pendingLeaveRecords,
      all_employee_statuses: allStatuses,
    };
  }

  // --- CALENDAR EVENTS & ICAL SYNC FEED ---
  public getCalendarEvents(user: UserProfile) {
    const events: any[] = [];

    // Company Holidays
    for (const h of this.holidays) {
      if (!h.is_active) continue;
      if (user.role !== 'admin') {
        const isApplicable = holidayApplies(h, employeeCalendar(user).country, employeeCalendar(user).region);
        if (!isApplicable) continue;
      }

      events.push({
        id: h.id,
        title: `${h.name} (${h.country})`,
        date: h.date,
        type: 'holiday',
        description: h.description,
      });
    }

    // Approved leave for company visibility / Pending for admin & requester
    for (const r of this.leaveRequests) {
      if (
        r.status === 'Approved' ||
        (user.role === 'admin' && r.status === 'Pending') ||
        (r.employee_id === user.id && r.status === 'Pending')
      ) {
        const halfDayTag = r.is_half_day
          ? ` [Half-Day ${r.half_day_period === 'morning' ? 'AM' : 'PM'}]`
          : '';

        const isSelfOrAdmin = user.role === 'admin' || r.employee_id === user.id;
        const displayLeaveType = isSelfOrAdmin ? r.leave_type : 'Out of Office';
        const displayTitle = isSelfOrAdmin
          ? `${r.employee_name} (${r.leave_type}${halfDayTag})`
          : `${r.employee_name} (Out of Office${halfDayTag})`;

        events.push({
          id: r.id,
          title: displayTitle,
          date: r.start_date,
          end_date: r.end_date,
          total_days: r.total_days,
          working_dates: r.working_dates,
          is_half_day: r.is_half_day,
          half_day_period: r.half_day_period,
          type: r.status === 'Approved' ? 'approved_leave' : 'pending_leave',
          employee_name: r.employee_name,
          employee_department: r.employee_department,
          leave_type: displayLeaveType,
          status: r.status,
        });
      }
    }

    // Approved Holiday Shifts
    for (const s of this.holidayShifts) {
      if (s.status === 'Approved') {
        events.push({
          id: s.id,
          title: `Shift: ${s.employee_name} (${s.working_hours})`,
          date: s.holiday_date,
          type: 'holiday_shift',
          employee_name: s.employee_name,
          employee_department: s.employee_department,
          is_pc: s.is_pc,
          working_hours: s.working_hours,
        });
      }
    }

    return events;
  }

  // --- AUDIT LOGS ---
  public getAuditLogs(): AuditLog[] {
    return [...this.auditLogs].sort(
      (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
    );
  }

  private logAudit(entry: Omit<AuditLog, 'id' | 'timestamp'>) {
    const log: AuditLog = {
      id: 'log-' + Math.random().toString(36).substring(2, 9),
      ...entry,
      timestamp: new Date().toISOString(),
    };
    this.auditLogs.unshift(log);

  }

  // --- COMPANY ANNOUNCEMENTS ---
  private announcementActor(actor: UserProfile, admin = false): UserProfile {
    const current = this.users.find(u => u.id === actor.id)?.profile;
    if (!current || current.status !== 'active' || !['admin', 'employee'].includes(current.role) || (admin && current.role !== 'admin')) throw new AnnouncementError('Access denied.', 403);
    return current;
  }

  private announcementView(a: Announcement, actor: UserProfile): AnnouncementView {
    const receipt = this.announcementReceipts.find(r => r.announcement_id === a.id && r.user_id === actor.id && r.revision === a.revision);
    return structuredClone({ ...a, read_at: receipt?.read_at || null, acknowledged_at: receipt?.acknowledged_at || null });
  }

  public getAnnouncements(actor: UserProfile, manage = false): AnnouncementView[] {
    const user = this.announcementActor(actor, manage);
    return this.announcements.filter(a => manage || announcementVisible(a, user))
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || (b.published_at || b.updated_at).localeCompare(a.published_at || a.updated_at))
      .map(a => this.announcementView(a, user));
  }

  public previewAnnouncementAudience(actor: UserProfile, input: { departments?: unknown; countries?: unknown }): { count: number } {
    this.announcementActor(actor, true);
    const audience = validateAnnouncement({ title: 'Audience preview', message: 'Preview', category: 'Company news',
      departments: input.departments, countries: input.countries, pinned: false, requires_acknowledgment: false, expires_at: null, status: 'draft' });
    return { count: this.users.filter(u => announcementAudience(audience, u.profile)).length };
  }

  public saveAnnouncement(actor: UserProfile, input: unknown, id?: string, expectedRevision?: unknown): AnnouncementView {
    const user = this.announcementActor(actor, true);
    const current = id ? this.announcements.find(a => a.id === id) : undefined;
    if (id && !current) throw new AnnouncementError('Announcement not found.', 404);
    if (current && current.revision !== expectedRevision) throw new AnnouncementError('This announcement changed. Refresh and reopen it before editing.', 409);
    if (current?.status === 'archived') throw new AnnouncementError('Archived announcements cannot be edited. Create a new announcement.');
    const { image_upload, ...data } = validateAnnouncement(input);
    if (current?.status === 'published' && data.status === 'draft') throw new AnnouncementError('Archive a published announcement to remove it from employee view.');
    let image = image_upload === null ? null : current?.image || null;
    const image_alt = data.image_alt ?? current?.image_alt ?? '';
    if ((image_upload || image) && !image_alt) throw new AnnouncementError('Add a short image description for employees using screen readers.');
    if (image_upload) image = { id: crypto.randomUUID(), name: image_upload.name, mime_type: decodeAnnouncementImage(image_upload.data).mime };
    const now = new Date().toISOString();
    const next: Announcement = { ...data, image, image_alt: image ? image_alt : '', id: current?.id || 'announcement-' + crypto.randomUUID(),
      author_id: current?.author_id || user.id, author_name: current?.author_name || user.full_name,
      created_at: current?.created_at || now, updated_at: now, published_at: data.status === 'published' ? now : null,
      revision: (current?.revision || 0) + 1 };
    if (image_upload && image) this.announcementImages.push({ id: image.id, data: image_upload.data });
    if (current?.image && current.image.id !== image?.id) this.announcementImages = this.announcementImages.filter(i => i.id !== current.image!.id);
    if (current) this.announcements[this.announcements.indexOf(current)] = next;
    else this.announcements.push(next);
    // Replace obsolete notifications, including those for an audience that changed.
    this.notifications = this.notifications.filter(n => n.announcement_id !== next.id);
    if (next.status === 'published') {
      for (const recipient of this.users.map(u => u.profile).filter(u => announcementAudience(next, u))) {
        this.notifications.unshift({ id: 'notif-' + crypto.randomUUID(), user_id: recipient.id,
          title: current?.status === 'published' ? 'Company announcement updated' : 'New company announcement',
          message: next.requires_acknowledgment ? 'A company update requires your acknowledgment. Open Announcements to read it.' : 'A company update is available. Open Announcements to read it.',
          type: 'system', read: false, created_at: now, link_tab: 'announcements', announcement_id: next.id, announcement_revision: next.revision });
      }
    }
    this.logAudit({ action: next.status === 'published' ? 'Publish Announcement' : 'Save Announcement Draft', user_id: user.id, user_name: user.full_name, user_role: user.role,
      target_type: 'announcement', target_id: next.id, details: `Saved announcement revision ${next.revision}.` });
    return this.announcementView(next, user);
  }

  public getAnnouncementImage(actor: UserProfile, id: string, imageId: string) {
    const user = this.announcementActor(actor);
    const announcement = this.announcements.find(a => a.id === id && a.image?.id === imageId);
    if (!announcement || (user.role !== 'admin' && !announcementVisible(announcement, user))) throw new AnnouncementError('Image not available.', 404);
    const image = this.announcementImages.find(i => i.id === imageId);
    if (!image?.data) throw new AnnouncementError('Image not available.', 404);
    return { ...decodeAnnouncementImage(image.data), name: announcement.image!.name };
  }

  public archiveAnnouncement(actor: UserProfile, id: string, expectedRevision: unknown): AnnouncementView {
    const user = this.announcementActor(actor, true);
    const a = this.announcements.find(a => a.id === id);
    if (!a) throw new AnnouncementError('Announcement not found.', 404);
    if (a.revision !== expectedRevision) throw new AnnouncementError('This announcement changed. Refresh before archiving.', 409);
    if (a.status !== 'archived') {
      a.status = 'archived'; a.updated_at = new Date().toISOString();
      this.notifications = this.notifications.filter(n => n.announcement_id !== id);
      this.logAudit({ action: 'Archive Announcement', user_id: user.id, user_name: user.full_name, user_role: user.role, target_type: 'announcement', target_id: id, details: 'Announcement archived.' });
    }
    return this.announcementView(a, user);
  }

  public readAnnouncement(actor: UserProfile, id: string, revision: unknown, acknowledge = false): AnnouncementView {
    const user = this.announcementActor(actor);
    const a = this.announcements.find(a => a.id === id && announcementVisible(a, user));
    if (!a) throw new AnnouncementError('Announcement not available.', 404);
    if (a.revision !== revision) throw new AnnouncementError('This announcement changed. Refresh and read the latest version.', 409);
    let receipt = this.announcementReceipts.find(r => r.announcement_id === id && r.user_id === user.id);
    if (acknowledge && (!a.requires_acknowledgment || !receipt || receipt.revision !== a.revision)) throw new AnnouncementError('Open the current announcement before acknowledging it.');
    if (!receipt) {
      receipt = { id: crypto.randomUUID(), announcement_id: id, user_id: user.id, revision: a.revision, read_at: new Date().toISOString(), acknowledged_at: null };
      this.announcementReceipts.push(receipt);
    } else if (receipt.revision !== a.revision) {
      receipt.revision = a.revision; receipt.read_at = new Date().toISOString(); receipt.acknowledged_at = null;
    }
    if (acknowledge && !receipt.acknowledged_at) {
      receipt.acknowledged_at = new Date().toISOString();
      this.logAudit({ action: 'Acknowledge Announcement', user_id: user.id, user_name: user.full_name, user_role: user.role, target_type: 'announcement', target_id: id, details: `Acknowledged revision ${a.revision}.` });
    }
    this.notifications.filter(n => n.announcement_id === id && n.user_id === user.id).forEach(n => { n.read = true; });
    return this.announcementView(a, user);
  }

  public announcementReport(actor: UserProfile, id: string): AnnouncementReport {
    this.announcementActor(actor, true);
    const a = this.announcements.find(a => a.id === id);
    if (!a) throw new AnnouncementError('Announcement not found.', 404);
    return { revision: a.revision, recipients: this.users.map(u => u.profile).filter(u => announcementAudience(a, u)).map(user => {
      const receipt = this.announcementReceipts.find(r => r.announcement_id === id && r.user_id === user.id && r.revision === a.revision);
      return { user_id: user.id, name: user.full_name, department: user.department, read_at: receipt?.read_at || null, acknowledged_at: receipt?.acknowledged_at || null };
    }) };
  }

  // --- NOTIFICATIONS ---
  public getNotifications(userId: string): NotificationItem[] {
    const actor = this.users.find(u => u.id === userId)?.profile;
    const onboarding = actor && actor.status === 'active' ? this.onboarding(actor) : null;
    onboarding?.reminders();
    return this.notifications
      .filter(n => !n.onboarding_id || Boolean(onboarding?.canSeeNotification(n)))
      .filter((n) => n.user_id === userId && (!n.announcement_id || this.announcements.some(a => {
        const user = this.users.find(u => u.id === userId)?.profile;
        return user && a.id === n.announcement_id && a.revision === n.announcement_revision && announcementVisible(a, user);
      })))
      .map((n) => ({
        ...n,
        link_tab:
          n.link_tab === 'requests'
            ? 'leave-requests'
            : n.link_tab === 'history'
            ? 'leave'
            : n.link_tab,
      }))
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  }

  public markNotificationRead(notifId: string, userId: string) {
    const notif = this.notifications.find((n) => n.id === notifId && n.user_id === userId);
    if (notif) {
      notif.read = true;

    }
  }

  public markAllNotificationsRead(userId: string) {
    let changed = false;
    for (const n of this.notifications) {
      if (n.user_id === userId) {
        n.read = true;

        changed = true;
      }
    }
    if (changed) {

    }
  }

  public deleteNotification(notifId: string, userId: string): boolean {
    const idx = this.notifications.findIndex((n) => n.id === notifId && n.user_id === userId);
    if (idx !== -1) {
      this.notifications.splice(idx, 1);

      return true;
    }
    return false;
  }

  public clearNotifications(userId: string): boolean {
    const removed = this.notifications.filter((n) => n.user_id === userId);
    this.notifications = this.notifications.filter((n) => n.user_id !== userId);
    for (const n of removed) {

    }

    return true;
  }

  // --- EMPLOYEE DOCUMENTS (Admin Only) ---
  public listDocuments(actor: UserProfile, all = false, employeeId?: string): EmployeeDocument[] {
    const current = this.announcementActor(actor, all || Boolean(employeeId && employeeId !== actor.id));
    return this.employeeDocuments.filter(d => all || d.employee_id === (employeeId || current.id))
      .sort((a, b) => b.uploaded_at.localeCompare(a.uploaded_at)).map(({ file_data, ...doc }) => ({ ...doc,
        file_available: doc.file_available ?? Boolean(file_data), mime_type: doc.mime_type || file_data?.match(/^data:([^;]+);/)?.[1],
        ...((doc.file_available ?? Boolean(file_data)) ? { file_url: `/api/documents/${encodeURIComponent(doc.id)}/file` } : {}) }));
  }
  public documentFile(actor: UserProfile, id: string): EmployeeDocument {
    const user = this.announcementActor(actor);
    const doc = this.employeeDocuments.find(d => d.id === id && (user.role === 'admin' || d.employee_id === user.id));
    if (!doc?.file_data) throw new AnnouncementError('Original file unavailable. Contact HR.', 404);
    return doc;
  }

  public getEmployeeDocuments(employeeId: string): EmployeeDocument[] {
    return this.employeeDocuments
      .filter((d) => d.employee_id === employeeId)
      .sort((a, b) => new Date(b.uploaded_at).getTime() - new Date(a.uploaded_at).getTime());
  }

  // --- HR POLICIES ---
  // Every signed-in employee can read the policies; only HR administrators change them.
  private policyActor(actor: UserProfile, admin = false): UserProfile {
    const current = this.users.find(u => u.id === actor.id)?.profile;
    if (!current || current.status !== 'active' || !['admin', 'employee'].includes(current.role)) throw new PolicyError('Access denied.', 403);
    if (admin && current.role !== 'admin') throw new PolicyError('Only HR administrators can change HR policies.', 403);
    return current;
  }
  private policyById(id: string): HrPolicy {
    const policy = this.hrPolicies.find(p => p.id === id);
    if (!policy) throw new PolicyError('This policy is no longer available.', 404);
    return policy;
  }
  private uniquePolicyTitle(title: string, exceptId?: string) {
    if (this.hrPolicies.some(p => p.id !== exceptId && p.title.toLowerCase() === title.toLowerCase())) {
      throw new PolicyError(`A policy called "${title}" already exists. Replace its file instead, or choose another title.`, 409);
    }
  }
  private notifyPolicy(actor: UserProfile, policy: HrPolicy, updated: boolean) {
    const now = new Date().toISOString();
    for (const u of this.users) {
      if (u.id === actor.id || u.profile.status !== 'active') continue;
      this.notifications.unshift({ id: 'notif-' + crypto.randomUUID(), user_id: u.id, type: 'system', read: false, created_at: now, link_tab: 'policies',
        title: updated ? 'HR policy updated' : 'New HR policy', message: `"${policy.title}" ${updated ? 'has a new version' : 'is now available'} in HR Policies.` });
    }
  }
  /** Checked before any file is stored, so a refused upload leaves nothing behind. */
  public assertPolicyUpload(actor: UserProfile, title?: unknown, replaceId?: string) {
    this.policyActor(actor, true);
    if (replaceId) this.policyById(replaceId);
    else this.uniquePolicyTitle(policyTitle(title));
  }
  public listPolicies(actor: UserProfile): HrPolicy[] {
    this.policyActor(actor);
    return [...this.hrPolicies]
      .sort((a, b) => a.title.localeCompare(b.title, 'en', { numeric: true, sensitivity: 'base' }))
      .map(p => ({ ...p, file_url: policyFileUrl(p) }));
  }
  public policyFile(actor: UserProfile, id: string): HrPolicy {
    this.policyActor(actor);
    return { ...this.policyById(id) };
  }
  public addPolicy(actor: UserProfile, input: { title: unknown; file_name: unknown; file: StoredPolicyFile; notify?: boolean }): HrPolicy {
    const admin = this.policyActor(actor, true);
    const title = policyTitle(input.title);
    this.uniquePolicyTitle(title);
    if (this.hrPolicies.length >= 300) throw new PolicyError('HR Policies is full (300 documents). Remove an old policy first.');
    const now = new Date().toISOString();
    const policy: HrPolicy = { id: 'policy-' + crypto.randomUUID(), title, file_name: cleanPolicyFileName(input.file_name, title), ...input.file,
      uploaded_at: now, updated_at: now, updated_by: admin.id, updated_by_name: admin.full_name };
    this.hrPolicies.push(policy);
    this.logAudit({ action: 'HR policy published', user_id: admin.id, user_name: admin.full_name, user_role: admin.role, target_type: 'hr_policy', target_id: policy.id,
      details: `Published "${title}" (${policy.file_name}).` });
    if (input.notify) this.notifyPolicy(admin, policy, false);
    return { ...policy };
  }
  /** Points the policy at a newly stored file. Returns the previous file so the caller can delete it after commit. */
  public replacePolicyFile(actor: UserProfile, id: string, input: { file_name: unknown; file: StoredPolicyFile; notify?: boolean }): { policy: HrPolicy; previous: StoredPolicyFile } {
    const admin = this.policyActor(actor, true);
    const policy = this.policyById(id);
    const previous = { file_id: policy.file_id, file_size: policy.file_size, sha256: policy.sha256, chunk_count: policy.chunk_count };
    Object.assign(policy, input.file, { file_name: cleanPolicyFileName(input.file_name, policy.title), updated_at: new Date().toISOString(), updated_by: admin.id, updated_by_name: admin.full_name });
    this.logAudit({ action: 'HR policy file replaced', user_id: admin.id, user_name: admin.full_name, user_role: admin.role, target_type: 'hr_policy', target_id: policy.id,
      details: `Uploaded a new version of "${policy.title}" (${policy.file_name}).` });
    if (input.notify) this.notifyPolicy(admin, policy, true);
    return { policy: { ...policy }, previous };
  }
  public renamePolicy(actor: UserProfile, id: string, rawTitle: unknown): HrPolicy {
    const admin = this.policyActor(actor, true);
    const policy = this.policyById(id);
    const title = policyTitle(rawTitle);
    if (title === policy.title) return { ...policy };
    this.uniquePolicyTitle(title, id);
    const before = policy.title;
    Object.assign(policy, { title, updated_at: new Date().toISOString(), updated_by: admin.id, updated_by_name: admin.full_name });
    this.logAudit({ action: 'HR policy renamed', user_id: admin.id, user_name: admin.full_name, user_role: admin.role, target_type: 'hr_policy', target_id: policy.id,
      details: `Renamed "${before}" to "${title}".` });
    return { ...policy };
  }
  public removePolicy(actor: UserProfile, id: string): HrPolicy {
    const admin = this.policyActor(actor, true);
    const policy = this.policyById(id);
    this.hrPolicies = this.hrPolicies.filter(p => p.id !== id);
    this.logAudit({ action: 'HR policy deleted', user_id: admin.id, user_name: admin.full_name, user_role: admin.role, target_type: 'hr_policy', target_id: policy.id,
      details: `Deleted "${policy.title}" (${policy.file_name}).` });
    return { ...policy };
  }

  public addEmployeeDocument(doc: {
    employee_id: string;
    name: string;
    category: EmployeeDocument['category'];
    file_size: string;
    file_data?: string;
    uploaded_by_name: string;
  }, adminUser?: UserProfile): EmployeeDocument {
    const newDoc: EmployeeDocument = {
      id: 'doc_' + Math.random().toString(36).substring(2, 11),
      employee_id: doc.employee_id,
      name: doc.name,
      category: doc.category,
      file_size: doc.file_size,
      file_data: doc.file_data,
      file_available: Boolean(doc.file_data),
      mime_type: doc.file_data?.match(/^data:([^;]+);/)?.[1],
      uploaded_at: new Date().toISOString(),
      uploaded_by_name: doc.uploaded_by_name,
    };
    this.employeeDocuments.unshift(newDoc);
    if (adminUser) {
      const employee = this.getProfile(doc.employee_id);
      this.logAudit({ action: 'Employee document uploaded', user_id: adminUser.id, user_name: adminUser.full_name, user_role: adminUser.role,
        target_type: 'employee_document', target_id: newDoc.id, details: `Uploaded ${newDoc.category} document "${newDoc.name}" (${newDoc.file_size}) for ${employee?.full_name || doc.employee_id}.` });
    }

    return newDoc;
  }

  public deleteEmployeeDocument(employeeId: string, docId: string, adminUser?: UserProfile): boolean {
    const prevLen = this.employeeDocuments.length;
    const removed = this.employeeDocuments.find(d => d.id === docId && d.employee_id === employeeId);
    this.employeeDocuments = this.employeeDocuments.filter(
      (d) => !(d.id === docId && d.employee_id === employeeId)
    );
    if (this.employeeDocuments.length < prevLen) {
      if (adminUser && removed) {
        const employee = this.getProfile(employeeId);
        this.logAudit({ action: 'Employee document deleted', user_id: adminUser.id, user_name: adminUser.full_name, user_role: adminUser.role,
          target_type: 'employee_document', target_id: docId, details: `Deleted ${removed.category} document "${removed.name}" for ${employee?.full_name || employeeId}.` });
      }

      return true;
    }
    return false;
  }

  private companySettings: Record<string, any> = {
    company_name: 'GO Destinations Ltd.',
    timezone: 'Asia/Singapore (GMT+8)',
    working_hours: '09:00 - 18:00',
    workweek: 'Monday to Friday',
    annual_leave_default: 20,
    sick_leave_default: 10,
    casual_leave_default: 5,
    holiday_credit_rate: 1.0,
    require_medical_cert_days: 2,
    email_notifications_enabled: false,
    browser_notifications_enabled: true,
    leave_approval_digest: 'daily',
    supabase_configured: false,
    updated_at: new Date().toISOString(),
  };

  public getCompanySettings(): Record<string, any> {
    return { ...this.companySettings, email_notifications_enabled: false };
  }

  public updateCompanySettings(updates: Record<string, any>, adminUser?: UserProfile): Record<string, any> {
    if (!updates || typeof updates !== 'object' || Array.isArray(updates)) throw new Error('Invalid settings.');
    // Only existing settings can be changed; unknown keys are ignored rather than
    // stored in the shared metadata document. Values keep their existing types.
    updates = Object.fromEntries(Object.entries(updates).filter(([key]) => key !== 'updated_at' && Object.hasOwn(this.companySettings, key)));
    for (const [key, value] of Object.entries(updates)) {
      const current = this.companySettings[key];
      if (['string', 'number', 'boolean'].includes(typeof current) && typeof value !== typeof current) throw new Error(`Invalid value for setting: ${key}.`);
      if (typeof value === 'string' && value.length > 500) throw new Error(`Setting ${key} must be 500 characters or fewer.`);
    }
    if ('workweek' in updates) workingDays('2026-01-01', '2026-01-01', [], undefined, undefined, updates.workweek);
    const previous = { ...this.companySettings };
    for (const key of ['annual_leave_default', 'sick_leave_default', 'casual_leave_default', 'holiday_credit_rate', 'require_medical_cert_days']) {
      if (key in updates && (typeof updates[key] !== 'number' || !Number.isFinite(updates[key]) || updates[key] < 0 || updates[key] > 366)) throw new Error('Enter a valid policy value between 0 and 366.');
    }
    this.companySettings = {
      ...this.companySettings,
      ...updates,
      email_notifications_enabled: false,
      updated_at: new Date().toISOString(),
    };
    const changed = Object.keys(updates).filter(key => JSON.stringify(previous[key]) !== JSON.stringify(this.companySettings[key]));
    if (adminUser && changed.length) {
      this.logAudit({ action: 'Company settings updated', user_id: adminUser.id, user_name: adminUser.full_name, user_role: adminUser.role,
        target_type: 'settings', target_id: 'company', details: 'Changed ' + changed.map(key => `${key}: ${JSON.stringify(previous[key])} → ${JSON.stringify(this.companySettings[key])}`).join('; ') + '.' });
    }

    return { ...this.companySettings, email_notifications_enabled: false };
  }
}

export const db = new Proxy({} as HRDatabase, {
  get(_target, key) {
    const instance = currentDatabase();
    const value = (instance as any)[key];
    return typeof value === 'function' ? value.bind(instance) : value;
  },
});
