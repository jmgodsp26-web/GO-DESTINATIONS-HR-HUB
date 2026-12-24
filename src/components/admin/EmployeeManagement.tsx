import { easternDate } from '../../utils/easternTime';
import { EmployeeImport } from './EmployeeImport';
import { PersonalDetailsImport } from './PersonalDetailsImport';
import { PhotoImport } from './PhotoImport';
import { EmployeeDetails } from './EmployeeDetails';
import { Dialog } from '../common/Dialog';
import { useUnsavedChanges } from '../../hooks/useUnsavedChanges';
import { useNavigation } from '../../context/NavigationContext';
import { LoadError, RefreshStatus } from '../common/LoadFeedback';
import { useViewPreference } from '../../hooks/useViewPreference';
import { PageHeading } from '../common/WorkspaceUI';
import { prepareProfilePhoto, normalizeProfilePhoto } from '../../utils/profilePhoto';
import { employeeReportCsv } from '../../utils/employeeReport';
import { employeeCalendar } from '../../utils/employeeCalendar';
import { employeeChanges, type EmployeeChanges } from '../../utils/employeeChanges';
import { coordinatorFromRole, coordinatorOverride, coordinatorSetting, isProgramCoordinator, type CoordinatorSetting } from '../../utils/programCoordinator';
import { motion } from 'motion/react';
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import {
  UserProfile,
  LeaveBalance,
  UserRole,
  EmployeeStatus,
  LeaveType,
  DepartmentName,
  OFFICIAL_DEPARTMENTS,
  LEAVE_TYPE_MASTER_DATA,
} from '../../types';
import { api } from '../../services/api';
import {
  UserPlus,
  Download,
  Search,
  Filter,
  Edit2,
  UserX,
  UserCheck,
  Sliders,
  CheckCircle,
  AlertCircle,
  X,
  Phone,
  Calendar,
  Camera,
  Upload,
  User,
  FolderOpen,
  Trash2,
} from 'lucide-react';
import { EmployeeDocumentsModal } from './EmployeeDocumentsModal';
import { EMPLOYEE_COUNTRIES, getCountryFlag, DEFAULT_COUNTRY } from '../../utils/countryUtils';

