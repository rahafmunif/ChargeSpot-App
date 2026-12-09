import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CalendarCheck,
  Check,
  Download,
  Edit3,
  Play,
  Share2,
  Trash2,
} from 'lucide-react';
import { MODIFY_CUTOFF_MS, useAppState } from '../../context/AppStateContext';
import {
  PreAuthStatus,
  Reservation,
  ReservationStatus,
  SessionPaymentStatus,
  SessionStatus,
  Station,
} from '../../types/chargespot';
import {
  ChargerStatusIndicator,
  ReservationStatusIndicator,
} from '../shared/StatusIndicator';

interface BookingsViewProps {
  onModifyReservation: (reservation: Reservation, station: Station) => void;
  onSessionStarted: () => void;
  onFindStations: () => void;
}

function formatEnUsDateTime(iso: string): string {
  return new Date(iso).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatDuration(totalSeconds: number): string {
  const hrs = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hrs > 0
    ? `${pad(hrs)}:${pad(mins)}:${pad(secs)}`
    : `${pad(mins)}:${pad(secs)}`;
}

function getPreAuthLabel(status: PreAuthStatus): string {
  switch (status) {
    case PreAuthStatus.AUTHORIZED:
      return 'Pre-Authorized';
    case PreAuthStatus.CAPTURED:
      return 'Settled';
    case PreAuthStatus.VOIDED:
      return 'Voided ($0.00 fee)';
    case PreAuthStatus.VOID_PENDING_REVIEW:
      return 'Void Failed · Admin Review';
  }
}

export const BookingsView: React.FC<BookingsViewProps> = ({
  onModifyReservation,
  onSessionStarted,
  onFindStations,
}) => {
  const {
    currentUser,
    reservations,
    stations,
    vehicles,
    sessions,
    cancelReservation,
    checkInAndStartSession,
  } = useAppState();

  const [filterTab, setFilterTab] = useState<'upcoming' | 'history'>('upcoming');
  const [bookingSearch, setBookingSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<ReservationStatus | 'all'>('all');
  const [confirmCancelId, setConfirmCancelId] = useState<string | null>(null);
  const [simulateVoidFailure, setSimulateVoidFailure] = useState(false);
  const [simulateIoTFault, setSimulateIoTFault] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionFeedback, setActionFeedback] = useState<{
    type: 'error' | 'warning';
    message: string;
  } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const userReservations = useMemo(
    () =>
      reservations
        .filter((r) => r.userId === currentUser?.id)
        .sort(
          (a, b) =>
            new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
        ),
    [reservations, currentUser]
  );

  const upcomingBookings = useMemo(
    () =>
      userReservations.filter(
        (r) =>
          r.status === ReservationStatus.RESERVED ||
          r.status === ReservationStatus.ACTIVE
      ),
    [userReservations]
  );

  const historyBookings = useMemo(
    () =>
      userReservations.filter(
        (r) =>
          r.status === ReservationStatus.COMPLETED ||
          r.status === ReservationStatus.CANCELLED ||
          r.status === ReservationStatus.NO_SHOW
      ),
    [userReservations]
  );

  const visibleList =
    filterTab === 'upcoming' ? upcomingBookings : historyBookings;
  const filteredVisibleList = useMemo(() => {
  const query = bookingSearch.trim().toLowerCase();

  return visibleList.filter((reservation) => {
    const station = stations.find(
      (item) => item.id === reservation.stationId
    );
    const stationName =
      station?.name ?? reservation.stationNameSnapshot ?? 'Charging Station';

    const matchesSearch =
      stationName.toLowerCase().includes(query) ||
      reservation.confirmationCode.toLowerCase().includes(query);

    const matchesStatus =
      statusFilter === 'all' || reservation.status === statusFilter;

    return matchesSearch && matchesStatus;
  });
}, [visibleList, stations, bookingSearch, statusFilter]);
  const handleCheckIn = async (reservationId: string) => {
    if (busy) return;
    setActionFeedback(null);
    setBusy(true);
    try {
      const result = await checkInAndStartSession(reservationId, {
        simulateIoTFault,
      });
      if (!result.ok) {
        setActionFeedback({
          type: 'error',
          message: result.error ?? 'Unable to check in to this reservation.',
        });
        return;
      }
      onSessionStarted();
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmCancel = async (reservationId: string) => {
    if (busy) return;
    setActionFeedback(null);
    setBusy(true);
    try {
      const result = await cancelReservation(reservationId, {
        simulateVoidFailure,
      });
      setConfirmCancelId(null);
      setSimulateVoidFailure(false);

      if (!result.ok) {
        setActionFeedback({
          type: 'error',
          message: result.error ?? 'Unable to cancel reservation.',
        });
        return;
      }
      if (result.warning) {
        setActionFeedback({
          type: 'warning',
          message: result.warning,
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const buildSummaryText = (res: Reservation) => {
    const station = stations.find((s) => s.id === res.stationId);
    const charger = station?.chargers.find((c) => c.id === res.chargerId);
    const stName = station?.name ?? res.stationNameSnapshot ?? 'Charging Station';
    const bayLabel = charger?.bayCode ?? res.chargerBayCodeSnapshot ?? 'Bay';
    const portLabel = charger?.portId ?? res.chargerPortIdSnapshot ?? '';
    const connectorLabel = charger?.connectorType ?? '';
    return [
      'ChargeSpot Booking Confirmation',
      `Booking ID: ${res.confirmationCode}`,
      `Status: ${res.status}`,
      `Station: ${stName}`,
      `Bay: ${bayLabel}${portLabel ? ` (${portLabel})` : ''} (${connectorLabel})`,
      `Start Time: ${formatEnUsDateTime(res.startTime)}`,
      `End Time: ${formatEnUsDateTime(res.endTime)}`,
      `Pre-Authorized Amount: $${res.preAuthorizedAmount.toFixed(2)} (${getPreAuthLabel(res.preAuthStatus)})`,
    ].join('\n');
  };

  const handleSaveBooking = (res: Reservation) => {
    const blob = new Blob([buildSummaryText(res)], {
      type: 'text/plain;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `chargespot-booking-${res.confirmationCode}.txt`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const handleShareBooking = async (res: Reservation) => {
    const text = buildSummaryText(res);
    if (navigator.share) {
      try {
        await navigator.share({
          title: `ChargeSpot Booking ${res.confirmationCode}`,
          text,
        });
        return;
      } catch {
        // Fallback to clipboard
      }
    }
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(res.id);
      window.setTimeout(() => setCopiedId(null), 2000);
    } catch {
      // Clipboard blocked
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-navy-900 tracking-tight">
            Reservations & History
          </h1>
          <p className="text-sm text-slate-600 mt-1 tabular-nums">
            {upcomingBookings.length} upcoming · {historyBookings.length} past
            bookings
          </p>
        </div>

        {/* Interactive Segmented Tab Control */}
        <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-xl w-full sm:w-auto">
          <button
            type="button"
            onClick={() => {
              setFilterTab('upcoming');
              setActionFeedback(null);
            }}
            className={`flex-1 sm:flex-none px-4 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap min-h-[38px] ${
              filterTab === 'upcoming'
                ? 'bg-white text-navy-900 shadow-sm'
                : 'text-slate-600 hover:text-navy-900'
            }`}
          >
            Upcoming ({upcomingBookings.length})
          </button>
          <button
            type="button"
            onClick={() => {
              setFilterTab('history');
              setActionFeedback(null);
            }}
            className={`flex-1 sm:flex-none px-4 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap min-h-[38px] ${
              filterTab === 'history'
                ? 'bg-white text-navy-900 shadow-sm'
                : 'text-slate-600 hover:text-navy-900'
            }`}
          >
            History ({historyBookings.length})
          </button>
        </div>
      </div>

      {actionFeedback && (
        <div
          role="alert"
          className={`p-3.5 rounded-xl border text-xs flex items-start gap-2.5 ${
            actionFeedback.type === 'error'
              ? 'bg-red-50 border-red-200 text-red-800'
              : 'bg-amber-50 border-amber-200 text-amber-900'
          }`}
        >
          {actionFeedback.type === 'error' ? (
            <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
          ) : (
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          )}
          <span>{actionFeedback.message}</span>
        </div>
      )}
      <div className="space-y-3">
  <label className="block">
    <span className="sr-only">Search station or booking ID</span>
    <input
      type="search"
      value={bookingSearch}
      onChange={(event) => setBookingSearch(event.target.value)}
      placeholder="Search station or booking ID..."
      className="w-full rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm"
    />
  </label>

  <div className="flex flex-col-reverse gap-2 sm:flex-row">
    <button
      type="button"
      onClick={() => {
        setBookingSearch('');
        setStatusFilter('all');
      }}
      className="min-h-[42px] rounded-xl border border-slate-200 bg-white px-4 text-sm font-semibold"
    >
      Reset Filters
    </button>

    <label className="flex-1">
      <span className="sr-only">Filter by reservation status</span>
      <select
        value={statusFilter}
        onChange={(event) =>
          setStatusFilter(event.target.value as ReservationStatus | 'all')
        }
        className="min-h-[42px] w-full rounded-xl border border-slate-200 bg-white px-4 text-sm"
      >
        <option value="all">All statuses</option>
        <option value={ReservationStatus.RESERVED}>Reserved</option>
        <option value={ReservationStatus.ACTIVE}>Active</option>
        <option value={ReservationStatus.COMPLETED}>Completed</option>
        <option value={ReservationStatus.CANCELLED}>Cancelled</option>
        <option value={ReservationStatus.NO_SHOW}>No-show</option>
      </select>
    </label>
  </div>
</div>
     {filteredVisibleList.length === 0 && visibleList.length > 0 ? (
  <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center">
    <h2 className="font-display text-base font-semibold text-navy-900">
      No matching reservations
    </h2>
    <p className="mt-1 text-sm text-slate-600">
      Try another search or reset your filters.
    </p>
  </div>
) : visibleList.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center">
          <CalendarCheck className="w-8 h-8 text-slate-400 mx-auto mb-3" />
          <h2 className="font-display text-base font-semibold text-navy-900">
            {filterTab === 'upcoming'
              ? 'No upcoming reservations'
              : 'No past reservations yet'}
          </h2>
          <p className="text-sm text-slate-600 mt-1">
            {filterTab === 'upcoming'
              ? 'Locate an available station to reserve a guaranteed charging window.'
              : 'Completed, cancelled, and no-show charging reservations will appear here.'}
          </p>
          {filterTab === 'upcoming' && (
            <button
              type="button"
              onClick={onFindStations}
              className="mt-4 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold min-h-[40px]"
            >
              Locate Charging Stations
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {filteredVisibleList.map((res) => {
            const station = stations.find((s) => s.id === res.stationId);
            const charger = station?.chargers.find((c) => c.id === res.chargerId);
            const vehicle = vehicles.find((v) => v.id === res.vehicleId);
            const linkedSession = sessions.find(
              (s) => s.reservationId === res.id
            );

            const now = Date.now();
            const startMs = new Date(res.startTime).getTime();
            const canModify =
              res.status === ReservationStatus.RESERVED &&
              startMs - now >= MODIFY_CUTOFF_MS;
            const canCancel =
              res.status === ReservationStatus.RESERVED && now < startMs;

            return (
              <article
                key={res.id}
                className="bg-white border border-slate-200 rounded-2xl p-5 flex flex-col justify-between gap-4"
              >
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="font-mono text-xs text-slate-500">
                        Booking ID {res.confirmationCode}
                      </p>
                      <h3 className="font-display text-base font-bold text-navy-900 mt-0.5">
                        {station?.name ?? res.stationNameSnapshot ?? 'Charging Station'}
                      </h3>
                      <p className="text-xs text-slate-500 mt-0.5">
                        {station?.address ?? res.stationAddressSnapshot ?? 'Archived station record'}
                      </p>
                    </div>
                    <ReservationStatusIndicator status={res.status} />
                  </div>

                  {res.status === ReservationStatus.RESERVED && res.faultNotice && (
                    <div className="mt-3 p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start gap-2">
                      <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                      <span>{res.faultNotice}</span>
                    </div>
                  )}

                  <div className="mt-4 pt-4 border-t border-slate-100 grid grid-cols-2 gap-3 text-xs">
                    <div>
                      <p className="text-slate-500">Bay & Connector</p>
                      <p className="font-medium text-navy-900 mt-0.5">
                        {charger?.bayCode ?? res.chargerBayCodeSnapshot ?? 'Bay'}
                        {(charger?.portId ?? res.chargerPortIdSnapshot)
                          ? ` (${charger?.portId ?? res.chargerPortIdSnapshot})`
                          : ''}{' '}
                        · {charger?.connectorType ?? 'EV'}
                        {charger ? ` (${charger.maxPowerKw} kW)` : ''}
                      </p>
                      {charger && (
                        <div className="mt-1">
                          <ChargerStatusIndicator
                            status={charger.status}
                            isFlagged={charger.isFlagged}
                            compact
                          />
                        </div>
                      )}
                    </div>
                    <div>
                      <p className="text-slate-500">Reserved Window</p>
                      <p className="font-mono text-navy-900 mt-0.5 tabular-nums">
                        {formatEnUsDateTime(res.startTime)}
                      </p>
                      <p className="font-mono text-slate-500 text-[11px] tabular-nums">
                        to {formatEnUsDateTime(res.endTime)} ({res.durationMinutes}
                        m)
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">Vehicle</p>
                      <p className="font-medium text-navy-900 mt-0.5 truncate">
                        {vehicle
                          ? `${vehicle.make} ${vehicle.model} (${vehicle.licensePlate})`
                          : 'Registered EV'}
                      </p>
                    </div>
                    <div>
                      <p className="text-slate-500">
                        {linkedSession &&
                        linkedSession.status === SessionStatus.COMPLETED
                          ? 'Final Charged Cost'
                          : res.status === ReservationStatus.CANCELLED ||
                            res.status === ReservationStatus.NO_SHOW
                          ? 'Pre-Auth Status'
                          : 'Est. Cost / Pre-Auth'}
                      </p>
                      {linkedSession &&
                      linkedSession.status === SessionStatus.COMPLETED ? (
                        <p className="font-mono font-bold text-navy-900 mt-0.5 tabular-nums">
                          ${linkedSession.totalCost.toFixed(2)}
                        </p>
                      ) : res.status === ReservationStatus.CANCELLED ||
                        res.status === ReservationStatus.NO_SHOW ? (
                        <p
                          className={`font-mono font-semibold mt-0.5 ${
                            res.preAuthStatus ===
                            PreAuthStatus.VOID_PENDING_REVIEW
                              ? 'text-amber-700'
                              : 'text-slate-700'
                          }`}
                        >
                          {getPreAuthLabel(res.preAuthStatus)}
                        </p>
                      ) : (
                        <p className="font-mono font-bold text-navy-900 mt-0.5 tabular-nums">
                          ${res.estimatedCost.toFixed(2)} (Hold $
                          {res.preAuthorizedAmount.toFixed(2)})
                        </p>
                      )}
                    </div>
                  </div>
                </div>

                {/* Actions for Upcoming Reserved Bookings */}
                {res.status === ReservationStatus.RESERVED && station && (
                  <div className="pt-3 border-t border-slate-100 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          disabled={!canModify}
                          title={
                            canModify
                              ? 'Modify booking window'
                              : 'Modifications require at least 30 minutes before start time'
                          }
                          onClick={() => onModifyReservation(res, station)}
                          className="px-2.5 py-2 rounded-lg border border-slate-200 hover:border-navy-900 disabled:opacity-45 disabled:cursor-not-allowed text-xs font-semibold text-navy-900 inline-flex items-center gap-1.5 min-h-[36px]"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          <span>Modify</span>
                        </button>

                        {confirmCancelId === res.id ? (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleConfirmCancel(res.id)}
                              className="px-3 py-2 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-xs font-semibold min-h-[36px]"
                            >
                              {busy ? 'Cancelling...' : 'Confirm Cancel'}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setConfirmCancelId(null);
                                setSimulateVoidFailure(false);
                              }}
                              className="px-2 py-2 text-xs text-slate-600 hover:text-navy-900 min-h-[36px]"
                            >
                              Keep
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={!canCancel}
                            onClick={() => setConfirmCancelId(res.id)}
                            className="px-2.5 py-2 rounded-lg border border-slate-200 hover:border-red-300 disabled:opacity-45 disabled:cursor-not-allowed text-xs font-semibold text-red-700 inline-flex items-center gap-1.5 min-h-[36px]"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Cancel</span>
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => handleSaveBooking(res)}
                          aria-label={`Save confirmation ${res.confirmationCode}`}
                          className="p-2 rounded-lg border border-slate-200 hover:border-navy-900 text-slate-700 min-h-[36px]"
                        >
                          <Download className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleShareBooking(res)}
                          aria-label={`Share confirmation ${res.confirmationCode}`}
                          className="p-2 rounded-lg border border-slate-200 hover:border-navy-900 text-slate-700 min-h-[36px]"
                        >
                          {copiedId === res.id ? (
                            <Check className="w-3.5 h-3.5 text-emerald-600" />
                          ) : (
                            <Share2 className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>

                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleCheckIn(res.id)}
                        className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 min-h-[38px]"
                      >
                        <Play className="w-3.5 h-3.5" />
                        <span>Check In & Start</span>
                      </button>
                    </div>

                    {confirmCancelId === res.id && (
                      <label className="flex items-center gap-2 text-[11px] text-slate-500">
                        <input
                          type="checkbox"
                          checked={simulateVoidFailure}
                          onChange={(e) =>
                            setSimulateVoidFailure(e.target.checked)
                          }
                          className="accent-navy-900 rounded"
                        />
                        <span>
                          Simulate pre-authorization void failure (flags for
                          Admin review)
                        </span>
                      </label>
                    )}

                    {!canModify && (
                      <p className="text-[11px] text-slate-500">
                        Check-in window: 15 min before to 10 min after start.
                        Modify disabled within 30 min of start.
                      </p>
                    )}
                  </div>
                )}

                {res.status === ReservationStatus.ACTIVE && (
                  <div className="pt-3 border-t border-slate-100 flex items-center justify-between">
                    <span className="text-xs text-emerald-700 font-medium">
                      Session active at {charger?.bayCode}
                    </span>
                    <button
                      type="button"
                      onClick={onSessionStarted}
                      className="px-4 py-2 rounded-lg bg-navy-900 text-white text-xs font-semibold min-h-[38px]"
                    >
                      Open Live Session
                    </button>
                  </div>
                )}

                {linkedSession && res.status === ReservationStatus.COMPLETED && (
                  <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                    {linkedSession.status ===
                    SessionStatus.FLAGGED_MISSING_ENERGY ? (
                      <span className="text-amber-800 font-medium">
                        Meter energy missing · Flagged for Admin Review
                      </span>
                    ) : (
                      <>
                        <span className="font-mono tabular-nums">
                          Delivered{' '}
                          {(linkedSession.energyDeliveredKwh ?? 0).toFixed(2)}{' '}
                          kWh · {formatDuration(linkedSession.elapsedSeconds)} · Peak{' '}
                          {linkedSession.peakPowerKw.toFixed(1)} kW · SoC{' '}
                          {linkedSession.startingSoc}% →{' '}
                          {linkedSession.currentSoc.toFixed(1)}%
                        </span>
                        <span className="font-mono text-slate-500">
                          {linkedSession.paymentStatus ===
                          SessionPaymentStatus.FAILED
                            ? 'Payment failed (retry required)'
                            : `Ref: ${linkedSession.paymentReference ?? 'Simulated'}`}
                        </span>
                      </>
                    )}
                  </div>
                )}

                {(res.status === ReservationStatus.CANCELLED ||
                  res.status === ReservationStatus.NO_SHOW) && (
                  <div className="pt-3 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500">
                    <span className="font-mono">
                      Pre-Auth: ${res.preAuthorizedAmount.toFixed(2)} (
                      {res.preAuthReference})
                    </span>
                    <span>
                      {res.status === ReservationStatus.NO_SHOW
                        ? 'Expired · Slot Released'
                        : 'Cancelled ($0.00 fee)'}
                    </span>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      {filterTab === 'upcoming' && upcomingBookings.length > 0 && (
        <div className="bg-slate-50 border border-slate-200 rounded-xl px-4 py-3 flex items-center justify-between gap-3">
          <label className="flex items-center gap-2 text-xs text-slate-600 cursor-pointer">
            <input
              type="checkbox"
              checked={simulateIoTFault}
              onChange={(e) => setSimulateIoTFault(e.target.checked)}
              className="accent-navy-900 rounded"
            />
            <span>
              Simulate charger IoT connection fault on next Check In (UC11 test)
            </span>
          </label>
        </div>
      )}
    </div>
  );
};
