import { easternDate } from '../../utils/easternTime';
import { TeamCelebrations } from './TeamCelebrations';
import React, { useCallback, useEffect, useState } from 'react';
import { OnboardingWidget } from '../onboarding/OnboardingWidget';
import { CalendarDays, Plus, Briefcase, History, Plane, ArrowRight, FolderOpen, RefreshCw, Ticket, FileText, ChevronRight, PieChart } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useSections } from '../../hooks/useSections';
import { DataRegion } from '../common/LoadFeedback';
import { DateTile, MoonMark, Reveal, SectionCard, StatusPill, SunMark, leaveIcon } from '../common/WorkspaceUI';
import { balanceCardFigures, countdownLabel, formatDayCount, formatLeaveSpan, formatShortDate, formatStamp, greetingFor, heroTip, homeRequests, inDaysLabel, isNightHour, leaveTypeList, nextTimeOff, ticketParts } from '../../utils/brandDisplay';
import { AnnouncementNote } from '../announcements/AnnouncementsView';
import { DocumentActions } from '../documents/DocumentActions';
import { LeaveRequestModal } from '../leave/LeaveRequestModal';
import { HolidayShiftRequestModal } from '../holidays/HolidayShiftRequestModal';
import { employeeCalendar } from '../../utils/employeeCalendar';
import { getUpcomingHolidays } from '../../utils/countryUtils';
import { downloadIcsFile } from '../../utils/calendar';
import { api } from '../../services/api';
import type { LeaveBalance, LeaveRequest, Holiday, EmployeeDocument, HolidayShiftRequest } from '../../types';

/** How many rows each home card shows before "View all". */
const HOME_ROWS = 5, HOME_HOLIDAYS = 3, HOME_DOCUMENTS = 3;

