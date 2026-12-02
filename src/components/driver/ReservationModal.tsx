import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  CreditCard,
  Download,
  Share2,
  X,
} from 'lucide-react';
import { useAppState } from '../../context/AppStateContext';
import {
  ChargerStatus,
  Reservation,
  SimulatedGatewayBehavior,
  Station,
} from '../../types/chargespot';

interface ReservationModalProps {
  station: Station;
  initialChargerId: string;
  existingReservation?: Reservation | null;
  onClose: () => void;
  onConfirmed: () => void;
  onGoToAccount?: () => void;
}

function toLocalDateTimeInputValue(isoString?: string): string {
  const d = isoString ? new Date(isoString) : new Date(Date.now() + 5 * 60_000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
}

function formatEnUsDateTime(isoString: string): string {
  return new Date(isoString).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const ReservationModal: React.FC<ReservationModalProps> = ({
  station,
  initialChargerId,
  existingReservation,
  onClose,
  onConfirmed,
  onGoToAccount,
}) => {
  const {
    currentUser,
    vehicles,
    paymentMethods,
    createReservation,
    modifyReservation,
  } = useAppState();

  const userVehicles = useMemo(
    () => vehicles.filter((v) => v.userId === currentUser?.id),
    [vehicles, currentUser]
  );

  const userPaymentMethods = useMemo(
    () => paymentMethods.filter((pm) => pm.userId === currentUser?.id),
    [paymentMethods, currentUser]
  );

  const availableChargers = station.chargers.filter(
    (c) =>
      (c.status !== ChargerStatus.OUT_OF_SERVICE && !c.hasBlockingFault) ||
      c.id === existingReservation?.chargerId ||
      c.id === initialChargerId
  );

  const [selectedChargerId, setSelectedChargerId] = useState(
    existingReservation?.chargerId ?? initialChargerId
  );
  const [selectedVehicleId, setSelectedVehicleId] = useState(
    existingReservation?.vehicleId ??
      userVehicles.find((v) => v.isDefault)?.id ??
      userVehicles[0]?.id ??
      ''
  );
  const [selectedPaymentMethodId, setSelectedPaymentMethodId] = useState(
    existingReservation?.paymentMethodId ??
      userPaymentMethods.find((pm) => pm.isDefault)?.id ??
      userPaymentMethods[0]?.id ??
      ''
  );
  const [startTimeInput, setStartTimeInput] = useState(
    toLocalDateTimeInputValue(existingReservation?.startTime)
  );
  const [durationMinutes, setDurationMinutes] = useState(
    existingReservation?.durationMinutes ?? 60
  );
  const [gatewayBehavior, setGatewayBehavior] =
    useState<SimulatedGatewayBehavior>('approve');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [confirmedBooking, setConfirmedBooking] = useState<Reservation | null>(
    null
  );
  const [copiedShare, setCopiedShare] = useState(false);

  const activeCharger = station.chargers.find((c) => c.id === selectedChargerId);
  const selectedVehicle = userVehicles.find((v) => v.id === selectedVehicleId);
  const activeChargerRate = activeCharger?.pricePerKwh ?? station.pricePerKwh;

  const computedEndIso = useMemo(() => {
    const startMs = new Date(startTimeInput).getTime();
    if (!Number.isFinite(startMs)) return null;
    return new Date(startMs + durationMinutes * 60_000).toISOString();
  }, [startTimeInput, durationMinutes]);

  const estimatedCost = useMemo(() => {
    const estKwh = Math.min(
      ((activeCharger?.maxPowerKw ?? 100) * 0.45 * durationMinutes) / 60,
      selectedVehicle?.batteryCapacityKwh ?? 75
    );
    return Number((estKwh * activeChargerRate).toFixed(2));
  }, [activeCharger, durationMinutes, selectedVehicle, activeChargerRate]);

  const missingRequirements =
    userVehicles.length === 0 || userPaymentMethods.length === 0;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setErrorMessage(null);

    const startDate = new Date(startTimeInput);
    if (!Number.isFinite(startDate.getTime())) {
      setErrorMessage('Please enter a valid start date and time.');
      return;
    }

    const isoStart = startDate.toISOString();
    setSubmitting(true);
    try {
      if (existingReservation) {
        if (!selectedVehicleId) {
          setErrorMessage('Please select a registered vehicle before saving changes.');
          return;
        }
        const result = await modifyReservation({
          reservationId: existingReservation.id,
          startTime: isoStart,
          durationMinutes,
          vehicleId: selectedVehicleId,
        });
        if (!result.ok || !result.data) {
          setErrorMessage(
            result.error ?? 'Unable to update this reservation. Original booking preserved.'
          );
          return;
        }
        setConfirmedBooking(result.data);
        return;
      }

      const result = await createReservation({
        stationId: station.id,
        chargerId: selectedChargerId,
        vehicleId: selectedVehicleId,
        paymentMethodId: selectedPaymentMethodId,
        startTime: isoStart,
        durationMinutes,
        gatewayBehavior,
      });

      if (!result.ok || !result.data) {
        setErrorMessage(
          result.error ?? 'Unable to complete reservation or payment authorization.'
        );
        return;
      }

      setConfirmedBooking(result.data);
    } finally {
      setSubmitting(false);
    }
  };

  const buildConfirmationText = (res: Reservation) => {
    const bay = station.chargers.find((c) => c.id === res.chargerId);
    const rate = res.pricePerKwhSnapshot ?? bay?.pricePerKwh ?? station.pricePerKwh;
    return [
      'ChargeSpot Booking Confirmation',
      `Booking ID: ${res.confirmationCode}`,
      `Status: Reserved`,
      `Station: ${station.name} (${station.address}, ${station.city})`,
      `Charger Bay: ${bay?.bayCode ?? res.chargerBayCodeSnapshot ?? 'Assigned Bay'} · ${bay?.portId ?? res.chargerPortIdSnapshot ?? ''} (${bay?.connectorType ?? ''}, ${bay?.maxPowerKw ?? ''} kW)`,
      `Start Time: ${formatEnUsDateTime(res.startTime)}`,
      `End Time: ${formatEnUsDateTime(res.endTime)}`,
      `Duration: ${res.durationMinutes} min`,
      `Estimated Cost: $${res.estimatedCost.toFixed(2)} ($${rate.toFixed(2)}/kWh, $0.00 session fee)`,
      `Pre-Authorized Amount: $${res.preAuthorizedAmount.toFixed(2)} (${res.preAuthReference})`,
    ].join('\n');
  };

  const handleSaveConfirmation = () => {
    if (!confirmedBooking) return;
    const content = buildConfirmationText(confirmedBooking);
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `chargespot-booking-${confirmedBooking.confirmationCode}.txt`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const handleShareConfirmation = async () => {
    if (!confirmedBooking) return;
    const text = buildConfirmationText(confirmedBooking);
    if (navigator.share) {
      try {
        await navigator.share({
          title: `ChargeSpot Booking ${confirmedBooking.confirmationCode}`,
          text,
        });
        return;
      } catch {
        // Fallback to clipboard
      }
    }
    try {
      await navigator.clipboard.writeText(text);
      setCopiedShare(true);
      window.setTimeout(() => setCopiedShare(false), 2000);
    } catch {
      // Clipboard blocked in restricted context
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-navy-950/55 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="reservation-modal-title"
    >
      <div className="bg-white w-full sm:max-w-lg max-h-[92vh] overflow-y-auto rounded-t-3xl sm:rounded-2xl border border-slate-200">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4 sticky top-0 bg-white z-10">
          <div>
            <h2
              id="reservation-modal-title"
              className="font-display text-lg font-bold text-navy-900"
            >
              {confirmedBooking
                ? existingReservation
                  ? 'Reservation Updated'
                  : 'Booking Confirmed'
                : existingReservation
                ? 'Modify Charging Slot'
                : 'Reserve Charging Slot'}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">{station.name}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close reservation dialog"
            className="w-10 h-10 rounded-lg hover:bg-slate-100 flex items-center justify-center text-slate-500"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {confirmedBooking ? (
          <div className="p-6 space-y-5">
            <div className="flex items-start gap-3">
              <CheckCircle2 className="w-7 h-7 text-emerald-600 shrink-0 mt-0.5" />
              <div>
                <p className="text-sm font-semibold text-navy-900">
                  {existingReservation
                    ? 'Your reservation window has been updated.'
                    : 'Your bay reservation is Reserved and pre-authorized.'}
                </p>
                <p className="text-xs text-slate-600 mt-1">
                  Booking ID:{' '}
                  <span className="font-mono font-bold text-navy-900">
                    {confirmedBooking.confirmationCode}
                  </span>
                </p>
              </div>
            </div>

            <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-2.5 text-xs">
              <div className="flex justify-between gap-3">
                <span className="text-slate-500">Station & Bay</span>
                <span className="font-medium text-navy-900 text-right">
                  {station.name} · {activeCharger?.bayCode}
                </span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-slate-500">Start Time</span>
                <span className="font-mono text-navy-900 tabular-nums">
                  {formatEnUsDateTime(confirmedBooking.startTime)}
                </span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-slate-500">End Time</span>
                <span className="font-mono text-navy-900 tabular-nums">
                  {formatEnUsDateTime(confirmedBooking.endTime)}
                </span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-slate-500">Duration</span>
                <span className="font-mono text-navy-900 tabular-nums">
                  {confirmedBooking.durationMinutes} min
                </span>
              </div>
              <div className="flex justify-between gap-3 pt-2 border-t border-slate-200">
                <span className="text-slate-600 font-medium">Estimated Cost</span>
                <span className="font-mono font-bold text-navy-900 tabular-nums">
                  ${confirmedBooking.estimatedCost.toFixed(2)}
                </span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-slate-600 font-medium">
                  Pre-Authorized Hold
                </span>
                <span className="font-mono font-bold text-emerald-700 tabular-nums">
                  ${confirmedBooking.preAuthorizedAmount.toFixed(2)}
                </span>
              </div>
              <div className="flex justify-between gap-3 text-[11px] text-slate-500">
                <span>Pre-Auth Reference</span>
                <span className="font-mono">{confirmedBooking.preAuthReference}</span>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={handleSaveConfirmation}
                className="h-10 rounded-xl border border-slate-200 hover:border-navy-900 text-navy-900 text-xs font-semibold inline-flex items-center justify-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Save Confirmation</span>
              </button>
              <button
                type="button"
                onClick={handleShareConfirmation}
                className="h-10 rounded-xl border border-slate-200 hover:border-navy-900 text-navy-900 text-xs font-semibold inline-flex items-center justify-center gap-1.5"
              >
                {copiedShare ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                    <span className="text-emerald-700">Copied Summary</span>
                  </>
                ) : (
                  <>
                    <Share2 className="w-3.5 h-3.5" />
                    <span>Share / Copy</span>
                  </>
                )}
              </button>
            </div>

            <button
              type="button"
              onClick={onConfirmed}
              className="w-full h-11 rounded-xl bg-navy-900 hover:bg-navy-800 text-white text-sm font-semibold transition-colors"
            >
              View in My Bookings
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="p-5 space-y-4">
            {errorMessage && (
              <div
                role="alert"
                className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800 flex items-start gap-2"
              >
                <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                <span>{errorMessage}</span>
              </div>
            )}

            {missingRequirements && (
              <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 space-y-2 text-xs text-amber-900">
                <p className="font-semibold">
                  Vehicle & simulated payment method required
                </p>
                <p className="text-amber-800">
                  {userVehicles.length === 0 && userPaymentMethods.length === 0
                    ? 'Register a vehicle and save a simulated payment method before booking.'
                    : userVehicles.length === 0
                    ? 'Register a vehicle in your Account garage before booking.'
                    : 'Save a simulated payment method in your Account before booking.'}
                </p>
                {onGoToAccount && (
                  <button
                    type="button"
                    onClick={onGoToAccount}
                    className="px-3 py-1.5 rounded-lg bg-navy-900 text-white font-semibold text-xs"
                  >
                    Go to Account Settings
                  </button>
                )}
              </div>
            )}

            {/* Bay Selection */}
            {!existingReservation && (
              <div>
                <label
                  htmlFor="res-bay"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Charger Bay
                </label>
                <select
                  id="res-bay"
                  value={selectedChargerId}
                  onChange={(e) => {
                    setSelectedChargerId(e.target.value);
                    setErrorMessage(null);
                  }}
                  className="w-full h-11 px-3 rounded-lg border border-slate-300 text-sm text-navy-900 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                >
                  {availableChargers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.bayCode} ({c.portId}) — {c.connectorType} ({c.chargingType ?? 'DC'} · {c.maxPowerKw} kW · ${(c.pricePerKwh ?? station.pricePerKwh).toFixed(2)}/kWh)
                      {c.status === ChargerStatus.OUT_OF_SERVICE
                        ? ' [Out of Service]'
                        : c.hasBlockingFault
                        ? ' [Fault Blocked]'
                        : ''}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* Vehicle Selection */}
            <div>
              <label
                htmlFor="res-vehicle"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                Registered Vehicle
              </label>
              {userVehicles.length > 0 ? (
                <select
                  id="res-vehicle"
                  value={selectedVehicleId}
                  onChange={(e) => setSelectedVehicleId(e.target.value)}
                  className="w-full h-11 px-3 rounded-lg border border-slate-300 text-sm text-navy-900 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                >
                  {userVehicles.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.year} {v.make} {v.model} ({v.connectorType} · {v.licensePlate})
                    </option>
                  ))}
                </select>
              ) : (
                <p className="text-xs text-red-700 p-2.5 bg-red-50 rounded-lg border border-red-200">
                  No saved vehicle found. Please add a vehicle in Account.
                </p>
              )}
            </div>

            {/* Simulated Payment Method Selection */}
            {!existingReservation && (
              <div>
                <label
                  htmlFor="res-payment"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Simulated Payment Method (Pre-Authorization)
                </label>
                {userPaymentMethods.length > 0 ? (
                  <div className="relative">
                    <CreditCard className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <select
                      id="res-payment"
                      value={selectedPaymentMethodId}
                      onChange={(e) =>
                        setSelectedPaymentMethodId(e.target.value)
                      }
                      className="w-full h-11 pl-10 pr-3 rounded-lg border border-slate-300 text-sm text-navy-900 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                    >
                      {userPaymentMethods.map((pm) => (
                        <option key={pm.id} value={pm.id}>
                          {pm.brand} •••• {pm.last4} ({pm.simulatedToken})
                        </option>
                      ))}
                    </select>
                  </div>
                ) : (
                  <p className="text-xs text-red-700 p-2.5 bg-red-50 rounded-lg border border-red-200">
                    No saved simulated payment method. Add one in Account.
                  </p>
                )}
              </div>
            )}

            {/* Start Date & Time */}
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label
                  htmlFor="res-start"
                  className="block text-xs font-medium text-slate-700"
                >
                  Start Date & Time
                </label>
                <div className="flex items-center gap-1.5">
                  {[
                    { label: '+5m', mins: 5 },
                    { label: '+45m', mins: 45 },
                    { label: '+2h', mins: 120 },
                  ].map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => {
                        setStartTimeInput(
                          toLocalDateTimeInputValue(
                            new Date(Date.now() + preset.mins * 60_000).toISOString()
                          )
                        );
                        setErrorMessage(null);
                      }}
                      className="px-2 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-[11px] font-mono text-navy-900"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="relative">
                <Calendar className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="res-start"
                  type="datetime-local"
                  required
                  value={startTimeInput}
                  onChange={(e) => {
                    setStartTimeInput(e.target.value);
                    setErrorMessage(null);
                  }}
                  className="w-full h-11 pl-10 pr-3 rounded-lg border border-slate-300 text-sm font-mono text-navy-900 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                />
              </div>
              {computedEndIso && (
                <p className="text-[11px] text-slate-500 mt-1 font-mono tabular-nums">
                  Ends: {formatEnUsDateTime(computedEndIso)} · Check-in opens 15 min
                  before start
                </p>
              )}
            </div>

            {/* Duration */}
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Charging Window
              </label>
              <div className="grid grid-cols-4 gap-2">
                {[30, 45, 60, 90].map((mins) => (
                  <button
                    key={mins}
                    type="button"
                    onClick={() => setDurationMinutes(mins)}
                    className={`h-10 rounded-lg text-xs font-mono font-semibold border transition-colors ${
                      durationMinutes === mins
                        ? 'bg-navy-900 text-white border-navy-900'
                        : 'bg-white text-slate-700 border-slate-200 hover:border-navy-900'
                    }`}
                  >
                    {mins}m
                  </button>
                ))}
              </div>
            </div>

            {/* Simulated Gateway Outcome (for testing pre-auth scenarios) */}
            {!existingReservation && (
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-medium text-slate-600">
                    Simulated Pre-Authorization Outcome
                  </span>
                  <span className="text-[11px] text-slate-400">
                    Gateway Simulation
                  </span>
                </div>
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
              </div>
            )}

            {/* Cost Preview */}
            <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs text-slate-600">
                <Clock className="w-4 h-4 text-slate-400" />
                <span>
                  ${activeChargerRate.toFixed(2)}/kWh · $0.00 session fee
                </span>
              </div>
              <div className="text-right">
                <p className="text-[11px] text-slate-500">
                  Est. Cost & Pre-Auth
                </p>
                <p className="font-mono text-base font-bold text-navy-900 tabular-nums">
                  ${estimatedCost.toFixed(2)}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-3 pt-2">
              <button
                type="button"
                onClick={onClose}
                className="flex-1 h-11 rounded-xl border border-slate-200 text-slate-700 text-sm font-semibold hover:bg-slate-50 transition-colors"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={missingRequirements || submitting}
                className="flex-1 h-11 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 disabled:cursor-not-allowed text-white text-sm font-semibold transition-colors"
              >
                {submitting
                  ? 'Processing...'
                  : existingReservation
                  ? 'Save Changes'
                  : 'Authorize & Reserve'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
