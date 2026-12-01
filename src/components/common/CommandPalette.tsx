import { Dialog } from './Dialog';
import { useWorkspace } from '../../context/WorkspaceContext';
import React, { useState, useEffect, useRef } from 'react';
import { useAuth } from '../../context/AuthContext';
import {
  Search,
  LayoutDashboard,
  CalendarCheck,
  CalendarDays,
  FolderOpen,
  User,
  Users,
  ClipboardList,
  Calendar as CalendarIcon,
  FileText,
  PlusCircle,
  ShieldCheck,
  ArrowRight,
  Sparkles,
  Sun,
  X,
  Command,
  BarChart3,
  Settings as SettingsIcon,
  Bell,
  Megaphone,
  BookOpen,
} from 'lucide-react';

interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
  onNavigate: (tab: string) => void;
  onRequestLeave?: () => void;
  onHolidayShift?: () => void;
}

interface CommandItem {
  id: string;
  category: 'Navigation' | 'Actions';
  title: string;
  subtitle?: string;
  icon: React.ComponentType<{ className?: string }>;
  badge?: string;
  action: () => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  isOpen,
  onClose,
  onNavigate,
  onRequestLeave,
  onHolidayShift,
}) => {
  const { user } = useAuth();
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);

  const { isAdministration: isAdmin } = useWorkspace();

  useEffect(() => {
    if (isOpen) {
      setQuery('');
      setSelectedIndex(0);
      const timer = setTimeout(() => inputRef.current?.focus(), 50);
      return () => clearTimeout(timer);
    }
  }, [isOpen]);

  // Build command list based on role
  const allCommands: CommandItem[] = [
    { id: 'nav-announcements', category: 'Navigation', title: 'Announcements', subtitle: 'Company updates, HR reminders, and policies', icon: Megaphone, action: () => { onNavigate('announcements'); onClose(); } },
    { id: 'nav-policies', category: 'Navigation', title: 'HR Policies', subtitle: 'Company handbook, leave, allowance and work-from-home policies', icon: BookOpen, action: () => { onNavigate('policies'); onClose(); } },
    ...(user?.role === 'admin' ? [{
      id: 'switch-workspace', category: 'Navigation' as const,
      title: isAdmin ? 'My Workspace' : 'Administration',
      subtitle: isAdmin ? 'Your personal dashboard, leave and documents' : 'Employee management and approvals',
      icon: isAdmin ? User : ShieldCheck,
      action: () => { onNavigate(isAdmin ? 'my-workspace' : 'admin-dashboard'); onClose(); },
    }] : []),
    // Navigation
    { id: 'nav-onboarding', category: 'Navigation', title: isAdmin ? 'Onboarding' : 'Getting started', subtitle: 'New hire checklists and assigned onboarding tasks', icon: ClipboardList, action: () => { onNavigate('onboarding'); onClose(); } },
    {
      id: 'nav-dash',
      category: 'Navigation',
      title: isAdmin ? 'HR Dashboard' : 'My Workspace',
      subtitle: 'Your HR overview and quick actions',
      icon: LayoutDashboard,
      action: () => {
        onNavigate(isAdmin ? 'admin-dashboard' : 'dashboard');
        onClose();
      },
    },
    ...(!isAdmin
      ? [
          {
            id: 'nav-leave',
            category: 'Navigation' as const,
            title: 'My Leave',
            subtitle: 'Check your balances, leave requests, and balance history',
            icon: CalendarCheck,
            action: () => {
              onNavigate('leave');
              onClose();
            },
          },
          {
            id: 'nav-profile',
            category: 'Navigation' as const,
            title: 'My Profile',
            subtitle: 'Your personal details, job information, and emergency contacts',
            icon: User,
            action: () => {
              onNavigate('profile');
              onClose();
            },
          },
        ]
      : [
          {
            id: 'nav-employees',
            category: 'Navigation' as const,
            title: 'Employees',
            subtitle: 'Find employees, update profiles, and manage leave balances',
            icon: Users,
            action: () => {
              onNavigate('employees');
              onClose();
            },
          },
          {
            id: 'nav-leave-requests',
            category: 'Navigation' as const,
            title: 'Leave Requests',
            subtitle: 'Review employee leave requests and available balances',
            icon: ClipboardList,
            badge: 'Admin',
            action: () => {
              onNavigate('leave-requests');
              onClose();
            },
          },
          {
            id: 'nav-calendar',
            category: 'Navigation' as const,
            title: 'Company Calendar',
            subtitle: 'View team availability and holidays',
            icon: CalendarIcon,
            action: () => {
              onNavigate('calendar');
              onClose();
            },
          },
          {
            id: 'nav-audit',
            category: 'Navigation' as const,
            title: 'Activity Log',
            subtitle: 'See changes to employees, leave requests, and HR settings',
            icon: FileText,
            action: () => {
              onNavigate('audit-logs');
              onClose();
            },
          },
          {
            id: 'nav-reports',
            category: 'Navigation' as const,
            title: 'Reports',
            subtitle: 'View leave totals by department and download reports',
            icon: BarChart3,
            action: () => {
              onNavigate('reports');
              onClose();
            },
          },
        ]),
    {
      id: 'nav-calendar-shared',
      category: 'Navigation',
      title: 'Company Calendar',
      subtitle: 'View team availability and holidays',
      icon: CalendarIcon,
      action: () => {
        onNavigate('calendar');
        onClose();
      },
    },
    {
      id: 'nav-holidays',
      category: 'Navigation',
      title: 'Holidays & Shifts',
      subtitle: 'View holidays and plan holiday shifts',
      icon: CalendarDays,
      action: () => {
        onNavigate('holidays');
        onClose();
      },
    },
    {
      id: 'nav-docs',
      category: 'Navigation',
      title: isAdmin ? 'Documents' : 'My Documents',
      subtitle: 'Signed contracts, identity proofs, and performance reviews',
      icon: FolderOpen,
      action: () => {
        onNavigate('documents');
        onClose();
      },
    },
    {
      id: 'nav-notifications',
      category: 'Navigation',
      title: 'Notifications',
      subtitle: 'Review leave approvals, status updates, and company announcements',
      icon: Bell,
      action: () => {
        onNavigate('notifications');
        onClose();
      },
    },
    {
      id: 'nav-settings',
      category: 'Navigation',
      title: isAdmin ? 'Company Settings' : 'Settings & Policies',
      subtitle: 'Set leave allowances, work hours, and notifications',
      icon: SettingsIcon,
      action: () => {
        onNavigate('settings');
        onClose();
      },
    },
    // Actions
    ...(onRequestLeave
      ? [
          {
            id: 'act-req-leave',
            category: 'Actions' as const,
            title: 'Request Leave',
            subtitle: 'Request vacation, sick, emergency, medical, or half-day leave',
            icon: PlusCircle,
            action: () => {
              onRequestLeave();
              onClose();
            },
          },
        ]
      : []),
    ...(onHolidayShift
      ? [
          {
            id: 'act-vol-shift',
            category: 'Actions' as const,
            title:
              user?.role === 'admin'
                ? 'Assign Holiday Shift'
                : 'Request Holiday Shift',
            subtitle:
              user?.role === 'admin'
                ? 'Choose an employee for a holiday shift'
                : 'Request to work a holiday shift and earn leave credit',
            icon: Sun,
            action: () => {
              onHolidayShift();
              onClose();
            },
          },
        ]
      : []),
  ];

  const filteredCommands = allCommands.filter((cmd) => {
    if (!query.trim()) return true;
    const q = query.toLowerCase();
    return (
      cmd.title.toLowerCase().includes(q) ||
      (cmd.subtitle && cmd.subtitle.toLowerCase().includes(q)) ||
      cmd.category.toLowerCase().includes(q)
    );
  });

  useEffect(() => {
    if (isOpen) {
      resultsRef.current?.querySelector<HTMLElement>(`[data-command-index="${selectedIndex}"]`)
        ?.scrollIntoView({ block: 'nearest' });
    }
  }, [selectedIndex, query, isOpen]);

  // Handle keyboard arrow navigation
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex((prev) => (prev + 1) % Math.max(1, filteredCommands.length));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex((prev) => (prev - 1 + filteredCommands.length) % Math.max(1, filteredCommands.length));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (filteredCommands[selectedIndex]) {
        filteredCommands[selectedIndex].action();
      }
    }
  };

  if (!isOpen) return null;

  return (
    <Dialog title="Find a page or action" onClose={onClose} className="max-w-xl">
      <div
        className="w-full bg-white overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Search Input Bar */}
        <div className="relative border-b border-slate-200/80 px-4 py-3.5 flex items-center bg-slate-50/50">
          <Search className="w-4 h-4 text-slate-400 shrink-0 mr-3" />
          <input
            ref={inputRef}
            type="text"
            aria-label="Find a page or action"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIndex(0);
            }}
            onKeyDown={handleKeyDown}
            placeholder="Type a command, page, or action..."
            className="w-full bg-transparent text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none"
          />
          {query && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => { setQuery(''); setSelectedIndex(0); inputRef.current?.focus(); }}
              className="p-1 text-slate-400 hover:text-slate-600 rounded"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
          <div className="flex items-center space-x-1 pl-2 ml-2 border-l border-slate-200 shrink-0">
            <button
              type="button"
              onClick={onClose}
              aria-label="Close search (Escape)"
              className="px-1.5 py-0.5 text-[12px] font-mono text-slate-600 bg-white border border-slate-200 rounded shadow-2xs hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-[#3A5D83]"
            >
              ESC
            </button>
          </div>
        </div>

        {/* Results List */}
        <div ref={resultsRef} className="max-h-96 overflow-y-auto p-2 divide-y divide-slate-100">
          {filteredCommands.length === 0 ? (
            <div className="py-12 text-center text-xs text-slate-400">
              <Search className="w-6 h-6 mx-auto text-slate-300 mb-2" />
              <p className="font-medium text-slate-600">No commands matching &ldquo;{query}&rdquo;</p>
              <p className="text-[12px] text-slate-400 mt-0.5">Try searching for dashboard, leave, employees, or holidays</p>
            </div>
          ) : (
            filteredCommands.map((cmd, idx) => {
              const Icon = cmd.icon;
              const isSelected = idx === selectedIndex;

              return (
                <button
                  type="button"
                  key={cmd.id}
                  data-command-index={idx}
                  onClick={cmd.action}
                  onFocus={() => setSelectedIndex(idx)}
                  onMouseEnter={() => setSelectedIndex(idx)}
                  className={`w-full text-left focus-visible:outline-2 focus-visible:outline-[#3A5D83] px-3 py-2.5 rounded-xl cursor-pointer flex items-center justify-between transition-colors ${
                    isSelected
                      ? 'bg-[#3A5D83]/10 text-[#3A5D83]'
                      : 'hover:bg-slate-50 text-slate-700'
                  }`}
                >
                  <div className="flex items-center space-x-3 min-w-0">
                    <div
                      className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 border transition-colors ${
                        isSelected
                          ? 'bg-[#3A5D83] text-white border-[#3A5D83] shadow-xs'
                          : 'bg-slate-100 text-slate-600 border-slate-200/80'
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center space-x-2">
                        <span className="text-xs font-semibold text-slate-900 truncate">
                          {cmd.title}
                        </span>
                        {cmd.badge && (
                          <span
                            className={`text-[12px] px-1.5 py-0.2 rounded font-medium ${
                              cmd.badge === 'Admin'
                                ? 'bg-purple-100 text-purple-700'
                                : 'bg-slate-100 text-slate-600'
                            }`}
                          >
                            {cmd.badge}
                          </span>
                        )}
                      </div>
                      {cmd.subtitle && (
                        <p className="text-[12px] text-slate-400 truncate mt-0.5">{cmd.subtitle}</p>
                      )}
                    </div>
                  </div>

                  {isSelected && (
                    <div className="flex items-center space-x-1 text-[#3A5D83] text-xs font-medium pl-2 shrink-0">
                      <span className="hidden sm:inline text-[12px]">Select</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </div>
                  )}
                </button>
              );
            })
          )}
        </div>

        {/* Footer info */}
        <div className="px-4 py-2.5 bg-slate-50/80 border-t border-slate-100 flex items-center justify-between text-[12px] text-slate-400">
          <div className="flex items-center space-x-3">
            <span>
              Use <kbd className="font-mono bg-white border border-slate-200 px-1 py-0.2 rounded shadow-2xs">↑</kbd> <kbd className="font-mono bg-white border border-slate-200 px-1 py-0.2 rounded shadow-2xs">↓</kbd> to navigate
            </span>
            <span>
              <kbd className="font-mono bg-white border border-slate-200 px-1 py-0.2 rounded shadow-2xs">↵</kbd> to select
            </span>
          </div>
          <span className="text-slate-400 font-medium">HR Hub Quick Jump</span>
        </div>
      </div>
    </Dialog>
  );
};
