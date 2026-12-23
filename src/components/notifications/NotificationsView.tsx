import { notificationDestination } from '../../utils/navigation';
import { PageHeading } from '../common/WorkspaceUI';
import { formatStamp, friendlyMessage } from '../../utils/brandDisplay';
import type { NotificationItem } from '../../types';
import React, { useState, useEffect } from 'react';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';
import { api } from '../../services/api';
import {
  Bell,
  CalendarDays,
  CalendarPlus,
  CalendarX,
  CheckCircle2,
  ClipboardList,
  Megaphone,
  PartyPopper,
  XCircle,
  Check,
  Filter,
  Trash2,
  ArrowRight,
} from 'lucide-react';

/** One icon and colour per kind of update, so the list can be scanned at a glance. */
function notificationKind(notif: NotificationItem): { icon: typeof Bell; tone: 'good' | 'bad' | 'warm' | 'calm' } {
  const title = `${notif.title} ${notif.message}`.toLowerCase();
  if (notif.type === 'leave_approved') return { icon: CheckCircle2, tone: 'good' };
  if (notif.type === 'leave_rejected') return { icon: XCircle, tone: 'bad' };
  if (notif.announcement_id || title.includes('announcement')) return { icon: Megaphone, tone: 'warm' };
  if (notif.onboarding_id || title.includes('onboarding')) return { icon: ClipboardList, tone: 'calm' };
  if (title.includes('cancel')) return { icon: CalendarX, tone: 'warm' };
  if (title.includes('birthday') || title.includes('anniversary')) return { icon: PartyPopper, tone: 'warm' };
  if (notif.type === 'holiday' || title.includes('holiday') || title.includes('shift')) return { icon: CalendarDays, tone: 'calm' };
  if (notif.type === 'new_request' || title.includes('leave request')) return { icon: CalendarPlus, tone: 'warm' };
  return { icon: Bell, tone: 'calm' };
}

interface NotificationsViewProps {
  onNavigateTab: (tab: string) => void;
}

