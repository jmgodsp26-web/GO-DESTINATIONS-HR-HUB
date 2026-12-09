import { easternDate } from '../../utils/easternTime';
import { TeamCelebrations } from './TeamCelebrations';
import React, { useCallback, useEffect, useState } from 'react';
import { OnboardingWidget } from '../onboarding/OnboardingWidget';
import { CalendarDays, Plus, Briefcase, Plane, ArrowRight, FolderOpen, RefreshCw, Ticket, FileText, ChevronRight, Wallet, Route, Luggage } from 'lucide-react';
import { useReducedMotion } from 'motion/react';
import { useCountUp } from '../../hooks/useCountUp';
import { useAuth } from '../../context/AuthContext';
import { useSections } from '../../hooks/useSections';
import { DataRegion } from '../common/LoadFeedback';
import { DateTile, MoonMark, SectionCard, StatusPill, SunMark, leaveIcon } from '../common/WorkspaceUI';
import { balanceCardFigures, balanceSummary, daysBetween, formatDayCount, formatLeaveSpan, formatLongDate, formatShortDate, formatStamp, greetingFor, homeRequests, inDaysLabel, isNightHour, leaveTypeList, nextTimeOff, ticketParts } from '../../utils/brandDisplay';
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
const HOME_ROWS = 4, HOME_HOLIDAYS = 3, HOME_DOCUMENTS = 3;

/** A number that counts up when it appears; screen readers get the final value. */
function CountNumber({ value }: { value: number }) {
  const shown = useCountUp(value);
  return <><span aria-hidden="true">{shown}</span><span className="sr-only">{value}</span></>;
}

/** A wireframe globe with one flight path, drawn behind the welcome text. Decorative only. */
function GlobeArt() {
  const still = useReducedMotion();
  const route = 'M452 230 C 468 152, 522 96, 606 76';
  return (
    <svg className="go-hello-art" viewBox="0 0 640 240" preserveAspectRatio="xMaxYMid slice" aria-hidden="true" focusable="false">
      <g fill="none" stroke="#FFFFFF" strokeOpacity=".1" strokeWidth="1.3">
        <circle cx="500" cy="170" r="176" /><ellipse cx="500" cy="170" rx="176" ry="58" /><ellipse cx="500" cy="170" rx="176" ry="118" />
        <ellipse cx="500" cy="170" rx="58" ry="176" /><ellipse cx="500" cy="170" rx="118" ry="176" /><path d="M324 170H676" />
      </g>
      <g className="go-hello-flight">
        <path id="go-hello-route" d={route} fill="none" stroke="#F1C48E" strokeOpacity=".75" strokeWidth="2" strokeLinecap="round" strokeDasharray="1 9" />
        <circle className="go-hello-pin" cx="606" cy="76" r="9" fill="none" stroke="#ED9027" strokeWidth="2" />
        <circle cx="606" cy="76" r="6" fill="#ED9027" stroke="#FFFFFF" strokeWidth="2.5" />
        {still
          ? <path d="M-10 -7 L12 0 L-10 7 L-5 0 Z" fill="#FFFFFF" transform="translate(520 112) rotate(-42)" />
          : <path d="M-10 -7 L12 0 L-10 7 L-5 0 Z" fill="#FFFFFF">
            <animateMotion dur="8s" repeatCount="indefinite" rotate="auto" calcMode="spline" keyTimes="0;0.8;1" keyPoints="0;1;1" keySplines=".4 0 .2 1;0 0 1 1"><mpath href="#go-hello-route" /></animateMotion>
            <animate attributeName="opacity" values="0;1;1;0" keyTimes="0;0.1;0.72;0.8" dur="8s" repeatCount="indefinite" />
          </path>}
      </g>
    </svg>
  );
}

/**
 * One tile per day of an allowance: used or booked days first, then the days still left.
 * Only for whole-day allowances small enough to count at a glance; the text beside it carries the numbers.
 */
function DayGrid({ allocated, used }: { allocated: number; used: number }) {
  const spent = Math.min(allocated, Math.max(0, used));
  return (
    <div className="go-daygrid-wrap">
      <div className="go-daygrid" aria-hidden="true">
        {Array.from({ length: allocated }, (_, index) => <i key={index} className={index < spent ? 'is-used' : undefined} style={{ animationDelay: `${300 + index * 28}ms` }} />)}
      </div>
      <p className="go-daygrid-key" aria-hidden="true"><span><i className="is-used" />Used or booked</span><span><i />Still yours</span></p>
    </div>
  );
}

