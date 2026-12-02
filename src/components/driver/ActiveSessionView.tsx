import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  BatteryCharging,
  CheckCircle2,
  Clock,
  CreditCard,
  RefreshCw,
  Square,
  Zap,
} from 'lucide-react';
import { useAppState } from '../../context/AppStateContext';
import {
  ReservationStatus,
  SessionPaymentStatus,
  SessionStatus,
  SimulatedGatewayBehavior,
} from '../../types/chargespot';
import { SimulationNotice } from '../shared/SimulationNotice';

interface ActiveSessionViewProps {
  onLocateStations: () => void;
  onViewBookings: () => void;
}

function formatElapsed(totalSeconds: number): string {
  const hrs = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hrs > 0
    ? `${pad(hrs)}:${pad(mins)}:${pad(secs)}`
    : `${pad(mins)}:${pad(secs)}`;
}

function formatEnUsDateTime(iso: string): string {
  return new Date(iso).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const ActiveSessionView: React.FC<ActiveSessionViewProps> = ({
  onLocateStations,
  onViewBookings,
}) => {
  const {
    currentUser,
    sessions,
    stations,
    vehicles,
    reservations,
    paymentMethods,
    lastCompletedSession,
    clearLastCompletedSession,
    checkInAndStartSession,
    endChargingSession,
    retrySessionPayment,
  } = useAppState();

  const [gatewayBehavior, setGatewayBehavior] =
    useState<SimulatedGatewayBehavior>('approve');
  const [simulateMissingEnergy, setSimulateMissingEnergy] = useState(false);
  const [checkInError, setCheckInError] = useState<string | null>(null);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const activeSession = useMemo(
    () =>
      sessions.find(
        (s) => s.userId === currentUser?.id && s.status === SessionStatus.ACTIVE
      ) ?? null,
    [sessions, currentUser]
  );

  const upcomingCheckIns = useMemo(
    () =>
      reservations
        .filter(
          (r) =>
            r.userId === currentUser?.id &&
            r.status === ReservationStatus.RESERVED
        )
        .sort(
          (a, b) =>
            new Date(a.startTime).getTime() - new Date(b.startTime).getTime()
        ),
    [reservations, currentUser]
  );

  const defaultCard = useMemo(
    () =>
      paymentMethods.find(
        (pm) => pm.userId === currentUser?.id && pm.isDefault
      ) ?? paymentMethods.find((pm) => pm.userId === currentUser?.id),
    [paymentMethods, currentUser]
  );

  const handleEndSession = async (sessionId: string) => {
    if (busy) return;
    setSessionError(null);
    setBusy(true);
    try {
      const result = await endChargingSession(sessionId, {
        gatewayBehavior,
        simulateMissingEnergy,
      });
      if (!result.ok && result.error) {
        setSessionError(result.error);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleRetryPayment = async (sessionId: string) => {
    if (busy) return;
    setSessionError(null);
    setBusy(true);
    try {
      const result = await retrySessionPayment(sessionId, gatewayBehavior);
      if (!result.ok && result.error) {
        setSessionError(result.error);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleCheckIn = async (reservationId: string) => {
    if (busy) return;
    setCheckInError(null);
    setBusy(true);
    try {
      const result = await checkInAndStartSession(reservationId);
      if (!result.ok) {
        setCheckInError(
          result.error ?? 'Unable to check in to this reservation.'
        );
      }
    } finally {
      setBusy(false);
    }
  };

  if (activeSession) {
    const station = stations.find((s) => s.id === activeSession.stationId);
    const charger = station?.chargers.find(
      (c) => c.id === activeSession.chargerId
    );
    const vehicle = vehicles.find((v) => v.id === activeSession.vehicleId);
    const sessionCard =
      paymentMethods.find((pm) => pm.id === activeSession.paymentMethodId) ??
      defaultCard;

    const sessionRate =
      activeSession.pricePerKwhSnapshot ??
      charger?.pricePerKwh ??
      station?.pricePerKwh ??
      0.38;
    const energyKwh = activeSession.energyDeliveredKwh ?? 0;
    const isAwaitingPaymentRetry =
      activeSession.paymentStatus === SessionPaymentStatus.FAILED;

    return (
      <div className="space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl sm:text-3xl font-bold text-navy-900 tracking-tight">
              {isAwaitingPaymentRetry
                ? 'Session Ended · Payment Retry Required'
                : 'Live Charging Session'}
            </h1>
            <p className="text-sm text-slate-600 mt-1">
              {station?.name ?? activeSession.stationNameSnapshot ?? 'Station'} ·{' '}
              {charger?.bayCode ?? activeSession.chargerBayCodeSnapshot ?? 'Bay'} (
              {charger?.connectorType ?? 'EV'} ·{' '}
              {charger?.maxPowerKw ?? 150} kW)
            </p>
          </div>
          <span
            className={`font-mono text-xs font-semibold ${
              isAwaitingPaymentRetry ? 'text-red-700' : 'text-emerald-700'
            }`}
          >
            {isAwaitingPaymentRetry
              ? 'Energy Preserved · Awaiting Settlement'
              : 'Session Active · Telemetry Streaming'}
          </span>
        </div>

        {(sessionError || activeSession.paymentError) && (
          <div
            role="alert"
            className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800 flex items-start gap-2.5"
          >
            <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
            <span>{sessionError ?? activeSession.paymentError}</span>
          </div>
        )}

        {/* Main Telemetry Console */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
          {/* Primary Navy Telemetry Panel */}
          <section className="lg:col-span-7 bg-navy-900 text-white rounded-2xl p-6 sm:p-8 flex flex-col justify-between gap-6">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-xs text-slate-300">Connected Vehicle</p>
                <p className="font-display text-lg font-bold mt-0.5">
                  {vehicle
                    ? `${vehicle.year} ${vehicle.make} ${vehicle.model}`
                    : 'Connected EV'}
                </p>
                {vehicle && (
                  <p className="text-xs font-mono text-slate-400 mt-0.5">
                    {vehicle.licensePlate} · {vehicle.batteryCapacityKwh} kWh pack
                  </p>
                )}
              </div>
              <div className="w-11 h-11 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center">
                <BatteryCharging className="w-6 h-6 text-emerald-400" />
              </div>
            </div>

            {/* Battery SoC Progress Bar */}
            <div className="space-y-2.5">
              <div className="flex items-baseline justify-between">
                <span className="text-xs text-slate-300">
                  {isAwaitingPaymentRetry
                    ? 'Final State of Charge'
                    : 'Estimated State of Charge'}
                </span>
                <span className="font-mono text-3xl font-bold text-emerald-400 tabular-nums">
                  {activeSession.currentSoc.toFixed(1)}%
                </span>
              </div>
              <div className="h-3.5 w-full rounded-full bg-navy-800 overflow-hidden">
                <div
                  className="h-full bg-emerald-500 rounded-full transition-all duration-500"
                  style={{
                    width: `${Math.min(100, activeSession.currentSoc)}%`,
                  }}
                />
              </div>
              <div className="flex justify-between text-[11px] font-mono text-slate-400 tabular-nums">
                <span>Started at {activeSession.startingSoc}%</span>
                <span>Target 100%</span>
              </div>
            </div>

            {/* Live Numeric Readouts */}
            <div className="grid grid-cols-3 gap-4 pt-4 border-t border-navy-800">
              <div>
                <p className="text-xs text-slate-400">Power Draw</p>
                <p className="font-mono text-xl sm:text-2xl font-bold text-white tabular-nums mt-1">
                  {activeSession.currentPowerKw.toFixed(1)}{' '}
                  <span className="text-xs font-normal text-slate-400">kW</span>
                </p>
                <p className="text-[11px] font-mono text-slate-400 tabular-nums mt-0.5">
                  Peak {activeSession.peakPowerKw.toFixed(1)} kW
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-400">Energy Added</p>
                <p className="font-mono text-xl sm:text-2xl font-bold text-white tabular-nums mt-1">
                  {energyKwh.toFixed(2)}{' '}
                  <span className="text-xs font-normal text-slate-400">
                    kWh
                  </span>
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-400">Elapsed</p>
                <p className="font-mono text-xl sm:text-2xl font-bold text-white tabular-nums mt-1">
                  {formatElapsed(activeSession.elapsedSeconds)}
                </p>
              </div>
            </div>
          </section>

          {/* Running Cost & Stop Control */}
          <section className="lg:col-span-5 bg-white border border-slate-200 rounded-2xl p-6 flex flex-col justify-between gap-6">
            <div>
              <h2 className="font-display text-base font-bold text-navy-900">
                {isAwaitingPaymentRetry
                  ? 'Final Cost Breakdown'
                  : 'Running Cost Breakdown'}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Total Cost = Energy Delivered × ${sessionRate.toFixed(2)}
                /kWh (no session fees)
              </p>

              <div className="mt-5 space-y-3 text-sm">
                <div className="flex justify-between">
                  <span className="text-slate-600">
                    Energy ({energyKwh.toFixed(2)} kWh × $
                    {sessionRate.toFixed(2)})
                  </span>
                  <span className="font-mono font-medium text-navy-900 tabular-nums">
                    ${activeSession.totalCost.toFixed(2)}
                  </span>
                </div>
                <div className="pt-3 border-t border-slate-200 flex justify-between items-baseline">
                  <span className="font-semibold text-navy-900">
                    {isAwaitingPaymentRetry ? 'Final Total Due' : 'Current Total'}
                  </span>
                  <span className="font-mono text-2xl font-bold text-emerald-700 tabular-nums">
                    ${activeSession.totalCost.toFixed(2)}
                  </span>
                </div>
              </div>

              <div className="mt-5 p-3.5 rounded-xl bg-slate-50 border border-slate-200 flex items-center gap-3 text-xs text-slate-600">
                <CreditCard className="w-4 h-4 text-slate-500 shrink-0" />
                <span>
                  Payment method:{' '}
                  <strong className="text-navy-900">
                    {sessionCard
                      ? `${sessionCard.brand} •••• ${sessionCard.last4}`
                      : 'Account Default (Simulated)'}
                  </strong>
                </span>
              </div>

              {/* Simulated Gateway & Meter Controls */}
              <div className="mt-4 p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5">
                <p className="text-[11px] font-semibold text-slate-600">
                  Simulated Gateway Outcome
                </p>
                <div className="grid grid-cols-3 gap-1.5">
                  {(
                    [
                      { id: 'approve', label: 'Approve' },
                      { id: 'decline', label: 'Decline' },
                      { id: 'timeout', label: 'Timeout' },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setGatewayBehavior(opt.id)}
                      className={`h-8 rounded-lg text-[11px] font-semibold border transition-colors ${
                        gatewayBehavior === opt.id
                          ? 'bg-navy-900 text-white border-navy-900'
                          : 'bg-white text-slate-600 border-slate-200 hover:border-navy-900'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                {!isAwaitingPaymentRetry && (
                  <label className="flex items-center gap-2 text-[11px] text-slate-600 cursor-pointer pt-1">
                    <input
                      type="checkbox"
                      checked={simulateMissingEnergy}
                      onChange={(e) =>
                        setSimulateMissingEnergy(e.target.checked)
                      }
                      className="accent-navy-900 rounded"
                    />
                    <span>
                      Simulate missing energy meter reading on stop
                    </span>
                  </label>
                )}
              </div>
            </div>

            <div className="space-y-3">
              {isAwaitingPaymentRetry ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleRetryPayment(activeSession.id)}
                  className="w-full h-12 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-sm font-semibold flex items-center justify-center gap-2 transition-colors"
                >
                  <RefreshCw className="w-4 h-4" />
                  <span>
                    {busy ? 'Retrying Payment...' : 'Retry Simulated Payment'}
                  </span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleEndSession(activeSession.id)}
                  className="w-full h-12 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-sm font-semibold flex items-center justify-center gap-2 transition-colors"
                >
                  <Square className="w-4 h-4 fill-current" />
                  <span>
                    {busy
                      ? 'Settling Session...'
                      : 'End Charging Session & Pay'}
                  </span>
                </button>
              )}
              <SimulationNotice message="Live kW/kWh metrics are generated by the Simulated Charger IoT Sensor service. Ending the session calculates the final total via the Simulated Payment Gateway." />
            </div>
          </section>
        </div>
      </div>
    );
  }

  // Flagged or Completed Session Receipt Summary
  if (lastCompletedSession) {
    const station = stations.find(
      (s) => s.id === lastCompletedSession.stationId
    );
    const charger = station?.chargers.find(
      (c) => c.id === lastCompletedSession.chargerId
    );
    const isFlaggedMissingEnergy =
      lastCompletedSession.status === SessionStatus.FLAGGED_MISSING_ENERGY;

    return (
      <div className="max-w-2xl mx-auto space-y-6">
        <div className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 space-y-6">
          <div className="flex items-start gap-3.5">
            {isFlaggedMissingEnergy ? (
              <AlertTriangle className="w-8 h-8 text-amber-600 shrink-0" />
            ) : (
              <CheckCircle2 className="w-8 h-8 text-emerald-600 shrink-0" />
            )}
            <div>
              <h1 className="font-display text-2xl font-bold text-navy-900">
                {isFlaggedMissingEnergy
                  ? 'Session Stopped · Flagged for Admin Review'
                  : 'Charging Session Complete'}
              </h1>
              <p className="text-sm text-slate-600 mt-1">
                {station?.name ?? lastCompletedSession.stationNameSnapshot ?? 'Station'} ·{' '}
                {charger?.bayCode ?? lastCompletedSession.chargerBayCodeSnapshot ?? 'Bay'} (
                {charger?.connectorType ?? 'EV'})
              </p>
            </div>
          </div>

          <div className="bg-slate-50 border border-slate-200 rounded-xl p-5 space-y-3 text-sm">
            <div className="flex justify-between">
              <span className="text-slate-600">Started</span>
              <span className="font-mono font-medium text-navy-900 tabular-nums">
                {formatEnUsDateTime(lastCompletedSession.startedAt)}
              </span>
            </div>
            {lastCompletedSession.endedAt && (
              <div className="flex justify-between">
                <span className="text-slate-600">Ended</span>
                <span className="font-mono font-medium text-navy-900 tabular-nums">
                  {formatEnUsDateTime(lastCompletedSession.endedAt)}
                </span>
              </div>
            )}
            <div className="flex justify-between">
              <span className="text-slate-600">Duration</span>
              <span className="font-mono font-medium text-navy-900 tabular-nums">
                {formatElapsed(lastCompletedSession.elapsedSeconds)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-600">Energy Delivered</span>
              <span className="font-mono font-medium text-navy-900 tabular-nums">
                {lastCompletedSession.energyDeliveredKwh === null
                  ? 'Missing Meter Data'
                  : `${lastCompletedSession.energyDeliveredKwh.toFixed(2)} kWh`}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-600">Peak Power Reached</span>
              <span className="font-mono font-medium text-navy-900 tabular-nums">
                {lastCompletedSession.peakPowerKw.toFixed(1)} kW
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-600">Battery State of Charge</span>
              <span className="font-mono font-medium text-navy-900 tabular-nums">
                {lastCompletedSession.startingSoc}% →{' '}
                {lastCompletedSession.currentSoc.toFixed(1)}%
              </span>
            </div>
            <div className="pt-3 border-t border-slate-200 flex justify-between items-baseline">
              <span className="font-display font-bold text-navy-900">
                {isFlaggedMissingEnergy ? 'Billed Amount' : 'Total Charged'}
              </span>
              <span
                className={`font-mono text-2xl font-bold tabular-nums ${
                  isFlaggedMissingEnergy
                    ? 'text-amber-700'
                    : 'text-emerald-700'
                }`}
              >
                ${lastCompletedSession.totalCost.toFixed(2)}
              </span>
            </div>
            {lastCompletedSession.paymentReference && (
              <div className="pt-2 text-xs font-mono text-slate-500 flex justify-between">
                <span>Payment Reference</span>
                <span>{lastCompletedSession.paymentReference}</span>
              </div>
            )}
          </div>

          <SimulationNotice message={lastCompletedSession.simulatedNotice} />

          <div className="flex flex-col sm:flex-row gap-3">
            <button
              type="button"
              onClick={() => {
                clearLastCompletedSession();
                onViewBookings();
              }}
              className="flex-1 h-11 rounded-xl border border-slate-200 text-navy-900 text-sm font-semibold hover:bg-slate-50"
            >
              View Booking History
            </button>
            <button
              type="button"
              onClick={() => {
                clearLastCompletedSession();
                onLocateStations();
              }}
              className="flex-1 h-11 rounded-xl bg-navy-900 hover:bg-navy-800 text-white text-sm font-semibold"
            >
              Find Another Station
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Empty State: No Active Session
  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center">
        <Zap className="w-9 h-9 text-emerald-600 mx-auto mb-3" />
        <h1 className="font-display text-2xl font-bold text-navy-900">
          No Active Charging Session
        </h1>
        <p className="text-sm text-slate-600 mt-1.5 max-w-md mx-auto">
          Check in to a reserved booking below or locate an available bay to
          start a walk-up charging session.
        </p>
        <div className="mt-5 flex flex-wrap justify-center gap-3">
          <button
            type="button"
            onClick={onLocateStations}
            className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold min-h-[44px]"
          >
            Find Available Charger
          </button>
          <button
            type="button"
            onClick={onViewBookings}
            className="px-5 py-2.5 rounded-xl border border-slate-200 hover:border-navy-900 text-navy-900 text-sm font-semibold min-h-[44px]"
          >
            View My Bookings
          </button>
        </div>
      </div>

      {checkInError && (
        <div
          role="alert"
          className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800 flex items-start gap-2.5"
        >
          <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
          <span>{checkInError}</span>
        </div>
      )}

      {upcomingCheckIns.length > 0 && (
        <section className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3">
          <h2 className="font-display text-sm font-bold text-navy-900">
            Reserved Bookings
          </h2>
          <div className="divide-y divide-slate-100">
            {upcomingCheckIns.map((res) => {
              const st = stations.find((s) => s.id === res.stationId);
              const ch = st?.chargers.find((c) => c.id === res.chargerId);
              return (
                <div
                  key={res.id}
                  className="py-3 first:pt-0 last:pb-0 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div>
                    <p className="text-sm font-semibold text-navy-900">
                      {st?.name ?? res.stationNameSnapshot ?? 'Station'} ·{' '}
                      {ch?.bayCode ?? res.chargerBayCodeSnapshot ?? 'Bay'}
                    </p>
                    <p className="text-xs text-slate-500 flex items-center gap-1.5 mt-0.5 tabular-nums">
                      <Clock className="w-3.5 h-3.5" />
                      <span>
                        ID {res.confirmationCode} ·{' '}
                        {formatEnUsDateTime(res.startTime)} –{' '}
                        {formatEnUsDateTime(res.endTime)}
                      </span>
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleCheckIn(res.id)}
                    className="px-4 py-2 rounded-lg bg-navy-900 hover:bg-navy-800 disabled:opacity-50 text-white text-xs font-semibold min-h-[40px] shrink-0"
                  >
                    Check In & Start
                  </button>
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
};
