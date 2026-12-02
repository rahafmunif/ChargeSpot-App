import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  ShieldAlert,
  Wrench,
} from 'lucide-react';
import { useAppState } from '../../context/AppStateContext';
import { ChargerStatus } from '../../types/chargespot';
import { ChargerStatusIndicator } from '../shared/StatusIndicator';

export const FlaggedChargersView: React.FC = () => {
  const {
    stations,
    chargerFlags,
    updateChargerStatus,
    updateFlagMaintenanceNote,
    toggleFlagBlockingSeverity,
    resolveFlagAndRestoreCharger,
  } = useAppState();

  const [viewMode, setViewMode] = useState<'open' | 'resolved'>('open');
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'warning' | 'error';
    message: string;
  } | null>(null);

  const visibleFlags = useMemo(
    () =>
      chargerFlags.filter((f) =>
        viewMode === 'open' ? !f.resolved : f.resolved
      ),
    [chargerFlags, viewMode]
  );

  // Also detect any charger manually set to Out of Service / Flagged without an open flag record
  const unlinkedAttentionChargers = useMemo(() => {
    const flaggedIds = new Set(
      chargerFlags.filter((f) => !f.resolved).map((f) => f.chargerId)
    );
    return stations.flatMap((st) =>
      st.chargers
        .filter(
          (ch) =>
            (ch.isFlagged || ch.status === ChargerStatus.OUT_OF_SERVICE) &&
            !flaggedIds.has(ch.id)
        )
        .map((ch) => ({ station: st, charger: ch }))
    );
  }, [stations, chargerFlags]);

  const handleTakeOutOfService = async (stationId: string, chargerId: string) => {
    if (busy) return;
    setFeedback(null);
    setBusy(true);
    try {
      const res = await updateChargerStatus(
        stationId,
        chargerId,
        ChargerStatus.OUT_OF_SERVICE
      );
      if (!res.ok) {
        setFeedback({
          type: 'error',
          message: res.error ?? 'Could not take charger Out of Service.',
        });
        return;
      }
      setFeedback({
        type: 'success',
        message:
          'Charger taken Out of Service. Affected drivers with upcoming reservations have been notified.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleResolveFlag = async (flagId: string) => {
    if (busy) return;
    setFeedback(null);
    setBusy(true);
    try {
      const res = await resolveFlagAndRestoreCharger(flagId);
      if (!res.ok) {
        setFeedback({
          type: 'error',
          message: res.error ?? 'Unable to resolve incident.',
        });
        return;
      }
      if (res.warning) {
        setFeedback({ type: 'warning', message: res.warning });
      } else {
        setFeedback({
          type: 'success',
          message:
            'Issue resolved and charger restored to Available. Incident preserved in resolved history.',
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleToggleBlockingSeverity = async (
    flagId: string,
    isBlockingFault: boolean
  ) => {
    if (busy) return;
    setFeedback(null);
    setBusy(true);
    try {
      const res = await toggleFlagBlockingSeverity(flagId, isBlockingFault);
      if (!res.ok) {
        setFeedback({
          type: 'error',
          message: res.error ?? 'Failed to update fault severity.',
        });
        return;
      }
      setFeedback({
        type: 'success',
        message: isBlockingFault
          ? 'Marked as Blocking Safety Fault. New reservations on this bay are blocked.'
          : 'Marked as Advisory Only. Maintenance flag remains visible for inspection.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSaveMaintenanceNote = async (flagId: string) => {
    if (busy) return;
    setFeedback(null);
    setBusy(true);
    try {
      const res = await updateFlagMaintenanceNote(flagId, noteDraft);
      if (!res.ok) {
        setFeedback({
          type: 'error',
          message: res.error ?? 'Failed to save maintenance note.',
        });
        return;
      }
      setEditingNoteId(null);
      setFeedback({
        type: 'success',
        message: 'Maintenance note saved.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleRestoreManualBay = async (stationId: string, chargerId: string) => {
    if (busy) return;
    setFeedback(null);
    setBusy(true);
    try {
      const res = await updateChargerStatus(
        stationId,
        chargerId,
        ChargerStatus.AVAILABLE
      );
      if (!res.ok) {
        setFeedback({
          type: 'error',
          message: res.error ?? 'Could not restore charger to Available.',
        });
        return;
      }
      setFeedback({
        type: 'success',
        message: 'Charger restored to Available.',
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-navy-900">
            Flagged & Out-of-Service Chargers
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Inspect driver-reported hardware flags, isolate blocking safety
            faults, and restore verified bays
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-xl w-fit">
          <button
            type="button"
            onClick={() => setViewMode('open')}
            className={`px-4 py-1.5 rounded-lg text-xs font-semibold transition-colors min-h-[36px] ${
              viewMode === 'open'
                ? 'bg-white text-navy-900 shadow-sm'
                : 'text-slate-600 hover:text-navy-900'
            }`}
          >
            Open Issues ({chargerFlags.filter((f) => !f.resolved).length})
          </button>
          <button
            type="button"
            onClick={() => setViewMode('resolved')}
            className={`px-4 py-1.5 rounded-lg text-xs font-semibold transition-colors min-h-[36px] ${
              viewMode === 'resolved'
                ? 'bg-white text-navy-900 shadow-sm'
                : 'text-slate-600 hover:text-navy-900'
            }`}
          >
            Resolved ({chargerFlags.filter((f) => f.resolved).length})
          </button>
        </div>
      </div>

      {feedback && (
        <div
          role="alert"
          className={`p-3.5 rounded-xl border text-xs flex items-start gap-2.5 ${
            feedback.type === 'error'
              ? 'bg-red-50 border-red-200 text-red-800'
              : feedback.type === 'warning'
              ? 'bg-amber-50 border-amber-200 text-amber-900'
              : 'bg-emerald-50 border-emerald-200 text-emerald-900'
          }`}
        >
          {feedback.type === 'error' ? (
            <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
          ) : feedback.type === 'warning' ? (
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          ) : (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
          )}
          <span>{feedback.message}</span>
        </div>
      )}

      {visibleFlags.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-8 text-center">
          <CheckCircle2 className="w-8 h-8 text-emerald-600 mx-auto mb-3" />
          <h2 className="font-display text-base font-semibold text-navy-900">
            {viewMode === 'open'
              ? 'No open flagged charger incidents'
              : 'No resolved incidents recorded yet'}
          </h2>
          <p className="text-sm text-slate-600 mt-1">
            {viewMode === 'open'
              ? 'All reported hardware issues have been resolved and restored.'
              : 'Resolved maintenance tickets will be archived here.'}
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {visibleFlags.map((flag) => {
            const station = stations.find((s) => s.id === flag.stationId);
            const charger = station?.chargers.find(
              (c) => c.id === flag.chargerId
            );
            const stName =
              station?.name ?? flag.stationNameSnapshot ?? 'Archived Station';
            const bayLabel =
              charger?.bayCode ?? flag.chargerBayCodeSnapshot ?? 'Bay';
            const portLabel =
              charger?.portId ?? flag.chargerPortIdSnapshot ?? '';

            return (
              <article
                key={flag.id}
                className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
              >
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2.5">
                      <h2 className="font-display text-base font-bold text-navy-900">
                        {stName} · {bayLabel}
                        {portLabel ? ` (${portLabel})` : ''}
                      </h2>
                      {charger && (
                        <ChargerStatusIndicator
                          status={charger.status}
                          isFlagged={charger.isFlagged}
                          compact
                        />
                      )}
                      {flag.isBlockingFault && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-red-100 text-red-800 text-[11px] font-semibold">
                          <ShieldAlert className="w-3 h-3" />
                          Blocking Safety Fault
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-slate-500 mt-1">
                      Reported by {flag.reportedByName} ·{' '}
                      {new Date(flag.createdAt).toLocaleString('en-US', {
                        month: 'short',
                        day: 'numeric',
                        year: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                      {charger
                        ? ` · ${charger.connectorType} (${charger.maxPowerKw} kW)`
                        : ''}
                      {flag.resolvedAt
                        ? ` · Resolved ${new Date(
                            flag.resolvedAt
                          ).toLocaleString('en-US', {
                            month: 'short',
                            day: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}`
                        : ''}
                    </p>
                  </div>

                  {!flag.resolved && station && charger && (
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void handleToggleBlockingSeverity(
                            flag.id,
                            !flag.isBlockingFault
                          )
                        }
                        className={`px-3 py-2 rounded-lg border text-xs font-semibold min-h-[38px] disabled:opacity-50 ${
                          flag.isBlockingFault
                            ? 'border-amber-300 bg-amber-50 text-amber-900'
                            : 'border-slate-200 text-slate-700 hover:border-red-300'
                        }`}
                      >
                        {flag.isBlockingFault
                          ? 'Mark Advisory Only'
                          : 'Mark Blocking Fault'}
                      </button>

                      {charger.status !== ChargerStatus.OUT_OF_SERVICE && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            void handleTakeOutOfService(station.id, charger.id)
                          }
                          className="px-3 py-2 rounded-lg border border-red-200 text-red-700 hover:bg-red-50 disabled:opacity-50 text-xs font-semibold min-h-[38px]"
                        >
                          Take Out of Service
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleResolveFlag(flag.id)}
                        className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-semibold min-h-[38px]"
                      >
                        Resolve & Restore
                      </button>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-3 border-t border-slate-100 text-xs">
                  <div>
                    <p className="font-medium text-slate-500">Issue Reason</p>
                    <p className="text-navy-900 mt-1 text-sm">{flag.reason}</p>
                  </div>
                  <div>
                    <div className="flex items-center justify-between">
                      <p className="font-medium text-slate-500">
                        Maintenance Note
                      </p>
                      {!flag.resolved && editingNoteId !== flag.id && (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingNoteId(flag.id);
                            setNoteDraft(flag.maintenanceNote);
                          }}
                          className="text-xs font-semibold text-navy-900 hover:text-emerald-700"
                        >
                          Edit Note
                        </button>
                      )}
                    </div>

                    {editingNoteId === flag.id ? (
                      <div className="mt-1.5 flex gap-2">
                        <input
                          type="text"
                          value={noteDraft}
                          onChange={(e) => setNoteDraft(e.target.value)}
                          className="flex-1 h-9 px-3 rounded-lg border border-slate-300 text-xs"
                        />
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleSaveMaintenanceNote(flag.id)}
                          className="px-3 h-9 rounded-lg bg-navy-900 disabled:opacity-50 text-white text-xs font-semibold"
                        >
                          Save
                        </button>
                      </div>
                    ) : (
                      <p className="text-slate-700 mt-1 text-sm">
                        {flag.maintenanceNote}
                      </p>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {viewMode === 'open' && unlinkedAttentionChargers.length > 0 && (
        <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <div className="flex items-center gap-2">
            <Wrench className="w-4 h-4 text-slate-500" />
            <h2 className="font-display text-sm font-bold text-navy-900">
              Manually Disabled / Flagged Bays
            </h2>
          </div>
          <div className="divide-y divide-slate-100">
            {unlinkedAttentionChargers.map(({ station, charger }) => (
              <div
                key={charger.id}
                className="py-3 first:pt-0 last:pb-0 flex items-center justify-between gap-4"
              >
                <div>
                  <p className="text-sm font-semibold text-navy-900">
                    {station.name} · {charger.bayCode} ({charger.portId})
                  </p>
                  <div className="mt-1">
                    <ChargerStatusIndicator
                      status={charger.status}
                      isFlagged={charger.isFlagged}
                      compact
                    />
                  </div>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void handleRestoreManualBay(station.id, charger.id)
                  }
                  className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-semibold min-h-[36px]"
                >
                  Restore Available
                </button>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
};
