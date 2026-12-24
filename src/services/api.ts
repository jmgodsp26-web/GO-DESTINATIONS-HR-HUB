import type { WorkScheduleView, WorkScheduleUpdate } from '../types/workSchedule';
import type { AnnouncementInput, AnnouncementView, AnnouncementReport } from '../types';
import type { PersonalDashboardData, AdministrationDashboardData } from '../types/dashboard';
import { createReadCache } from './readCache';
import type { OnboardingAssignmentInput, OnboardingPlanView, OnboardingSummary, OnboardingTemplate, OnboardingTemplateInput } from '../types/onboarding';
import {
  UserProfile,
  EmployeeEntry,
  LeaveBalance,
  CaseByCaseAllowances,
  CaseByCaseReset,
  LeaveRequest,
  LeaveTransaction,
  Holiday,
  HolidayType,
  HolidayScope,
  AuditLog,
  NotificationItem,
  CalendarEvent,
  HalfDayPeriod,
  AuthResponse,
  LeaveType,
  UserRole,
  EmployeeDocument,
  HrPolicy,
  HolidayShiftRequest,
  HolidayStaffingCoverage,
} from '../types';

// Authentication credentials live only in the server-issued HttpOnly cookie.
try { localStorage.removeItem('hr_portal_auth_token'); sessionStorage.removeItem('hr_portal_auth_token'); } catch {}

const reads = createReadCache();
if (typeof window !== 'undefined') {
  window.addEventListener('auth:expired', () => reads.reset());
  window.addEventListener('focus', () => reads.clear());
  document.addEventListener('visibilitychange', () => { if (!document.hidden) reads.clear(); });
}

async function send<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers as Record<string, string>),
  };

  const response = await fetch(endpoint, {
    ...options,
    credentials: 'same-origin',
    headers,
  });

  const data = await response.json().catch(() => {
    // Half a page of information is not usable. A change that was answered did go through.
    if (response.ok && (options.method || 'GET').toUpperCase() === 'GET') throw new Error('The connection dropped while loading. Please try again.');
    return {};
  });

  if (!response.ok) {
    if (response.status === 401) {
      reads.reset();
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('auth:expired', { detail: { message: data.error } }));
      }
    }
    throw Object.assign(new Error(data.error || 'An unexpected error occurred. Please try again.'), { status: response.status });
  }

  return data as T;
}

async function request<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
  if ((options.method || 'GET').toUpperCase() === 'GET') {
    // Only dashboard responses are retained briefly for a return visit. Other
    // reads just share an identical in-flight request and always fetch afresh.
    return reads.read(endpoint, () => send<T>(endpoint, options), endpoint.startsWith('/api/dashboard/') ? 5000 : 0);
  }
  const authentication = /^\/api\/auth\/(login|logout|change-password)$/.test(endpoint);
  if (authentication) reads.reset(); else reads.clear();
  try { return await send<T>(endpoint, options); }
  finally { if (authentication) reads.reset(); else reads.clear(); }
}

/** Sends a PDF as the raw request body, reporting upload progress (0–1). */
function uploadPdf<T>(endpoint: string, method: 'POST' | 'PUT', file: File, headers: Record<string, string>, onProgress?: (share: number) => void): Promise<T> {
  reads.clear();
  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(method, endpoint);
    xhr.withCredentials = true;
    xhr.setRequestHeader('Content-Type', 'application/pdf');
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = event => { if (event.lengthComputable) onProgress?.(event.loaded / event.total); };
    xhr.onerror = () => reject(new Error('The upload was interrupted. Check your connection and try again.'));
    xhr.onload = () => {
      reads.clear();
      let data: any = {};
      try { data = JSON.parse(xhr.responseText || '{}'); } catch {}
      if (xhr.status >= 200 && xhr.status < 300) return resolve(data as T);
      if (xhr.status === 401 && typeof window !== 'undefined') { reads.reset(); window.dispatchEvent(new CustomEvent('auth:expired', { detail: { message: data.error } })); }
      reject(new Error(data.error || (xhr.status === 413 ? 'The PDF is larger than 10 MB. Please compress it and try again.' : 'The upload failed. Please try again.')));
    };
    xhr.send(file);
  });
}

