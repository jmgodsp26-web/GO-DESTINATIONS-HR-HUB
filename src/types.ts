export {
  type DepartmentName,
  type LeaveType,
  OFFICIAL_DEPARTMENTS,
  OFFICIAL_LEAVE_TYPES,
  DEPARTMENT_MASTER_DATA,
  LEAVE_TYPE_MASTER_DATA,
  LEAVE_TYPE_CONFIGS,
  isPaidLeaveType,
  getLeaveTypeConfig,
  getActiveDepartments,
  getActiveLeaveTypes,
} from './constants/masterData';

import type { LeaveType, DepartmentName } from './constants/masterData';

export type UserRole = 'employee' | 'admin';

export type EmployeeStatus = 'active' | 'disabled';

export type LeaveStatus = 'Pending' | 'Approved' | 'Rejected' | 'Cancelled';

export type LeaveTransactionType =
  | 'initial_allocation'
  | 'leave_deduction'
  | 'leave_reversal'
  | 'holiday_credit'
  | 'holiday_credit_reversal'
  | 'admin_adjustment'
  | 'manual_adjustment';

export interface LeaveTransaction {
  id: string;
  employee_id: string;
  employee_name?: string;
  leave_type: LeaveType;
  amount: number; // Positive (credit/allocation) or Negative (deduction/reversal)
  balance_after: number;
  transaction_type: LeaveTransactionType;
  reference_type?: 'leave_request' | 'holiday_shift' | 'admin_adjustment' | 'initial_allocation';
  reference_id?: string; // Connected directly to Leave Request ID or Holiday Shift ID
  holiday_date?: string;
  holiday_name?: string;
  description: string;
  notes?: string;
  performed_by_id?: string;
  performed_by_name?: string;
  created_by_name?: string;
  created_at: string;
  timestamp?: string;
}

export interface UserProfile {
  work_schedule?: import('./types/workSchedule').WorkSchedule;
  id: string;
  user_id: string;
  employee_id: string;
  full_name: string;
  email: string;
  phone: string;
  personal_email?: string;
  personal_phone?: string;
  /** Home address. Private: only HR and the employee can see it. */
  home_address?: string;
  emergency_contact_name?: string;
  emergency_contact_phone?: string;
  emergency_contact_relationship?: string;
  department: string;
  job_title: string;
  country: string;
  holiday_calendar?: string;
  holiday_region?: string;
  region?: string;
  timezone?: string;
  date_joined: string;
  hire_date?: string;
  date_of_birth?: string;
  birthday?: string;
  avatar_url: string;
  role: UserRole;
  status: EmployeeStatus;
  /** Stored: HR's choice (true/false) or absent for automatic. In employee lists: the effective value. */
  is_pc?: boolean;
  /** HR's choice in employee lists: true, false, or null when department and job title decide. */
  is_pc_override?: boolean | null;
  created_at: string;
  updated_at: string;
}

/**
 * An employee as listed for screens that show no photos. The photo is left out,
 * not empty: such a record must never be saved back as if the photo was removed.
 */
export type EmployeeEntry = Omit<UserProfile, 'avatar_url'>;

/** An emergency or medical allowance an employee can still use. */
export interface CaseByCaseAllowance {
  balance_id: string;
  employee_id: string;
  employee_name: string;
  leave_type: LeaveType;
  allocated_days: number;
  used_days: number;
}
export interface CaseByCaseAllowances {
  rows: CaseByCaseAllowance[];
  /** Pending requests for these leave types; they need days assigned before approval. */
  pending_requests: number;
}
export interface CaseByCaseReset { balances: number; employees: number; days: number; }

export interface LeaveBalance {
  id: string;
  employee_id: string;
  leave_type: LeaveType;
  allocated_days: number;
  used_days: number;
  created_at: string;
  updated_at: string;
}

export type HalfDayPeriod = 'morning' | 'afternoon';

