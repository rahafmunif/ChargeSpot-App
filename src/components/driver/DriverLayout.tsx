import React from 'react';
import {
  AlertCircle,
  CalendarCheck,
  LogOut,
  MapPin,
  RefreshCw,
  ShieldCheck,
  UserCircle,
  Zap,
} from 'lucide-react';
import { useAppState } from '../../context/AppStateContext';
import { isSupabaseConfigured } from '../../lib/supabase';
import { SessionStatus, UserRole } from '../../types/chargespot';

export type DriverTab = 'locate' | 'bookings' | 'charging' | 'account';

interface DriverLayoutProps {
  activeTab: DriverTab;
  onSelectTab: (tab: DriverTab) => void;
  children: React.ReactNode;
}

export const DriverLayout: React.FC<DriverLayoutProps> = ({
  activeTab,
  onSelectTab,
  children,
}) => {
  const {
    currentUser,
    stations,
    sessions,
    dataLoading,
    dataError,
    refreshOperationalData,
    switchRole,
    signOut,
  } = useAppState();
  const supabaseConnected = isSupabaseConfigured();
  const hasActiveSession = sessions.some(
    (s) => s.userId === currentUser?.id && s.status === SessionStatus.ACTIVE
  );

  const navItems: {
    id: DriverTab;
    label: string;
    mobileLabel: string;
    icon: React.ComponentType<{ className?: string }>;
  }[] = [
    { id: 'locate', label: 'Locate', mobileLabel: 'Locate', icon: MapPin },
    {
      id: 'bookings',
      label: 'Bookings',
      mobileLabel: 'Bookings',
      icon: CalendarCheck,
    },
    { id: 'charging', label: 'Charging', mobileLabel: 'Charge', icon: Zap },
    {
      id: 'account',
      label: 'Account',
      mobileLabel: 'Account',
      icon: UserCircle,
    },
  ];

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      {/* Desktop & Mobile Top Bar (Mobile kept at 52px to respect <= 15% sticky height cap) */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-md border-b border-slate-200">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-[52px] md:h-16 flex items-center justify-between gap-8">
          {/* Zone 1: Single-line Brand Wordmark */}
          <button
            type="button"
            onClick={() => onSelectTab('locate')}
            className="flex items-center gap-2.5 whitespace-nowrap shrink-0 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 rounded-md"
          >
            <div className="w-7 h-7 md:w-8 md:h-8 rounded-lg bg-navy-900 flex items-center justify-center">
              <Zap className="w-4 h-4 text-emerald-400" />
            </div>
            <span className="font-display text-base md:text-lg font-bold tracking-tight text-navy-900">
              ChargeSpot
            </span>
          </button>

          {/* Zone 2: Desktop Single-Line Navigation Links */}
          <nav
            aria-label="Driver primary navigation"
            className="hidden md:flex items-center gap-7"
          >
            {navItems.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelectTab(item.id)}
                  className={`relative py-1.5 text-sm font-medium transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'text-navy-900 font-semibold'
                      : 'text-slate-600 hover:text-navy-900'
                  }`}
                >
                  <span>{item.label}</span>
                  {item.id === 'charging' && hasActiveSession && (
                    <span className="ml-1.5 text-[11px] font-mono text-emerald-700">
                      (Live)
                    </span>
                  )}
                  {active && (
                    <span className="absolute left-0 right-0 -bottom-[17px] h-0.5 bg-emerald-600 rounded-full" />
                  )}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: Single Primary Action */}
          <div className="flex items-center shrink-0">
            {!supabaseConnected ? (
              <button
                type="button"
                onClick={() => switchRole(UserRole.ADMIN)}
                className="px-3.5 py-1.5 md:px-4 md:py-2 rounded-lg bg-navy-900 hover:bg-navy-800 text-white text-xs font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 min-h-[36px] md:min-h-[40px]"
              >
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                <span>Admin Console</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void signOut()}
                className="px-3.5 py-1.5 md:px-4 md:py-2 rounded-lg border border-slate-200 hover:border-navy-900 text-navy-900 text-xs font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 min-h-[36px] md:min-h-[40px]"
              >
                <LogOut className="w-3.5 h-3.5 text-slate-600 shrink-0" />
                <span>Sign Out</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-5 md:py-8 pb-24 md:pb-12">
        {dataError && (
          <div
            role="alert"
            className="mb-5 p-4 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800 flex flex-wrap items-center justify-between gap-3"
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
          <div className="mb-5 p-6 rounded-xl bg-white border border-slate-200 text-center text-sm text-slate-600">
            Loading live ChargeSpot stations and account data...
          </div>
        ) : null}
        {children}
      </main>

      {/* Mobile Bottom Thumb Navigation (60px high; 52 + 60 = 112px <= 15% on mobile) */}
      <nav
        aria-label="Driver mobile navigation"
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 h-[60px] bg-white/95 backdrop-blur-md border-t border-slate-200 grid grid-cols-4"
      >
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectTab(item.id)}
              className={`flex flex-col items-center justify-center min-h-[44px] transition-colors ${
                active ? 'text-emerald-700' : 'text-slate-500 hover:text-navy-900'
              }`}
            >
              <Icon
                className={`w-5 h-5 ${
                  active ? 'text-emerald-600' : 'text-slate-500'
                }`}
              />
              <span className="text-[11px] font-medium mt-0.5 leading-none whitespace-nowrap">
                {item.mobileLabel}
              </span>
            </button>
          );
        })}
      </nav>
    </div>
  );
};
