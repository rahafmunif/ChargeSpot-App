import React, { useState } from 'react';
import { ArrowRight, ShieldCheck, Zap } from 'lucide-react';
import { useAppState } from '../../context/AppStateContext';
import { getSupabaseConfigStatus } from '../../lib/supabase';
import { UserRole } from '../../types/chargespot';

export const AuthView: React.FC = () => {
  const {
    signInWithEmail,
    registerDriver,
    enterDemoRole,
    authSessionError,
    clearAuthSessionError,
  } = useAppState();
  const supabaseStatus = getSupabaseConfigStatus();
  const isConnected = supabaseStatus.configured;

  const [mode, setMode] = useState<'signin' | 'register'>('signin');
  const [email, setEmail] = useState(
    isConnected ? '' : 'elena.vance@chargespot.demo'
  );
  const [password, setPassword] = useState(isConnected ? '' : '••••••••••••');
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [imageError, setImageError] = useState(false);

  const displayedError = error ?? authSessionError;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);
    setNotice(null);
    clearAuthSessionError();
    setSubmitting(true);

    try {
      if (mode === 'signin') {
        const res = await signInWithEmail(email, password);
        if (!res.ok) setError(res.error ?? 'Sign in failed.');
      } else {
        const res = await registerDriver({ fullName, email, phone, password });
        if (!res.ok) {
          setError(res.error ?? 'Registration failed.');
        } else if (res.notice) {
          setNotice(res.notice);
          setMode('signin');
          setPassword('');
        }
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      {/* Top Bar */}
      <header className="bg-white border-b border-slate-200">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-8">
          <div className="flex items-center gap-2.5 whitespace-nowrap shrink-0">
            <div className="w-8 h-8 rounded-lg bg-navy-900 flex items-center justify-center">
              <Zap className="w-4 h-4 text-emerald-400" />
            </div>
            <span className="font-display text-lg font-bold tracking-tight text-navy-900">
              ChargeSpot
            </span>
          </div>

          <div className="hidden md:flex items-center gap-6 text-sm text-slate-600">
            <span className="whitespace-nowrap shrink-0">Station Locator</span>
            <span className="whitespace-nowrap shrink-0">Slot Reservations</span>
            <span className="whitespace-nowrap shrink-0">Fleet & Network Admin</span>
          </div>

          {!isConnected && (
            <button
              type="button"
              onClick={() => enterDemoRole(UserRole.DRIVER)}
              className="px-4 py-2 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg transition-colors whitespace-nowrap shrink-0 min-h-[40px]"
            >
              Open Driver Demo
            </button>
          )}
        </div>
      </header>

      {/* Main Split Container */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-8 lg:py-12 grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
        {/* Left Visual Showcase */}
        <section className="lg:col-span-7 bg-navy-900 rounded-2xl overflow-hidden border border-navy-800 flex flex-col justify-between">
          <div className="relative h-64 sm:h-80 lg:h-[360px] bg-navy-800">
            {!imageError ? (
              <img
                src="/src/assets/images/ev_station_hub_1796035592683.jpg"
                alt="ChargeSpot architectural EV fast charging station hub"
                referrerPolicy="no-referrer"
                onError={() => setImageError(true)}
                className="w-full h-full object-cover"
              />
            ) : (
              <div className="w-full h-full flex flex-col items-center justify-center bg-gradient-to-br from-navy-900 via-navy-800 to-emerald-950 text-white p-6">
                <Zap className="w-10 h-10 text-emerald-400 mb-3" />
                <p className="font-display font-semibold text-lg">
                  ChargeSpot Urban Fast-Charging Network
                </p>
              </div>
            )}
            <div className="absolute inset-0 bg-gradient-to-t from-navy-900 via-navy-900/35 to-transparent" />
            <div className="absolute bottom-5 left-6 right-6 text-white">
              <p className="text-xs font-medium text-emerald-300 tracking-wide mb-1.5">
                Smart EV Charging Station Locator & Booking
              </p>
              <h1 className="font-display text-2xl sm:text-3xl font-bold leading-tight text-balance">
                Locate available bays, reserve charging windows, and manage network uptime.
              </h1>
            </div>
          </div>

          <div className="p-6 sm:p-8 grid grid-cols-1 sm:grid-cols-3 gap-6 border-t border-navy-800 text-white">
            <div>
              <p className="font-mono text-xl font-semibold text-emerald-400 tabular-nums">
                6 Hubs · 21 Bays
              </p>
              <p className="text-xs text-slate-300 mt-1">
                Sample metropolitan fast & Level 2 charging stations
              </p>
            </div>
            <div>
              <p className="font-mono text-xl font-semibold text-white tabular-nums">
                CCS2 / NACS / T2
              </p>
              <p className="text-xs text-slate-300 mt-1">
                Filterable connector compatibility & bay power ratings
              </p>
            </div>
            <div>
              <p className="font-mono text-xl font-semibold text-white tabular-nums">
                Dual Portals
              </p>
              <p className="text-xs text-slate-300 mt-1">
                Mobile-ready Driver booking & Desktop Admin console
              </p>
            </div>
          </div>
        </section>

        {/* Right Auth Panel */}
        <section className="lg:col-span-5 bg-white rounded-2xl border border-slate-200 p-6 sm:p-8 flex flex-col justify-between">
          <div>
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg mb-6">
              <button
                type="button"
                onClick={() => {
                  setMode('signin');
                  setError(null);
                  setNotice(null);
                  clearAuthSessionError();
                }}
                className={`flex-1 py-2 text-sm font-medium rounded-md transition-colors whitespace-nowrap min-h-[40px] ${
                  mode === 'signin'
                    ? 'bg-white text-navy-900 shadow-sm'
                    : 'text-slate-600 hover:text-navy-900'
                }`}
              >
                Sign In
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('register');
                  setError(null);
                  setNotice(null);
                  clearAuthSessionError();
                }}
                className={`flex-1 py-2 text-sm font-medium rounded-md transition-colors whitespace-nowrap min-h-[40px] ${
                  mode === 'register'
                    ? 'bg-white text-navy-900 shadow-sm'
                    : 'text-slate-600 hover:text-navy-900'
                }`}
              >
                Driver Register
              </button>
            </div>

            <h2 className="font-display text-xl font-bold text-navy-900">
              {mode === 'signin' ? 'Sign in to ChargeSpot' : 'Create Driver Account'}
            </h2>
            <p className="text-sm text-slate-600 mt-1">
              {mode === 'signin'
                ? 'Access your EV reservations, live sessions, or network admin dashboard.'
                : 'Register your driver profile to search stations and reserve charging bays.'}
            </p>

            {displayedError && (
              <div
                role="alert"
                className="mt-4 p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700"
              >
                {displayedError}
              </div>
            )}

            {notice && (
              <div
                role="status"
                className="mt-4 p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800"
              >
                {notice}
              </div>
            )}

            <form onSubmit={handleSubmit} className="mt-5 space-y-4">
              {mode === 'register' && (
                <>
                  <div>
                    <label
                      htmlFor="auth-fullname"
                      className="block text-xs font-medium text-slate-700 mb-1.5"
                    >
                      Full Name
                    </label>
                    <input
                      id="auth-fullname"
                      type="text"
                      required
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder="Alex Rivera"
                      className="w-full h-11 px-3.5 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-600 focus:border-emerald-600"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="auth-phone"
                      className="block text-xs font-medium text-slate-700 mb-1.5"
                    >
                      Mobile Number
                    </label>
                    <input
                      id="auth-phone"
                      type="tel"
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      placeholder="+1 (415) 555-0132"
                      className="w-full h-11 px-3.5 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-600 focus:border-emerald-600"
                    />
                  </div>
                </>
              )}

              <div>
                <label
                  htmlFor="auth-email"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Email Address
                </label>
                <input
                  id="auth-email"
                  type="email"
                  required
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder={isConnected ? 'you@example.com' : 'driver@chargespot.demo'}
                  className="w-full h-11 px-3.5 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-600 focus:border-emerald-600"
                />
              </div>

              <div>
                <label
                  htmlFor="auth-password"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Password
                </label>
                <input
                  id="auth-password"
                  type="password"
                  required
                  minLength={isConnected && mode === 'register' ? 6 : undefined}
                  autoComplete={
                    mode === 'signin' ? 'current-password' : 'new-password'
                  }
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={isConnected ? 'Enter your password' : undefined}
                  className="w-full h-11 px-3.5 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-600 focus:border-emerald-600"
                />
                {isConnected && mode === 'register' && (
                  <p className="text-[11px] text-slate-500 mt-1">
                    Use at least 6 characters for your driver account password.
                  </p>
                )}
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full h-11 px-4 rounded-lg bg-navy-900 hover:bg-navy-800 disabled:opacity-60 disabled:cursor-not-allowed text-white text-sm font-semibold flex items-center justify-center gap-2 transition-colors"
              >
                <span>
                  {submitting
                    ? mode === 'signin'
                      ? 'Signing In...'
                      : 'Creating Account...'
                    : mode === 'signin'
                      ? 'Sign In'
                      : 'Create Driver Account'}
                </span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </form>

            {/* Quick Role Demo Access (disabled in Supabase connected mode) */}
            {!isConnected && (
              <div className="mt-6 pt-6 border-t border-slate-200">
                <p className="text-xs font-medium text-slate-700 mb-3">
                  Quick Role Preview (Sample Accounts)
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => enterDemoRole(UserRole.DRIVER)}
                    className="px-3.5 py-2.5 rounded-lg border border-slate-200 hover:border-emerald-600 hover:bg-emerald-50/40 text-left transition-colors min-h-[44px]"
                  >
                    <p className="text-xs font-semibold text-navy-900">
                      Driver Portal
                    </p>
                    <p className="text-[11px] text-slate-500 truncate">
                      elena.vance@chargespot.demo
                    </p>
                  </button>
                  <button
                    type="button"
                    onClick={() => enterDemoRole(UserRole.ADMIN)}
                    className="px-3.5 py-2.5 rounded-lg border border-slate-200 hover:border-navy-900 hover:bg-slate-50 text-left transition-colors min-h-[44px]"
                  >
                    <p className="text-xs font-semibold text-navy-900 flex items-center gap-1.5">
                      <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                      <span>System Admin</span>
                    </p>
                    <p className="text-[11px] text-slate-500 truncate">
                      marcus.chen@chargespot.demo
                    </p>
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="mt-6 pt-4 border-t border-slate-100 text-[11px] text-slate-500">
            Data mode: {supabaseStatus.modeLabel}. Payment Gateway and Charger IoT
            Sensor integrations operate as local simulated services in this
            iteration.
          </div>
        </section>
      </main>
    </div>
  );
};
