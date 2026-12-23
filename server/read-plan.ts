import { createHash } from 'node:crypto';

// Only reviewed GET handlers use a reduced collection set. New/unknown routes
// retain the full store until their dependencies have been checked.
export const READ_TABLES = {
  '/celebrations': ['celebrationPreferences','celebrationReactions'],
  '/dashboard/personal': ['leaveBalances', 'leaveRequests', 'holidays', 'holidayShifts'],
  '/dashboard/administration': ['leaveBalances', 'leaveRequests', 'holidays'],
  '/onboarding/summary': ['onboardingPlans'],
  '/onboarding/templates': ['onboardingTemplates'],
  '/onboarding/plans': ['onboardingPlans', 'onboardingFiles', 'onboardingMessages'],
  '/onboarding/files': ['onboardingPlans', 'onboardingFiles'],
  '/leave-attachments': ['leaveAttachments'],
  '/auth/me': [],
  '/profile': [],
  '/work-schedule': [],
  '/settings': [],
  '/employees': ['leaveBalances'],
  '/leave-balances': ['leaveBalances'],
  '/admin/case-by-case-allowances': ['leaveBalances', 'leaveRequests'],
  '/leave-transactions': ['leaveTransactions'],
  '/leave/transactions': ['leaveTransactions'],
  '/leave-requests': ['leaveRequests', 'holidays'],
  '/holidays': ['holidays'],
  '/holiday-shifts': ['holidayShifts'],
  '/calendar': ['holidays', 'holidayShifts', 'leaveRequests'],
  '/holiday-coverage': ['holidays', 'holidayShifts', 'leaveRequests', 'leaveBalances'],
  '/audit-logs': ['auditLogs'],
  '/documents': ['employeeDocuments'],
  '/my-documents': ['employeeDocuments'],
  '/policies': ['hrPolicies'],
  '/announcements': ['announcements', 'announcementReceipts'],
  '/announcements/image': ['announcements', 'announcementImages'],
  // Reading notifications generates daily reminders: these collections must
  // still be committed atomically, including each task's last_reminded value.
  '/notifications': ['notifications', 'announcements', 'onboardingPlans'],
} as const;

export type ReadTable = 'users' | 'sessions' | typeof READ_TABLES[keyof typeof READ_TABLES][number];
export interface ReadPlan { sessionId: string; tables?: ReadTable[]; }
export const sessionIdFor = (token: string) => createHash('sha256').update(token).digest('hex');

export function readPlanFor(method: string, pathname: string, token: string): ReadPlan | undefined {
  if (!['GET', 'HEAD'].includes(method) || !token) return undefined;
  const route = pathname.replace(/\/+$/, '').toLowerCase();
  const key = /^\/employees\/[^/]+\/work-schedule$/.test(route) ? '/work-schedule'
    : /^\/holiday-coverage\/[^/]+$/.test(route) ? '/holiday-coverage'
    : /^\/onboarding\/(plans|files)\/[^/]+$/.test(route) ? route.slice(0, route.lastIndexOf('/'))
    : /^\/leave-attachments\/[^/]+$/.test(route) ? '/leave-attachments'
    : /^\/documents\/[^/]+\/file$/.test(route) || /^\/admin\/employees\/[^/]+\/documents$/.test(route) ? '/documents'
    : /^\/announcements\/[^/]+\/report$/.test(route) ? '/announcements'
    : /^\/announcements\/[^/]+\/images\/[^/]+$/.test(route) ? '/announcements/image' : route;
  const dependencies = READ_TABLES[key as keyof typeof READ_TABLES];
  return {
    sessionId: sessionIdFor(token),
    ...(dependencies ? { tables: ['users', 'sessions', ...dependencies] } : {}),
  };
}

export type OwnTable = 'notifications' | 'announcementReceipts';
/**
 * Routes about someone's own notifications and announcements load only that
 * person's rows of these tables, instead of everybody's. HR's read report, and
 * anything that notifies other people, must keep loading the full tables.
 */
export function ownTablesFor(method: string, pathname: string): readonly OwnTable[] {
  const route = pathname.replace(/\/+$/, '').toLowerCase();
  if (/^\/notifications(?:\/|$)/.test(route)) return ['notifications'];
  if (['GET', 'HEAD'].includes(method) && route === '/announcements') return ['announcementReceipts'];
  if (method === 'POST' && /^\/announcements\/[^/]+\/(read|acknowledge)$/.test(route)) return ['notifications', 'announcementReceipts'];
  return [];
}