export interface LeaveRequest {
  /** Charged dates frozen at submission; used to detect later schedule changes. */
  working_dates?: string[];
  schedule_changed?: boolean;
  id: string;
  employee_id: string;
  employee_name: string;
  employee_email: string;
  employee_department: string;
  /** Only on older records, and never sent to the browser. Screens show the employee's current photo. */
  employee_avatar?: string;
  leave_type: LeaveType;
  start_date: string;
  end_date: string;
  total_days: number;
  is_half_day?: boolean;
  half_day_period?: HalfDayPeriod;
  reason: string;
  attachment_name?: string;
  attachment_url?: string;
  status: LeaveStatus;
  admin_note?: string;
  submitted_at: string;
  updated_at?: string;
  reviewed_at?: string;
  reviewed_by?: string;
  reviewed_by_name?: string;
  cancelled_at?: string;
  cancelled_by?: string;
  cancelled_by_name?: string;
  cancellation_reason?: string;
}

export type HolidayType = 'Public Holiday' | 'Company Holiday' | 'Regional Holiday' | 'Observance';
export type HolidayScope = 'Country-specific' | 'Company-wide';

export interface Holiday {
  id: string;
  name: string;
  date: string;
  country: string;
  region?: string;
  holiday_type: HolidayType;
  scope: HolidayScope;
  description?: string;
  is_active: boolean;
  created_by?: string;
  created_at: string;
  updated_at: string;
}

export type HolidayShiftStatus = 'Pending' | 'Approved' | 'Rejected' | 'Cancelled';

export interface HolidayShiftRequest {
  id: string;
  employee_id: string;
  employee_name: string;
  employee_email: string;
  employee_department: string;
  /** Only on older records, and never sent to the browser. Screens show the employee's current photo. */
  employee_avatar?: string;
  job_title: string;
  is_pc: boolean;
  holiday_id: string;
  holiday_name: string;
  holiday_date: string;
  working_hours: string; // e.g., '9:00 AM – 5:00 PM'
  shift_days?: 0.5 | 1; // Legacy requests without a duration count as full days.
  reason?: string;
  status: HolidayShiftStatus;
  admin_note?: string;
  approved_by?: string;
  approved_by_name?: string;
  approved_at?: string;
  created_at: string;
  updated_at: string;
}

export type HolidayCoverageStatus = 'Good' | 'PC Coverage Needed' | 'Understaffed';

export type EmployeeHolidayStatusType =
  | 'Working'
  | 'On Leave'
  | 'Holiday Shift Pending'
  | 'Leave Pending'
  | 'No Request'
  | 'Request Rejected'
  | 'Conflict';

export interface HolidayEmployeeStatus {
  employee_id: string;
  employee_name: string;
  employee_email: string;
  department: string;
  job_title: string;
  is_pc: boolean;
  avatar_url: string;
  status: EmployeeHolidayStatusType;
  status_label: string;
  details?: string;
  /** HR only: a shift this person has on another holiday of the same date. */
  other_shift?: string;
  shift_request?: HolidayShiftRequest;
  leave_request?: LeaveRequest;
}

export interface HolidayStaffingCoverage {
  holiday: Holiday;
  total_employees: number;
  working_count: number;
  leave_count: number;
  pending_leave_count: number;
  pending_shift_count: number;
  total_pending_count: number;
  unaccounted_count: number;
  pcs_working_count: number;
  pcs_required: number;
  coverage_status: HolidayCoverageStatus;
  conflicts_count: number;
  working_shifts: HolidayShiftRequest[];
  on_leave_records: { employee_id: string; employee_name: string; employee_email: string; department: string; avatar_url: string; job_title: string; is_pc: boolean; leave_request: LeaveRequest }[];
  pending_shifts: HolidayShiftRequest[];
  pending_leaves: { employee_id: string; employee_name: string; employee_email: string; department: string; avatar_url: string; job_title: string; is_pc: boolean; leave_request: LeaveRequest }[];
  all_employee_statuses: HolidayEmployeeStatus[];
  /** Set on lists of holidays: counts only, with the people left out. Open one holiday for its team. */
  summary_only?: boolean;
}

export interface AuditLog {
  id: string;
  action: string;
  user_id: string;
  user_name: string;
  user_role: UserRole;
  target_type: 'employee' | 'leave_request' | 'holiday' | 'leave_balance' | 'security' | 'announcement' | 'onboarding' | 'settings' | 'employee_document' | 'hr_policy';
  target_id: string;
  details: string;
  timestamp: string;
}