export const EmployeeDashboard: React.FC<{ onNavigateTab: (tab: string) => void }> = ({ onNavigateTab }) => {
  const { user, unreadCount } = useAuth();
  const [balances, setBalances] = useState<LeaveBalance[]>([]), [requests, setRequests] = useState<LeaveRequest[]>([]);
  const [holidays, setHolidays] = useState<Holiday[]>([]), [shifts, setShifts] = useState<HolidayShiftRequest[]>([]);
  const [documents, setDocuments] = useState<EmployeeDocument[]>([]);
  const [leaveOpen, setLeaveOpen] = useState(false), [shiftOpen, setShiftOpen] = useState(false);
  const [shiftHoliday, setShiftHoliday] = useState<string>();
  const { sections, run } = useSections();
  const load = useCallback(() => {
    const today = easternDate();
    const dashboard = api.getPersonalDashboard();
    void run('balances', () => dashboard.then(data => data.balances), setBalances);
    void run('requests', () => dashboard.then(data => data.requests), setRequests);
    void run('holidays', () => dashboard.then(data => data.holidays), data => setHolidays(getUpcomingHolidays(data, { referenceDateStr: today, strictFutureOnly: false, userLocation: employeeCalendar(user) })));
    void run('shifts', () => dashboard.then(data => data.shifts), setShifts);
    void run('documents', () => dashboard.then(() => api.getMyDocuments()), setDocuments);
  }, [run, user?.id, user?.country, user?.holiday_calendar, user?.holiday_region, user?.timezone]);
  useEffect(load, [load]);
  if (!user) return null;

  const today = easternDate(), name = user.full_name.split(' ')[0], hour = new Date().getHours();
  const calendar = employeeCalendar(user).country;
  const pendingShifts = shifts.filter(s => s.status === 'Pending');
  const waiting = requests.filter(r => r.status === 'Pending').length + pendingShifts.length;
  const trip = nextTimeOff(requests, today);
  const vacation = balances.find(b => b.leave_type === 'Vacation Leave');
  // Unpaid leave has no allowance to show; the rest is split into what the employee can use and what is not set up.
  const paid = balances.filter(b => b.leave_type !== 'Unpaid Leave');
  const usable = paid.filter(b => b.allocated_days > 0);
  const unassigned = paid.filter(b => b.allocated_days <= 0 && b.leave_type !== 'Holiday Shift Credit');
  const tip = sections.balances?.ready && sections.requests?.ready ? heroTip({ vacation, next: trip }) : 'Loading your time off…';
  const busy = Object.values(sections).some(s => s.loading);
  const retryRequests = () => void run('requests', () => api.getLeaveRequests({ scope: 'mine' }), setRequests);
  const openShift = (holidayId?: string) => { setShiftHoliday(holidayId); setShiftOpen(true); };

  // One list for everything about the employee's requests: next time off, what HR still has, the latest decisions.
  const leaveRows = homeRequests(requests, today, HOME_ROWS).map(({ request: r, role }) => ({
    key: r.id, date: r.start_date, title: r.leave_type as string, detail: formatLeaveSpan(r), status: r.status as string, recent: role === 'recent',
    note: role === 'current' ? 'You’re on this leave now' : role === 'next' ? `Next time off · ${countdownLabel(today, r.start_date)}` : r.admin_note ? `HR: ${r.admin_note}` : `Submitted ${formatStamp(r.submitted_at)}`,
    open: () => onNavigateTab(`personal/leave?request=${encodeURIComponent(r.id)}`),
  }));
  const shiftRows = pendingShifts.map(s => {
    const holiday = holidays.find(h => h.id === s.holiday_id);
    return { key: s.id, date: holiday?.date || s.holiday_date, title: 'Holiday shift', detail: holiday?.name || s.holiday_name || 'Holiday shift request', status: 'Pending', recent: false,
      note: s.created_at ? `Submitted ${formatStamp(s.created_at)}` : '', open: () => onNavigateTab('holidays') };
  });
  // Pending holiday shifts sit with the other requests waiting on HR, ahead of past decisions.
  const myRequests = [...leaveRows.filter(row => !row.recent), ...shiftRows, ...leaveRows.filter(row => row.recent)].slice(0, HOME_ROWS);
  const requestsReady = Boolean(sections.requests?.ready && sections.shifts?.ready);

  return <div className="go-dashboard go-employee-workspace go-personal-home go-home go-home-clean">
    <section className="go-hello" aria-label="Welcome and quick actions">
      <div className="go-hello-copy">
        <h1 className="go-hello-title">{greetingFor(hour)}, <span>{name}!</span>{isNightHour(hour) ? <MoonMark /> : <SunMark />}</h1>
        <p className="go-hello-line"><Plane size={16} aria-hidden="true" />{tip}</p>
      </div>
      <div className="go-hello-actions">
        <button id="dashboard-request-leave-btn" type="button" disabled={!sections.balances?.ready || Boolean(sections.balances?.error)} onClick={() => setLeaveOpen(true)} className="go-button go-button-accent"><Plus size={16} />Request leave</button>
        <button type="button" disabled={!sections.holidays?.ready || Boolean(sections.holidays?.error)} onClick={() => openShift()} className="go-button go-button-inverse"><Briefcase size={16} />Holiday shift</button>
        <button type="button" className="go-button go-button-inverse go-hello-refresh" aria-label="Refresh" title="Refresh" disabled={busy} onClick={() => { api.invalidateReadCache(); load(); }}><RefreshCw size={16} aria-hidden="true" /></button>
      </div>
    </section>

    <OnboardingWidget onNavigate={onNavigateTab} />

    {/* Two independent columns, so a short card never leaves a hole beside a tall one. On narrow screens they merge into one list in reading order. */}
    <div className="go-home-columns">
      <div className="go-home-col">
        <SectionCard className="go-home-balances" icon={PieChart} tone="blue" title="My leave balances" description="Paid days you can still use" actions={<button type="button" className="go-button go-button-quiet" onClick={() => onNavigateTab('leave')}>See all <ArrowRight size={15} /></button>}>
          <DataRegion state={sections.balances} label="leave balances" onRetry={() => void run('balances', api.getLeaveBalances, setBalances)}>
            {usable.length > 0
              ? <ul className="go-meter-list">{usable.map(b => {
                const { remaining, fraction } = balanceCardFigures(b), Icon = leaveIcon(b.leave_type);
                return <li key={b.id} className="go-meter">
                  <span className="go-meter-label"><Icon size={17} aria-hidden="true" />{b.leave_type}</span>
                  <span className="go-meter-figure"><b>{remaining}</b> of {formatDayCount(b.allocated_days)} left</span>
                  <span className="go-meter-track" aria-hidden="true"><span style={{ width: `${Math.round(fraction * 100)}%` }} /></span>
                </li>;
              })}</ul>
              : <p className="go-card-empty">No leave allowance is assigned to you yet. Ask HR to check your allowance.</p>}
            {usable.length > 0 && unassigned.length > 0 && <p className="go-card-more">No allowance assigned for {leaveTypeList(unassigned)} leave.</p>}
          </DataRegion>
        </SectionCard>

        <SectionCard className="go-home-holidays" icon={Ticket} title="Upcoming holidays" description={`${calendar} holiday calendar`} actions={<button type="button" className="go-button go-button-quiet" onClick={() => onNavigateTab('holidays')}>All holidays <ArrowRight size={15} /></button>}>
          <DataRegion state={sections.holidays} label="your holiday calendar" onRetry={() => load()}>
            {holidays.length > 0
              ? <ul className="go-row-list">{holidays.slice(0, HOME_HOLIDAYS).map(h => {
                const shift = shifts.find(s => s.holiday_id === h.id && s.status !== 'Cancelled' && s.status !== 'Rejected');
                return <li key={h.id} className="go-row is-static">
                  <DateTile date={h.date} />
                  <span className="go-row-copy"><strong>{h.name}</strong><small>{[`${ticketParts(h.date).weekday}, ${formatShortDate(h.date)}`, inDaysLabel(today, h.date)].filter(Boolean).join(' · ')}</small></span>
                  <span className="go-row-end">
                    {shift && <StatusPill status={shift.status} label={`Shift ${shift.status.toLowerCase()}`} />}
                    <button type="button" className="go-button go-button-quiet" onClick={() => openShift(h.id)}>{shift ? 'Shift options' : 'Request shift'}</button>
                    <button type="button" className="go-icon-button" aria-label={`Add ${h.name} to calendar`} title="Add to calendar" onClick={() => downloadIcsFile({ title: h.name, startDate: h.date, endDate: h.date, description: h.description || 'Company holiday' })}><CalendarDays size={17} aria-hidden="true" /></button>
                  </span>
                </li>;
              })}</ul>
              : <p className="go-card-empty">No upcoming holidays are listed. HR can update the company calendar.</p>}
          </DataRegion>
        </SectionCard>

        <SectionCard className="go-home-documents" icon={FolderOpen} tone="blue" title="My documents" description="Latest files from HR" actions={<button type="button" className="go-button go-button-quiet" onClick={() => onNavigateTab('documents')}>View all <ArrowRight size={15} /></button>}>
          <DataRegion state={sections.documents} label="documents" onRetry={() => void run('documents', api.getMyDocuments, setDocuments)}>
            {documents.length > 0
              ? <ul className="go-row-list">{documents.slice(0, HOME_DOCUMENTS).map(doc => <li key={doc.id} className="go-row is-static go-doc-row">
                <span className="go-row-icon" aria-hidden="true"><FileText size={18} /></span>
                <span className="go-row-copy"><strong title={doc.name}>{doc.name}</strong><small>{doc.category} · Uploaded {formatStamp(doc.uploaded_at)}</small></span>
                <span className="go-row-end"><DocumentActions doc={doc} /></span>
              </li>)}</ul>
              : <p className="go-card-empty">HR has not uploaded any documents for you yet.</p>}
          </DataRegion>
        </SectionCard>
      </div>
      <div className="go-home-col">
        <SectionCard className="go-home-requests" icon={History} title="My requests" description={requestsReady ? (waiting ? `${waiting} waiting on HR` : 'Nothing is waiting on HR') : 'Your time off and holiday shifts'} actions={<button type="button" className="go-button go-button-quiet" onClick={() => onNavigateTab('leave')}>View all <ArrowRight size={15} /></button>}>
          <DataRegion state={sections.requests} label="your requests" onRetry={retryRequests}>
            {myRequests.length > 0
              ? <ul className="go-row-list">{myRequests.map(row => <li key={row.key}>
                <button type="button" className="go-row" onClick={row.open}>
                  <DateTile date={row.date} />
                  <span className="go-row-copy"><strong>{row.title}</strong><small>{row.detail}</small>{row.note && <small>{row.note}</small>}</span>
                  <StatusPill status={row.status} />
                  <ChevronRight size={18} className="go-row-chevron" aria-hidden="true" />
                </button>
              </li>)}</ul>
              : <p className="go-card-empty">No requests yet. Use <strong>Request leave</strong> to plan your time off.</p>}
          </DataRegion>
        </SectionCard>
        <AnnouncementNote onViewAll={() => onNavigateTab('personal/announcements')} />
      </div>
    </div>

    <Reveal><TeamCelebrations /></Reveal>

    <LeaveRequestModal isOpen={leaveOpen} onClose={() => setLeaveOpen(false)} onSuccess={load} balances={balances} />
    {shiftOpen && <HolidayShiftRequestModal holidays={holidays} initialHolidayId={shiftHoliday} onClose={() => setShiftOpen(false)} onSuccess={() => { setShiftOpen(false); load(); }} />}
  </div>;
};
