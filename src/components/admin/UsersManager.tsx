import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Ban,
  CheckCircle2,
  Search,
  ShieldAlert,
} from 'lucide-react';
import { useAppState } from '../../context/AppStateContext';
import { isSupabaseConfigured } from '../../lib/supabase';
import { AccountStatus, UserAccount, UserRole } from '../../types/chargespot';

type PendingUserAction =
  | { type: 'role'; user: UserAccount; nextRole: UserRole }
  | { type: 'status'; user: UserAccount; nextStatus: AccountStatus };

export const UsersManager: React.FC = () => {
  const {
    currentUser,
    users,
    vehicles,
    reservations,
    toggleUserAccountStatus,
    updateUserRole,
  } = useAppState();

  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<'ALL' | UserRole>('ALL');
  const [statusFilter, setStatusFilter] = useState<'ALL' | AccountStatus>(
    'ALL'
  );
  const supabaseConnected = isSupabaseConfigured();
  const [busy, setBusy] = useState(false);
  const [pendingAction, setPendingAction] =
    useState<PendingUserAction | null>(null);
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  const activeAdminCount = useMemo(
    () =>
      users.filter(
        (u) => u.role === UserRole.ADMIN && u.status === AccountStatus.ACTIVE
      ).length,
    [users]
  );

  const filteredUsers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return users.filter((u) => {
      if (roleFilter !== 'ALL' && u.role !== roleFilter) return false;
      if (statusFilter !== 'ALL' && u.status !== statusFilter) return false;
      if (q) {
        return (
          u.fullName.toLowerCase().includes(q) ||
          u.email.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [users, search, roleFilter, statusFilter]);

  const handleConfirmPendingAction = async () => {
    if (!pendingAction || busy) return;
    setFeedback(null);
    setBusy(true);
    try {
      if (pendingAction.type === 'role') {
        const res = await updateUserRole(
          pendingAction.user.id,
          pendingAction.nextRole
        );
        if (!res.ok) {
          setFeedback({
            type: 'error',
            message: res.error ?? 'Failed to change user role.',
          });
        } else {
          setFeedback({
            type: 'success',
            message: `Updated ${pendingAction.user.fullName}'s role to ${
              pendingAction.nextRole === UserRole.ADMIN
                ? 'System Admin'
                : 'Driver'
            } and recorded audit entry.`,
          });
        }
      } else {
        const res = await toggleUserAccountStatus(pendingAction.user.id);
        if (!res.ok) {
          setFeedback({
            type: 'error',
            message: res.error ?? 'Failed to update account status.',
          });
        } else {
          setFeedback({
            type: 'success',
            message: `${
              pendingAction.nextStatus === AccountStatus.SUSPENDED
                ? 'Suspended'
                : 'Reactivated'
            } account for ${pendingAction.user.fullName} and recorded audit entry.`,
          });
        }
      }

      setPendingAction(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-navy-900">
            User Accounts
          </h1>
          <p className="text-sm text-slate-600 mt-1 tabular-nums">
            {users.length} total accounts ·{' '}
            {users.filter((u) => u.status === AccountStatus.ACTIVE).length}{' '}
            active · {activeAdminCount} active System Admin(s)
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name or email..."
              className="h-10 pl-9 pr-3 rounded-lg border border-slate-200 bg-white text-sm w-56 focus:outline-none focus:ring-2 focus:ring-emerald-600"
            />
          </div>

          <select
            aria-label="Filter by role"
            value={roleFilter}
            onChange={(e) => setRoleFilter(e.target.value as 'ALL' | UserRole)}
            className="h-10 px-3 rounded-lg border border-slate-200 bg-white text-xs font-medium text-navy-900"
          >
            <option value="ALL">All Roles</option>
            <option value={UserRole.DRIVER}>Drivers</option>
            <option value={UserRole.ADMIN}>System Admins</option>
          </select>

          <select
            aria-label="Filter by account status"
            value={statusFilter}
            onChange={(e) =>
              setStatusFilter(e.target.value as 'ALL' | AccountStatus)
            }
            className="h-10 px-3 rounded-lg border border-slate-200 bg-white text-xs font-medium text-navy-900"
          >
            <option value="ALL">All Statuses</option>
            <option value={AccountStatus.ACTIVE}>Active</option>
            <option value={AccountStatus.SUSPENDED}>Suspended</option>
          </select>
        </div>
      </div>

      <div className="p-3.5 rounded-xl bg-slate-100 border border-slate-200 text-xs text-slate-700 flex items-start gap-2.5">
        <ShieldAlert className="w-4 h-4 text-navy-900 shrink-0 mt-0.5" />
        <span>
          {supabaseConnected ? (
            <>
              <strong>Supabase Auth & RLS Enforcement:</strong> Account role and
              status changes are persisted directly to{' '}
              <span className="font-mono">public.profiles</span> under Supabase
              Row Level Security, database trigger guards, and immutable{' '}
              <span className="font-mono">historical_records</span> audit logging.
            </>
          ) : (
            <>
              <strong>Preview Authorization Boundary:</strong> Account role and
              status changes include client-side safety checks and immutable audit
              logging. Local role switching does not enforce real backend security;
              production authorization uses Supabase Auth & RLS policies.
            </>
          )}
        </span>
      </div>

      {feedback && (
        <div
          role="alert"
          className={`p-3.5 rounded-xl border text-xs flex items-start gap-2.5 ${
            feedback.type === 'error'
              ? 'bg-red-50 border-red-200 text-red-800'
              : 'bg-emerald-50 border-emerald-200 text-emerald-900'
          }`}
        >
          {feedback.type === 'error' ? (
            <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
          ) : (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
          )}
          <span>{feedback.message}</span>
        </div>
      )}

      {pendingAction && (
        <div
          role="alertdialog"
          aria-modal="true"
          className="p-4 rounded-xl bg-amber-50 border border-amber-300 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
        >
          <div className="flex items-start gap-2.5 text-xs text-amber-950">
            <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold">
                {pendingAction.type === 'role'
                  ? `Confirm Role Change for ${pendingAction.user.fullName}`
                  : `Confirm Account ${
                      pendingAction.nextStatus === AccountStatus.SUSPENDED
                        ? 'Suspension'
                        : 'Reactivation'
                    }`}
              </p>
              <p className="mt-0.5">
                {pendingAction.type === 'role'
                  ? `Change role from ${
                      pendingAction.user.role === UserRole.ADMIN
                        ? 'System Admin'
                        : 'Driver'
                    } to ${
                      pendingAction.nextRole === UserRole.ADMIN
                        ? 'System Admin'
                        : 'Driver'
                    }? This change is recorded in System Logs.`
                  : `${
                      pendingAction.nextStatus === AccountStatus.SUSPENDED
                        ? 'Suspend'
                        : 'Reactivate'
                    } account ${pendingAction.user.email}? This change is recorded in System Logs.`}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setPendingAction(null)}
              className="px-3 h-9 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleConfirmPendingAction()}
              className="px-3.5 h-9 rounded-lg bg-navy-900 hover:bg-navy-800 disabled:opacity-50 text-white text-xs font-semibold"
            >
              {busy ? 'Applying...' : 'Confirm Change'}
            </button>
          </div>
        </div>
      )}

      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        {filteredUsers.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-500">
            No user accounts match the current search or filter criteria.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                  <th className="py-3 px-6">User</th>
                  <th className="py-3 px-4">Role</th>
                  <th className="py-3 px-4 text-right">Vehicles</th>
                  <th className="py-3 px-4 text-right">Bookings</th>
                  <th className="py-3 px-4">Account Status</th>
                  <th className="py-3 px-6 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filteredUsers.map((user) => {
                  const vehicleCount = vehicles.filter(
                    (v) => v.userId === user.id
                  ).length;
                  const bookingCount = reservations.filter(
                    (r) => r.userId === user.id
                  ).length;
                  const isSelf = user.id === currentUser?.id;
                  const isLastActiveAdmin =
                    user.role === UserRole.ADMIN &&
                    user.status === AccountStatus.ACTIVE &&
                    activeAdminCount <= 1;

                  return (
                    <tr key={user.id} className="hover:bg-slate-50/80">
                      <td className="py-3.5 px-6">
                        <p className="font-semibold text-navy-900">
                          {user.fullName}
                          {isSelf && (
                            <span className="ml-2 text-xs font-normal text-slate-500">
                              (Current Session)
                            </span>
                          )}
                        </p>
                        <p className="text-xs text-slate-500 mt-0.5">
                          {user.email} · {user.phone}
                        </p>
                      </td>

                      <td className="py-3.5 px-4">
                        <select
                          aria-label={`Role for ${user.fullName}`}
                          value={user.role}
                          onChange={(e) => {
                            const nextRole = e.target.value as UserRole;
                            if (nextRole !== user.role) {
                              setFeedback(null);
                              setPendingAction({
                                type: 'role',
                                user,
                                nextRole,
                              });
                            }
                          }}
                          className="h-9 px-2.5 rounded-lg border border-slate-200 bg-white text-xs font-medium text-navy-900"
                        >
                          <option value={UserRole.DRIVER}>Driver</option>
                          <option value={UserRole.ADMIN}>System Admin</option>
                        </select>
                      </td>

                      <td className="py-3.5 px-4 text-right font-mono text-xs text-navy-900 tabular-nums">
                        {vehicleCount}
                      </td>

                      <td className="py-3.5 px-4 text-right font-mono text-xs text-navy-900 tabular-nums">
                        {bookingCount}
                      </td>

                      <td className="py-3.5 px-4 whitespace-nowrap">
                        {user.status === AccountStatus.ACTIVE ? (
                          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                            <span>Active</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-red-700">
                            <Ban className="w-3.5 h-3.5 text-red-600" />
                            <span>Suspended</span>
                          </span>
                        )}
                      </td>

                      <td className="py-3.5 px-6 text-right">
                        <button
                          type="button"
                          title={
                            isSelf
                              ? 'Cannot suspend your own active admin account'
                              : isLastActiveAdmin
                              ? 'Cannot suspend the last active System Admin'
                              : undefined
                          }
                          onClick={() => {
                            setFeedback(null);
                            const nextStatus =
                              user.status === AccountStatus.ACTIVE
                                ? AccountStatus.SUSPENDED
                                : AccountStatus.ACTIVE;
                            setPendingAction({
                              type: 'status',
                              user,
                              nextStatus,
                            });
                          }}
                          className={`px-3 py-1.5 rounded-lg border text-xs font-semibold min-h-[34px] ${
                            user.status === AccountStatus.ACTIVE
                              ? 'border-red-200 text-red-700 hover:bg-red-50'
                              : 'border-emerald-200 text-emerald-700 hover:bg-emerald-50'
                          }`}
                        >
                          {user.status === AccountStatus.ACTIVE
                            ? 'Suspend'
                            : 'Activate'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
