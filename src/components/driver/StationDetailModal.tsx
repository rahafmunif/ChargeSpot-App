import React, { useState } from 'react';
import { AlertTriangle, Clock, MapPin, X, Zap } from 'lucide-react';
import { ActionResult, useAppState } from '../../context/AppStateContext';
import { ChargerStatus, ChargingSession, Station } from '../../types/chargespot';
import { ChargerStatusIndicator } from '../shared/StatusIndicator';

interface StationDetailModalProps {
  station: Station;
  onClose: () => void;
  onReserveBay: (station: Station, chargerId: string) => void;
  onStartWalkUp: (
    stationId: string,
    chargerId: string,
    simulateIoTFault?: boolean
  ) => Promise<ActionResult<ChargingSession>>;
}

export const StationDetailModal: React.FC<StationDetailModalProps> = ({
  station,
  onClose,
  onReserveBay,
  onStartWalkUp,
}) => {
  const { stations, flagCharger } = useAppState();
  const liveStation = stations.find((s) => s.id === station.id) ?? station;
  const [imageError, setImageError] = useState(false);
  const [flaggingChargerId, setFlaggingChargerId] = useState<string | null>(
    null
  );
  const [flagReason, setFlagReason] = useState('');
  const [isBlockingFault, setIsBlockingFault] = useState(false);
  const [flagConfirmation, setFlagConfirmation] = useState<string | null>(null);
  const [flagError, setFlagError] = useState<string | null>(null);
  const [walkUpError, setWalkUpError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const rates = liveStation.chargers.map(
    (c) => c.pricePerKwh ?? liveStation.pricePerKwh
  );
  const rateLabel =
    rates.length === 0
      ? `$${liveStation.pricePerKwh.toFixed(2)}/kWh`
      : Math.min(...rates) === Math.max(...rates)
      ? `$${Math.min(...rates).toFixed(2)}/kWh`
      : `$${Math.min(...rates).toFixed(2)}–$${Math.max(...rates).toFixed(2)}/kWh`;

  const handleFlagSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !flaggingChargerId) return;
    setFlagError(null);
    if (flagReason.trim().length < 3) {
      setFlagError('Please provide at least 3 characters describing the issue.');
      return;
    }
    setBusy(true);
    try {
      const res = await flagCharger({
        stationId: liveStation.id,
        chargerId: flaggingChargerId,
        reason: flagReason.trim(),
        isBlockingFault,
      });
      if (!res.ok) {
        setFlagError(res.error ?? 'Failed to report issue.');
        return;
      }
      setFlagConfirmation(
        isBlockingFault
          ? 'Blocking safety fault reported. Charger is temporarily unavailable until cleared by System Admin.'
          : 'Maintenance issue reported. This charger now carries a Flagged indicator for System Admin review.'
      );
      setFlaggingChargerId(null);
      setFlagReason('');
      setIsBlockingFault(false);
    } finally {
      setBusy(false);
    }
  };

  const handleWalkUp = async (chargerId: string) => {
    if (busy) return;
    setWalkUpError(null);
    setBusy(true);
    try {
      const res = await onStartWalkUp(liveStation.id, chargerId);
      if (!res.ok && res.error) {
        setWalkUpError(res.error);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-navy-950/55 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="station-detail-title"
    >
      <div className="bg-white w-full sm:max-w-2xl max-h-[90vh] rounded-t-3xl sm:rounded-2xl border border-slate-200 flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <div className="min-w-0">
            <h2
              id="station-detail-title"
              className="font-display text-lg font-bold text-navy-900 truncate"
            >
              {liveStation.name}
            </h2>
            <p className="text-xs text-slate-500 flex items-center gap-1 mt-0.5 truncate">
              <MapPin className="w-3.5 h-3.5 shrink-0" />
              <span>
                {liveStation.address}, {liveStation.city}
              </span>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close station details"
            className="w-10 h-10 rounded-lg hover:bg-slate-100 flex items-center justify-center text-slate-500 hover:text-navy-900 shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* Station Photo + Rate Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 items-stretch">
            <div className="sm:col-span-5 h-44 sm:h-auto rounded-xl overflow-hidden bg-navy-900 border border-slate-200">
              {!imageError ? (
                <img
                  src="/src/assets/images/ev_fast_charger_1796035594092.jpg"
                  alt={`${liveStation.name} fast charger pedestal`}
                  referrerPolicy="no-referrer"
                  onError={() => setImageError(true)}
                  className="w-full h-full object-cover"
                />
              ) : (
                <div className="w-full h-full flex flex-col items-center justify-center text-white p-4">
                  <Zap className="w-8 h-8 text-emerald-400 mb-2" />
                  <span className="text-xs font-medium">{liveStation.name}</span>
                </div>
              )}
            </div>

            <div className="sm:col-span-7 bg-slate-50 rounded-xl border border-slate-200 p-4 flex flex-col justify-between gap-3">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <p className="text-xs text-slate-500">Charger Energy Rates</p>
                  <p className="font-mono text-lg font-bold text-navy-900 tabular-nums mt-0.5">
                    {rateLabel}
                  </p>
                </div>
                <div>
                  <p className="text-xs text-slate-500">Pricing Model</p>
                  <p className="text-sm font-semibold text-emerald-700 mt-1">
                    Energy Only · $0 Session Fee
                  </p>
                </div>
              </div>

              <div className="pt-3 border-t border-slate-200 text-xs text-slate-600 space-y-1.5">
                <p className="flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                  <span>Hours: {liveStation.operatingHours}</span>
                </p>
                <p>Amenities: {liveStation.amenities.join(' · ')}</p>
              </div>
            </div>
          </div>

          {flagConfirmation && (
            <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-800">
              {flagConfirmation}
            </div>
          )}

          {flagError && (
            <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
              {flagError}
            </div>
          )}

          {walkUpError && (
            <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
              {walkUpError}
            </div>
          )}

          {/* Chargers List */}
          <div>
            <h3 className="font-display text-sm font-semibold text-navy-900 mb-3">
              Charger Bays ({liveStation.chargers.length})
            </h3>
            {liveStation.chargers.length === 0 ? (
              <div className="p-6 border border-slate-200 rounded-xl text-center text-xs text-slate-500">
                No charger ports are currently registered at this station.
              </div>
            ) : (
              <div className="divide-y divide-slate-200 border border-slate-200 rounded-xl overflow-hidden">
                {liveStation.chargers.map((charger) => {
                  const isUnavailable =
                    charger.status === ChargerStatus.OUT_OF_SERVICE ||
                    Boolean(charger.hasBlockingFault);
                  const rate = charger.pricePerKwh ?? liveStation.pricePerKwh;
                  return (
                    <div key={charger.id} className="p-3.5 bg-white space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-sm font-bold text-navy-900">
                              {charger.bayCode}
                            </span>
                            <span className="font-mono text-[11px] text-slate-500">
                              {charger.portId}
                            </span>
                            <span className="text-xs text-slate-600">
                              {charger.connectorType} ({charger.chargingType ?? 'DC'}) ·{' '}
                              <span className="font-mono tabular-nums">
                                {charger.maxPowerKw} kW
                              </span>{' '}
                              ·{' '}
                              <span className="font-mono font-semibold text-navy-900 tabular-nums">
                                ${rate.toFixed(2)}/kWh
                              </span>
                            </span>
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-2">
                            <ChargerStatusIndicator
                              status={charger.status}
                              isFlagged={charger.isFlagged}
                            />
                            {charger.hasBlockingFault && (
                              <span className="text-[11px] font-semibold text-red-700">
                                Blocking fault active
                              </span>
                            )}
                            {charger.iotOnline === false && charger.lastStatusChangedAt && (
                              <span className="text-[11px] text-amber-700 font-mono">
                                Last known ({new Date(charger.lastStatusChangedAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })})
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          {!charger.isFlagged &&
                            charger.status !== ChargerStatus.OUT_OF_SERVICE && (
                              <button
                                type="button"
                                onClick={() => {
                                  setFlaggingChargerId(
                                    flaggingChargerId === charger.id
                                      ? null
                                      : charger.id
                                  );
                                  setFlagConfirmation(null);
                                }}
                                className="px-2.5 py-1.5 rounded-lg border border-slate-200 hover:border-amber-500 text-xs text-slate-600 hover:text-amber-700 inline-flex items-center gap-1 min-h-[36px]"
                              >
                                <AlertTriangle className="w-3.5 h-3.5" />
                                <span>Report Issue</span>
                              </button>
                            )}

                          {charger.status === ChargerStatus.AVAILABLE &&
                            !charger.hasBlockingFault && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleWalkUp(charger.id)}
                                className="px-3 py-1.5 rounded-lg border border-navy-900 text-navy-900 hover:bg-slate-50 disabled:opacity-50 text-xs font-semibold min-h-[36px]"
                              >
                                Charge Now
                              </button>
                            )}

                          {!isUnavailable && (
                            <button
                              type="button"
                              onClick={() => onReserveBay(liveStation, charger.id)}
                              className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold min-h-[36px]"
                            >
                              Reserve Slot
                            </button>
                          )}
                        </div>
                      </div>

                      {flaggingChargerId === charger.id && (
                        <form
                          onSubmit={(e) => void handleFlagSubmit(e)}
                          className="pt-3 border-t border-slate-100 space-y-2"
                        >
                          <div className="flex flex-col sm:flex-row gap-2">
                            <input
                              type="text"
                              required
                              value={flagReason}
                              onChange={(e) => {
                                setFlagReason(e.target.value);
                                setFlagError(null);
                              }}
                              placeholder="Describe hardware issue (e.g. broken latch, screen offline)..."
                              className="flex-1 h-10 px-3 rounded-lg border border-slate-300 text-xs focus:outline-none focus:ring-2 focus:ring-amber-600"
                            />
                            <button
                              type="submit"
                              disabled={busy}
                              className="px-3.5 h-10 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white text-xs font-semibold whitespace-nowrap"
                            >
                              {busy ? 'Submitting...' : 'Submit Flag'}
                            </button>
                          </div>
                          <label className="flex items-center gap-2 text-[11px] text-slate-600 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={isBlockingFault}
                              onChange={(e) => setIsBlockingFault(e.target.checked)}
                              className="accent-red-600 rounded"
                            />
                            <span>
                              Safety or critical hardware fault (block new reservations until resolved)
                            </span>
                          </label>
                        </form>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