/** The next approved leave as a boarding pass: a countdown, the route from today, and the booking on the stub. */
function TimeOffPass({ trip, today, ready, onOpen, onPlan }: { trip: ReturnType<typeof nextTimeOff>; today: string; ready: boolean; onOpen: (request: LeaveRequest) => void; onPlan: () => void }) {
  const days = trip && !trip.current ? daysBetween(today, trip.request.start_date) : null;
  const shown = useCountUp(days !== null && days > 1 ? days : null);
  if (!trip) return (
    <section className="go-pass is-empty" aria-label="Your next time off"><div className="go-pass-paper">
      <div className="go-pass-main">
        <span className="go-pass-label"><Plane size={14} aria-hidden="true" />Next time off</span>
        <p className="go-pass-headline">{ready ? 'Nothing booked yet' : 'Checking your bookings…'}</p>
        <p className="go-pass-sub">{ready ? 'Pick your dates and send them to HR in a minute.' : ''}</p>
        <Luggage className="go-pass-mark" aria-hidden="true" />
      </div>
      <div className="go-pass-stub"><button type="button" className="go-button go-button-secondary" disabled={!ready} onClick={onPlan}>Plan time off <ArrowRight size={15} aria-hidden="true" /></button></div>
    </div></section>
  );
  const r = trip.request;
  return (
    <button type="button" className="go-pass" aria-label={`Your next time off: ${r.leave_type}, ${formatLeaveSpan(r)}. Open the request.`} onClick={() => onOpen(r)}><span className="go-pass-paper">
      <span className="go-pass-main">
        <span className="go-pass-label"><Plane size={14} aria-hidden="true" />{trip.current ? 'You’re on leave' : 'Next time off'}</span>
        {trip.current
          ? <span className="go-pass-count"><b className="is-text">Enjoy!</b><span>Back after {formatShortDate(r.end_date)}</span></span>
          : days !== null && days > 1
            ? <span className="go-pass-count"><b>{shown}</b><span>days to go</span></span>
            : <span className="go-pass-count"><b className="is-text">{days === 0 ? 'Today' : 'Tomorrow'}</b><span>your leave starts</span></span>}
        <span className="go-pass-route" aria-hidden="true"><em>Today</em><i /><Plane size={15} /><i /><em>{formatShortDate(trip.current ? r.end_date : r.start_date)}</em></span>
      </span>
      <span className="go-pass-stub">
        <span className="go-pass-booking"><strong>{r.leave_type}</strong><small>{formatLeaveSpan(r)}</small></span>
        <StatusPill status="Approved" />
      </span>
    </span></button>
  );
}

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
  const total = balanceSummary(usable);
  const awaiting = requests.filter(r => r.status === 'Pending' && r.leave_type !== 'Unpaid Leave').reduce((sum, r) => sum + r.total_days, 0);
  const busy = Object.values(sections).some(s => s.loading);
  const retryRequests = () => void run('requests', () => api.getLeaveRequests({ scope: 'mine' }), setRequests);
  const openShift = (holidayId?: string) => { setShiftHoliday(holidayId); setShiftOpen(true); };

  // One list for everything about the employee's requests: next time off, what HR still has, the latest decisions.
  const leaveRows = homeRequests(requests, today, HOME_ROWS).map(({ request: r, role }) => ({
    key: r.id, date: r.start_date, title: r.leave_type as string, detail: formatLeaveSpan(r), status: r.status as string, recent: role === 'recent',
    note: role === 'current' ? 'You’re on this leave now' : role === 'next' ? 'Your next time off' : r.admin_note ? `HR: ${r.admin_note}` : '',
    open: () => openRequest(r),
  }));
  const shiftRows = pendingShifts.map(s => {
    const holiday = holidays.find(h => h.id === s.holiday_id);
    return { key: s.id, date: holiday?.date || s.holiday_date, title: 'Holiday shift', detail: holiday?.name || s.holiday_name || 'Holiday shift request', status: 'Pending', recent: false,
      note: '', open: () => onNavigateTab('holidays') };
  });
  // Pending holiday shifts sit with the other requests waiting on HR, ahead of past decisions.
  const myRequests = [...leaveRows.filter(row => !row.recent), ...shiftRows, ...leaveRows.filter(row => row.recent)].slice(0, HOME_ROWS);
  const requestsReady = Boolean(sections.requests?.ready && sections.shifts?.ready);

  const loaded = Boolean(sections.requests?.ready && sections.shifts?.ready && sections.holidays?.ready);
  const status = !loaded ? 'Getting your workspace ready…'
    : `${waiting ? `${waiting} ${waiting === 1 ? 'request is' : 'requests are'} waiting on HR.` : 'You’re all caught up.'}${holidays[0] ? ` Next holiday: ${holidays[0].name}, ${formatShortDate(holidays[0].date)}.` : ''}`;
  const openRequest = (r: LeaveRequest) => onNavigateTab(`personal/leave?request=${encodeURIComponent(r.id)}`);

  return <div className="go-dashboard go-employee-workspace go-personal-home go-home go-home-clean">
    <div className="go-bento is-top">
      <section className="go-hello" aria-label="Welcome and quick actions">
        <GlobeArt />
        <div className="go-hello-copy">
          <p className="go-hello-eyebrow">{formatLongDate(today)}</p>
          <h1 className="go-hello-title">{greetingFor(hour)}, <span className="go-hello-name"><span>{name}!</span>{isNightHour(hour) ? <MoonMark /> : <SunMark />}</span></h1>
          <p className="go-hello-line">{status}</p>
          <div className="go-hello-actions">
            <button id="dashboard-request-leave-btn" type="button" disabled={!sections.balances?.ready || Boolean(sections.balances?.error)} onClick={() => setLeaveOpen(true)} className="go-button go-button-accent"><Plus size={16} />Request leave</button>
            <button type="button" disabled={!sections.holidays?.ready || Boolean(sections.holidays?.error)} onClick={() => openShift()} className="go-button go-button-inverse"><Briefcase size={16} />Holiday shift</button>
            <button type="button" className="go-button go-button-inverse go-hello-refresh" aria-label="Refresh" title="Refresh" disabled={busy} onClick={() => { api.invalidateReadCache(); load(); }}><RefreshCw size={16} aria-hidden="true" /></button>
          </div>
        </div>
      </section>
      <TimeOffPass trip={trip} today={today} ready={Boolean(sections.requests?.ready)} onOpen={openRequest} onPlan={() => setLeaveOpen(true)} />
    </div>

    <OnboardingWidget onNavigate={onNavigateTab} />

    <div className="go-bento is-wide-right">
      <SectionCard className="go-home-leave" icon={Wallet} tone="blue" title="My leave" description="Paid days you can still use" actions={<button type="button" className="go-button go-button-quiet" onClick={() => onNavigateTab('leave')}>See all <ArrowRight size={15} /></button>}>
        <DataRegion state={sections.balances} label="leave balances" onRetry={() => void run('balances', api.getLeaveBalances, setBalances)}>
          {usable.length > 0 ? <>
            <p className="go-leave-total"><b><CountNumber value={total.remaining} /></b><span>paid {total.remaining === 1 ? 'day' : 'days'} left<small>of {formatDayCount(total.allocated)}{usable.length === 1 ? ` · ${usable[0].leave_type}` : ''}</small></span></p>
            {usable.length === 1
              ? (Number.isInteger(total.allocated) && Number.isInteger(total.used) && total.allocated <= 40
                ? <DayGrid allocated={total.allocated} used={total.used} />
                : <span className="go-meter-track is-large" aria-hidden="true"><span style={{ width: `${Math.round(total.fraction * 100)}%` }} /></span>)
              : <ul className="go-meter-list">{usable.map(b => {
                const { remaining, fraction } = balanceCardFigures(b), Icon = leaveIcon(b.leave_type);
                return <li key={b.id} className="go-meter">
                  <span className="go-meter-label"><Icon size={17} aria-hidden="true" />{b.leave_type}</span>
                  <span className="go-meter-figure"><b>{remaining}</b> of {b.allocated_days}</span>
                  <span className="go-meter-track" aria-hidden="true"><span style={{ width: `${Math.round(fraction * 100)}%` }} /></span>
                </li>;
              })}</ul>}
            <dl className="go-leave-facts">
              <div><dt>Allowance</dt><dd>{total.allocated}</dd></div>
              <div><dt>Used or booked</dt><dd>{total.used}</dd></div>
              <div className={awaiting ? 'is-waiting' : undefined}><dt>Awaiting approval</dt><dd>{sections.requests?.ready ? awaiting : '–'}</dd></div>
            </dl>
            {unassigned.length > 0 && <p className="go-card-more">No allowance assigned for {leaveTypeList(unassigned)} leave.</p>}
          </> : <p className="go-card-empty">No leave allowance is assigned to you yet. Ask HR to check your allowance.</p>}
        </DataRegion>
      </SectionCard>

      <SectionCard className="go-home-requests" icon={Route} title="My requests" description={requestsReady ? (waiting ? `${waiting} waiting on HR` : 'Nothing is waiting on HR') : 'Your time off and holiday shifts'} actions={<button type="button" className="go-button go-button-quiet" onClick={() => onNavigateTab('leave')}>View all <ArrowRight size={15} /></button>}>
        <DataRegion state={sections.requests} label="your requests" onRetry={retryRequests}>
          {myRequests.length > 0
            ? <ul className="go-row-list go-itinerary">{myRequests.map(row => <li key={row.key} className={`is-${row.status.toLowerCase()}`}>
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
    </div>

    <div className="go-bento is-wide-left">
      <SectionCard className="go-home-holidays" icon={Ticket} title="Upcoming holidays" description={`${calendar} holiday calendar`} actions={<button type="button" className="go-button go-button-quiet" onClick={() => onNavigateTab('holidays')}>All holidays <ArrowRight size={15} /></button>}>
        <DataRegion state={sections.holidays} label="your holiday calendar" onRetry={() => load()}>
          {holidays.length > 0
            ? <ul className="go-daycard-list">{holidays.slice(0, HOME_HOLIDAYS).map(h => {
              const shift = shifts.find(s => s.holiday_id === h.id && s.status !== 'Cancelled' && s.status !== 'Rejected');
              const stub = ticketParts(h.date);
              return <li key={h.id} className="go-daycard">
                <div className="go-daycard-date" aria-hidden="true"><small>{stub.month}</small><b>{stub.day}</b><span>{stub.weekday}</span></div>
                <div className="go-daycard-body">
                  <strong>{h.name}</strong>
                  <small><span className="sr-only">{formatLongDate(h.date)}. </span>{inDaysLabel(today, h.date)}</small>
                  {shift && <StatusPill status={shift.status} label={`Shift ${shift.status.toLowerCase()}`} />}
                </div>
                <div className="go-daycard-actions">
                  <button type="button" className="go-button go-button-quiet" onClick={() => openShift(h.id)}>{shift ? 'Shift options' : 'Request shift'}</button>
                  <button type="button" className="go-icon-button" aria-label={`Add ${h.name} to calendar`} title="Add to calendar" onClick={() => downloadIcsFile({ title: h.name, startDate: h.date, endDate: h.date, description: h.description || 'Company holiday' })}><CalendarDays size={17} aria-hidden="true" /></button>
                </div>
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
              <span className="go-row-copy"><strong title={doc.name}>{doc.name}</strong><small>{doc.category} · {formatStamp(doc.uploaded_at)}</small></span>
              <span className="go-row-end"><DocumentActions doc={doc} /></span>
            </li>)}</ul>
            : <p className="go-card-empty">HR has not uploaded any documents for you yet.</p>}
        </DataRegion>
      </SectionCard>
    </div>

    <div className="go-bento is-wide-left">
      <TeamCelebrations />
      <AnnouncementNote onViewAll={() => onNavigateTab('personal/announcements')} />
    </div>

    <LeaveRequestModal isOpen={leaveOpen} onClose={() => setLeaveOpen(false)} onSuccess={load} balances={balances} />
    {shiftOpen && <HolidayShiftRequestModal holidays={holidays} initialHolidayId={shiftHoliday} onClose={() => setShiftOpen(false)} onSuccess={() => { setShiftOpen(false); load(); }} />}
  </div>;
};
