import React, { useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  BarChart3,
  Car,
  History,
  LayoutDashboard,
  LogOut,
  MapPin,
  Menu,
  RefreshCw,
  Users,
  X,
  Zap,
} from 'lucide-react';
import { useAppState } from '../../context/AppStateContext';
import { isSupabaseConfigured } from '../../lib/supabase';
import { ChargerStatus, UserRole } from '../../types/chargespot';

export type AdminSection =
  | 'overview'
  | 'stations'
  | 'flagged'
  | 'users'
  | 'reports'
  | 'logs_backup';

interface AdminLayoutProps {
  activeSection: AdminSection;
  onSelectSection: (section: AdminSection) => void;
  children: React.ReactNode;
}

const SECTION_TITLES: Record<AdminSection, string> = {
  overview: 'Dashboard Overview',
  stations: 'Stations & Chargers',
  flagged: 'Flagged & Out of Service',
  users: 'User Accounts',
  reports: 'Trends & Revenue Reports',
  logs_backup: 'System Logs & Backup',
};

export const AdminLayout: React.FC<AdminLayoutProps> = ({
  activeSection,
  onSelectSection,
  children,
}) => {
  const {
    currentUser,
    stations,
    chargerFlags,
    historicalRecords,
    dataLoading,
    dataError,
    refreshOperationalData,
    switchRole,
    signOut,
  } = useAppState();
  const supabaseConnected = isSupabaseConfigured();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const attentionCount = stations.reduce(
    (sum, st) =>
      sum +
      st.chargers.filter(
        (c) => c.isFlagged || c.status === ChargerStatus.OUT_OF_SERVICE
      ).length,
    0
  );
  const openFlagsCount = chargerFlags.filter((f) => !f.resolved).length;
  const badgeCount = Math.max(attentionCount, openFlagsCount);
  const unresolvedIotCount = historicalRecords.filter(
    (r) => r.unresolvedFailure
  ).length;

  const navItems: {
    id: AdminSection;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    count?: number;
  }[] = [
    { id: 'overview', label: 'Overview', icon: LayoutDashboard },
    { id: 'stations', label: 'Stations & Chargers', icon: MapPin },
    {
      id: 'flagged',
      label: 'Flagged & Offline',
      icon: AlertTriangle,
      count: badgeCount,
    },
    { id: 'users', label: 'User Accounts', icon: Users },
    { id: 'reports', label: 'Trends & Reports', icon: BarChart3 },
    {
      id: 'logs_backup',
      label: 'System Logs & Backup',
      icon: History,
      count: unresolvedIotCount,
    },
  ];

  const handleNavClick = (section: AdminSection) => {
    onSelectSection(section);
    setMobileMenuOpen(false);
  };

  return (
    <div className="min-h-screen bg-slate-50 flex">
      {/* Desktop Dark Navy Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col lg:fixed lg:inset-y-0 bg-navy-900 text-white border-r border-navy-800 z-30">
        <div className="h-16 px-5 flex items-center gap-2.5 border-b border-navy-800">
          <div className="w-8 h-8 rounded-lg bg-emerald-600 flex items-center justify-center shrink-0">
            <Zap className="w-4 h-4 text-white" />
          </div>
          <span className="font-display text-lg font-bold tracking-tight whitespace-nowrap">
            ChargeSpot
          </span>
        </div>

        <nav aria-label="Admin sidebar navigation" className="flex-1 p-4 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNavClick(item.id)}
                className={`w-full px-3.5 py-2.5 rounded-xl text-sm font-medium flex items-center justify-between gap-3 transition-colors min-h-[42px] ${
                  active
                    ? 'bg-emerald-600 text-white'
                    : 'text-slate-300 hover:bg-navy-800 hover:text-white'
                }`}
              >
                <span className="flex items-center gap-3 min-w-0">
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </span>
                {typeof item.count === 'number' && item.count > 0 && (
                  <span
                    className={`font-mono text-xs tabular-nums ${
                      active ? 'text-white' : 'text-amber-400'
                    }`}
                  >
                    {item.count}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-navy-800 space-y-2">
          <div className="px-2 py-1.5">
            <p className="text-xs font-semibold text-white truncate">
              {currentUser?.fullName}
            </p>
            <p className="text-[11px] text-slate-400 truncate">
              System Administrator
            </p>
          </div>
          {!supabaseConnected && (
            <button
              type="button"
              onClick={() => switchRole(UserRole.DRIVER)}
              className="w-full px-3.5 py-2 rounded-lg bg-navy-800 hover:bg-navy-700 text-slate-200 text-xs font-semibold flex items-center gap-2 transition-colors min-h-[38px]"
            >
              <Car className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>Switch to Driver App</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void signOut()}
            className="w-full px-3.5 py-2 rounded-lg hover:bg-navy-800 text-slate-400 hover:text-white text-xs font-medium flex items-center gap-2 transition-colors min-h-[38px]"
          >
            <LogOut className="w-4 h-4 shrink-0" />
            <span>Sign Out</span>
          </button>
        </div>
      </aside>

      {/* Mobile Drawer Overlay */}
      {mobileMenuOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex">
          <div
            className="fixed inset-0 bg-navy-950/60"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative w-72 max-w-[85vw] bg-navy-900 text-white flex flex-col h-full z-10">
            <div className="h-14 px-4 flex items-center justify-between border-b border-navy-800">
              <div className="flex items-center gap-2">
                <div className="w-7 h-7 rounded-lg bg-emerald-600 flex items-center justify-center">
                  <Zap className="w-4 h-4 text-white" />
                </div>
                <span className="font-display font-bold">ChargeSpot Admin</span>
              </div>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Close admin menu"
                className="p-2 text-slate-300"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 p-4 space-y-1">
              {navItems.map((item) => {
                const Icon = item.icon;
                const active = activeSection === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleNavClick(item.id)}
                    className={`w-full px-3.5 py-2.5 rounded-xl text-sm font-medium flex items-center justify-between gap-3 min-h-[44px] ${
                      active
                        ? 'bg-emerald-600 text-white'
                        : 'text-slate-300 hover:bg-navy-800'
                    }`}
                  >
                    <span className="flex items-center gap-3">
                      <Icon className="w-4 h-4 shrink-0" />
                      <span>{item.label}</span>
                    </span>
                    {typeof item.count === 'number' && item.count > 0 && (
                      <span className="font-mono text-xs">{item.count}</span>
                    )}
                  </button>
                );
              })}
            </nav>
            <div className="p-4 border-t border-navy-800 space-y-2">
              {!supabaseConnected && (
                <button
                  type="button"
                  onClick={() => switchRole(UserRole.DRIVER)}
                  className="w-full px-3.5 py-2.5 rounded-lg bg-navy-800 text-xs font-semibold flex items-center gap-2"
                >
                  <Car className="w-4 h-4 text-emerald-400" />
                  <span>Switch to Driver App</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => void signOut()}
                className="w-full px-3.5 py-2.5 rounded-lg text-slate-300 text-xs flex items-center gap-2"
              >
                <LogOut className="w-4 h-4" />
                <span>Sign Out</span>
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 lg:pl-64 flex flex-col min-w-0">
        {/* Top Breadcrumb Bar */}
        <header className="sticky top-0 z-20 h-16 bg-white border-b border-slate-200 px-4 sm:px-8 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open admin navigation"
              className="lg:hidden p-2 -ml-2 rounded-lg text-slate-600 hover:bg-slate-100"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm truncate">
              <span className="text-slate-500 hidden sm:inline">
                Admin Console
              </span>
              <span className="text-slate-300 hidden sm:inline">/</span>
              <span className="font-display font-semibold text-navy-900 truncate">
                {SECTION_TITLES[activeSection]}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {!supabaseConnected ? (
              <button
                type="button"
                onClick={() => switchRole(UserRole.DRIVER)}
                className="px-3.5 py-2 rounded-lg border border-slate-200 hover:border-navy-900 text-navy-900 text-xs font-semibold whitespace-nowrap min-h-[38px]"
              >
                Driver View
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void signOut()}
                className="px-3.5 py-2 rounded-lg border border-slate-200 hover:border-navy-900 text-navy-900 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap min-h-[38px]"
              >
                <LogOut className="w-3.5 h-3.5 text-slate-600" />
                <span>Sign Out</span>
              </button>
            )}
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-8 max-w-[1400px] w-full mx-auto">
          {dataError && (
            <div
              role="alert"
              className="mb-6 p-4 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800 flex flex-wrap items-center justify-between gap-3"
            >
              <div className="flex items-start gap-2.5">
                <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                <span>{dataError}</span>
              </div>
              <button
                type="button"
                onClick={() => void refreshOperationalData()}
                className="px-3 py-1.5 rounded-lg border border-red-300 bg-white hover:bg-red-100 text-red-800 font-semibold inline-flex items-center gap-1.5"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Retry</span>
              </button>
            </div>
          )}
          {dataLoading && stations.length === 0 ? (
            <div className="mb-6 p-6 rounded-xl bg-white border border-slate-200 text-center text-sm text-slate-600">
              Loading live ChargeSpot database records...
            </div>
          ) : null}
          {children}
        </main>
      </div>
    </div>
  );
};