/**
 * Leave writes load one person's requests and balances, by default those of
 * whoever is signed in. When HR acts on someone else, this names that person,
 * so their rows are the ones checked and saved.
 */
export function leaveEmployeeIdFor(method: string, pathname: string, body?: unknown): string | undefined {
  const route = pathname.replace(/\/+$/, '');
  const schedule = method === 'PATCH' ? /^\/employees\/([a-z0-9_-]+)\/work-schedule$/i.exec(route)?.[1] : undefined;
  if (schedule) return schedule;
  if (method === 'POST' && route.toLowerCase() === '/admin/leave-requests') {
    const id = (body as { employee_id?: unknown } | null | undefined)?.employee_id;
    if (typeof id === 'string' && /^[a-z0-9_-]{1,128}$/i.test(id)) return id;
  }
  return undefined;
}

// Reviewed business operations still acquire the metadata serialization barrier,
// but do not need unrelated documents, onboarding or announcement collections.
const LEAVE_TABLES = ['users', 'sessions', 'leaveBalances', 'leaveRequests', 'leaveTransactions', 'holidays', 'leaveAttachments', 'auditLogs', 'notifications'] as const;
export function writeTablesFor(method: string, pathname: string) {
  const route = pathname.replace(/\/+$/, '').toLowerCase();
  if ((method === 'POST' && (route === '/leave-requests' || route === '/admin/leave-requests')) ||
      (method === 'PATCH' && /^\/leave-requests\/[^/]+\/(review|cancel)$/.test(route)) ||
      (method === 'DELETE' && /^\/leave-requests\/[^/]+$/.test(route))) return [...LEAVE_TABLES];
  if (method === 'PATCH' && route === '/celebrations/visibility') return ['users','sessions','celebrationPreferences'] as const;
  if (method === 'POST' && route === '/celebrations/reaction') return ['users','sessions','celebrationPreferences','celebrationReactions','notifications'] as const;
  // Clicks in the bell and on an announcement: only the person's own rows (see ownTablesFor).
  if ((method === 'PATCH' && /^\/notifications\/[^/]+\/read$/.test(route)) || (method === 'POST' && route === '/notifications/mark-all-read') ||
      (method === 'DELETE' && /^\/notifications(?:\/[^/]+)?$/.test(route))) return ['users', 'sessions', 'notifications'] as const;
  if (method === 'POST' && /^\/announcements\/[^/]+\/(read|acknowledge)$/.test(route)) return ['users', 'sessions', 'announcements', 'announcementReceipts', 'notifications', 'auditLogs'] as const;
  if (method === 'PATCH' && /^\/employees\/[a-z0-9_-]+\/work-schedule$/.test(route)) return ['users', 'sessions', 'leaveRequests', 'holidays', 'auditLogs', 'notifications'] as const;
  if (method === 'POST' && route === '/employees/import') return ['users', 'sessions', 'leaveBalances', 'auditLogs'] as const;
  if (method === 'POST' && route === '/employees/personal-details/import') return ['users', 'sessions', 'auditLogs'] as const;
  if (method === 'POST' && route === '/employees/photos/import') return ['users', 'sessions', 'auditLogs'] as const;
  if (method === 'POST' && route === '/holidays') return ['users', 'sessions', 'holidays', 'auditLogs'] as const;
  if (method === 'PATCH' && /^\/holidays\/[^/]+(?:\/toggle-active)?$/.test(route)) return ['users', 'sessions', 'holidays', 'holidayShifts', 'auditLogs'] as const;
  if ((method === 'POST' && /^\/admin\/employees\/[^/]+\/documents$/.test(route)) ||
      (method === 'DELETE' && /^\/admin\/employees\/[^/]+\/documents\/[^/]+$/.test(route))) return ['users', 'sessions', 'employeeDocuments', 'auditLogs'] as const;
  if (method === 'PATCH' && route === '/settings') return ['users', 'sessions', 'auditLogs'] as const;
  if (method === 'PATCH' && /^\/policies\/[^/]+$/.test(route)) return ['users', 'sessions', 'hrPolicies', 'auditLogs'] as const;
  // Sign-in needs accounts, throttling counters and the append-only audit log,
  // never the whole HR dataset. Only the caller's existing session is loaded.
  if (method === 'POST' && route === '/auth/login') return ['users', 'sessions', 'loginAttempts', 'auditLogs'] as const;
  if (method === 'POST' && route === '/auth/logout') return ['sessions'] as const;
  if (method === 'POST' && route === '/auth/reset-password') return [] as const;
  return undefined;
}