export const api = {
  importEmployeePhotos(updates: { employee_id: string; avatar_url: string }[]): Promise<{ updated: number }> {
    return request('/api/employees/photos/import', { method: 'POST', body: JSON.stringify({ updates }) });
  },
  importPersonalDetails(updates: { employee_id: string; fields: Record<string, string> }[]): Promise<{ updated: number }> {
    return request('/api/employees/personal-details/import', { method: 'POST', body: JSON.stringify({ updates }) });
  },
  getPolicies(): Promise<HrPolicy[]> { return request('/api/policies'); },
  uploadPolicy(file: File, title: string, notify: boolean, onProgress?: (share: number) => void): Promise<HrPolicy> {
    return uploadPdf('/api/policies', 'POST', file, { 'X-Policy-Title': encodeURIComponent(title), 'X-File-Name': encodeURIComponent(file.name), 'X-Notify': notify ? '1' : '0' }, onProgress);
  },
  replacePolicyFile(id: string, file: File, notify: boolean, onProgress?: (share: number) => void): Promise<HrPolicy> {
    return uploadPdf(`/api/policies/${encodeURIComponent(id)}/file`, 'PUT', file, { 'X-File-Name': encodeURIComponent(file.name), 'X-Notify': notify ? '1' : '0' }, onProgress);
  },
  renamePolicy(id: string, title: string): Promise<HrPolicy> { return request(`/api/policies/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ title }) }); },
  deletePolicy(id: string): Promise<{ success: boolean }> { return request(`/api/policies/${encodeURIComponent(id)}`, { method: 'DELETE' }); },
  getWorkSchedule(employeeId?: string): Promise<WorkScheduleView> {
    return request(employeeId ? `/api/employees/${encodeURIComponent(employeeId)}/work-schedule` : '/api/work-schedule');
  },
  updateWorkSchedule(employeeId: string, input: WorkScheduleUpdate): Promise<WorkScheduleView & { pending_requests_affected: number }> {
    return request(`/api/employees/${encodeURIComponent(employeeId)}/work-schedule`, { method: 'PATCH', body: JSON.stringify(input) });
  },
  invalidateReadCache() { reads.clear(); },
  getPersonalDashboard(): Promise<PersonalDashboardData> { return request('/api/dashboard/personal'); },
  getAdministrationDashboard(): Promise<AdministrationDashboardData> { return request('/api/dashboard/administration'); },
  getOnboardingSummary(): Promise<OnboardingSummary> { return request('/api/onboarding/summary'); },
  getOnboardingTemplates(): Promise<OnboardingTemplate[]> { return request('/api/onboarding/templates'); },
  saveOnboardingTemplate(input: OnboardingTemplateInput, existing?: OnboardingTemplate): Promise<OnboardingTemplate> {
    return request('/api/onboarding/templates' + (existing ? '/' + existing.id : ''), { method: existing ? 'PATCH' : 'POST', body: JSON.stringify({ ...input, ...(existing ? { expected_revision: existing.revision } : {}) }) });
  },
  archiveOnboardingTemplate(t: OnboardingTemplate): Promise<OnboardingTemplate> { return request(`/api/onboarding/templates/${t.id}/archive`, { method: 'POST', body: JSON.stringify({ expected_revision: t.revision }) }); },
  getOnboardingPlans(manage = false): Promise<OnboardingPlanView[]> { return request('/api/onboarding/plans' + (manage ? '?view=manage' : '')); },
  getOnboardingPlan(id: string, manage = false): Promise<OnboardingPlanView> { return request('/api/onboarding/plans/' + encodeURIComponent(id) + (manage ? '?view=manage' : '')); },
  assignOnboarding(input: OnboardingAssignmentInput): Promise<OnboardingPlanView> { return request('/api/onboarding/plans', { method: 'POST', body: JSON.stringify(input) }); },
  updateOnboarding(p: OnboardingPlanView, input: Pick<OnboardingAssignmentInput, 'start_date' | 'assignments' | 'name' | 'welcome'>): Promise<OnboardingPlanView> { return request(`/api/onboarding/plans/${p.id}`, { method: 'PATCH', body: JSON.stringify({ ...input, expected_revision: p.revision }) }); },
  onboardingPlanAction(p: OnboardingPlanView, action: string, note = ''): Promise<OnboardingPlanView> { return request(`/api/onboarding/plans/${p.id}/actions/${action}`, { method: 'POST', body: JSON.stringify({ expected_revision: p.revision, note }) }); },
  onboardingTaskAction(p: OnboardingPlanView, task: string, action: string, data: Record<string, unknown> = {}, manage = false): Promise<OnboardingPlanView> {
    return request(`/api/onboarding/plans/${p.id}/tasks/${encodeURIComponent(task)}/actions/${action}` + (manage ? '?view=manage' : ''), { method: 'POST', body: JSON.stringify({ ...data, expected_revision: p.revision }) });
  },
  getAllDocuments(): Promise<EmployeeDocument[]> { return request('/api/documents?scope=all'); },
  previewAnnouncementAudience(departments: string[], countries: string[]): Promise<{ count: number }> {
    return request('/api/announcements/audience-preview', { method: 'POST', body: JSON.stringify({ departments, countries }) });
  },
  getAnnouncements(manage = false): Promise<AnnouncementView[]> {
    return request('/api/announcements' + (manage ? '?view=manage' : ''));
  },
  saveAnnouncement(data: AnnouncementInput, existing?: { id: string; revision: number }): Promise<AnnouncementView> {
    return request('/api/announcements' + (existing ? '/' + encodeURIComponent(existing.id) : ''), {
      method: existing ? 'PATCH' : 'POST', body: JSON.stringify({ ...data, ...(existing ? { expected_revision: existing.revision } : {}) }),
    });
  },
  archiveAnnouncement(item: { id: string; revision: number }): Promise<AnnouncementView> {
    return request(`/api/announcements/${encodeURIComponent(item.id)}/archive`, { method: 'POST', body: JSON.stringify({ expected_revision: item.revision }) });
  },
  readAnnouncement(item: { id: string; revision: number }, acknowledge = false): Promise<AnnouncementView> {
    return request(`/api/announcements/${encodeURIComponent(item.id)}/${acknowledge ? 'acknowledge' : 'read'}`, { method: 'POST', body: JSON.stringify({ revision: item.revision }) });
  },
  announcementReport(id: string): Promise<AnnouncementReport> {
    return request(`/api/announcements/${encodeURIComponent(id)}/report`);
  },
  // Auth
  async login(identifier: string, passwordHash?: string): Promise<AuthResponse> {
    const res = await request<AuthResponse>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier, email: identifier, password: passwordHash || '' }),
    });
    return res;
  },

  async getMe(): Promise<{ user: UserProfile; mustChangePassword: boolean }> {
    return request<{ user: UserProfile; mustChangePassword: boolean }>('/api/auth/me');
  },

  async logout(): Promise<void> {
    await request('/api/auth/logout', { method: 'POST' });
  },

  async changePassword(currentPassword: string, newPassword: string): Promise<{ success: boolean; message: string }> {
    const result = await request<{ success: boolean; message: string }>('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ current_password: currentPassword, new_password: newPassword }),
    });
    window.dispatchEvent(new CustomEvent('auth:expired'));
    return result;
  },

  // Profile & Balances
  async getProfile(): Promise<UserProfile> {
    return request<UserProfile>('/api/profile');
  },

  async getLeaveBalances(employeeId?: string): Promise<LeaveBalance[]> {
    const query = employeeId ? `?employee_id=${encodeURIComponent(employeeId)}` : '';
    return request<LeaveBalance[]>(`/api/leave-balances${query}`);
  },

  async getLeaveTransactions(employeeId?: string): Promise<LeaveTransaction[]> {
    const query = employeeId ? `?employee_id=${encodeURIComponent(employeeId)}` : '';
    return request<LeaveTransaction[]>(`/api/leave-transactions${query}`);
  },

  async manualLeaveAdjustment(data: {
    employee_id: string;
    leave_type: LeaveType;
    amount: number;
    reason: string;
  }): Promise<{ success: boolean; transaction: LeaveTransaction; balance: LeaveBalance }> {
    return request<{ success: boolean; transaction: LeaveTransaction; balance: LeaveBalance }>(
      '/api/admin/leave-adjustments',
      {
        method: 'POST',
        body: JSON.stringify(data),
      }
    );
  },

  // Leave Requests
  async getLeaveRequests(filters?: {
    scope?: 'mine';
    status?: string;
    employee?: string;
    leave_type?: string;
    date?: string;
  }): Promise<LeaveRequest[]> {
    const params = new URLSearchParams();
    if (filters?.scope) params.append('scope', filters.scope);
    if (filters?.status) params.append('status', filters.status);
    if (filters?.employee) params.append('employee', filters.employee);
    if (filters?.leave_type) params.append('leave_type', filters.leave_type);
    if (filters?.date) params.append('date', filters.date);

    const query = params.toString() ? `?${params.toString()}` : '';
    return request<LeaveRequest[]>(`/api/leave-requests${query}`);
  },

  async submitLeaveRequest(data: {
    expected_schedule_revision?: string | null;
    expected_workweek?: string;
    leave_type: LeaveType;
    start_date: string;
    end_date: string;
    reason: string;
    is_half_day?: boolean;
    half_day_period?: HalfDayPeriod;
    attachment_name?: string;
    attachment_url?: string;
    attachment_data?: string;
  }): Promise<LeaveRequest> {
    return request<LeaveRequest>('/api/leave-requests', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  /** HR enters leave agreed outside the system; it is saved as approved. */
  async getCaseByCaseAllowances(): Promise<CaseByCaseAllowances> {
    return request<CaseByCaseAllowances>('/api/admin/case-by-case-allowances');
  },

  async resetCaseByCaseAllowances(expected_balances: number): Promise<CaseByCaseReset> {
    return request<CaseByCaseReset>('/api/admin/case-by-case-allowances/reset', { method: 'POST', body: JSON.stringify({ expected_balances }) });
  },

  async addLeaveForEmployee(data: {
    employee_id: string; leave_type: LeaveType; start_date: string; end_date: string; reason: string;
    is_half_day?: boolean; half_day_period?: HalfDayPeriod;
  }): Promise<LeaveRequest> {
    return request<LeaveRequest>('/api/admin/leave-requests', { method: 'POST', body: JSON.stringify(data) });
  },

  async reviewLeaveRequest(
    requestId: string,
    action: 'Approved' | 'Rejected',
    admin_note?: string
  ): Promise<LeaveRequest> {
    return request<LeaveRequest>(`/api/leave-requests/${requestId}/review`, {
      method: 'PATCH',
      body: JSON.stringify({ action, admin_note }),
    });
  },

  // Employee Management (Admin)
  async getAllEmployees(): Promise<(UserProfile & { leave_balances: LeaveBalance[] })[]> {
    return request<(UserProfile & { leave_balances: LeaveBalance[] })[]>('/api/employees');
  },
  /** The same list without photos, which are nearly all of its size, for screens that never show them. */
  async getEmployeesWithoutPhotos(): Promise<(EmployeeEntry & { leave_balances: LeaveBalance[] })[]> {
    return request('/api/employees?photos=0');
  },

  async getCelebrations():Promise<any>{return request('/api/celebrations');},
  async reactToCelebration(celebration_id:string,emoji:string|null):Promise<any>{return request('/api/celebrations/reaction',{method:'POST',body:JSON.stringify({celebration_id,emoji})});},
  async setBirthdayVisibility(employee_id:string,visible:boolean){return request('/api/celebrations/visibility',{method:'PATCH',body:JSON.stringify({employee_id,visible})});},

  async importEmployees(employees: import('../utils/employeeImport').ImportEmployee[], password: string): Promise<{results:{email:string;full_name:string;status:'created'|'skipped';message?:string;employee_id?:string}[]}> {
    return request('/api/employees/import', {method:'POST', body:JSON.stringify({employees,password})});
  },

  async createEmployee(data: {
    full_name: string;
    email: string;
    phone: string;
    department: string;
    job_title: string;
    date_joined: string;
    hire_date?: string;
    date_of_birth?: string;
    birthday?: string;
    avatar_url?: string;
    holiday_calendar?: string;
    holiday_region?: string;
    country?: string;
    region?: string;
    timezone?: string;
    annual_leave_days?: number;
    sick_leave_days?: number;
    role?: UserRole;
  }): Promise<UserProfile> {
    return request<UserProfile>('/api/employees', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  /** `original` holds what the changed fields were when editing began, so another person's change is not overwritten. */
  async updateEmployee(id: string, updates: Omit<Partial<UserProfile>, 'is_pc'> & { is_pc?: boolean | null; password?: string; original?: Record<string, unknown>; sent_before?: Record<string, unknown[]> }): Promise<UserProfile> {
    return request<UserProfile>(`/api/employees/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(updates),
      signal: AbortSignal.timeout?.(60000), // no answer after a minute counts as a dropped connection
    });
  },

  async deleteEmployee(id: string): Promise<{ success: boolean }> {
    return request<{ success: boolean }>(`/api/employees/${id}`, {
      method: 'DELETE',
    });
  },

  async adjustLeaveBalance(
    employeeId: string,
    leave_type: LeaveType,
    allocated_days: number,
    historical_usage?: {days: number; reason: string; expected: {allocated_days: number; used_days: number}}
  ): Promise<LeaveBalance> {
    return request<LeaveBalance>(`/api/employees/${employeeId}/leave-balance`, {
      method: 'PATCH',
      body: JSON.stringify({ leave_type, allocated_days, historical_usage }),
    });
  },

  // Holidays & Staff Coverage
  async getHolidays(filters?: {
    country?: string;
    year?: string;
    holiday_type?: string;
    scope?: string;
    is_active?: boolean;
    upcoming_only?: boolean;
    reference_date?: string;
  }): Promise<Holiday[]> {
    const params = new URLSearchParams();
    if (filters?.country && filters.country !== 'All') params.append('country', filters.country);
    if (filters?.year && filters.year !== 'All') params.append('year', filters.year);
    if (filters?.holiday_type && filters.holiday_type !== 'All') params.append('holiday_type', filters.holiday_type);
    if (filters?.scope && filters.scope !== 'All') params.append('scope', filters.scope);
    if (filters?.is_active !== undefined) params.append('is_active', String(filters.is_active));
    if (filters?.upcoming_only) params.append('upcoming_only', 'true');
    if (filters?.reference_date) params.append('reference_date', filters.reference_date);

    const query = params.toString() ? `?${params.toString()}` : '';
    return request<Holiday[]>(`/api/holidays${query}`);
  },

  async addHoliday(data: {
    name: string;
    date: string;
    country: string;
    region?: string;
    holiday_type?: HolidayType;
    scope?: HolidayScope;
    description?: string;
    is_active?: boolean;
  }): Promise<Holiday> {
    return request<Holiday>('/api/holidays', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  async updateHoliday(
    id: string,
    data: Partial<Omit<Holiday, 'id' | 'created_at' | 'updated_at'>>
  ): Promise<Holiday> {
    return request<Holiday>(`/api/holidays/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  },

  async toggleHolidayActive(id: string): Promise<Holiday> {
    return request<Holiday>(`/api/holidays/${id}/toggle-active`, {
      method: 'PATCH',
    });
  },

  async deleteHoliday(id: string): Promise<{ success: boolean }> {
    return request<{ success: boolean }>(`/api/holidays/${id}`, {
      method: 'DELETE',
    });
  },

  async getHolidayShifts(filters?: {
    holiday_id?: string;
    holiday_date?: string;
    employee_id?: string;
    status?: string;
  }): Promise<HolidayShiftRequest[]> {
    const params = new URLSearchParams();
    if (filters?.holiday_id) params.append('holiday_id', filters.holiday_id);
    if (filters?.holiday_date) params.append('holiday_date', filters.holiday_date);
    if (filters?.employee_id) params.append('employee_id', filters.employee_id);
    if (filters?.status) params.append('status', filters.status);

    const query = params.toString() ? `?${params.toString()}` : '';
    return request<HolidayShiftRequest[]>(`/api/holiday-shifts${query}`);
  },

  async submitHolidayShift(data: {
    holiday_id: string;
    shift_days?: 0.5 | 1;
    working_hours: string;
    reason?: string;
  }): Promise<HolidayShiftRequest> {
    return request<HolidayShiftRequest>('/api/holiday-shifts', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  async assignHolidayShift(data: {
    employee_id: string;
    holiday_id: string;
    working_hours: string;
    status?: 'Approved' | 'Pending';
    admin_note?: string;
  }): Promise<HolidayShiftRequest> {
    return request<HolidayShiftRequest>('/api/admin/holiday-shifts/assign', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  async reviewHolidayShift(
    requestId: string,
    action: 'Approved' | 'Rejected',
    admin_note?: string
  ): Promise<HolidayShiftRequest> {
    return request<HolidayShiftRequest>(`/api/holiday-shifts/${requestId}/review`, {
      method: 'PATCH',
      body: JSON.stringify({ action, admin_note }),
    });
  },

  async cancelHolidayShift(requestId: string): Promise<{ success: boolean }> {
    return request<{ success: boolean }>(`/api/holiday-shifts/${requestId}`, {
      method: 'DELETE',
    });
  },

  async deleteHolidayShift(requestId: string): Promise<{ success: boolean }> {
    return request<{ success: boolean }>(`/api/holiday-shifts/${requestId}`, {
      method: 'DELETE',
    });
  },

  async cancelLeaveRequest(requestId: string, reason?: string): Promise<LeaveRequest> {
    return request<LeaveRequest>(`/api/leave-requests/${encodeURIComponent(requestId)}/cancel`, {
      method: 'PATCH',
      ...(reason ? { body: JSON.stringify({ reason }) } : {}),
    });
  },

  async getAllHolidayCoverage(filters?: {
    view?: 'personal';
    upcoming_only?: boolean;
    country?: string;
    reference_date?: string;
  }): Promise<HolidayStaffingCoverage[]> {
    const params = new URLSearchParams();
    if (filters?.view) params.append('view', filters.view);
    if (filters?.upcoming_only !== undefined) params.append('upcoming_only', String(filters.upcoming_only));
    if (filters?.country && filters.country !== 'All') params.append('country', filters.country);
    if (filters?.reference_date) params.append('reference_date', filters.reference_date);

    const query = params.toString() ? `?${params.toString()}` : '';
    return request<HolidayStaffingCoverage[]>(`/api/holiday-coverage${query}`);
  },

  async getHolidayCoverageById(holidayId: string): Promise<HolidayStaffingCoverage> {
    return request<HolidayStaffingCoverage>(`/api/holiday-coverage/${holidayId}`);
  },

  async resolveHolidayConflict(
    employee_id: string,
    holiday_date: string,
    resolution: 'keep_shift' | 'keep_leave'
  ): Promise<{ success: boolean }> {
    return request<{ success: boolean }>('/api/admin/holiday-conflicts/resolve', {
      method: 'POST',
      body: JSON.stringify({ employee_id, holiday_date, resolution }),
    });
  },

  // Calendar
  async getCalendarEvents(personal = false): Promise<CalendarEvent[]> {
    return request<CalendarEvent[]>('/api/calendar' + (personal ? '?view=personal' : ''));
  },

  // Audit Logs (Admin)
  async getAuditLogs(): Promise<AuditLog[]> {
    return request<AuditLog[]>('/api/audit-logs');
  },

  // Notifications
  async getNotifications(): Promise<NotificationItem[]> {
    return request<NotificationItem[]>('/api/notifications');
  },

  async markNotificationRead(id: string): Promise<void> {
    await request(`/api/notifications/${id}/read`, { method: 'PATCH' });
  },

  async markAllNotificationsRead(): Promise<void> {
    await request('/api/notifications/mark-all-read', { method: 'POST' });
  },

  async deleteNotification(id: string): Promise<{ success: boolean }> {
    return request<{ success: boolean }>(`/api/notifications/${id}`, {
      method: 'DELETE',
    });
  },

  async clearNotifications(): Promise<{ success: boolean }> {
    return request<{ success: boolean }>('/api/notifications', {
      method: 'DELETE',
    });
  },

  // Employee Documents
  async getMyDocuments(): Promise<EmployeeDocument[]> {
    return request<EmployeeDocument[]>('/api/documents');
  },

  async getEmployeeDocuments(employeeId: string): Promise<EmployeeDocument[]> {
    return request<EmployeeDocument[]>(`/api/documents?employee=${encodeURIComponent(employeeId)}`);
  },

  async uploadEmployeeDocument(
    employeeId: string,
    data: { name: string; category: string; file_size: string; file_data?: string }
  ): Promise<EmployeeDocument> {
    return request<EmployeeDocument>(`/api/admin/employees/${employeeId}/documents`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  async deleteEmployeeDocument(employeeId: string, docId: string): Promise<{ success: boolean }> {
    return request<{ success: boolean }>(`/api/admin/employees/${employeeId}/documents/${docId}`, {
      method: 'DELETE',
    });
  },

  // Company Settings
  async getSettings(): Promise<import('../types').CompanySettings> {
    return request<import('../types').CompanySettings>('/api/settings');
  },

  async updateSettings(updates: Partial<import('../types').CompanySettings>): Promise<import('../types').CompanySettings> {
    return request<import('../types').CompanySettings>('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify(updates),
    });
  },
};
