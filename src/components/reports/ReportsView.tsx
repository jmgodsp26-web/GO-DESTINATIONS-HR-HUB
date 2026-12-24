import { easternDate } from '../../utils/easternTime';
import { reportRange, recentPayPeriods, payPeriodOf, rangeLabel } from '../../utils/reportPeriod';
import { matchesCategory, daysInRange, datesInRange, overlapsRange, employeeLeaveSummaryCsv } from '../../utils/leaveReport';
import { LoadError, RefreshStatus } from '../common/LoadFeedback';
import { useViewPreference } from '../../hooks/useViewPreference';
import { PageHeading } from '../common/WorkspaceUI';
import { csvRow } from '../../utils/csv';
import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { api } from '../../services/api';
import {
  LeaveRequest,
  EmployeeEntry,
  LeaveBalance,
  LeaveType,
  OFFICIAL_DEPARTMENTS,
  LEAVE_TYPE_MASTER_DATA,
  getLeaveTypeConfig,
} from '../../types';
import {
  Download,
  Filter,
  Users,
  Clock,
  CheckCircle2,
  TrendingUp,
  Building2,
  RefreshCw,
  Sparkles,
  PieChart,
} from 'lucide-react';

export const ReportsView: React.FC = () => {
  const { user } = useAuth();
  const { showToast } = useToast();

  const [requests, setRequests] = useState<LeaveRequest[]>([]);
  const [employees, setEmployees] = useState<(EmployeeEntry & { leave_balances: LeaveBalance[] })[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState('');
  const [hasLoaded, setHasLoaded] = useState(false);
  const [timeRange, setTimeRange] = useViewPreference<string>('reports/ReportsView.tsx:timeRange', 'ytd');
  const [departmentFilter, setDepartmentFilter] = useViewPreference<string>('reports/ReportsView.tsx:departmentFilter', 'All');
  const [category, setCategory] = useViewPreference<string>('reports/ReportsView.tsx:category', 'all');
  const today = easternDate();
  const range = useMemo(() => reportRange(timeRange, today), [timeRange, today]);
  const payPeriods = useMemo(() => recentPayPeriods(today, 6), [today]);
  const isCustom = timeRange.startsWith('custom:');
  const leaveTypeNames = useMemo(() => LEAVE_TYPE_MASTER_DATA.map(t => t.name as string), []);
  const categoryTypes = useMemo(() => leaveTypeNames.filter(t => matchesCategory(t, category)), [leaveTypeNames, category]);
  /** Leave days of a request inside the chosen period (requests crossing the edge are split). */
  const inPeriod = useCallback((r: LeaveRequest) => daysInRange(r, range), [range]);
  const [isExporting, setIsExporting] = useState<boolean>(false);

  const loadData = useCallback(async () => {
    setIsLoading(true); setLoadError('');
    try {
      const [reqData, empData] = await Promise.all([
        api.getLeaveRequests(),
        api.getEmployeesWithoutPhotos(),
      ]);
      setRequests(reqData);
      setEmployees(empData);
      setHasLoaded(true);
    } catch (err: any) {
      setLoadError(err.message || 'Could not load records.');
      if (!err?.message?.includes('Session expired') && !err?.message?.includes('token')) {
        console.error('Failed to load report data:', err);
        showToast({
          type: 'error',
          title: 'Error Loading Reports',
          message: err.message || 'Could not fetch leave analytics.',
        });
      }
    } finally {
      setIsLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Standardized official company departments
  const departments = useMemo(() => {
    return OFFICIAL_DEPARTMENTS;
  }, []);

  // Requests with any leave day in the period, for the chosen department and category
  const filteredRequests = useMemo(() => {
    return requests.filter((r) => {
      if (departmentFilter !== 'All' && r.employee_department !== departmentFilter) return false;
      if (!matchesCategory(r.leave_type, category)) return false;
      return overlapsRange(r, range);
    });
  }, [requests, departmentFilter, category, range]);

  const approvedRequests = useMemo(
    () => filteredRequests.filter((r) => r.status === 'Approved'),
    [filteredRequests]
  );
  const pendingRequests = useMemo(
    () => filteredRequests.filter((r) => r.status === 'Pending'),
    [filteredRequests]
  );
  const rejectedRequests = useMemo(
    () => filteredRequests.filter((r) => r.status === 'Rejected'),
    [filteredRequests]
  );

  const totalApprovedDays = useMemo(() => {
    return Math.round(approvedRequests.reduce((sum, r) => sum + inPeriod(r), 0) * 100) / 100;
  }, [approvedRequests, inPeriod]);

  const totalPendingDays = useMemo(() => {
    return Math.round(pendingRequests.reduce((sum, r) => sum + inPeriod(r), 0) * 100) / 100;
  }, [pendingRequests, inPeriod]);

  // Leave Type Breakdown
  const leaveTypeStats = useMemo(() => {
    const counts: Record<string, number> = {};
    approvedRequests.forEach((r) => {
      counts[r.leave_type] = Math.round(((counts[r.leave_type] || 0) + inPeriod(r)) * 100) / 100;
    });

    const total = Object.values(counts).reduce((a, b) => a + b, 0) || 1;
    return Object.entries(counts).map(([type, days]) => ({
      type,
      days,
      percentage: Math.round((days / total) * 100),
    })).sort((a, b) => b.days - a.days);
  }, [approvedRequests, inPeriod]);

  // Department Statistics
  const departmentStats = useMemo(() => {
    const map: Record<
      string,
      { totalStaff: number; approvedDays: number; pendingCount: number }
    > = {};

    // Pre-populate with official departments
    OFFICIAL_DEPARTMENTS.forEach((dept) => {
      map[dept] = { totalStaff: 0, approvedDays: 0, pendingCount: 0 };
    });

    employees.forEach((emp) => {
      const dept = emp.department || 'Other';
      if (!map[dept]) {
        map[dept] = { totalStaff: 0, approvedDays: 0, pendingCount: 0 };
      }
      map[dept].totalStaff += 1;
    });

    approvedRequests.forEach((r) => {
      const dept = r.employee_department || 'Other';
      if (map[dept]) {
        map[dept].approvedDays = Math.round((map[dept].approvedDays + inPeriod(r)) * 100) / 100;
      }
    });

    pendingRequests.forEach((r) => {
      const dept = r.employee_department || 'Other';
      if (map[dept]) {
        map[dept].pendingCount += 1;
      }
    });

    const maxDays = Math.max(...Object.values(map).map((m) => m.approvedDays), 1);

    return Object.entries(map)
      .map(([dept, data]) => ({
        department: dept,
        totalStaff: data.totalStaff,
        approvedDays: data.approvedDays,
        pendingCount: data.pendingCount,
        avgPerStaff: (data.approvedDays / (data.totalStaff || 1)).toFixed(1),
        barWidthPercent: Math.min(100, Math.round((data.approvedDays / maxDays) * 100)),
      }))
      .filter((dept) => dept.totalStaff > 0 || dept.approvedDays > 0 || dept.pendingCount > 0)
      .sort((a, b) => b.approvedDays - a.approvedDays || a.department.localeCompare(b.department));
  }, [employees, approvedRequests, pendingRequests, inPeriod]);

  const fileTag = (range ? `${range[0]}_to_${range[1]}` : 'all-dates') + (category === 'all' ? '' : '_' + (category === 'unpaid' ? 'UTO' : category).replace(/\s+/g, '-'));
  const download = (csv: string, name: string) => {
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob); const link = document.createElement('a');
    link.href = url; link.download = name; document.body.appendChild(link); link.click(); document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const approvedPeople = useMemo(() => new Set(approvedRequests.filter(r => inPeriod(r) > 0).map(r => r.employee_id)).size, [approvedRequests, inPeriod]);
  const handleExportSummary = () => {
    download(employeeLeaveSummaryCsv(filteredRequests, employees, range, categoryTypes), `HR_Hub_Leave_Summary_${fileTag}_${easternDate()}.csv`);
    showToast({ type: 'success', title: 'Summary exported', message: `${approvedPeople} ${approvedPeople === 1 ? 'employee' : 'employees'} with approved leave in ${rangeLabel(range)}.` });
  };

  // Generate and trigger real CSV export
  const handleExportCSV = () => {
    setIsExporting(true);
    try {
      const headers = [
        'Request ID',
        'Employee ID',
        'Employee Name',
        'Department',
        'Leave Type',
        'Start Date',
        'End Date',
        'Days Count',
        'Days in Period',
        'Dates in Period',
        'Is Half Day',
        'Reason',
        'Status',
        'Submitted At',
        'Admin Note',
      ];

      const codes = new Map(employees.map(e => [e.id, e.employee_id]));
      const rows = filteredRequests.map(r => [r.id, codes.get(r.employee_id) || r.employee_id, r.employee_name, r.employee_department, r.leave_type, r.start_date, r.end_date, r.total_days, inPeriod(r), datesInRange(r, range).join('; '), r.is_half_day ? 'Yes' : 'No', r.reason, r.status, r.submitted_at, r.admin_note]);
      const csvContent = [headers, ...rows].map(csvRow).join('\r\n');
      const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.setAttribute('href', url);
      link.setAttribute(
        'download',
        `HR_Hub_Leave_Report_${fileTag}_${easternDate()}.csv`
      );
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);

      showToast({
        type: 'success',
        title: 'Report Exported',
        message: `Successfully downloaded CSV report with ${filteredRequests.length} leave records.`,
      });
    } catch (err: any) {
      showToast({
        type: 'error',
        title: 'Export Failed',
        message: err.message || 'Could not generate CSV file.',
      });
    } finally {
      setIsExporting(false);
    }
  };

  if (!hasLoaded) return <div><PageHeading eyebrow="HR Hub" title="Reports" description="Your records and requests" />{loadError ? <LoadError onRetry={loadData} /> : <p className="go-refresh-status" role="status">Loading reports…</p>}</div>;
  return (
    <div className="space-y-6 animate-in fade-in duration-200">
      {loadError && <LoadError message="Could not refresh. Information below may be out of date." onRetry={loadData} />}<RefreshStatus active={isLoading && hasLoaded} />
      {/* Header */}
      <div className="go-page-header flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <PageHeading eyebrow="Team insights" title="Reports" description="Leave days are counted on the dates they fall, so leave that crosses a pay period is split between periods." />

        {/* Action Controls */}
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={loadData}
            disabled={isLoading}
            className="go-icon-button"
            title="Refresh Data"
            aria-label="Refresh data"
          >
            <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin text-indigo-600' : ''}`} />
          </button>
          <button
            type="button"
            onClick={handleExportCSV}
            disabled={isExporting || isLoading || filteredRequests.length === 0}
            className="flex items-center space-x-2 px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-semibold transition-all shadow-xs disabled:opacity-50"
          >
            <Download className="w-4 h-4" />
            <span>{isExporting ? 'Generating CSV...' : 'Export details'}</span>
          </button>
          <button
            type="button"
            id="reports-export-summary-btn"
            onClick={handleExportSummary}
            disabled={isLoading || approvedPeople === 0}
            title="One row per employee with approved leave days by type and the dates, for payroll"
            className="flex items-center space-x-2 px-3.5 py-2 bg-white border border-slate-300 text-slate-800 rounded-xl text-xs font-semibold transition-all shadow-xs disabled:opacity-50"
          >
            <Download className="w-4 h-4" />
            <span>Export summary per employee</span>
          </button>
        </div>
      </div>

      {/* Filters Bar */}
      <div className="go-surface bg-white rounded-2xl border border-slate-200/80 p-4 shadow-xs">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center space-x-1.5 text-slate-600 font-medium">
              <Filter className="w-3.5 h-3.5 text-slate-400" />
              <span>Timeframe:</span>
            </div>
            <select
              id="reports-timeframe"
              aria-label="Timeframe"
              value={isCustom ? 'custom' : timeRange}
              onChange={(e) => {
                if (e.target.value !== 'custom') { setTimeRange(e.target.value); return; }
                const start = range || reportRange(payPeriodOf(today), today)!;
                setTimeRange(`custom:${start[0]}:${start[1]}`);
              }}
              className="rounded-xl border border-slate-200 px-3 py-1.5 bg-white text-slate-800 font-medium focus:ring-2 focus:ring-indigo-500/20 focus:outline-none"
            >
              <optgroup label="Pay periods (1st–15th, 16th–end)">
                {payPeriods.map(p => <option key={p.value} value={p.value}>{p.label}</option>)}
              </optgroup>
              <option value="custom">Custom dates…</option>
              <option value="ytd">This year to today</option>
              {[...new Set([easternDate().slice(0, 4), ...requests.map(r => r.start_date.slice(0, 4))])].sort().reverse().map(year => <React.Fragment key={year}><option value={`year:${year}`}>{year} · Full year</option>{[1,2,3,4].map(q => <option key={q} value={`quarter:${year}:${q}`}>{year} · Quarter {q}</option>)}</React.Fragment>)}
              <option value="all">All dates</option>
            </select>
            {isCustom && range && (
              <span className="flex items-center gap-1.5">
                <input type="date" id="reports-custom-start" aria-label="From date" value={range[0]} max={range[1]}
                  onChange={(e) => e.target.value && setTimeRange(`custom:${e.target.value}:${range[1]}`)}
                  className="rounded-xl border border-slate-200 px-2.5 py-1.5 bg-white text-slate-800 font-medium" />
                <span className="text-slate-400">to</span>
                <input type="date" id="reports-custom-end" aria-label="To date" value={range[1]} min={range[0]}
                  onChange={(e) => e.target.value && setTimeRange(`custom:${range[0]}:${e.target.value}`)}
                  className="rounded-xl border border-slate-200 px-2.5 py-1.5 bg-white text-slate-800 font-medium" />
              </span>
            )}

            <div className="flex items-center space-x-1.5 text-slate-600 font-medium ml-0 sm:ml-2">
              <PieChart className="w-3.5 h-3.5 text-slate-400" />
              <span>Category:</span>
            </div>
            <select
              id="reports-category"
              aria-label="Category"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="rounded-xl border border-slate-200 px-3 py-1.5 bg-white text-slate-800 font-medium focus:ring-2 focus:ring-indigo-500/20 focus:outline-none"
            >
              <option value="all">All leave types</option>
              <option value="unpaid">Unpaid leave (UTO)</option>
              <option value="paid">Paid leave</option>
              <optgroup label="One leave type">
                {leaveTypeNames.filter(t => t !== 'Unpaid Leave').map(t => <option key={t} value={t}>{t}</option>)}
              </optgroup>
            </select>

            <div className="flex items-center space-x-1.5 text-slate-600 font-medium ml-0 sm:ml-2">
              <Building2 className="w-3.5 h-3.5 text-slate-400" />
              <span>Department:</span>
            </div>
            <select
              value={departmentFilter}
              onChange={(e) => setDepartmentFilter(e.target.value)}
              className="rounded-xl border border-slate-200 px-3 py-1.5 bg-white text-slate-800 font-medium focus:ring-2 focus:ring-indigo-500/20 focus:outline-none"
            >
              <option value="All">All Departments</option>
              {departments.map((dept) => (
                <option key={dept} value={dept}>
                  {dept}
                </option>
              ))}
            </select>
          </div>

          <div className="text-slate-500 text-[12px] font-normal text-right">
            <div className="font-semibold text-slate-800" id="reports-period-label">{rangeLabel(range)}</div>
            Matching records: <span className="font-semibold text-slate-800">{filteredRequests.length}</span>
          </div>
        </div>
      </div>

      {/* KPI Cards Grid */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5 sm:gap-4">
        <div className="go-surface bg-white rounded-2xl border border-slate-200/80 p-4 sm:p-5 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="go-report-stat-label">Approved leave</span>
            <span className="p-1.5 bg-emerald-50 text-emerald-700 rounded-lg">
              <CheckCircle2 className="w-4 h-4" />
            </span>
          </div>
          <div className="mt-3 flex items-baseline space-x-2">
            <span className="text-2xl sm:text-3xl font-bold text-slate-900 tabular-nums">
              {totalApprovedDays}
            </span>
            <span className="text-xs font-semibold text-slate-500">days taken</span>
          </div>
          <p className="text-[12px] text-slate-400 mt-1">Across {approvedRequests.length} approved applications</p>
        </div>

        <div className="go-surface bg-white rounded-2xl border border-slate-200/80 p-4 sm:p-5 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="go-report-stat-label">Pending review</span>
            <span className="p-1.5 bg-amber-50 text-amber-700 rounded-lg">
              <Clock className="w-4 h-4" />
            </span>
          </div>
          <div className="mt-3 flex items-baseline space-x-2">
            <span className="text-2xl sm:text-3xl font-bold text-amber-600 tabular-nums">
              {pendingRequests.length}
            </span>
            <span className="text-xs font-semibold text-slate-500">requests</span>
          </div>
          <p className="text-[12px] text-slate-400 mt-1">{totalPendingDays} days currently awaiting sign-off</p>
        </div>

        <div className="go-surface bg-white rounded-2xl border border-slate-200/80 p-4 sm:p-5 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="go-report-stat-label">Workforce size</span>
            <span className="p-1.5 bg-indigo-50 text-indigo-700 rounded-lg">
              <Users className="w-4 h-4" />
            </span>
          </div>
          <div className="mt-3 flex items-baseline space-x-2">
            <span className="text-2xl sm:text-3xl font-bold text-slate-900 tabular-nums">
              {employees.length}
            </span>
            <span className="text-xs font-semibold text-slate-500">team members</span>
          </div>
          <p className="text-[12px] text-slate-400 mt-1">
            Across {departmentStats.length} {departmentStats.length === 1 ? 'department' : 'departments'}
          </p>
        </div>

        <div className="go-surface bg-white rounded-2xl border border-slate-200/80 p-4 sm:p-5 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="go-report-stat-label">Average absence</span>
            <span className="p-1.5 bg-purple-50 text-purple-700 rounded-lg">
              <TrendingUp className="w-4 h-4" />
            </span>
          </div>
          <div className="mt-3 flex items-baseline space-x-2">
            <span className="text-2xl sm:text-3xl font-bold text-slate-900 tabular-nums">
              {(totalApprovedDays / (employees.length || 1)).toFixed(1)}
            </span>
            <span className="text-xs font-semibold text-slate-500">days/staff</span>
          </div>
          <p className="text-[12px] text-slate-400 mt-1">Average leave consumed per employee</p>
        </div>
      </div>

      {/* Main Analysis Sections */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Department Utilization Breakdown */}
        <div className="lg:col-span-2 go-surface bg-white rounded-2xl border border-slate-200/80 p-5 sm:p-6 shadow-xs">
          <div className="flex items-center justify-between pb-4 mb-4 border-b border-slate-100">
            <div>
              <h2 className="text-sm font-bold text-slate-900">Leave by Department</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Distribution of approved leave days and pending load by division
              </p>
            </div>
            <span className="text-[12px] font-medium text-slate-400 bg-slate-50 px-2.5 py-1 rounded-lg border border-slate-200/70">
              {departmentStats.length} departments
            </span>
          </div>

          <div className="space-y-4">
            {departmentStats.map((dept) => (
              <div key={dept.department} className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <div className="flex items-center space-x-2">
                    <span className="font-semibold text-slate-800">{dept.department}</span>
                    <span className="text-[12px] text-slate-400 bg-slate-100 px-1.5 py-0.2 rounded font-medium">
                      {dept.totalStaff} staff
                    </span>
                    {dept.pendingCount > 0 && (
                      <span className="text-[12px] text-amber-700 bg-amber-50 border border-amber-200/80 px-1.5 py-0.2 rounded font-medium">
                        {dept.pendingCount} pending
                      </span>
                    )}
                  </div>
                  <div className="text-right">
                    <span className="font-bold text-slate-900 tabular-nums">{dept.approvedDays}</span>{' '}
                    <span className="text-slate-500">days ({dept.avgPerStaff}d / person)</span>
                  </div>
                </div>

                {/* Progress bar */}
                <div className="w-full bg-slate-100 rounded-full h-2 overflow-hidden">
                  <div
                    className="bg-indigo-600 h-2 rounded-full transition-all duration-300"
                    style={{ width: `${dept.barWidthPercent}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Leave Type Distribution */}
        <div className="go-surface bg-white rounded-2xl border border-slate-200/80 p-5 sm:p-6 shadow-xs">
          <div className="flex items-center justify-between pb-4 mb-4 border-b border-slate-100">
            <div>
              <h2 className="text-sm font-bold text-slate-900">Leave Type Share</h2>
              <p className="text-xs text-slate-500 mt-0.5">Ratio of categories approved</p>
            </div>
            <PieChart className="w-4 h-4 text-slate-400" />
          </div>

          {leaveTypeStats.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-400">
              No approved leaves in selected timeframe.
            </div>
          ) : (
            <div className="space-y-3.5">
              {leaveTypeStats.map((item) => {
                const getBadgeColor = (type: string) => {
                  switch (type) {
                    case 'Vacation Leave':
                      return 'bg-indigo-500 text-white';
                    case 'Sick Leave':
                      return 'bg-rose-500 text-white';
                    case 'Emergency Leave':
                      return 'bg-amber-500 text-white';
                    case 'Medical Leave':
                      return 'bg-teal-500 text-white';
                    case 'Other Leave':
                      return 'bg-cyan-600 text-white';
                    case 'Unpaid Leave':
                      return 'bg-slate-500 text-white';
                    default:
                      return 'bg-indigo-500 text-white';
                  }
                };

                return (
                  <div key={item.type} className="p-3 rounded-xl bg-slate-50/70 border border-slate-100">
                    <div className="flex items-center justify-between mb-1.5">
                      <span className="text-xs font-semibold text-slate-800">{item.type}</span>
                      <span className="text-xs font-bold text-slate-900 tabular-nums">
                        {item.days} days ({item.percentage}%)
                      </span>
                    </div>
                    <div className="w-full bg-slate-200/80 rounded-full h-1.5 overflow-hidden">
                      <div
                        className={`h-1.5 rounded-full ${getBadgeColor(item.type)}`}
                        style={{ width: `${item.percentage}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {leaveTypeStats.length > 0 && (
            <div className="mt-5 p-3 rounded-xl bg-indigo-50/60 border border-indigo-100 text-indigo-900 text-xs flex items-start space-x-2">
              <Sparkles className="w-4 h-4 text-indigo-600 shrink-0 mt-0.5" />
              <p className="leading-relaxed text-[12px]">
                {leaveTypeStats[0].type} accounts for the largest share of approved leave in this view ({leaveTypeStats[0].percentage}% of {leaveTypeStats.reduce((sum, item) => sum + item.days, 0)} days).
              </p>
            </div>
          )}
        </div>
      </div>

      {/* Filtered Records Summary Table */}
      <div className="go-surface bg-white rounded-2xl border border-slate-200/80 p-5 sm:p-6 shadow-xs">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 mb-4 border-b border-slate-100">
          <div>
            <h2 className="text-sm font-bold text-slate-900">Leave Requests</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Comprehensive transaction log for audit and verification
            </p>
          </div>
          <span className="text-xs text-slate-400">
            Showing <strong className="text-slate-800 font-semibold">{filteredRequests.length}</strong> records
          </span>
        </div>

        {filteredRequests.length === 0 ? (
          <div className="py-12 text-center text-xs text-slate-400">
            No records found for the chosen filters.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs text-slate-600 border-collapse">
              <thead>
                <tr className="border-b border-slate-200/80 text-slate-400 text-[12px] font-semibold uppercase tracking-wider">
                  <th className="pb-3 pr-4">Employee</th>
                  <th className="pb-3 px-4">Department</th>
                  <th className="pb-3 px-4">Leave Type</th>
                  <th className="pb-3 px-4">Duration</th>
                  <th className="pb-3 px-4 text-center">Days</th>
                  <th className="pb-3 px-4 text-center">Status</th>
                  <th className="pb-3 pl-4">Reason / Notes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredRequests.slice(0, 15).map((r) => (
                  <tr key={r.id} className="hover:bg-slate-50/70 transition-colors">
                    <td className="py-3 pr-4 font-semibold text-slate-900 whitespace-nowrap">
                      {r.employee_name}
                    </td>
                    <td className="py-3 px-4 text-slate-600 whitespace-nowrap">{r.employee_department}</td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[12px] font-semibold ${
                          getLeaveTypeConfig(r.leave_type).badgeClass
                        }`}
                      >
                        {r.leave_type}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-slate-500 whitespace-nowrap tabular-nums">
                      {r.start_date} → {r.end_date}
                    </td>
                    <td className="py-3 px-4 text-center font-bold text-slate-800 tabular-nums" title={inPeriod(r) !== r.total_days ? `${inPeriod(r)} of ${r.total_days} days fall in this period` : undefined}>
                      {inPeriod(r)}d{inPeriod(r) !== r.total_days && <span className="block text-[11px] font-medium text-slate-400">of {r.total_days}d</span>}
                    </td>
                    <td className="py-3 px-4 text-center whitespace-nowrap">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[12px] font-semibold uppercase tracking-wider ${
                          r.status === 'Approved'
                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200/80'
                            : r.status === 'Rejected'
                            ? 'bg-rose-50 text-rose-700 border border-rose-200/80'
                            : 'bg-amber-50 text-amber-700 border border-amber-200/80'
                        }`}
                      >
                        {r.status}
                      </span>
                    </td>
                    <td className="py-3 pl-4 text-slate-500 max-w-xs truncate" title={r.reason}>
                      {r.reason || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {filteredRequests.length > 15 && (
              <div className="pt-3 text-center text-xs text-slate-400">
                Displaying the first 15 records. Use <strong>Export details</strong> above to download all{' '}
                {filteredRequests.length} rows.
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