export const EmployeeManagement: React.FC = () => {
  const { user: currentAdmin } = useAuth();
  const { params, navigate } = useNavigation(); const employeeId = params.get('employee');
  const initialNew = useRef('');
  const { showToast } = useToast();
  const [employees, setEmployees] = useState<(UserProfile & { leave_balances: LeaveBalance[] })[]>([]);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [nameSort, setNameSort] = useViewPreference<'asc' | 'desc'>('admin/EmployeeManagement.tsx:nameSort', 'asc');
  const [departmentFilter, setDepartmentFilter] = useViewPreference<string>('admin/EmployeeManagement.tsx:departmentFilter', 'All');
  const [countryFilter, setCountryFilter] = useViewPreference<string>('admin/EmployeeManagement.tsx:countryFilter', 'All');
  const [statusFilter, setStatusFilter] = useViewPreference<string>('admin/EmployeeManagement.tsx:statusFilter', 'All');
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState('');
  const [hasLoaded, setHasLoaded] = useState(false);

  const [importOpen, setImportOpen] = useState(false);
  const [personalImportOpen, setPersonalImportOpen] = useState(false);
  const [photoImportOpen, setPhotoImportOpen] = useState(false);

  // Modal States
  const [isAddModalOpen, setIsAddModalOpen] = useState<boolean>(false);
  const [editingEmployee, setEditingEmployee] = useState<UserProfile | null>(null);
  // The record as it was when the form opened: only what HR changes from here is saved.
  const [openedEmployee, setOpenedEmployee] = useState<UserProfile | null>(null);
  const [editPassword, setEditPassword] = useState<string>('');
  const [adjustingBalanceEmployee, setAdjustingBalanceEmployee] = useState<{
    employee: UserProfile;
    balances: LeaveBalance[];
  } | null>(null);
  const [selectedDocsEmployee, setSelectedDocsEmployee] = useState<UserProfile | null>(null);
  const [deletingEmployee, setDeletingEmployee] = useState<UserProfile | null>(null);

  const [policyReady, setPolicyReady] = useState(false);
  const [policyDefaults, setPolicyDefaults] = useState({annual: 20, sick: 10});
  // Add Employee Form State
  const [newEmployee, setNewEmployee] = useState({
    full_name: '',
    email: '',
    password: '',
    phone: '',
    department: OFFICIAL_DEPARTMENTS[0],
    job_title: '',
    country: DEFAULT_COUNTRY,
    holiday_calendar: DEFAULT_COUNTRY,
    holiday_region: '',
    region: '',
    avatar_url: '',
    date_joined: easternDate(),
    hire_date: easternDate(),
    date_of_birth: '',
    annual_leave_days: policyDefaults.annual,
    sick_leave_days: policyDefaults.sick,
    role: 'employee' as UserRole,
  });

  const addFileInputRef = useRef<HTMLInputElement>(null);
  const editFileInputRef = useRef<HTMLInputElement>(null);

  // Success modal after creating employee with login details
  const [createdEmployeeInfo, setCreatedEmployeeInfo] = useState<{
    full_name: string;
    email: string;
    password: string;
    role: string;
    employee_id: string;
  } | null>(null);

  // Adjust Balance State
  const [selectedLeaveTypeToAdjust, setSelectedLeaveTypeToAdjust] = useState<LeaveType>('Vacation Leave');
  // Keep the editable value as text so decimals and clearing the field are not rounded to zero.
  const [newAllocatedDays, setNewAllocatedDays] = useState('15');
  const [historicalUsage, setHistoricalUsage] = useState(false);
  const [historicalDays, setHistoricalDays] = useState('');
  const [historicalReason, setHistoricalReason] = useState('');
  const resetHistoricalUsage = () => { setHistoricalUsage(false); setHistoricalDays(''); setHistoricalReason(''); };

  const [formError, setFormError] = useState<string | null>(null);
  // These forms are longer than the screen: bring a new message into view.
  const showFormError = useCallback((box: HTMLDivElement | null) => { box?.scrollIntoView({ block: 'center' }); }, [formError]);
  const [isPhotoProcessing, setIsPhotoProcessing] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
  const [isDeleting, setIsDeleting] = useState(false);
  // The edit form takes no typing while it saves. Afterwards HR continues where they were.
  const focusBeforeSave = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (isSubmitting) return;
    focusBeforeSave.current?.focus({ preventScroll: true });
    focusBeforeSave.current = null;
  }, [isSubmitting]);

  const editDirty = Boolean(editingEmployee && (editPassword || JSON.stringify(editingEmployee) !== JSON.stringify(openedEmployee)));
  const canCloseForm = useUnsavedChanges(editDirty || (isAddModalOpen && JSON.stringify(newEmployee) !== initialNew.current), isSubmitting || isPhotoProcessing || isDeleting);
  const closeAdd = () => { if (canCloseForm()) setIsAddModalOpen(false); };
  // Saves whose answer never came, by employee: they may or may not have been stored.
  const unsureSaves = useRef(new Map<string, { sent: EmployeeChanges[]; password: boolean }>());
  const openEdit = (employee: UserProfile) => { setEditingEmployee({ ...employee }); setOpenedEmployee(employee); setEditPassword(''); setFormError(null); };
  const closeEdit = () => {
    if (!canCloseForm()) return;
    // Without an answer to the last save, the list may still show the old details.
    if (editingEmployee && unsureSaves.current.has(editingEmployee.id)) void loadEmployees();
    setEditingEmployee(null); setEditPassword('');
  };
  const focusedEmployee = employees.find(e => e.id === employeeId);
  const latestLoad = useRef(0);
  const loadEmployees = useCallback(async () => {
    // Lists can arrive in another order than they were asked for. Only the newest one counts.
    const load = ++latestLoad.current;
    setIsLoading(true); setLoadError('');
    try {
      const data = await api.getAllEmployees();
      if (load === latestLoad.current) { setEmployees(data); setHasLoaded(true); }
      return data;
    } catch (err: any) {
      if (load !== latestLoad.current) return undefined;
      setLoadError(err.message || 'Could not load records.');
      if (!err?.message?.includes('Session expired') && !err?.message?.includes('token')) {
        console.error('Failed to load employees:', err);
      }
    } finally {
      if (load === latestLoad.current) setIsLoading(false);
    }
  }, []);

  // A form never stays locked because the list does not answer.
  const loadEmployeesInTime = () => Promise.race([loadEmployees(), new Promise<undefined>(resolve => setTimeout(resolve, 10000))]);

  useEffect(() => {
    loadEmployees();
    api.getSettings().then(settings => {
      const defaults = {annual: settings.annual_leave_default, sick: settings.sick_leave_default};
      setPolicyDefaults(defaults);
      setPolicyReady(true);
      setNewEmployee(old => ({...old, annual_leave_days: defaults.annual, sick_leave_days: defaults.sick}));
    }).catch(() => setFormError('Could not load company leave defaults. Please reload before adding employees.'));
  }, [loadEmployees]);

  const departments = ['All', ...OFFICIAL_DEPARTMENTS];

  // Filtering
  const filteredEmployees = employees.filter((emp) => {
    const matchesSearch =
      emp.full_name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      emp.email.toLowerCase().includes(searchQuery.toLowerCase()) ||
      emp.employee_id.toLowerCase().includes(searchQuery.toLowerCase()) ||
      emp.job_title.toLowerCase().includes(searchQuery.toLowerCase());

    const matchesDept = departmentFilter === 'All' || emp.department === departmentFilter;
    const matchesCountry = countryFilter === 'All' || emp.country === countryFilter;
    const matchesStatus = statusFilter === 'All' || emp.status === statusFilter;

    return matchesSearch && matchesDept && matchesCountry && matchesStatus;
  }).sort((a, b) => {
    const byName = a.full_name.trim().localeCompare(b.full_name.trim(), 'en', { sensitivity: 'base', numeric: true });
    return (nameSort === 'desc' ? -byName : byName) || a.employee_id.localeCompare(b.employee_id);
  });

  // 1. Create Employee Handler
  const handleCreateEmployee = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isPhotoProcessing) return;
    setFormError(null);
    setIsSubmitting(true);

    try {
      if (!policyReady) throw new Error('Please wait for company leave defaults to load.');
      if (newEmployee.password.trim().length < 12) throw new Error('Temporary password must be at least 12 characters.');
      const created = await api.createEmployee({ ...newEmployee, avatar_url: await normalizeProfilePhoto(newEmployee.avatar_url) });
      setIsAddModalOpen(false);
      setCreatedEmployeeInfo({
        full_name: created.full_name,
        email: created.email,
        password: newEmployee.password,
        role: created.role,
        employee_id: created.employee_id,
      });
      setNewEmployee({
        full_name: '',
        email: '',
        password: '',
        phone: '',
        department: OFFICIAL_DEPARTMENTS[0],
        job_title: '',
        country: DEFAULT_COUNTRY,
        holiday_calendar: DEFAULT_COUNTRY,
        holiday_region: '',
        region: '',
        avatar_url: '',
        date_joined: easternDate(),
        hire_date: easternDate(),
        date_of_birth: '',
        annual_leave_days: policyDefaults.annual,
        sick_leave_days: policyDefaults.sick,
        role: 'employee',
      });
      void loadEmployees();
    } catch (err: any) {
      setFormError(err.message || 'Failed to create employee record.');
    } finally {
      setIsSubmitting(false);
    }
  };

  // The full list takes a moment. The row must already show what was just saved.
  const showSaved = (saved: UserProfile) => setEmployees(list => list.map(row => row.id === saved.id ? { ...row, ...saved, is_pc: isProgramCoordinator(saved), is_pc_override: saved.is_pc ?? null } : row));

  // 2. Edit Employee Handler
  const handleUpdateEmployee = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingEmployee || !openedEmployee || isPhotoProcessing || isSubmitting) return;
    focusBeforeSave.current = document.activeElement as HTMLElement | null;
    setFormError(null);
    setIsSubmitting(true);

    try {
      const id = editingEmployee.id, unsure = unsureSaves.current.get(id);
      const edited = { ...editingEmployee, avatar_url: await normalizeProfilePhoto(editingEmployee.avatar_url) };
      const values = employeeChanges(openedEmployee, edited, unsure?.sent);
      const password = editPassword.trim();
      if (!Object.keys(values.changes).length && !password && !unsure) { setEditingEmployee(null); setEditPassword(''); return; }
      const { changes, ...compare } = values;
      const saved = await api.updateEmployee(id, { ...changes, ...compare, ...(password ? { password } : {}) }).catch((err: any) => {
        if (err.status < 500) throw err; // a clear answer: nothing was saved
        unsureSaves.current.set(id, { sent: [...(unsure?.sent || []), changes], password: Boolean(password || unsure?.password) });
        throw err.status ? err : new Error('The connection dropped, so your changes may not have been saved. Please press Save again.');
      });
      if (saved.id) { unsureSaves.current.delete(id); showSaved(saved); }
      // Saved, but the answer was cut off: the list may show the old details for a moment.
      else unsureSaves.current.set(id, { sent: [...(unsure?.sent || []), changes], password: false });
      setEditingEmployee(null);
      setEditPassword('');
      void loadEmployees();
      showToast({
        type: 'success',
        title: 'Profile Updated',
        message: `${edited.full_name}'s record ${password ? '(and password) ' : ''}has been updated successfully.${unsure?.password && !password ? ' The password you entered before may also have been saved. Set it again if you are not sure.' : ''}`,
      });
    } catch (err: any) {
      setFormError(err.message || 'Failed to update employee.');
      // Someone else changed this record: load the latest before HR can open it again.
      if (err.status === 409) await loadEmployeesInTime();
    } finally {
      setIsSubmitting(false);
    }
  };

  // 3. Toggle Status (Disable/Enable)
  const handleToggleStatus = async (emp: UserProfile) => {
    const newStatus: EmployeeStatus = emp.status === 'active' ? 'disabled' : 'active';
    try {
      const saved = await api.updateEmployee(emp.id, { status: newStatus });
      if (saved.id) showSaved(saved);
      void loadEmployees();
      showToast({
        type: 'info',
        title: 'Account Status Changed',
        message: `${emp.full_name}'s account is now marked as ${newStatus}.`,
      });
    } catch (err: any) {
      showToast({
        type: 'error',
        title: 'Update Failed',
        message: err.status ? err.message : 'The connection dropped, so the change may not have been saved. Please check the status in the list.',
      });
      if (!(err.status < 500)) void loadEmployees();
    }
  };

  // 3b. Delete Employee Handler
  const handleDeleteEmployee = async () => {
    if (!deletingEmployee) return;
    if (deletingEmployee.id === currentAdmin?.id) {
      showToast({
        type: 'error',
        title: 'Action Denied',
        message: 'You cannot delete your own administrator account.',
      });
      return;
    }

    setIsDeleting(true);
    const targetId = deletingEmployee.id;
    const targetName = deletingEmployee.full_name;
    try {
      await api.deleteEmployee(targetId);
      showToast({
        type: 'success',
        title: 'Employee Deleted',
        message: `${targetName} has been removed from the system.`,
      });
      setDeletingEmployee(null);
      setEmployees((prev) => prev.filter((e) => e.id !== targetId));
      void loadEmployees();
    } catch (err: any) {
      showToast({
        type: 'error',
        title: 'Delete Failed',
        message: err.message || 'Failed to delete employee record.',
      });
    } finally {
      setIsDeleting(false);
    }
  };

  // 4. Adjust Balance
  const handleAdjustBalance = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adjustingBalanceEmployee || isSubmitting) return;
    setFormError(null);
    const allocatedDays = Number(newAllocatedDays);
    if (!newAllocatedDays.trim() || !Number.isFinite(allocatedDays) || allocatedDays < 0 || allocatedDays > 100 || !Number.isInteger(allocatedDays * 2)) {
      setFormError('Enter an allowance from 0 to 100 days in half-day increments, such as 0.5, 1 or 1.5.');
      return;
    }
    const current = adjustingBalanceEmployee.balances.find(b => b.leave_type === selectedLeaveTypeToAdjust);
    const days = Number(historicalDays);
    if (historicalUsage && (!current || !historicalDays.trim() || !Number.isFinite(days) || days <= 0 || !Number.isInteger(days * 2) || !historicalReason.trim() || current.used_days + days > allocatedDays)) {
      setFormError('Enter previously used days in half-day increments, a reason, and a total allowance covering all used days.');
      return;
    }
    setIsSubmitting(true);

    try {
      await api.adjustLeaveBalance(
        adjustingBalanceEmployee.employee.id,
        selectedLeaveTypeToAdjust,
        allocatedDays,
        historicalUsage && current ? {days, reason: historicalReason.trim(), expected: {allocated_days: current.allocated_days, used_days: current.used_days}} : undefined
      );
      showToast({
        type: 'success',
        title: 'Leave Balance Adjusted',
        message: `${selectedLeaveTypeToAdjust} balance updated${historicalUsage ? "; historical usage recorded" : ""}.`,
      });
      setAdjustingBalanceEmployee(null);
      void loadEmployees();
    } catch (err: any) {
      setFormError(err.message || 'Failed to adjust balance.');
    } finally {
      setIsSubmitting(false);
    }
  };

  if (!hasLoaded) return <div><PageHeading eyebrow="HR Hub" title="Employees" description="Your records and requests" />{loadError ? <LoadError onRetry={loadEmployees} /> : <p className="go-refresh-status" role="status">Loading employees…</p>}</div>;
  return (
    <div className="go-directory space-y-6">
      {loadError && <LoadError message="Could not refresh. Information below may be out of date." onRetry={loadEmployees} />}<RefreshStatus active={isLoading && hasLoaded} />
      {!policyReady && formError && <LoadError message={formError} onRetry={() => window.location.reload()} />}
      {/* Top Header */}
      {employeeId ? (focusedEmployee ? <EmployeeDetails key={focusedEmployee.id} employee={focusedEmployee}
        onEdit={() => openEdit(focusedEmployee)}
        onBalance={() => { setAdjustingBalanceEmployee({ employee: focusedEmployee, balances: focusedEmployee.leave_balances }); resetHistoricalUsage(); setSelectedLeaveTypeToAdjust('Vacation Leave'); setNewAllocatedDays(String(focusedEmployee.leave_balances.find(b=>b.leave_type==='Vacation Leave')?.allocated_days ?? 0)); setFormError(null); }}
        onScheduleSaved={() => { void loadEmployees(); }} onDocuments={() => setSelectedDocsEmployee(focusedEmployee)} /> : <div className="go-live-audience"><p>This employee record is no longer available.</p><button type="button" className="go-button" onClick={()=>navigate('administration/employees')}>Back to employees</button></div>) : <>
      <div className="go-page-header flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <PageHeading eyebrow="People" title="Employees" description="Manage your people, their details, and leave allowances." />

        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={isLoading || !filteredEmployees.length || currentAdmin?.role !== 'admin'}
            onClick={() => {
              const blob = new Blob([employeeReportCsv(filteredEmployees)], { type: 'text/csv;charset=utf-8;' });
              const url = URL.createObjectURL(blob);
              const link = document.createElement('a');
              link.href = url;
              link.download = 'employee-list-' + easternDate() + '.csv';
              link.click();
              setTimeout(() => URL.revokeObjectURL(url), 1000);
              showToast({ type: 'success', title: 'Report exported', message: filteredEmployees.length + ' employees exported using the current filters.' });
            }}
            title="Export employees matching the current filters"
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 border border-slate-300 bg-white text-slate-700 rounded-lg font-semibold text-xs disabled:opacity-50">
            <Download className="w-4 h-4" /> Export Employee List
          </button>
        <button type="button" disabled={isLoading || !!loadError} onClick={() => setImportOpen(true)} className="border border-slate-300 rounded-lg px-4 py-2.5 text-xs font-semibold">Import Employees</button>
        <button type="button" disabled={isLoading || !!loadError} onClick={() => setPersonalImportOpen(true)} className="border border-slate-300 rounded-lg px-4 py-2.5 text-xs font-semibold">Import Personal Details</button>
        <button type="button" disabled={isLoading || !!loadError} onClick={() => setPhotoImportOpen(true)} className="border border-slate-300 rounded-lg px-4 py-2.5 text-xs font-semibold">Import Photos</button>
        <button
          type="button"
          id="add-employee-modal-btn"
          disabled={!policyReady}
          onClick={() => {
            setFormError(null);
            initialNew.current = JSON.stringify(newEmployee); setIsAddModalOpen(true);
          }}
          className="go-button go-button-primary"
        >
          <UserPlus className="w-4 h-4" />
          <span>Add Employee</span>
        </button>
        </div>
      </div>

      <dl className="go-directory-summary" aria-label="Employee directory summary">
        <div><dt>People in your directory</dt><dd>{isLoading ? '—' : employees.length}</dd></div>
        <div><dt>Active employees</dt><dd>{isLoading ? '—' : employees.filter(emp => emp.status === 'active').length}</dd></div>
        <div><dt>Departments</dt><dd>{isLoading ? '—' : new Set(employees.map(emp => emp.department).filter(Boolean)).size}</dd></div>
        <div><dt>Countries</dt><dd>{isLoading ? '—' : new Set(employees.map(emp => emp.country).filter(Boolean)).size}</dd></div>
      </dl>

      {/* Filter and Search Bar */}
      <div className="go-directory-filters go-surface bg-white rounded-2xl border border-slate-200/80 p-4 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            id="employee-search-input"
            aria-label="Search employees"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by name, ID, email, or position..."
            className="w-full pl-9 pr-4 py-2.5 text-xs rounded-xl border border-slate-200 bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-all"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Department Filter */}
          <select
            aria-label="Filter by department"
            value={departmentFilter}
            onChange={(e) => setDepartmentFilter(e.target.value)}
            className="text-xs rounded-xl border border-slate-200 px-3 py-2.5 bg-white text-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-all font-medium"
          >
            {departments.map((dept) => (
              <option key={dept} value={dept}>
                Dept: {dept}
              </option>
            ))}
          </select>

          {/* Country / Location Filter */}
          <select
            aria-label="Filter by country"
            value={countryFilter}
            onChange={(e) => setCountryFilter(e.target.value)}
            className="text-xs rounded-xl border border-slate-200 px-3 py-2.5 bg-white text-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-all font-medium"
          >
            <option value="All">🌍 Location: All</option>
            {EMPLOYEE_COUNTRIES.map((c) => (
              <option key={c} value={c}>
                {getCountryFlag(c)} {c}
              </option>
            ))}
          </select>

          <select
            aria-label="Sort employees by name"
            value={nameSort}
            onChange={(e) => setNameSort(e.target.value as 'asc' | 'desc')}
            className="text-xs rounded-xl border border-slate-200 px-3 py-2.5 bg-white text-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-all font-medium"
          >
            <option value="asc">Name: A–Z</option>
            <option value="desc">Name: Z–A</option>
          </select>

          {/* Status Filter */}
          <select
            aria-label="Filter by account status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="text-xs rounded-xl border border-slate-200 px-3 py-2.5 bg-white text-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 transition-all font-medium"
          >
            <option value="All">Status: All</option>
            <option value="active">Active Only</option>
            <option value="disabled">Disabled Only</option>
          </select>
        </div>
      </div>

      {/* Employees Table (Desktop) & Card Stack (Mobile) */}
      <div className="go-surface bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
        <div className="go-directory-table-heading"><h2>Employee directory</h2><span role="status">{isLoading ? 'Loading employees…' : `${filteredEmployees.length} of ${employees.length} employees`}</span></div>
        {/* Desktop Table View */}
        <div className="hidden md:block overflow-x-auto">
          <table className="go-directory-table w-full text-left text-xs">
            <caption className="sr-only">Employee details, leave balances, account access, and actions</caption>
            <thead className="bg-slate-50/80 text-slate-500 font-semibold border-b border-slate-200/80">
              <tr>
                <th className="px-5 py-3.5 font-semibold">Employee</th>
                <th className="px-5 py-3.5 font-semibold">Role & team</th>
                <th className="px-5 py-3.5 font-semibold">Location</th>
                <th className="px-5 py-3.5 font-semibold">Leave remaining</th>
                <th className="px-5 py-3.5 font-semibold">Account</th>
                <th className="px-5 py-3.5 text-right font-semibold">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredEmployees.length === 0 && <tr><td colSpan={6} className="go-directory-empty">{isLoading ? 'Loading employees…' : 'No employees match your filters. Try a different name or filter.'}</td></tr>}
              {filteredEmployees.map((emp) => {
                const vacationBal = emp.leave_balances?.find((b) => b.leave_type === 'Vacation Leave') || emp.leave_balances?.find((b) => (b.leave_type as string) === 'Annual Leave');
                const sickBal = emp.leave_balances?.find((b) => b.leave_type === 'Sick Leave');

                const vacationRem = vacationBal ? vacationBal.allocated_days - vacationBal.used_days : '—';
                const sickRem = sickBal ? sickBal.allocated_days - sickBal.used_days : '—';

                return (
                  <motion.tr layout="position" initial={{ opacity: 0 }} animate={{ opacity: 1 }} key={emp.id} className="hover:bg-slate-50/70 transition-colors">
                    {/* Employee avatar & name */}
                    <td className="px-5 py-3.5">
                      <div className="flex items-center space-x-3">
                        {emp.avatar_url && emp.avatar_url.trim() ? (
                          <img
                            src={emp.avatar_url}
                            alt={emp.full_name}
                            className="go-directory-avatar"
                          />
                        ) : (
                          <div className="go-directory-avatar" aria-hidden="true">
                            {emp.full_name.split(' ').map(n => n[0]).join('').slice(0, 2).toUpperCase()}
                          </div>
                        )}
                        <div>
                          <button type="button" className="font-bold text-slate-900 text-left underline-offset-4 hover:underline" onClick={() => navigate(`administration/employees?employee=${encodeURIComponent(emp.id)}`)}>{emp.full_name}</button>
                          <p className="go-directory-email" title={emp.email}>{emp.email}</p>
                          {emp.phone && <p className="text-[12px] text-slate-500">{emp.phone}</p>}
                          <span className="go-chip go-directory-id">{emp.employee_id}</span>
                        </div>
                      </div>
                    </td>

                    {/* Department & title */}
                    <td className="px-5 py-3.5">
                      <p className="font-semibold text-slate-800">{emp.job_title}</p>
                      <p className="text-[12px] text-slate-500">{emp.department}</p>
                      {emp.is_pc && <span className="go-chip go-directory-pc" title="Counts as a Program Coordinator">PC</span>}
                    </td>

                    {/* Location */}
                    <td className="px-5 py-3.5">
                      <div className="flex items-center space-x-2">
                        <span className="text-base" title={emp.country || 'Country not set'}>
                          {emp.country ? getCountryFlag(emp.country) : '—'}
                        </span>
                        <div>
                          <p className="font-semibold text-slate-800">{emp.country || 'Country not set'}{emp.region && emp.region !== 'All' ? <span className="font-normal text-slate-500"> · {emp.region}</span> : null}</p>
                          <p className="text-[12px] text-slate-500">{employeeCalendar(emp).country ? `${employeeCalendar(emp).country} holiday calendar` : 'Company-wide holidays only'}</p>
                        </div>
                      </div>
                    </td>

                    <td className="px-5 py-3.5">
                      <div className="go-directory-balance"><span>Vacation</span><strong>{vacationRem}<small> / {vacationBal?.allocated_days ?? 'Not assigned'}d</small></strong></div>
                      <div className="go-directory-balance"><span>Sick</span><strong>{sickRem}<small> / {sickBal?.allocated_days ?? 'Not assigned'}d</small></strong></div>
                    </td>

                    {/* Role badge */}
                    <td className="px-5 py-3.5">
                      <div className="go-directory-account">
                        <span className={`go-chip ${emp.role === 'admin' ? 'is-type' : ''}`}>{emp.role === 'admin' ? 'HR admin' : 'Employee'}</span>
                        <span className={`go-pill ${emp.status === 'active' ? 'is-approved' : 'is-rejected'}`}>{emp.status === 'active' ? 'Active' : 'Disabled'}</span>
                      </div>
                    </td>

                    {/* Action buttons */}
                    <td className="px-5 py-3.5 text-right space-x-1 whitespace-nowrap">
                      {/* Employee Documents (Admin Only) */}
                      <button
                        type="button"
                        onClick={() => setSelectedDocsEmployee(emp)}
                        className="p-2 text-slate-500 hover:text-[#3A5D83] hover:bg-slate-100 rounded-lg transition-colors"
                        title="Upload & View Employee Documents"
                      >
                        <FolderOpen className="w-4 h-4" />
                      </button>

                      {/* Adjust Balance */}
                      <button
                        type="button"
                        onClick={() => {
                          setAdjustingBalanceEmployee({
                            employee: emp,
                            balances: emp.leave_balances || [],
                          });
                          resetHistoricalUsage(); setSelectedLeaveTypeToAdjust('Vacation Leave');
                          const curBal = emp.leave_balances?.find((b) => b.leave_type === 'Vacation Leave') || emp.leave_balances?.find((b) => (b.leave_type as string) === 'Annual Leave');
                          setNewAllocatedDays(String(curBal?.allocated_days ?? policyDefaults.annual));
                          setFormError(null);
                        }}
                        className="p-2 text-slate-500 hover:text-indigo-600 hover:bg-slate-100 rounded-lg transition-colors"
                        title="Adjust Leave Balance"
                      >
                        <Sliders className="w-4 h-4" />
                      </button>

                      {/* Edit */}
                      <button
                        type="button"
                        onClick={() => openEdit(emp)}
                        className="p-2 text-slate-500 hover:text-indigo-600 hover:bg-slate-100 rounded-lg transition-colors"
                        title="Edit Employee Information"
                      >
                        <Edit2 className="w-4 h-4" />
                      </button>

                      {/* Disable / Enable */}
                      {emp.id !== currentAdmin?.id && (
                        <button
                          type="button"
                          onClick={() => handleToggleStatus(emp)}
                          className={`p-2 rounded-lg transition-colors ${
                            emp.status === 'active'
                              ? 'text-slate-400 hover:text-rose-600 hover:bg-rose-50'
                              : 'text-emerald-600 hover:bg-emerald-50'
                          }`}
                          title={emp.status === 'active' ? 'Disable Account' : 'Reactivate Account'}
                        >
                          {emp.status === 'active' ? <UserX className="w-4 h-4" /> : <UserCheck className="w-4 h-4" />}
                        </button>
                      )}

                      {/* Permanent Delete */}
                      {emp.id !== currentAdmin?.id && (
                        <button
                          type="button"
                          onClick={() => setDeletingEmployee(emp)}
                          className="p-2 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors"
                          title="Delete Employee Record"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </td>
                  </motion.tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Mobile Card Stack View */}
        <div className="md:hidden divide-y divide-slate-100">
          {filteredEmployees.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500">
              No employees matched your filter criteria.
            </div>
          ) : (
            filteredEmployees.map((emp) => {
              const vacationBal = emp.leave_balances?.find((b) => b.leave_type === 'Vacation Leave') || emp.leave_balances?.find((b) => (b.leave_type as string) === 'Annual Leave');
              const sickBal = emp.leave_balances?.find((b) => b.leave_type === 'Sick Leave');
              const vacationRem = vacationBal ? vacationBal.allocated_days - vacationBal.used_days : '—';
              const sickRem = sickBal ? sickBal.allocated_days - sickBal.used_days : '—';

              return (
                <div key={emp.id} className="p-4 space-y-3">
                  <div className="flex items-start justify-between">
                    <div className="flex items-center space-x-3">
                      {emp.avatar_url && emp.avatar_url.trim() ? (
                        <img
                          src={emp.avatar_url}
                          alt={emp.full_name}
                          className="go-directory-avatar is-large"
                        />
                      ) : (
                        <div className="go-directory-avatar is-large" aria-hidden="true">
                          {emp.full_name.split(' ').map(n => n[0]).join('').slice(0, 2).toUpperCase()}
                        </div>
                      )}
                      <div>
                        <button type="button" className="text-sm font-bold text-slate-900 text-left" onClick={() => navigate(`administration/employees?employee=${encodeURIComponent(emp.id)}`)}>{emp.full_name}</button>
                        <p className="text-xs text-slate-500">{emp.job_title} • {emp.department}</p>
                        <div className="flex items-center space-x-2 mt-0.5">
                          <span className="go-chip go-directory-id">{emp.employee_id}</span>
                          <span className="go-chip">
                            <span aria-hidden="true">{emp.country ? getCountryFlag(emp.country) : '—'}</span>
                            {emp.country || 'Country not set'}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center space-x-1">
                      <span className={`go-pill ${emp.status === 'active' ? 'is-approved' : 'is-rejected'}`}>{emp.role === 'admin' ? 'HR admin' : emp.status === 'active' ? 'Active' : 'Disabled'}</span>
                    </div>
                  </div>

                  {/* Leave Balances Pill Grid */}
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div className="p-2 rounded-lg bg-slate-50 border border-slate-100 flex justify-between items-center">
                      <span className="text-slate-500 text-[12px]">Vacation:</span>
                      <span className="font-bold text-slate-800 tabular-nums">
                        {vacationRem} <span className="text-[12px] text-slate-400 font-normal">/ {vacationBal?.allocated_days ?? 'Not assigned'}d</span>
                      </span>
                    </div>
                    <div className="p-2 rounded-lg bg-slate-50 border border-slate-100 flex justify-between items-center">
                      <span className="text-slate-500 text-[12px]">Sick:</span>
                      <span className="font-bold text-slate-800 tabular-nums">
                        {sickRem} <span className="text-[12px] text-slate-400 font-normal">/ {sickBal?.allocated_days ?? 'Not assigned'}d</span>
                      </span>
                    </div>
                  </div>

                  {/* Mobile Action Buttons Bar */}
                  <div className="flex items-center justify-between pt-1 border-t border-slate-100">
                    <span className="text-[12px] text-slate-400 truncate max-w-[140px]">{emp.email}</span>
                    <div className="flex items-center space-x-1">
                      <button
                        type="button"
                        onClick={() => setSelectedDocsEmployee(emp)}
                        className="p-2 text-slate-600 hover:bg-slate-100 rounded-lg"
                        title="Documents"
                      >
                        <FolderOpen className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setAdjustingBalanceEmployee({
                            employee: emp,
                            balances: emp.leave_balances || [],
                          });
                          resetHistoricalUsage(); setSelectedLeaveTypeToAdjust('Vacation Leave');
                          const curBal = emp.leave_balances?.find((b) => b.leave_type === 'Vacation Leave') || emp.leave_balances?.find((b) => (b.leave_type as string) === 'Annual Leave');
                          setNewAllocatedDays(String(curBal?.allocated_days ?? policyDefaults.annual));
                          setFormError(null);
                        }}
                        className="p-2 text-slate-600 hover:bg-slate-100 rounded-lg"
                        title="Adjust Balances"
                      >
                        <Sliders className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => openEdit(emp)}
                        className="p-2 text-indigo-600 hover:bg-indigo-50 rounded-lg"
                        title="Edit"
                      >
                        <Edit2 className="w-4 h-4" />
                      </button>
                      {emp.id !== currentAdmin?.id && (
                        <button
                          type="button"
                          onClick={() => handleToggleStatus(emp)}
                          className={`p-2 rounded-lg ${
                            emp.status === 'active'
                              ? 'text-slate-400 hover:text-rose-600 hover:bg-rose-50'
                              : 'text-emerald-600 hover:bg-emerald-50'
                          }`}
                          title="Toggle Status"
                        >
                          {emp.status === 'active' ? <UserX className="w-4 h-4" /> : <UserCheck className="w-4 h-4" />}
                        </button>
                      )}
                      {emp.id !== currentAdmin?.id && (
                        <button
                          type="button"
                          onClick={() => setDeletingEmployee(emp)}
                          className="p-2 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg"
                          title="Delete Employee Record"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      </>}
      {importOpen && <EmployeeImport existing={employees} onClose={() => setImportOpen(false)} onComplete={() => { void loadEmployees(); }} />}
      {personalImportOpen && <PersonalDetailsImport onClose={() => setPersonalImportOpen(false)} onComplete={() => { void loadEmployees(); }} />}
      {photoImportOpen && <PhotoImport onClose={() => setPhotoImportOpen(false)} onComplete={() => { void loadEmployees(); }} />}

      {/* 1. Add Employee Modal */}
      {isAddModalOpen && (
        <Dialog title="Add employee" onClose={closeAdd} busy={isSubmitting || isPhotoProcessing}>
            {formError && (
              <div ref={showFormError} role="alert" className="mx-6 mt-4 p-3 bg-rose-50 border border-rose-200 rounded-lg flex items-start space-x-2 text-xs text-rose-700">
                <AlertCircle className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
                <span>{formError}</span>
              </div>
            )}

            <form onSubmit={handleCreateEmployee} className="p-6 space-y-4 text-xs">
              {/* Profile Photo Upload Field */}
              <div className="flex items-center space-x-4 p-3 bg-slate-50 border border-slate-200 rounded-lg">
                <div className="relative">
                  {newEmployee.avatar_url && newEmployee.avatar_url.trim() ? (
                    <img
                      src={newEmployee.avatar_url}
                      alt="Employee Avatar Preview"
                      className="w-14 h-14 rounded-full object-cover border-2 border-indigo-500 shadow-xs"
                    />
                  ) : (
                    <div className="w-14 h-14 rounded-full bg-indigo-100 text-indigo-700 flex items-center justify-center font-bold text-lg border border-indigo-200">
                      {newEmployee.full_name ? newEmployee.full_name[0].toUpperCase() : <User className="w-6 h-6" />}
                    </div>
                  )}
                </div>
                <div className="space-y-1">
                  <label className="block text-xs font-semibold text-slate-800">Profile Photo</label>
                  <div className="flex items-center space-x-2">
                    <button
                      type="button"
                      onClick={() => addFileInputRef.current?.click()}
                      className="inline-flex items-center space-x-1.5 px-3 py-1.5 text-xs font-semibold bg-white border border-slate-300 text-slate-700 rounded-md hover:bg-slate-50 cursor-pointer shadow-2xs transition-colors"
                    >
                      <Camera className="w-3.5 h-3.5 text-indigo-600" />
                      <span>Upload Photo</span>
                    </button>
                    {newEmployee.avatar_url && (
                      <button
                        type="button"
                        onClick={() => setNewEmployee({ ...newEmployee, avatar_url: '' })}
                        className="text-xs text-rose-600 hover:underline cursor-pointer"
                      >
                        Remove
                      </button>
                    )}
                  </div>
                  <p className="text-[12px] text-slate-400">JPG, PNG, or WebP up to 2MB. Photos are resized automatically.</p>
                  <input
                    ref={addFileInputRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp" disabled={isPhotoProcessing || isSubmitting}
                    className="hidden"
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      if (file.size > 2 * 1024 * 1024) {
                        setFormError('Photo must be under 2MB.');
                        return;
                      }
                      setFormError(null);
                      setIsPhotoProcessing(true);
                      try {
                        const avatar_url = await prepareProfilePhoto(file);
                        setNewEmployee(current => current ? { ...current, avatar_url } : current);
                      } catch (error: any) {
                        setFormError(error.message || 'Could not process the photo.');
                      } finally {
                        setIsPhotoProcessing(false);
                        e.target.value = '';
                      }
                    }}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Full Name *</label>
                  <input
                    type="text"
                    required
                    value={newEmployee.full_name}
                    onChange={(e) => setNewEmployee({ ...newEmployee, full_name: e.target.value })}
                    placeholder="e.g. Alex Morgan"
                    className="w-full text-xs rounded-lg border border-slate-300 px-3 py-2 bg-white text-slate-900 focus:ring-2 focus:ring-indigo-500"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Email Address *</label>
                  <input
                    type="email"
                    required
                    value={newEmployee.email}
                    onChange={(e) => setNewEmployee({ ...newEmployee, email: e.target.value })}
                    placeholder="alex.morgan@company.com"
                    className="w-full text-xs rounded-lg border border-slate-300 px-3 py-2 bg-white text-slate-900 focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Department *</label>
                  <select
                    value={newEmployee.department}
                    onChange={(e) => setNewEmployee({ ...newEmployee, department: e.target.value as DepartmentName })}
                    className="w-full text-xs rounded-lg border border-slate-300 px-3 py-2 bg-white text-slate-900 focus:ring-2 focus:ring-indigo-500"
                  >
                    {OFFICIAL_DEPARTMENTS.map((dept) => (
                      <option key={dept} value={dept}>
                        {dept}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Job Title *</label>
                  <input
                    type="text"
                    required
                    value={newEmployee.job_title}
                    onChange={(e) => setNewEmployee({ ...newEmployee, job_title: e.target.value })}
                    placeholder="e.g. DevOps Engineer"
                    className="w-full text-xs rounded-lg border border-slate-300 px-3 py-2 bg-white text-slate-900 focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Country *
                  </label>
                  <select
                    value={newEmployee.country}
                    onChange={(e) => setNewEmployee({ ...newEmployee, country: e.target.value })}
                    className="w-full text-xs rounded-lg border border-slate-300 px-3 py-2 bg-white text-slate-900 focus:ring-2 focus:ring-indigo-500 font-medium"
                  >
                    {EMPLOYEE_COUNTRIES.map((c) => (
                      <option key={c} value={c}>
                        {getCountryFlag(c)} {c}
                      </option>
                    ))}

                  </select>
                  <p className="text-[12px] text-slate-400 mt-0.5">Where the employee is based.</p>
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">State / Province / Region</label>
                  <input
                    type="text"
                    value={newEmployee.region}
                    onChange={(e) => setNewEmployee({ ...newEmployee, region: e.target.value })}
                    placeholder="e.g. California, Metro Manila, Ontario"
                    className="w-full text-xs rounded-lg border border-slate-300 px-3 py-2 bg-white text-slate-900 focus:ring-2 focus:ring-indigo-500"
                  />
                  <p className="text-[12px] text-slate-400 mt-0.5">Regional or state office (optional).</p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1" htmlFor="newEmployee-calendar">Holiday Calendar</label>
                  <select id="newEmployee-calendar" value={newEmployee.holiday_calendar}
                    onChange={(e) => setNewEmployee({ ...newEmployee, holiday_calendar: e.target.value, holiday_region: '' })}
                    className="w-full text-xs rounded-lg border border-slate-300 px-3 py-2 bg-white text-slate-900">
                    {newEmployee.holiday_calendar && !EMPLOYEE_COUNTRIES.includes(newEmployee.holiday_calendar) && <option value={newEmployee.holiday_calendar}>{newEmployee.holiday_calendar} (existing)</option>}
                    {EMPLOYEE_COUNTRIES.map(c => <option key={c} value={c}>{getCountryFlag(c)} {c}</option>)}
                  </select>
                  <p className="text-[12px] text-slate-500 mt-1">Controls holiday dates and leave-day calculations, independently of country.</p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Work Phone</label>
                  <input
                    type="text"
                    value={newEmployee.phone}
                    onChange={(e) => setNewEmployee({ ...newEmployee, phone: e.target.value })}
                    placeholder="+1 (555) 000-0000"
                    className="w-full text-xs rounded-lg border border-slate-300 px-3 py-2 bg-white text-slate-900 focus:ring-2 focus:ring-indigo-500"
                  />
                  <p className="text-[12px] text-slate-500 mt-1">The company number. Add a personal number afterwards under Edit, in Personal details.</p>
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Initial Password *</label>
                  <input
                    type="text"
                    required
                    value={newEmployee.password}
                    onChange={(e) => setNewEmployee({ ...newEmployee, password: e.target.value })}
                    placeholder="Unique temporary password (12+ characters)"
                    className="w-full text-xs rounded-lg border border-slate-300 px-3 py-2 bg-white text-slate-900 focus:ring-2 focus:ring-indigo-500 font-mono"
                  />
                  <p className="text-[12px] text-slate-400 mt-1">This password allows the employee to log in immediately.</p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Hire Date / Date Joined</label>
                  <input
                    type="date"
                    value={newEmployee.hire_date || newEmployee.date_joined}
                    onChange={(e) =>
                      setNewEmployee({
                        ...newEmployee,
                        hire_date: e.target.value,
                        date_joined: e.target.value,
                      })
                    }
                    className="w-full text-xs rounded-lg border border-slate-300 px-3 py-2 bg-white text-slate-900 focus:ring-2 focus:ring-indigo-500"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Date of Birth</label>
                  <input
                    type="date"
                    value={newEmployee.date_of_birth}
                    onChange={(e) =>
                      setNewEmployee({
                        ...newEmployee,
                        date_of_birth: e.target.value,
                      })
                    }
                    className="w-full text-xs rounded-lg border border-slate-300 px-3 py-2 bg-white text-slate-900 focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Portal Role</label>
                  <select
                    value={newEmployee.role}
                    onChange={(e) => setNewEmployee({ ...newEmployee, role: e.target.value as UserRole })}
                    className="w-full text-xs rounded-lg border border-slate-300 px-3 py-2 bg-white text-slate-900 focus:ring-2 focus:ring-indigo-500"
                  >
                    <option value="employee">Employee (Self-Service Portal)</option>
                    <option value="admin">Administrator (Full HR Access)</option>
                  </select>
                </div>
              </div>

              {/* Leave Entitlements */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-slate-100">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Vacation Leave Allowance (Days)</label>
                  <input
                    type="number"
                    min="0"
                    max="60"
                    value={newEmployee.annual_leave_days}
                    onChange={(e) =>
                      setNewEmployee({ ...newEmployee, annual_leave_days: parseInt(e.target.value) || 0 })
                    }
                    className="w-full text-xs rounded-lg border border-slate-300 px-3 py-2 bg-white text-slate-900"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Sick Leave Allowance (Days)</label>
                  <input
                    type="number"
                    min="0"
                    max="40"
                    disabled={newEmployee.country === 'Philippines'}
                    value={newEmployee.country === 'Philippines' ? 0 : newEmployee.sick_leave_days}
                    onChange={(e) =>
                      setNewEmployee({ ...newEmployee, sick_leave_days: parseInt(e.target.value) || 0 })
                    }
                    className="w-full text-xs rounded-lg border border-slate-300 px-3 py-2 bg-white text-slate-900"
                  />
                </div>
              </div>

              <div className="pt-3 border-t border-slate-100 flex items-center justify-end space-x-3">
                <button
                  type="button"
                  onClick={closeAdd}
                  className="px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting || isPhotoProcessing}
                  className="go-button go-button-primary"
                >
                  {isPhotoProcessing ? 'Preparing photo...' : isSubmitting ? 'Creating...' : 'Create Employee'}
                </button>
              </div>
            </form>
        </Dialog>
      )}

      {/* 2. Edit Employee Modal */}
      {editingEmployee && (
        <Dialog title="Edit employee" onClose={closeEdit} busy={isSubmitting || isPhotoProcessing}>
            {formError && (
              <div ref={showFormError} role="alert" className="mx-6 mt-4 p-3 bg-rose-50 border border-rose-200 rounded-lg flex items-start space-x-2 text-xs text-rose-700">
                <AlertCircle className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
                <span>{formError}</span>
              </div>
            )}

            <form onSubmit={handleUpdateEmployee} inert={isSubmitting} className="p-6 space-y-4 text-xs">
              {/* Profile Photo Change Field */}
              <div className="flex items-center space-x-4 p-3 bg-slate-50 border border-slate-200 rounded-lg">
                <div className="relative">
                  {editingEmployee.avatar_url && editingEmployee.avatar_url.trim() ? (
                    <img
                      src={editingEmployee.avatar_url}
                      alt={editingEmployee.full_name}
                      className="w-14 h-14 rounded-full object-cover border-2 border-indigo-500 shadow-xs"
                    />
                  ) : (
                    <div className="w-14 h-14 rounded-full bg-indigo-100 text-indigo-700 flex items-center justify-center font-bold text-lg border border-indigo-200">
                      {editingEmployee.full_name ? editingEmployee.full_name[0].toUpperCase() : <User className="w-6 h-6" />}
                    </div>
                  )}
                </div>
                <div className="space-y-1">
                  <label className="block text-xs font-semibold text-slate-800">Profile Photo</label>
                  <div className="flex items-center space-x-2">
                    <button
                      type="button"
                      onClick={() => editFileInputRef.current?.click()}
                      className="inline-flex items-center space-x-1.5 px-3 py-1.5 text-xs font-semibold bg-white border border-slate-300 text-slate-700 rounded-md hover:bg-slate-50 cursor-pointer shadow-2xs transition-colors"
                    >
                      <Camera className="w-3.5 h-3.5 text-indigo-600" />
                      <span>{editingEmployee.avatar_url ? 'Change Photo' : 'Upload Photo'}</span>
                    </button>
                    {editingEmployee.avatar_url && (
                      <button
                        type="button"
                        onClick={() => setEditingEmployee({ ...editingEmployee, avatar_url: '' })}
                        className="text-xs text-rose-600 hover:underline cursor-pointer"
                      >
                        Remove Photo
                      </button>
                    )}
                  </div>
                  <p className="text-[12px] text-slate-400">JPG, PNG, or WebP up to 2MB. Photos are resized automatically.</p>
                  <input
                    ref={editFileInputRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp" disabled={isPhotoProcessing || isSubmitting}
                    className="hidden"
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      if (file.size > 2 * 1024 * 1024) {
                        setFormError('Photo must be under 2MB.');
                        return;
                      }
                      setFormError(null);
                      setIsPhotoProcessing(true);
                      try {
                        const avatar_url = await prepareProfilePhoto(file);
                        setEditingEmployee(current => current ? { ...current, avatar_url } : current);
                      } catch (error: any) {
                        setFormError(error.message || 'Could not process the photo.');
                      } finally {
                        setIsPhotoProcessing(false);
                        e.target.value = '';
                      }
                    }}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Full Name</label>
                  <input
                    type="text"
                    required
                    value={editingEmployee.full_name}
                    onChange={(e) =>
                      setEditingEmployee({ ...editingEmployee, full_name: e.target.value })
                    }
                    className="w-full text-xs rounded-lg border border-slate-300 px-3 py-2 bg-white text-slate-900"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Email</label>
                  <input
                    type="email"
                    required
                    value={editingEmployee.email}
                    onChange={(e) =>
                      setEditingEmployee({ ...editingEmployee, email: e.target.value })
                    }
                    className="w-full text-xs rounded-lg border border-slate-300 px-3 py-2 bg-white text-slate-900"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Department</label>
                  <select
                    value={editingEmployee.department}
                    onChange={(e) =>
                      setEditingEmployee({ ...editingEmployee, department: e.target.value })
                    }
                    className="w-full text-xs rounded-lg border border-slate-300 px-3 py-2 bg-white text-slate-900 focus:ring-2 focus:ring-indigo-500"
                  >
                    {editingEmployee.department && !(OFFICIAL_DEPARTMENTS as readonly string[]).includes(editingEmployee.department) && (
                      <option value={editingEmployee.department}>
                        {editingEmployee.department} (not on the list)
                      </option>
                    )}
                    {OFFICIAL_DEPARTMENTS.map((dept) => (
                      <option key={dept} value={dept}>
                        {dept}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Job Title</label>
                  <input
                    type="text"
                    required
                    value={editingEmployee.job_title}
                    onChange={(e) =>
                      setEditingEmployee({ ...editingEmployee, job_title: e.target.value })
                    }
                    className="w-full text-xs rounded-lg border border-slate-300 px-3 py-2 bg-white text-slate-900"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1" htmlFor="edit-program-coordinator">Program Coordinator (PC)</label>
                  <select
                    id="edit-program-coordinator"
                    value={coordinatorSetting(editingEmployee.is_pc_override)}
                    onChange={(e) => setEditingEmployee({ ...editingEmployee, is_pc_override: coordinatorOverride(e.target.value as CoordinatorSetting) })}
                    className="w-full text-xs rounded-lg border border-slate-300 px-3 py-2 bg-white text-slate-900"
                  >
                    <option value="auto">Automatic: {coordinatorFromRole(editingEmployee) ? 'Yes' : 'No'} (from department and job title)</option>
                    <option value="yes">Yes, counts as a PC</option>
                    <option value="no">No, not a PC</option>
                  </select>
                  <p className="text-[12px] text-slate-500 mt-1">PCs show a PC badge and count toward the Program Coordinators needed on each holiday. Automatic means the Program Coordinator department or a &ldquo;Program Coordinator&rdquo; / &ldquo;PC&rdquo; job title.</p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Country *
                  </label>
                  <select
                    value={editingEmployee.country || ''}
                    onChange={(e) =>
                      setEditingEmployee({ ...editingEmployee, holiday_calendar: employeeCalendar(editingEmployee).country, holiday_region: employeeCalendar(editingEmployee).region, country: e.target.value })
                    }
                    className="w-full text-xs rounded-lg border border-slate-300 px-3 py-2 bg-white text-slate-900 focus:ring-2 focus:ring-indigo-500 font-medium"
                  >
                    {!openedEmployee?.country && <option value="">Not set</option>}
                    {editingEmployee.country && !EMPLOYEE_COUNTRIES.includes(editingEmployee.country) && <option value={editingEmployee.country}>{editingEmployee.country} (existing)</option>}
                    {EMPLOYEE_COUNTRIES.map((c) => (
                      <option key={c} value={c}>
                        {getCountryFlag(c)} {c}
                      </option>
                    ))}

                  </select>
                  <p className="text-[12px] text-slate-400 mt-0.5">Where the employee is based.</p>
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">State / Province / Region</label>
                  <input
                    type="text"
                    value={editingEmployee.region || ''}
                    onChange={(e) =>
                      setEditingEmployee({ ...editingEmployee, holiday_calendar: employeeCalendar(editingEmployee).country, holiday_region: employeeCalendar(editingEmployee).region, region: e.target.value })
                    }
                    placeholder="e.g. California, Metro Manila, Ontario"
                    className="w-full text-xs rounded-lg border border-slate-300 px-3 py-2 bg-white text-slate-900 focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1" htmlFor="editingEmployee-calendar">Holiday Calendar</label>
                  <select id="editingEmployee-calendar" value={employeeCalendar(editingEmployee).country}
                    onChange={(e) => setEditingEmployee({ ...editingEmployee, holiday_calendar: e.target.value, holiday_region: '' })}
                    className="w-full text-xs rounded-lg border border-slate-300 px-3 py-2 bg-white text-slate-900">
                    {!EMPLOYEE_COUNTRIES.includes(employeeCalendar(editingEmployee).country) && <option value={employeeCalendar(editingEmployee).country}>{employeeCalendar(editingEmployee).country || 'Company-wide only'} (existing)</option>}
                    {EMPLOYEE_COUNTRIES.map(c => <option key={c} value={c}>{getCountryFlag(c)} {c}</option>)}
                  </select>
                  <p className="text-[12px] text-slate-500 mt-1">Controls holiday dates and leave-day calculations, independently of country.</p>
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1" htmlFor="edit-work-phone">Work Phone</label>
                  <input
                    id="edit-work-phone"
                    type="tel"
                    maxLength={254}
                    autoComplete="off"
                    value={editingEmployee.phone ?? ''}
                    onChange={(e) => setEditingEmployee({ ...editingEmployee, phone: e.target.value })}
                    placeholder="+1 (555) 000-0000"
                    className="w-full text-xs rounded-lg border border-slate-300 px-3 py-2 bg-white text-slate-900 focus:ring-2 focus:ring-indigo-500"
                  />
                  <p className="text-[12px] text-slate-500 mt-1">The company number. A personal number goes under Personal details below.</p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Hire Date / Date Joined</label>
                  <input
                    type="date"
                    value={editingEmployee.hire_date || editingEmployee.date_joined || ''}
                    onChange={(e) =>
                      setEditingEmployee({
                        ...editingEmployee,
                        hire_date: e.target.value,
                        date_joined: e.target.value,
                      })
                    }
                    className="w-full text-xs rounded-lg border border-slate-300 px-3 py-2 bg-white text-slate-900"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Date of Birth</label>
                  <input
                    type="date"
                    value={editingEmployee.date_of_birth || editingEmployee.birthday || ''}
                    onChange={(e) =>
                      setEditingEmployee({
                        ...editingEmployee,
                        date_of_birth: e.target.value,
                        birthday: e.target.value,
                      })
                    }
                    className="w-full text-xs rounded-lg border border-slate-300 px-3 py-2 bg-white text-slate-900"
                  />
                </div>
              </div>

              <fieldset className="go-contact-fields">
                <legend>Personal details and emergency contacts <span>Optional · only HR and the employee can see these</span></legend>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1" htmlFor="edit-personal-email">Personal email</label>
                    <input
                      id="edit-personal-email"
                      type="email"
                      maxLength={254}
                      autoComplete="off"
                      value={editingEmployee.personal_email ?? ''}
                      onChange={(e) => setEditingEmployee({ ...editingEmployee, personal_email: e.target.value })}
                      className="w-full text-xs rounded-lg border border-slate-300 px-3 py-2 bg-white text-slate-900"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1" htmlFor="edit-personal-phone">Personal phone number</label>
                    <input
                      id="edit-personal-phone"
                      type="tel"
                      maxLength={254}
                      autoComplete="off"
                      value={editingEmployee.personal_phone ?? ''}
                      onChange={(e) => setEditingEmployee({ ...editingEmployee, personal_phone: e.target.value })}
                      className="w-full text-xs rounded-lg border border-slate-300 px-3 py-2 bg-white text-slate-900"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block font-semibold text-slate-700 mb-1" htmlFor="edit-home-address">Home address</label>
                    <textarea
                      id="edit-home-address"
                      rows={3}
                      maxLength={500}
                      autoComplete="off"
                      placeholder="Street, city, state or province, postal code, country"
                      value={editingEmployee.home_address ?? ''}
                      onChange={(e) => setEditingEmployee({ ...editingEmployee, home_address: e.target.value })}
                      className="w-full text-xs rounded-lg border border-slate-300 px-3 py-2 bg-white text-slate-900"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1" htmlFor="edit-emergency-name">Emergency contact name</label>
                    <input
                      id="edit-emergency-name"
                      type="text"
                      maxLength={254}
                      autoComplete="off"
                      value={editingEmployee.emergency_contact_name ?? ''}
                      onChange={(e) => setEditingEmployee({ ...editingEmployee, emergency_contact_name: e.target.value })}
                      className="w-full text-xs rounded-lg border border-slate-300 px-3 py-2 bg-white text-slate-900"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1" htmlFor="edit-emergency-phone">Emergency contact number</label>
                    <input
                      id="edit-emergency-phone"
                      type="tel"
                      maxLength={254}
                      autoComplete="off"
                      value={editingEmployee.emergency_contact_phone ?? ''}
                      onChange={(e) => setEditingEmployee({ ...editingEmployee, emergency_contact_phone: e.target.value })}
                      className="w-full text-xs rounded-lg border border-slate-300 px-3 py-2 bg-white text-slate-900"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1" htmlFor="edit-emergency-relationship">Relationship to employee</label>
                    <input
                      id="edit-emergency-relationship"
                      type="text"
                      maxLength={100}
                      autoComplete="off"
                      placeholder="e.g. Spouse, Mother, Brother"
                      value={editingEmployee.emergency_contact_relationship ?? ''}
                      onChange={(e) => setEditingEmployee({ ...editingEmployee, emergency_contact_relationship: e.target.value })}
                      className="w-full text-xs rounded-lg border border-slate-300 px-3 py-2 bg-white text-slate-900"
                    />
                  </div>
                </div>
              </fieldset>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Role</label>
                  <select
                    value={editingEmployee.role}
                    onChange={(e) =>
                      setEditingEmployee({ ...editingEmployee, role: e.target.value as UserRole })
                    }
                    className="w-full text-xs rounded-lg border border-slate-300 px-3 py-2 bg-white text-slate-900"
                  >
                    <option value="employee">Employee</option>
                    <option value="admin">Administrator</option>
                  </select>
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Account Status</label>
                  <select
                    value={editingEmployee.status}
                    onChange={(e) =>
                      setEditingEmployee({
                        ...editingEmployee,
                        status: e.target.value as EmployeeStatus,
                      })
                    }
                    className="w-full text-xs rounded-lg border border-slate-300 px-3 py-2 bg-white text-slate-900"
                  >
                    <option value="active">Active</option>
                    <option value="disabled">Disabled</option>
                  </select>
                </div>
              </div>

              {/* Password Reset Field */}
              <div className="p-3 bg-slate-50 rounded-xl border border-slate-200">
                <label className="block font-semibold text-slate-700 mb-1">
                  Reset Account Password (Optional)
                </label>
                <input
                  type="text"
                  value={editPassword}
                  onChange={(e) => setEditPassword(e.target.value)}
                  placeholder="Leave blank to keep current password"
                  className="w-full text-xs rounded-lg border border-slate-300 px-3 py-2 bg-white text-slate-900 focus:ring-2 focus:ring-[#3A5D83] font-mono"
                />
                <p className="text-[12px] text-slate-500 mt-1">
                  Type a unique temporary password (at least 12 characters) to immediately reset this employee's sign-in credentials.
                </p>
              </div>

              <div className="pt-3 border-t border-slate-100 flex items-center justify-between">
                <div>
                  {editingEmployee.id !== currentAdmin?.id && (
                    <button
                      type="button"
                      disabled={isSubmitting || isPhotoProcessing}
                      onClick={() => {
                        // The saved record, not the unsaved form: the window says whether the account is active.
                        const empToDelete = employees.find(e => e.id === editingEmployee.id) ?? openedEmployee;
                        if (unsureSaves.current.has(editingEmployee.id)) void loadEmployees();
                        setEditingEmployee(null);
                        setDeletingEmployee(empToDelete);
                      }}
                      className="px-3 py-2 text-xs font-semibold text-rose-600 hover:text-rose-700 hover:bg-rose-50 rounded-lg transition-colors flex items-center space-x-1.5 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Delete Employee</span>
                    </button>
                  )}
                </div>
                <div className="flex items-center space-x-3">
                  <button
                    type="button"
                    onClick={closeEdit}
                    className="px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-lg cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isSubmitting || isPhotoProcessing}
                    className="go-button go-button-primary"
                  >
                    {isPhotoProcessing ? 'Preparing photo...' : isSubmitting ? 'Saving...' : 'Save Changes'}
                  </button>
                </div>
              </div>
            </form>
        </Dialog>
      )}

      {/* 3. Adjust Leave Balance Modal */}
      {adjustingBalanceEmployee && (
        <div className="go-overlay fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs">
          <div className="bg-white rounded-xl shadow-xl border border-slate-200 w-full max-w-md max-h-[90dvh] overflow-y-auto">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between bg-slate-50">
              <h3 className="text-base font-semibold text-slate-900">
                Adjust Leave Balance
              </h3>
              <button
                type="button"
                onClick={() => setAdjustingBalanceEmployee(null)}
                className="p-1 rounded text-slate-400 hover:text-slate-600"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleAdjustBalance} className="p-6 space-y-4 text-xs">
              {formError && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-red-700">{formError}</p>}
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg">
                <p className="font-bold text-slate-900">
                  {adjustingBalanceEmployee.employee.full_name} ({adjustingBalanceEmployee.employee.employee_id})
                </p>
                <p className="text-slate-500 mt-0.5">{adjustingBalanceEmployee.employee.department}</p>
              </div>

              <div>
                <label htmlFor="adjust-leave-category" className="block font-semibold text-slate-700 mb-1">Leave Category</label>
                <select
                  id="adjust-leave-category"
                  disabled={isSubmitting}
                  value={selectedLeaveTypeToAdjust}
                  onChange={(e) => {
                    const type = e.target.value as LeaveType;
                    resetHistoricalUsage(); setSelectedLeaveTypeToAdjust(type);
                    const bal = adjustingBalanceEmployee.balances.find((b) => b.leave_type === type);
                    setNewAllocatedDays(String(bal ? bal.allocated_days : type === 'Vacation Leave' ? policyDefaults.annual : type === 'Sick Leave' ? policyDefaults.sick : 0));
                    setFormError(null);
                  }}
                  className="w-full text-xs rounded-lg border border-slate-300 px-3 py-2 bg-white text-slate-900"
                >
                  {LEAVE_TYPE_MASTER_DATA.map((lt) => (
                    <option key={lt.id} value={lt.name}>
                      {lt.name} {!lt.is_paid ? '(Unpaid)' : ''}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="adjust-leave-allowance" className="block font-semibold text-slate-700 mb-1">
                  New Annual Leave Allowance (Days)
                </label>
                <input
                  id="adjust-leave-allowance"
                  type="number"
                  inputMode="decimal"
                  min="0"
                  max="100"
                  step="0.5"
                  required
                  disabled={isSubmitting}
                  aria-describedby="adjust-leave-allowance-help"
                  value={newAllocatedDays}
                  onChange={(e) => { setNewAllocatedDays(e.target.value); setFormError(null); }}
                  className="w-full text-xs rounded-lg border border-slate-300 px-3 py-2 bg-white text-slate-900 font-bold"
                />
                <p id="adjust-leave-allowance-help" className="text-[12px] text-slate-500 mt-1">
                  Enter the total allowance, including leave already used. Use 0.5 for half a day (for example, 10.5). Remaining balance = allowance minus approved leave used.
                </p>
              </div>

              <fieldset className="space-y-3 rounded-lg border border-slate-200 p-3">
                <label className="flex items-center gap-2 font-semibold"><input type="checkbox" checked={historicalUsage} disabled={isSubmitting}
                  onChange={e => setHistoricalUsage(e.target.checked)} />Record previously used leave</label>
                <p className="text-slate-500">Only for leave taken outside HR Hub and not already recorded as used. Existing requests and other leave categories stay unchanged.</p>
                {historicalUsage && <>
                  <label className="block">Previously used days to add
                    <input aria-label="Previously used days to add" className="mt-1 w-full rounded-lg border p-2" type="number" min="0.5" max="100" step="0.5" required disabled={isSubmitting} value={historicalDays} onChange={e => setHistoricalDays(e.target.value)} />
                  </label>
                  <label className="block">Correction reason
                    <textarea aria-label="Correction reason" className="mt-1 w-full rounded-lg border p-2" required maxLength={1000} disabled={isSubmitting} value={historicalReason} onChange={e => setHistoricalReason(e.target.value)} />
                  </label>
                  <p role="status">After correction: {newAllocatedDays || '0'} total · {(adjustingBalanceEmployee.balances.find(b => b.leave_type === selectedLeaveTypeToAdjust)?.used_days || 0) + Number(historicalDays || 0)} used · {Number(newAllocatedDays || 0) - (adjustingBalanceEmployee.balances.find(b => b.leave_type === selectedLeaveTypeToAdjust)?.used_days || 0) - Number(historicalDays || 0)} remaining. Recorded in balance history with your name and reason.</p>
                </>}
              </fieldset>

              <div className="pt-3 border-t border-slate-100 flex items-center justify-end space-x-3">
                <button
                  type="button"
                  onClick={() => setAdjustingBalanceEmployee(null)}
                  className="px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmitting || isPhotoProcessing}
                  className="go-button go-button-primary"
                >
                  {isSubmitting ? 'Updating...' : 'Update Balance'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 4. Employee Created Credentials Notification Modal */}
      {createdEmployeeInfo && (
        <div className="go-overlay fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
          <div className="bg-white rounded-xl shadow-2xl border border-slate-200 w-full max-w-md overflow-hidden animate-in fade-in zoom-in-95 duration-150">
            <div className="px-6 py-4 border-b border-slate-100 bg-emerald-50/70 flex items-center justify-between">
              <div className="flex items-center space-x-2">
                <div className="w-8 h-8 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center">
                  <CheckCircle className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Employee Account Created!</h3>
                  <p className="text-[12px] text-emerald-700 font-medium">Ready for immediate login</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setCreatedEmployeeInfo(null)}
                className="p-1 rounded text-slate-400 hover:text-slate-600"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 space-y-4 text-xs">
              <p className="text-slate-600">
                The employee account is ready. Share these login details with <span className="font-semibold text-slate-900">{createdEmployeeInfo.full_name}</span>:
              </p>

              <div className="bg-slate-50 rounded-lg p-4 border border-slate-200 space-y-2.5 font-mono">
                <div className="flex justify-between items-center py-1 border-b border-slate-200/60">
                  <span className="text-slate-500 font-sans text-[12px]">Employee ID</span>
                  <span className="font-bold text-slate-800">{createdEmployeeInfo.employee_id}</span>
                </div>
                <div className="flex justify-between items-center py-1 border-b border-slate-200/60">
                  <span className="text-slate-500 font-sans text-[12px]">Work Email / Login</span>
                  <span className="font-bold text-[#3A5D83]">{createdEmployeeInfo.email}</span>
                </div>
                <div className="flex justify-between items-center py-1 border-b border-slate-200/60">
                  <span className="text-slate-500 font-sans text-[12px]">Temporary Password</span>
                  <span className="font-bold bg-amber-100 text-amber-900 px-2 py-0.5 rounded text-xs">
                    {createdEmployeeInfo.password}
                  </span>
                </div>
                <div className="flex justify-between items-center py-1">
                  <span className="text-slate-500 font-sans text-[12px]">Role</span>
                  <span className="font-sans capitalize bg-slate-200 text-slate-800 px-2 py-0.5 rounded text-[12px]">
                    {createdEmployeeInfo.role}
                  </span>
                </div>
              </div>

              <div className="p-3 bg-blue-50 border border-blue-200 rounded-lg text-blue-800 text-[12px] leading-relaxed">
                The employee can now open the login page, enter their email and password, and instantly access their leave portal dashboard.
              </div>

              <div className="pt-2 flex flex-col sm:flex-row items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const info = `GO Destinations HR Portal Access:\nEmployee: ${createdEmployeeInfo.full_name} (${createdEmployeeInfo.employee_id})\nWork Email: ${createdEmployeeInfo.email}\nTemporary Password: ${createdEmployeeInfo.password}\nPortal URL: https://hr.godestinationservices.com/`;
                    navigator.clipboard?.writeText(info);
                    showToast({
                      type: 'success',
                      title: 'Credentials Copied!',
                      message: 'Login instructions and password copied to clipboard.',
                    });
                  }}
                  className="w-full sm:w-auto px-4 py-2 text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-lg border border-slate-200 transition-colors"
                >
                  Copy Login Credentials
                </button>
                <button
                  type="button"
                  onClick={() => setCreatedEmployeeInfo(null)}
                  className="go-button go-button-primary w-full sm:w-auto"
                >
                  Done & Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 4. Delete Employee Confirmation Modal */}
      {deletingEmployee && (
        <div className="go-overlay fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 backdrop-blur-xs animate-in fade-in">
          <div className="go-surface bg-white rounded-2xl shadow-xl border border-slate-200 w-full max-w-lg overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between bg-rose-50/60">
              <div className="flex items-center space-x-2 text-rose-700">
                <Trash2 className="w-5 h-5" />
                <h3 className="text-sm font-bold">Delete Employee Record</h3>
              </div>
              <button
                type="button"
                onClick={() => setDeletingEmployee(null)}
                className="p-1 rounded text-slate-400 hover:text-slate-600"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-6 space-y-4">
              <p className="text-xs text-slate-600 leading-relaxed">
                Are you sure you want to permanently delete{' '}
                <strong className="text-slate-900 font-semibold">{deletingEmployee.full_name}</strong> (
                {deletingEmployee.employee_id})?
              </p>
              <div className="p-3.5 bg-slate-50 border border-slate-200/80 rounded-xl text-[12px] text-slate-500 space-y-1">
                <p><strong>Department:</strong> {deletingEmployee.department}</p>
                <p><strong>Role:</strong> {deletingEmployee.role === 'admin' ? 'Administrator' : 'Employee'}</p>
              </div>
              <div className="go-delete-warning" role="note">
                <p><strong>This permanently erases:</strong></p>
                <ul>
                  <li>their profile, contracts and other documents</li>
                  <li>every leave request with its attachments, and all leave balances</li>
                  <li>their holiday shifts and onboarding checklists</li>
                </ul>
                <p>Their past leave also disappears from your reports. This cannot be undone.</p>
              </div>
              <p className="text-xs text-slate-700 leading-relaxed">
                {deletingEmployee.status === 'active'
                  ? <><strong>Has this person left the company?</strong> Disable the account instead. They can no longer sign in, and all their records are kept.</>
                  : <><strong>This account is already disabled.</strong> They cannot sign in, and all their records are kept. You only need to delete it if the records must be erased.</>}
              </p>
              <div className="flex flex-wrap items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setDeletingEmployee(null)}
                  disabled={isDeleting}
                  className="px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 rounded-xl transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleDeleteEmployee}
                  disabled={isDeleting}
                  className="px-4 py-2 text-xs font-semibold text-rose-700 border border-rose-300 bg-white rounded-xl hover:bg-rose-50 disabled:opacity-50 transition-colors"
                >
                  {isDeleting ? 'Deleting...' : 'Delete everything'}
                </button>
                {deletingEmployee.status === 'active' && (
                  <button
                    type="button"
                    onClick={() => { const employee = deletingEmployee; setDeletingEmployee(null); void handleToggleStatus(employee); }}
                    disabled={isDeleting}
                    className="go-button go-button-primary"
                  >
                    Disable account
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 5. Employee Documents Modal (Admin Only) */}
      {selectedDocsEmployee && (
        <EmployeeDocumentsModal
          employee={selectedDocsEmployee}
          onClose={() => setSelectedDocsEmployee(null)}
        />
      )}
    </div>
  );
};