export interface NotificationItem {
  id: string;
  user_id: string;
  title: string;
  message: string;
  type: 'leave_approved' | 'leave_rejected' | 'new_request' | 'system' | 'holiday';
  read: boolean;
  created_at: string;
  link_tab?: string;
  request_id?: string;
  announcement_id?: string;
  announcement_revision?: number;
  onboarding_id?: string;
  onboarding_task_id?: string;
}

export const ANNOUNCEMENT_CATEGORIES = ['Company news', 'HR reminder', 'Policy update', 'Event'] as const;
export interface AnnouncementInput {
  image_upload?: { data: string; name: string } | null;
  image_alt?: string;
  title: string;
  message: string;
  category: typeof ANNOUNCEMENT_CATEGORIES[number];
  departments: string[];
  countries: string[];
  pinned: boolean;
  requires_acknowledgment: boolean;
  expires_at: string | null;
  status: 'draft' | 'published';
}
export interface Announcement extends Omit<AnnouncementInput, 'status' | 'image_upload'> {
  image?: { id: string; name: string; mime_type: string } | null;
  id: string;
  status: 'draft' | 'published' | 'archived';
  author_id: string;
  author_name: string;
  created_at: string;
  updated_at: string;
  published_at: string | null;
  revision: number;
}
export interface AnnouncementReceipt {
  id: string;
  announcement_id: string;
  user_id: string;
  revision: number;
  read_at: string;
  acknowledged_at: string | null;
}
export interface AnnouncementView extends Announcement {
  read_at: string | null;
  acknowledged_at: string | null;
}
export interface AnnouncementReport {
  revision: number;
  recipients: { user_id: string; name: string; department: string; read_at: string | null; acknowledged_at: string | null }[];
}

export interface CalendarEvent {
  working_dates?: string[];
  id: string;
  title: string;
  date: string;
  end_date?: string;
  type: 'holiday' | 'approved_leave' | 'pending_leave' | 'holiday_shift';
  employee_name?: string;
  department?: string;
  employee_department?: string;
  description?: string;
  leave_type?: LeaveType;
  total_days?: number;
  is_half_day?: boolean;
  half_day_period?: HalfDayPeriod;
  is_pc?: boolean;
  working_hours?: string;
  status?: string;
}

export interface AuthResponse {
  user: UserProfile;
  mustChangePassword?: boolean;
}

export interface EmployeeDocument {
  id: string;
  employee_id: string;
  name: string;
  category: 'Contract' | 'ID Proof' | 'Resume' | 'Certificate' | 'Review' | 'Other';
  file_size: string;
  file_data?: string;
  file_available?: boolean;
  file_url?: string;
  mime_type?: string;
  uploaded_at: string;
  uploaded_by_name: string;
}

/** An HR policy PDF. The file itself is stored separately and fetched from file_url. */
export interface HrPolicy {
  id: string;
  title: string;
  file_name: string;
  file_id: string;
  file_size: number;
  sha256: string;
  chunk_count: number;
  uploaded_at: string;
  updated_at: string;
  updated_by: string;
  updated_by_name: string;
  file_url?: string;
}

export interface CompanySettings {
  company_name: string;
  timezone: string;
  working_hours: string;
  workweek: string;
  annual_leave_default: number;
  sick_leave_default: number;
  casual_leave_default: number;
  holiday_credit_rate: number;
  require_medical_cert_days: number;
  email_notifications_enabled: boolean;
  browser_notifications_enabled: boolean;
  leave_approval_digest: 'instant' | 'daily' | 'weekly';
  supabase_configured: boolean;
  updated_at?: string;
}

export interface ReportSummary {
  totalEmployees: number;
  activeEmployees: number;
  totalLeaveRequests: number;
  approvedLeaveDays: number;
  pendingRequests: number;
  rejectedRequests: number;
  departmentStats: {
    department: string;
    totalStaff: number;
    daysTaken: number;
    pendingCount: number;
    utilizationRate: number;
  }[];
  leaveTypeBreakdown: {
    type: LeaveType;
    days: number;
    percentage: number;
  }[];
}
