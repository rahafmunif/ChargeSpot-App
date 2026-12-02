import React, { useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Database,
  Download,
  History,
  RotateCcw,
  Search,
  ShieldAlert,
  Upload,
} from 'lucide-react';
import { useAppState } from '../../context/AppStateContext';
import { isSupabaseConfigured } from '../../lib/supabase';
import { downloadTextFile } from '../../lib/exportUtils';
import {
  BackupSnapshot,
  HistoricalActionType,
  HistoricalEntityType,
  HistoricalSourceType,
} from '../../types/chargespot';
import { SimulationNotice } from '../shared/SimulationNotice';

function formatEnUsTimestamp(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return 'Invalid Date';
  return d.toLocaleString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function getSourceBadge(source: HistoricalSourceType): {
  label: string;
  classes: string;
} {
  switch (source) {
    case 'admin_ui':
      return {
        label: 'Admin UI',
        classes: 'bg-navy-900/10 text-navy-900 border-navy-900/20',
      };
    case 'simulated_iot':
      return {
        label: 'Simulated IoT',
        classes: 'bg-emerald-50 text-emerald-800 border-emerald-200',
      };
    case 'driver_report':
      return {
        label: 'Driver Report',
        classes: 'bg-amber-50 text-amber-800 border-amber-200',
      };
    case 'system_reconciliation':
      return {
        label: 'Reconciliation',
        classes: 'bg-slate-100 text-slate-700 border-slate-200',
      };
  }
}

function getActionLabel(action: HistoricalActionType): string {
  switch (action) {
    case 'create':
      return 'Created';
    case 'update':
      return 'Updated';
    case 'delete':
      return 'Deleted';
    case 'status_change':
      return 'Status Changed';
    case 'role_change':
      return 'Role Changed';
    case 'account_status_change':
      return 'Account Status Changed';
    case 'flag_reported':
      return 'Flag Reported';
    case 'flag_resolved':
      return 'Flag Resolved';
    case 'iot_sync_failure':
      return 'IoT Sync Failure';
  }
}

export const SystemLogsBackupView: React.FC = () => {
  const {
    historicalRecords,
    backupSnapshots,
    createManualBackup,
    restoreFromBackupSnapshot,
    importAndValidateBackupJson,
  } = useAppState();
  const supabaseConnected = isSupabaseConfigured();

  const [activeTab, setActiveTab] = useState<'history' | 'backup'>('history');

  // Historical Records filters
  const [searchQuery, setSearchQuery] = useState('');
  const [entityFilter, setEntityFilter] = useState<'ALL' | HistoricalEntityType>(
    'ALL'
  );
  const [sourceFilter, setSourceFilter] = useState<'ALL' | HistoricalSourceType>(
    'ALL'
  );
  const [onlyUnresolved, setOnlyUnresolved] = useState(false);

  // Backup & Recovery state
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [pendingRestoreSnapshot, setPendingRestoreSnapshot] =
    useState<BackupSnapshot | null>(null);
  const [backupFeedback, setBackupFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);

  const unresolvedFailureCount = useMemo(
    () => historicalRecords.filter((r) => r.unresolvedFailure).length,
    [historicalRecords]
  );

  const filteredRecords = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return historicalRecords.filter((rec) => {
      if (entityFilter !== 'ALL' && rec.entityType !== entityFilter) {
        return false;
      }
      if (sourceFilter !== 'ALL' && rec.source !== sourceFilter) {
        return false;
      }
      if (onlyUnresolved && !rec.unresolvedFailure) {
        return false;
      }
      if (q) {
        const haystack = [
          rec.entityLabel,
          rec.entityId,
          rec.actorName,
          rec.action,
          rec.note ?? '',
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [
    historicalRecords,
    searchQuery,
    entityFilter,
    sourceFilter,
    onlyUnresolved,
  ]);

  const handleCreateManualSnapshot = () => {
    const snap = createManualBackup();
    setBackupFeedback({
      type: 'success',
      message: supabaseConnected
        ? `Export snapshot created from live database records (${snap.summary.stations} stations, ${snap.summary.chargers} chargers, checksum ${snap.checksum}).`
        : `Manual browser snapshot created (${snap.summary.stations} stations, ${snap.summary.chargers} chargers, checksum ${snap.checksum}).`,
    });
  };

  const handleExportSnapshotJson = (snap: BackupSnapshot) => {
    const filename = `chargespot-backup-${snap.createdAt.slice(0, 10)}-${snap.id}.json`;
    downloadTextFile(
      filename,
      JSON.stringify(snap, null, 2),
      'application/json;charset=utf-8;'
    );
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setBackupFeedback(null);
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    try {
      const text = await file.text();
      const validation = importAndValidateBackupJson(text);
      if (!validation.ok || !validation.snapshot) {
        setBackupFeedback({
          type: 'error',
          message:
            validation.error ??
            'Backup file failed validation and was rejected without changing live data.',
        });
        return;
      }
      setPendingRestoreSnapshot(validation.snapshot);
    } catch {
      setBackupFeedback({
        type: 'error',
        message: 'Unable to read the selected backup file.',
      });
    }
  };

  const handleConfirmRestore = () => {
    if (!pendingRestoreSnapshot) return;
    const res = restoreFromBackupSnapshot(pendingRestoreSnapshot);
    if (!res.ok) {
      setBackupFeedback({
        type: 'error',
        message: res.error ?? 'Failed to restore backup snapshot.',
      });
    } else {
      setBackupFeedback({
        type: 'success',
        message: `Live state restored from snapshot (${pendingRestoreSnapshot.summary.stations} stations, ${pendingRestoreSnapshot.summary.chargers} chargers, ${pendingRestoreSnapshot.summary.reservations} reservations).`,
      });
    }
    setPendingRestoreSnapshot(null);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-navy-900">
            System Logs & Backup
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            {supabaseConnected
              ? 'Read-only PostgreSQL operational audit trail and sanitized JSON data export snapshots'
              : 'Read-only operational audit trail and temporary local browser backup snapshots'}
          </p>
        </div>

        {/* Sub-view Segmented Control */}
        <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-xl w-fit">
          <button
            type="button"
            onClick={() => setActiveTab('history')}
            className={`px-4 py-2 rounded-lg text-xs font-semibold inline-flex items-center gap-2 transition-colors min-h-[38px] ${
              activeTab === 'history'
                ? 'bg-white text-navy-900 shadow-sm'
                : 'text-slate-600 hover:text-navy-900'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            <span>Historical Records ({historicalRecords.length})</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('backup')}
            className={`px-4 py-2 rounded-lg text-xs font-semibold inline-flex items-center gap-2 transition-colors min-h-[38px] ${
              activeTab === 'backup'
                ? 'bg-white text-navy-900 shadow-sm'
                : 'text-slate-600 hover:text-navy-900'
            }`}
          >
            <Database className="w-3.5 h-3.5" />
            <span>Backup & Recovery ({backupSnapshots.length})</span>
          </button>
        </div>
      </div>

      {activeTab === 'history' ? (
        <div className="space-y-4">
          {unresolvedFailureCount > 0 && (
            <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                <span>
                  <strong>{unresolvedFailureCount}</strong> Simulated IoT change
                  failure(s) recorded after automatic retry for System Admin
                  review.
                </span>
              </div>
              <button
                type="button"
                onClick={() => setOnlyUnresolved((v) => !v)}
                className="px-3 py-1.5 rounded-lg border border-amber-300 bg-white text-amber-900 font-semibold"
              >
                {onlyUnresolved ? 'Show All Records' : 'Filter Unresolved Failures'}
              </button>
            </div>
          )}

          {/* Filter Strip */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center gap-3">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search entity, port ID, actor, or note..."
                className="w-full h-10 pl-9 pr-3 rounded-lg border border-slate-200 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-600"
              />
            </div>

            <select
              aria-label="Filter by entity type"
              value={entityFilter}
              onChange={(e) =>
                setEntityFilter(e.target.value as 'ALL' | HistoricalEntityType)
              }
              className="h-10 px-3 rounded-lg border border-slate-200 bg-white text-xs font-medium text-navy-900"
            >
              <option value="ALL">All Entities</option>
              <option value="station">Stations</option>
              <option value="charger">Chargers</option>
              <option value="user">User Accounts</option>
              <option value="flag">Fault Flags</option>
              <option value="system">System</option>
            </select>

            <select
              aria-label="Filter by change source"
              value={sourceFilter}
              onChange={(e) =>
                setSourceFilter(e.target.value as 'ALL' | HistoricalSourceType)
              }
              className="h-10 px-3 rounded-lg border border-slate-200 bg-white text-xs font-medium text-navy-900"
            >
              <option value="ALL">All Sources</option>
              <option value="admin_ui">Admin UI</option>
              <option value="simulated_iot">Simulated IoT</option>
              <option value="driver_report">Driver Report</option>
              <option value="system_reconciliation">Reconciliation</option>
            </select>
          </div>

          {/* Read-Only Audit Log List */}
          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-6 py-3.5 border-b border-slate-200 bg-slate-50/70 flex items-center justify-between">
              <h2 className="font-display text-sm font-bold text-navy-900">
                Immutable Audit History ({filteredRecords.length} entries)
              </h2>
              <span className="text-[11px] font-mono text-slate-500">
                Read-only view
              </span>
            </div>

            {filteredRecords.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">
                No historical records match the selected filters.
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {filteredRecords.map((rec) => {
                  const sourceMeta = getSourceBadge(rec.source);
                  return (
                    <article
                      key={rec.id}
                      className={`p-5 space-y-3 ${
                        rec.unresolvedFailure ? 'bg-red-50/40' : ''
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-[11px] uppercase px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-semibold">
                              {rec.entityType}
                            </span>
                            <span className="text-sm font-bold text-navy-900">
                              {rec.entityLabel}
                            </span>
                            <span className="text-xs font-semibold text-emerald-700">
                              · {getActionLabel(rec.action)}
                            </span>
                            {rec.unresolvedFailure && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-red-100 text-red-800 text-[11px] font-semibold">
                                <ShieldAlert className="w-3 h-3" />
                                Unresolved Failure
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-slate-500">
                            Actor: <strong className="text-navy-900">{rec.actorName}</strong>{' '}
                            · ID <span className="font-mono">{rec.entityId}</span>
                            {typeof rec.retryCount === 'number' && rec.retryCount > 0 && (
                              <span className="ml-2 font-mono text-amber-700">
                                ({rec.retryCount} automatic retry)
                              </span>
                            )}
                          </p>
                        </div>

                        <div className="flex items-center gap-2.5 shrink-0">
                          <span
                            className={`px-2 py-0.5 rounded border text-[11px] font-semibold ${sourceMeta.classes}`}
                          >
                            {sourceMeta.label}
                          </span>
                          <span className="font-mono text-xs text-slate-500 tabular-nums">
                            {formatEnUsTimestamp(rec.timestamp)}
                          </span>
                        </div>
                      </div>

                      {rec.note && (
                        <p className="text-xs text-slate-700 bg-slate-50 px-3 py-2 rounded-lg border border-slate-100">
                          {rec.note}
                        </p>
                      )}

                      {(rec.previousValues || rec.newValues) && (
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                          <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                            <p className="font-semibold text-slate-500 mb-1">
                              Previous Values
                            </p>
                            <pre className="font-mono text-[11px] text-slate-700 whitespace-pre-wrap break-all">
                              {rec.previousValues
                                ? JSON.stringify(rec.previousValues, null, 2)
                                : 'None (new record)'}
                            </pre>
                          </div>
                          <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                            <p className="font-semibold text-slate-500 mb-1">
                              New Values
                            </p>
                            <pre className="font-mono text-[11px] text-navy-900 whitespace-pre-wrap break-all">
                              {rec.newValues
                                ? JSON.stringify(rec.newValues, null, 2)
                                : 'Deleted'}
                            </pre>
                          </div>
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      ) : (
        <div className="space-y-5">
          <div className="p-4 rounded-xl bg-navy-900 text-white flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="space-y-1">
              <p className="text-xs font-mono uppercase tracking-wider text-emerald-400">
                {supabaseConnected
                  ? 'Live Database Export Snapshots'
                  : 'Temporary Browser-Based Backup & Recovery'}
              </p>
              <h2 className="font-display text-base font-bold">
                {supabaseConnected
                  ? 'Portable JSON Snapshot Archive (Export-Only)'
                  : 'Local Snapshot Archive & Integrity-Checked Restore'}
              </h2>
              <p className="text-xs text-slate-300 max-w-2xl">
                {supabaseConnected
                  ? 'Generate sanitized JSON exports from live Supabase PostgreSQL records (passwords, tokens, and card PANs are never included). Point-in-time recovery and destructive state replacement are managed directly in Supabase PostgreSQL.'
                  : 'Snapshots are stored in browser localStorage and exported as sanitized JSON files (passwords, payment secrets, and card PANs are never included). Automated off-site cloud database backups will be handled by Supabase in production.'}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 shrink-0">
              <button
                type="button"
                onClick={handleCreateManualSnapshot}
                className="h-10 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <Database className="w-4 h-4" />
                <span>Create Snapshot</span>
              </button>

              {!supabaseConnected && (
                <>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="h-10 px-4 rounded-lg bg-navy-800 hover:bg-navy-700 border border-navy-700 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    <Upload className="w-4 h-4" />
                    <span>Import & Validate JSON</span>
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="application/json,.json"
                    onChange={handleImportFile}
                    className="hidden"
                  />
                </>
              )}
            </div>
          </div>

          {backupFeedback && (
            <div
              role="alert"
              className={`p-3.5 rounded-xl border text-xs flex items-start gap-2.5 ${
                backupFeedback.type === 'error'
                  ? 'bg-red-50 border-red-200 text-red-800'
                  : 'bg-emerald-50 border-emerald-200 text-emerald-900'
              }`}
            >
              {backupFeedback.type === 'error' ? (
                <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              ) : (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
              )}
              <span>{backupFeedback.message}</span>
            </div>
          )}

          {pendingRestoreSnapshot && (
            <div
              role="dialog"
              aria-modal="true"
              className="p-5 rounded-xl bg-amber-50 border border-amber-300 space-y-3"
            >
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
                <div>
                  <h3 className="font-display text-sm font-bold text-navy-900">
                    Confirm Live State Replacement
                  </h3>
                  <p className="text-xs text-amber-900 mt-1">
                    Restoring snapshot{' '}
                    <span className="font-mono font-semibold">
                      {pendingRestoreSnapshot.id}
                    </span>{' '}
                    ({formatEnUsTimestamp(pendingRestoreSnapshot.createdAt)}) will
                    replace current stations, chargers, users, reservations,
                    sessions, flags, and history in this browser.
                  </p>
                  <p className="text-xs font-mono text-slate-700 mt-1.5">
                    Checksum: {pendingRestoreSnapshot.checksum} ·{' '}
                    {pendingRestoreSnapshot.summary.stations} stations ·{' '}
                    {pendingRestoreSnapshot.summary.chargers} chargers ·{' '}
                    {pendingRestoreSnapshot.summary.reservations} reservations ·{' '}
                    {pendingRestoreSnapshot.summary.sessions} sessions
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2.5 justify-end">
                <button
                  type="button"
                  onClick={() => setPendingRestoreSnapshot(null)}
                  className="px-3.5 h-9 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleConfirmRestore}
                  className="px-4 h-9 rounded-lg bg-navy-900 hover:bg-navy-800 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Confirm & Replace Data</span>
                </button>
              </div>
            </div>
          )}

          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200">
              <h3 className="font-display text-sm font-bold text-navy-900">
                Available Versioned Browser Snapshots ({backupSnapshots.length})
              </h3>
            </div>

            {backupSnapshots.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">
                No local browser snapshots created yet.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                      <th className="py-3 px-6">Created At</th>
                      <th className="py-3 px-4">Trigger</th>
                      <th className="py-3 px-4">Checksum</th>
                      <th className="py-3 px-4">Contents Summary</th>
                      <th className="py-3 px-6 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {backupSnapshots.map((snap) => (
                      <tr key={snap.id} className="hover:bg-slate-50/70">
                        <td className="py-3.5 px-6 font-mono text-navy-900 whitespace-nowrap tabular-nums">
                          {formatEnUsTimestamp(snap.createdAt)}
                        </td>
                        <td className="py-3.5 px-4 capitalize text-slate-700">
                          {snap.trigger}
                        </td>
                        <td className="py-3.5 px-4 font-mono text-slate-600">
                          {snap.checksum}
                        </td>
                        <td className="py-3.5 px-4 text-slate-600 tabular-nums">
                          {snap.summary.stations} stations · {snap.summary.chargers}{' '}
                          chargers · {snap.summary.reservations} reservations ·{' '}
                          {snap.summary.sessions} sessions
                        </td>
                        <td className="py-3.5 px-6 text-right">
                          <div className="inline-flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => handleExportSnapshotJson(snap)}
                              className="px-3 py-1.5 rounded-lg border border-slate-200 hover:border-navy-900 text-navy-900 font-semibold inline-flex items-center gap-1"
                            >
                              <Download className="w-3.5 h-3.5" />
                              <span>Export JSON</span>
                            </button>
                            {!supabaseConnected && (
                              <button
                                type="button"
                                onClick={() => setPendingRestoreSnapshot(snap)}
                                className="px-3 py-1.5 rounded-lg bg-navy-900 hover:bg-navy-800 text-white font-semibold inline-flex items-center gap-1"
                              >
                                <RotateCcw className="w-3.5 h-3.5" />
                                <span>Restore</span>
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <SimulationNotice
            message={
              supabaseConnected
                ? 'In Supabase-connected mode, operational records and audit logs live in PostgreSQL. Snapshots here are read-only JSON exports; database restore is disabled in client UI.'
                : 'Local browser snapshots and JSON export/restore are temporary browser recovery tools. Automated off-site cloud database backups will run on Supabase PostgreSQL in production.'
            }
          />
        </div>
      )}
    </div>
  );
};