export const NotificationsView: React.FC<NotificationsViewProps> = ({ onNavigateTab }) => {
  const { notifications, notificationError, unreadCount, markNotificationRead, markAllNotificationsRead, refreshNotifications, user } =
    useAuth();
  const { showToast } = useToast();
  const [activeFilter, setActiveFilter] = useState<'all' | 'unread' | 'leaves'>('all');
  useEffect(() => { void refreshNotifications(); }, [refreshNotifications]);

  const notifList = notifications || [];
  const filteredNotifications = notifList.filter((notif) => {
    if (activeFilter === 'unread') return !notif.read;
    if (activeFilter === 'leaves') {
      return (
        notif.type === 'leave_approved' ||
        notif.type === 'leave_rejected' ||
        notif.type === 'new_request'
      );
    }
    return true;
  });

  const handleMarkAllRead = async () => {
    if (!await markAllNotificationsRead()) return;
    showToast({
      type: 'info',
      title: 'All Caught Up',
      message: 'All notifications have been marked as read.',
    });
  };

  const handleDeleteNotification = async (notifId: string) => {
    try {
      await api.deleteNotification(notifId);
      await refreshNotifications(true);
      showToast({
        type: 'info',
        title: 'Notification Dismissed',
        message: 'Notification removed.',
      });
    } catch {
      // ignore
    }
  };

  const handleClearAll = async () => {
    try {
      await api.clearNotifications();
      await refreshNotifications(true);
      showToast({
        type: 'info',
        title: 'Cleared Notifications',
        message: 'All notifications have been removed.',
      });
    } catch {
      // ignore
    }
  };

  return (
    <div className="go-notifications space-y-6 animate-in fade-in duration-200">
      {notificationError && <p className="go-field-error" role="alert">{notificationError}</p>}
      {/* Header */}
      <div className="go-page-header flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <PageHeading eyebrow="Your updates" title="Notifications" description="Stay up to date with leave decisions and holiday shifts." />

        <div className="flex items-center space-x-2">
          {unreadCount > 0 && (
            <button
              type="button"
              onClick={handleMarkAllRead}
              className="flex items-center space-x-1.5 px-3.5 py-2 bg-white hover:bg-[#3A5D83]/5 text-[#3A5D83] font-semibold border border-[#3A5D83]/30 rounded-xl text-xs transition-colors shadow-2xs self-start sm:self-auto cursor-pointer"
            >
              <Check className="w-4 h-4" />
              <span>Mark All Read ({unreadCount})</span>
            </button>
          )}
          {notifList.length > 0 && (
            <button
              type="button"
              onClick={handleClearAll}
              className="flex items-center space-x-1.5 px-3.5 py-2 bg-white hover:bg-rose-50 text-slate-500 hover:text-rose-600 font-semibold border border-slate-200 rounded-xl text-xs transition-colors shadow-2xs self-start sm:self-auto cursor-pointer"
              title="Clear all notifications"
            >
              <Trash2 className="w-4 h-4" />
              <span>Clear All</span>
            </button>
          )}
        </div>
      </div>

      <div className="go-inbox-summary"><span className="go-shortcut-icon"><Bell className="w-5 h-5" /></span><div><strong>{unreadCount ? `${unreadCount} unread update${unreadCount === 1 ? '' : 's'}` : "You're all caught up"}</strong><p>Use the filters below to find the updates you need.</p></div></div>
      {/* Tabs Filter Bar */}
      <div className="go-segmented" role="group" aria-label="Filter notifications">
        <button
          type="button"
          aria-pressed={activeFilter === 'all'} onClick={() => setActiveFilter('all')}
        >
          All Notifications ({notifications.length})
        </button>
        <button
          type="button"
          aria-pressed={activeFilter === 'unread'} onClick={() => setActiveFilter('unread')}
        >
          Unread ({unreadCount})
        </button>
        <button
          type="button"
          aria-pressed={activeFilter === 'leaves'} onClick={() => setActiveFilter('leaves')}
        >
          Leave Applications
        </button>
      </div>

      {/* Notifications List */}
      <div className="go-surface bg-white rounded-2xl border border-slate-200/80 shadow-xs divide-y divide-slate-100 overflow-hidden">
        {filteredNotifications.length === 0 ? (
          <div className="py-16 text-center">
            <Bell className="w-10 h-10 text-slate-300 mx-auto mb-3" />
            <p className="text-sm font-semibold text-slate-700">No notifications found</p>
            <p className="text-xs text-slate-400 mt-1 max-w-sm mx-auto">
              {activeFilter === 'unread'
                ? "You've read all your notifications! New leave and shift updates will appear here."
                : 'Updates about leave requests and holiday shifts will appear here.'}
            </p>
          </div>
        ) : (
          filteredNotifications.map((notif) => {
            return (
              <div
                key={notif.id}
                className={`p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 transition-colors ${
                  !notif.read ? 'bg-indigo-50/20 hover:bg-indigo-50/30' : 'hover:bg-slate-50/60'
                }`}
              >
                <div className="flex items-start space-x-3.5">
                  {(() => {
                    const kind = notificationKind(notif);
                    const Icon = kind.icon;
                    return <span className={`go-notif-icon is-${kind.tone} mt-0.5`} aria-hidden="true"><Icon className="w-5 h-5" /></span>;
                  })()}

                  <div>
                    <div className="flex items-center space-x-2">
                      <h3
                        className={`text-xs sm:text-sm ${
                          !notif.read ? 'font-bold text-slate-900' : 'font-semibold text-slate-800'
                        }`}
                      >
                        {notif.title}
                      </h3>
                      {!notif.read && (
                        <span className="w-2 h-2 rounded-full bg-indigo-600 inline-block" />
                      )}
                    </div>
                    <p className="text-xs text-slate-600 mt-1 leading-relaxed max-w-2xl">
                      {friendlyMessage(notif.message)}
                    </p>
                    <p className="text-[12px] text-slate-400 mt-1.5 tabular-nums">
                      {formatStamp(notif.created_at, true)}
                    </p>
                  </div>
                </div>

                <div className="flex items-center space-x-2 self-end sm:self-center shrink-0">
                  {!notif.read && (
                    <button
                      type="button"
                      onClick={() => markNotificationRead(notif.id)}
                      className="px-3 py-1.5 rounded-lg text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors"
                    >
                      Mark read
                    </button>
                  )}
                  {notif.link_tab && (
                    <button
                      type="button"
                      onClick={() => {
                        markNotificationRead(notif.id);
                        const targetTab = notificationDestination(notif);
                        onNavigateTab(targetTab);
                      }}
                      className="flex items-center space-x-1 px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-semibold shadow-2xs transition-colors cursor-pointer"
                    >
                      <span>View</span>
                      <ArrowRight className="w-3 h-3" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => handleDeleteNotification(notif.id)}
                    className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors cursor-pointer"
                    title="Delete Notification"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
