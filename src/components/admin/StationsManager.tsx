import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Edit3,
  Plus,
  Radio,
  Search,
  Trash2,
  WifiOff,
  X,
} from 'lucide-react';
import { useAppState } from '../../context/AppStateContext';
import {
  Charger,
  ChargerStatus,
  ChargingCurrentType,
  ConnectorType,
  Station,
} from '../../types/chargespot';
import { ChargerStatusIndicator } from '../shared/StatusIndicator';

function formatEnUsTimestamp(iso?: string): string {
  if (!iso) return 'Unknown';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return 'Unknown';
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const StationsManager: React.FC = () => {
  const {
    stations,
    addStation,
    updateStation,
    deleteStation,
    addChargerToStation,
    updateCharger,
    deleteCharger,
    updateChargerStatus,
    syncChargerIoTStatus,
  } = useAppState();

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<ChargerStatus | 'All'>('All');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error' | 'warning';
    message: string;
  } | null>(null);

  // Add/Edit Station form state
  const [showAddStation, setShowAddStation] = useState(false);
  const [editingStationId, setEditingStationId] = useState<string | null>(null);
  const [stationName, setStationName] = useState('');
  const [stationAddress, setStationAddress] = useState('');
  const [stationCity, setStationCity] = useState('San Francisco, CA');
  const [stationLat, setStationLat] = useState(37.7749);
  const [stationLng, setStationLng] = useState(-122.4194);
  const [stationDistanceKm, setStationDistanceKm] = useState(2.5);
  const [stationHours, setStationHours] = useState('24/7');
  const [stationAmenities, setStationAmenities] = useState(
    '24/7 Access, Lighting, Restrooms'
  );

  // Delete Station Confirmation
  const [confirmDeleteStationId, setConfirmDeleteStationId] = useState<
    string | null
  >(null);

  // Add/Edit Charger form state
  const [addingChargerStationId, setAddingChargerStationId] = useState<
    string | null
  >(null);
  const [editingCharger, setEditingCharger] = useState<{
    stationId: string;
    chargerId: string;
  } | null>(null);
  const [confirmDeleteCharger, setConfirmDeleteCharger] = useState<{
    stationId: string;
    chargerId: string;
  } | null>(null);

  const [portId, setPortId] = useState('');
  const [bayCode, setBayCode] = useState('');
  const [connectorType, setConnectorType] = useState<ConnectorType>(
    ConnectorType.CCS2
  );
  const [chargingType, setChargingType] = useState<ChargingCurrentType>(
    ChargingCurrentType.DC
  );
  const [maxPowerKw, setMaxPowerKw] = useState(150);
  const [chargerPricePerKwh, setChargerPricePerKwh] = useState(0.4);
  const [initialChargerStatus, setInitialChargerStatus] = useState<ChargerStatus>(
    ChargerStatus.AVAILABLE
  );

 const filteredStations = useMemo(() => {
  const q = search.trim().toLowerCase();

  return stations.filter((s) => {
    const matchesSearch =
      !q ||
      s.name.toLowerCase().includes(q) ||
      s.address.toLowerCase().includes(q) ||
      s.city.toLowerCase().includes(q) ||
      s.chargers.some((c) => c.portId.toLowerCase().includes(q));

    const matchesStatus =
      statusFilter === 'All' ||
      s.chargers.some((c) => c.status === statusFilter);

    return matchesSearch && matchesStatus;
  });
}, [stations, search, statusFilter]);

  const resetStationForm = () => {
    setStationName('');
    setStationAddress('');
    setStationCity('San Francisco, CA');
    setStationLat(37.7749);
    setStationLng(-122.4194);
    setStationDistanceKm(2.5);
    setStationHours('24/7');
    setStationAmenities('24/7 Access, Lighting, Restrooms');
  };

  const startEditStation = (st: Station) => {
    setFeedback(null);
    setShowAddStation(false);
    setEditingStationId(st.id);
    setStationName(st.name);
    setStationAddress(st.address);
    setStationCity(st.city);
    setStationLat(st.latitude);
    setStationLng(st.longitude);
    setStationDistanceKm(st.distanceKm);
    setStationHours(st.operatingHours);
    setStationAmenities(st.amenities.join(', '));
  };

  const handleSaveStation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setFeedback(null);
    setBusy(true);
    try {
      const amenitiesList = stationAmenities
        .split(',')
        .map((a) => a.trim())
        .filter(Boolean);

      const input = {
        name: stationName,
        address: stationAddress,
        city: stationCity,
        latitude: Number(stationLat),
        longitude: Number(stationLng),
        distanceKm: Number(stationDistanceKm),
        operatingHours: stationHours,
        amenities: amenitiesList,
      };

      if (editingStationId) {
        const res = await updateStation(editingStationId, input);
        if (!res.ok) {
          setFeedback({
            type: 'error',
            message: res.error ?? 'Failed to update station.',
          });
          return;
        }
        setEditingStationId(null);
        resetStationForm();
        setFeedback({
          type: 'success',
          message: `Updated station "${res.data?.name}" and recorded audit entry.`,
        });
        return;
      }

      const res = await addStation(input);
      if (!res.ok) {
        setFeedback({
          type: 'error',
          message: res.error ?? 'Failed to create station.',
        });
        return;
      }
      setShowAddStation(false);
      resetStationForm();
      setFeedback({
        type: 'success',
        message: `Created station "${res.data?.name}" with 0 initial charger ports. Register charger ports below when ready.`,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmDeleteStation = async (station: Station) => {
    if (busy) return;
    setFeedback(null);
    setBusy(true);
    try {
      const res = await deleteStation(station.id);
      setConfirmDeleteStationId(null);
      if (!res.ok) {
        setFeedback({
          type: 'error',
          message: res.error ?? 'Unable to delete station.',
        });
        return;
      }
      setFeedback({
        type: 'success',
        message: `Deleted "${station.name}" and its ${station.chargers.length} charger port(s). Historical booking and session records remain preserved.`,
      });
    } finally {
      setBusy(false);
    }
  };

  const openAddChargerForm = (stationId: string) => {
    setFeedback(null);
    setEditingCharger(null);
    setAddingChargerStationId(
      addingChargerStationId === stationId ? null : stationId
    );
    setPortId('');
    setBayCode('');
    setConnectorType(ConnectorType.CCS2);
    setChargingType(ChargingCurrentType.DC);
    setMaxPowerKw(150);
    setChargerPricePerKwh(0.4);
    setInitialChargerStatus(ChargerStatus.AVAILABLE);
  };

  const openEditChargerForm = (stationId: string, charger: Charger) => {
    setFeedback(null);
    setAddingChargerStationId(null);
    setEditingCharger({ stationId, chargerId: charger.id });
    setPortId(charger.portId);
    setBayCode(charger.bayCode);
    setConnectorType(charger.connectorType);
    setChargingType(charger.chargingType ?? ChargingCurrentType.DC);
    setMaxPowerKw(charger.maxPowerKw);
    setChargerPricePerKwh(charger.pricePerKwh);
  };

  const handleSaveCharger = async (e: React.FormEvent, stationId: string) => {
    e.preventDefault();
    if (busy) return;
    setFeedback(null);
    setBusy(true);
    try {
      if (editingCharger && editingCharger.stationId === stationId) {
        const res = await updateCharger(stationId, editingCharger.chargerId, {
          portId,
          bayCode,
          connectorType,
          chargingType,
          maxPowerKw: Number(maxPowerKw),
          pricePerKwh: Number(chargerPricePerKwh),
        });
        if (!res.ok) {
          setFeedback({
            type: 'error',
            message: res.error ?? 'Failed to update charger port.',
          });
          return;
        }
        setEditingCharger(null);
        setFeedback({
          type: 'success',
          message: `Updated charger port ${portId.toUpperCase()} and recorded historical snapshot.`,
        });
        return;
      }

      const res = await addChargerToStation(stationId, {
        portId,
        bayCode,
        connectorType,
        chargingType,
        maxPowerKw: Number(maxPowerKw),
        pricePerKwh: Number(chargerPricePerKwh),
        status: initialChargerStatus,
      });
      if (!res.ok) {
        setFeedback({
          type: 'error',
          message: res.error ?? 'Failed to register charger port.',
        });
        return;
      }
      setAddingChargerStationId(null);
      setPortId('');
      setBayCode('');
      setFeedback({
        type: 'success',
        message: `Registered charger port ${portId.toUpperCase()} ($${Number(chargerPricePerKwh).toFixed(2)}/kWh).`,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteCharger = async (
    stationId: string,
    chargerId: string,
    label: string
  ) => {
    if (busy) return;
    setFeedback(null);
    setBusy(true);
    try {
      const res = await deleteCharger(stationId, chargerId);
      setConfirmDeleteCharger(null);
      if (!res.ok) {
        setFeedback({
          type: 'error',
          message: res.error ?? 'Unable to delete charger port.',
        });
        return;
      }
      setFeedback({
        type: 'success',
        message: `Removed charger port ${label}. Historical reservations and sessions remain preserved.`,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleManualStatusChange = async (
    stationId: string,
    chargerId: string,
    nextStatus: ChargerStatus
  ) => {
    if (busy) return;
    setFeedback(null);
    setBusy(true);
    try {
      const res = await updateChargerStatus(stationId, chargerId, nextStatus, {
        source: 'admin_ui',
      });
      if (!res.ok) {
        setFeedback({
          type: 'error',
          message: res.error ?? 'Status transition blocked.',
        });
        return;
      }
      setFeedback({
        type: 'success',
        message: `Charger status updated to ${nextStatus.replace('_', ' ')} and logged.`,
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSimulatedIoTSync = async (
    stationId: string,
    charger: Charger,
    simulateOffline = false
  ) => {
    if (busy) return;
    setFeedback(null);
    setBusy(true);
    try {
      const nextIoTStatus = simulateOffline
        ? ChargerStatus.OUT_OF_SERVICE
        : charger.status === ChargerStatus.OUT_OF_SERVICE
        ? ChargerStatus.AVAILABLE
        : charger.status;

      const res = await syncChargerIoTStatus(stationId, charger.id, {
        targetStatus: nextIoTStatus,
        simulateOffline,
      });
      if (!res.ok) {
        setFeedback({
          type: 'error',
          message: res.error ?? 'Simulated IoT sync failed.',
        });
        return;
      }
      if (res.warning) {
        setFeedback({ type: 'warning', message: res.warning });
      } else {
        setFeedback({
          type: 'success',
          message: simulateOffline
            ? `${charger.portId} marked offline by Simulated IoT Service; last known status preserved with timestamp.`
            : `${charger.portId} synchronized via Simulated IoT Service.`,
        });
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-navy-900">
            Stations & Chargers
          </h1>
          <p className="text-sm text-slate-600 mt-1 tabular-nums">
            Manage {stations.length} charging stations, register AC/DC ports,
            and synchronize operational statuses
          </p>
        </div>

        <div className="flex items-center gap-3">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search station or port ID..."
              className="h-10 pl-9 pr-3 rounded-lg border border-slate-200 bg-white text-sm w-56 focus:outline-none focus:ring-2 focus:ring-emerald-600"
            />
          </div>
          <div className="flex flex-wrap items-center gap-3">
  <select
    aria-label="Filter by charger status"
    value={statusFilter}
    onChange={(e) =>
      setStatusFilter(e.target.value as ChargerStatus | 'All')
    }
    className="h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-800"
  >
    <option value="All">All</option>
    <option value={ChargerStatus.AVAILABLE}>Available</option>
    <option value={ChargerStatus.RESERVED}>Reserved</option>
    <option value={ChargerStatus.OCCUPIED}>Occupied</option>
    <option value={ChargerStatus.OUT_OF_SERVICE}>Out of Service</option>
  </select>

  <span className="text-sm text-slate-600">
    {filteredStations.length} matching stations
  </span>
</div>
          <button
            type="button"
            onClick={() => {
              setEditingStationId(null);
              resetStationForm();
              setShowAddStation((v) => !v);
              setFeedback(null);
            }}
            className="h-10 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            <span>Add Station</span>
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
          ) : (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
          )}
          <span>{feedback.message}</span>
        </div>
      )}

      {/* Create or Edit Station Form */}
      {(showAddStation || editingStationId) && (
        <form
          onSubmit={handleSaveStation}
          className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
        >
          <div className="flex items-center justify-between">
            <div>
              <h2 className="font-display text-base font-bold text-navy-900">
                {editingStationId
                  ? 'Edit Charging Station'
                  : 'Register New Charging Station'}
              </h2>
              {!editingStationId && (
                <p className="text-xs text-slate-500 mt-0.5">
                  New stations are created empty (0 chargers). Register charger
                  ports separately after saving.
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={() => {
                setShowAddStation(false);
                setEditingStationId(null);
              }}
              className="p-1 text-slate-400 hover:text-navy-900"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Station Name *
              </label>
              <input
                type="text"
                required
                value={stationName}
                onChange={(e) => setStationName(e.target.value)}
                placeholder="Sunset District Fast Hub"
                className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Street Address *
              </label>
              <input
                type="text"
                required
                value={stationAddress}
                onChange={(e) => setStationAddress(e.target.value)}
                placeholder="1420 Judah Street"
                className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                City / Location *
              </label>
              <input
                type="text"
                required
                value={stationCity}
                onChange={(e) => setStationCity(e.target.value)}
                className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Operating Hours *
              </label>
              <input
                type="text"
                required
                value={stationHours}
                onChange={(e) => setStationHours(e.target.value)}
                placeholder="24/7 or 06:00 – 23:00"
                className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Latitude *
              </label>
              <input
                type="number"
                step="0.0001"
                required
                value={stationLat}
                onChange={(e) => setStationLat(Number(e.target.value))}
                className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Longitude *
              </label>
              <input
                type="number"
                step="0.0001"
                required
                value={stationLng}
                onChange={(e) => setStationLng(Number(e.target.value))}
                className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Distance (km) *
              </label>
              <input
                type="number"
                step="0.1"
                min={0}
                required
                value={stationDistanceKm}
                onChange={(e) => setStationDistanceKm(Number(e.target.value))}
                className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Amenities (comma-separated)
              </label>
              <input
                type="text"
                value={stationAmenities}
                onChange={(e) => setStationAmenities(e.target.value)}
                className="w-full h-10 px-3 rounded-lg border border-slate-300 text-sm"
              />
            </div>
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setShowAddStation(false);
                setEditingStationId(null);
              }}
              className="px-4 h-10 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="px-4 h-10 rounded-lg bg-navy-900 hover:bg-navy-800 disabled:opacity-50 text-white text-xs font-semibold"
            >
              {busy
                ? 'Saving...'
                : editingStationId
                ? 'Save Station Changes'
                : 'Create Station'}
            </button>
          </div>
        </form>
      )}

      {/* Stations List */}
      <div className="space-y-4">
        {stations.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-xl p-8 text-center space-y-2">
            <h2 className="font-display text-base font-semibold text-navy-900">
              No charging stations registered yet
            </h2>
            <p className="text-xs text-slate-600 max-w-xl mx-auto">
              Click <strong>Add Station</strong> above to register your first charging
              station and add charger ports, or run the optional{' '}
              <span className="font-mono text-navy-900">
                supabase/seed_sample_stations.sql
              </span>{' '}
              script in Supabase SQL Editor to load sample stations and ports.
            </p>
          </div>
        ) : filteredStations.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-500">
            No charging stations match your search query.
          </div>
        ) : null}
        {filteredStations.map((station) => {
          const isAddingCharger = addingChargerStationId === station.id;
          const isEditingChargerHere = editingCharger?.stationId === station.id;

          return (
            <section
              key={station.id}
              className="bg-white border border-slate-200 rounded-xl overflow-hidden"
            >
              <div className="px-5 py-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3 bg-slate-50/50">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="font-display text-base font-bold text-navy-900">
                      {station.name}
                    </h2>
                    <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-slate-200/70 text-slate-700 tabular-nums">
                      {station.chargers.length} port(s)
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                    {station.address}, {station.city} · ({station.latitude},{' '}
                    {station.longitude}) · {station.distanceKm} km · Hours:{' '}
                    {station.operatingHours}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => openAddChargerForm(station.id)}
                    className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:border-navy-900 text-xs font-semibold text-navy-900 inline-flex items-center gap-1.5 min-h-[36px]"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add Charger Port</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => startEditStation(station)}
                    className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:border-navy-900 text-xs font-semibold text-navy-900 inline-flex items-center gap-1.5 min-h-[36px]"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                    <span>Edit Station</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setConfirmDeleteStationId(
                        confirmDeleteStationId === station.id ? null : station.id
                      )
                    }
                    className="px-3 py-1.5 rounded-lg border border-red-200 bg-white hover:bg-red-50 text-xs font-semibold text-red-700 inline-flex items-center gap-1.5 min-h-[36px]"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Delete Station</span>
                  </button>
                </div>
              </div>

              {confirmDeleteStationId === station.id && (
                <div
                  role="alertdialog"
                  className="px-5 py-3.5 bg-red-50 border-b border-red-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="text-xs text-red-900">
                    <p className="font-bold">
                      Confirm Deletion of "{station.name}"
                    </p>
                    <p className="mt-0.5">
                      Warning: Deleting this station will permanently remove its{' '}
                      <strong>{station.chargers.length}</strong> associated
                      charger port(s). Historical bookings and charging sessions
                      remain preserved.
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteStationId(null)}
                      className="px-3 h-9 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleConfirmDeleteStation(station)}
                      className="px-3.5 h-9 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-xs font-semibold"
                    >
                      Confirm Delete
                    </button>
                  </div>
                </div>
              )}

              {/* Add or Edit Charger Form */}
              {(isAddingCharger || isEditingChargerHere) && (
                <form
                  onSubmit={(e) => handleSaveCharger(e, station.id)}
                  className="px-5 py-4 bg-emerald-50/50 border-b border-slate-200 space-y-3"
                >
                  <div className="flex items-center justify-between">
                    <p className="text-xs font-bold text-navy-900">
                      {isEditingChargerHere
                        ? 'Edit Charger Port'
                        : `Register New Charger Port at ${station.name}`}
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        setAddingChargerStationId(null);
                        setEditingCharger(null);
                      }}
                      className="text-xs text-slate-500 hover:text-navy-900"
                    >
                      Cancel
                    </button>
                  </div>

                  <div className="flex flex-wrap items-end gap-3">
                    <div>
                      <label className="block text-[11px] font-medium text-slate-700 mb-1">
                        Unique Port ID *
                      </label>
                      <input
                        type="text"
                        required
                        value={portId}
                        onChange={(e) => setPortId(e.target.value)}
                        placeholder="PORT-SF-09"
                        className="h-9 px-3 rounded-lg border border-slate-300 bg-white text-xs font-mono w-32"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-700 mb-1">
                        Bay Label *
                      </label>
                      <input
                        type="text"
                        required
                        value={bayCode}
                        onChange={(e) => setBayCode(e.target.value)}
                        placeholder="Bay C1"
                        className="h-9 px-3 rounded-lg border border-slate-300 bg-white text-xs font-mono w-24"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-700 mb-1">
                        Connector
                      </label>
                      <select
                        value={connectorType}
                        onChange={(e) =>
                          setConnectorType(e.target.value as ConnectorType)
                        }
                        className="h-9 px-3 rounded-lg border border-slate-300 bg-white text-xs"
                      >
                        {Object.values(ConnectorType).map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-700 mb-1">
                        AC / DC
                      </label>
                      <select
                        value={chargingType}
                        onChange={(e) =>
                          setChargingType(e.target.value as ChargingCurrentType)
                        }
                        className="h-9 px-3 rounded-lg border border-slate-300 bg-white text-xs"
                      >
                        <option value={ChargingCurrentType.DC}>DC Fast</option>
                        <option value={ChargingCurrentType.AC}>AC Level 2</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-700 mb-1">
                        Max kW *
                      </label>
                      <input
                        type="number"
                        required
                        min={1}
                        max={1000}
                        step={0.5}
                        value={maxPowerKw}
                        onChange={(e) => setMaxPowerKw(Number(e.target.value))}
                        className="h-9 px-3 rounded-lg border border-slate-300 bg-white text-xs font-mono w-24"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-700 mb-1">
                        Price $/kWh *
                      </label>
                      <input
                        type="number"
                        required
                        min={0.01}
                        max={20}
                        step={0.01}
                        value={chargerPricePerKwh}
                        onChange={(e) =>
                          setChargerPricePerKwh(Number(e.target.value))
                        }
                        className="h-9 px-3 rounded-lg border border-slate-300 bg-white text-xs font-mono w-24"
                      />
                    </div>
                    {!isEditingChargerHere && (
                      <div>
                        <label className="block text-[11px] font-medium text-slate-700 mb-1">
                          Initial Status
                        </label>
                        <select
                          value={initialChargerStatus}
                          onChange={(e) =>
                            setInitialChargerStatus(
                              e.target.value as ChargerStatus
                            )
                          }
                          className="h-9 px-3 rounded-lg border border-slate-300 bg-white text-xs"
                        >
                          <option value={ChargerStatus.AVAILABLE}>
                            Available
                          </option>
                          <option value={ChargerStatus.OUT_OF_SERVICE}>
                            Out of Service
                          </option>
                        </select>
                      </div>
                    )}
                    <button
                      type="submit"
                      disabled={busy}
                      className="h-9 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-semibold"
                    >
                      {isEditingChargerHere ? 'Update Port' : 'Save Port'}
                    </button>
                  </div>
                </form>
              )}

              {station.chargers.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500">
                  No charger ports registered at this station yet. Click{' '}
                  <strong>Add Charger Port</strong> above to register one.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-100 text-xs font-medium text-slate-500">
                        <th className="py-2.5 px-5">Port ID / Bay</th>
                        <th className="py-2.5 px-4">Type & Power</th>
                        <th className="py-2.5 px-4 text-right">Price/kWh</th>
                        <th className="py-2.5 px-4">Status & Last Sync</th>
                        <th className="py-2.5 px-4">Update Status</th>
                        <th className="py-2.5 px-5 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-sm">
                      {station.chargers.map((charger) => {
                        const isConfirmingDelete =
                          confirmDeleteCharger?.stationId === station.id &&
                          confirmDeleteCharger?.chargerId === charger.id;

                        return (
                          <React.Fragment key={charger.id}>
                            <tr className="hover:bg-slate-50/70">
                              <td className="py-3 px-5">
                                <p className="font-mono text-xs font-bold text-navy-900">
                                  {charger.portId}
                                </p>
                                <p className="text-[11px] text-slate-500">
                                  {charger.bayCode}
                                </p>
                              </td>
                              <td className="py-3 px-4 text-xs text-slate-700 whitespace-nowrap">
                                {charger.connectorType} ·{' '}
                                <span className="font-semibold">
                                  {charger.chargingType ?? 'DC'}
                                </span>{' '}
                                ·{' '}
                                <span className="font-mono tabular-nums">
                                  {charger.maxPowerKw} kW
                                </span>
                              </td>
                              <td className="py-3 px-4 text-right font-mono text-xs font-semibold text-navy-900 tabular-nums">
                                ${(charger.pricePerKwh ?? station.pricePerKwh).toFixed(2)}
                              </td>
                              <td className="py-3 px-4">
                                <ChargerStatusIndicator
                                  status={charger.status}
                                  isFlagged={charger.isFlagged}
                                  compact
                                />
                                <p className="text-[11px] text-slate-500 mt-1 tabular-nums">
                                  {charger.iotOnline === false
                                    ? `IoT Offline · Last known: ${formatEnUsTimestamp(
                                        charger.lastStatusChangedAt
                                      )}`
                                    : `${charger.lastStatusSource} · ${formatEnUsTimestamp(
                                        charger.lastStatusChangedAt
                                      )}`}
                                </p>
                              </td>
                              <td className="py-3 px-4">
                                <div className="flex items-center gap-1.5">
                                  <select
                                    aria-label={`Status for ${station.name} ${charger.portId}`}
                                    value={charger.status}
                                    disabled={busy}
                                    onChange={(e) =>
                                      void handleManualStatusChange(
                                        station.id,
                                        charger.id,
                                        e.target.value as ChargerStatus
                                      )
                                    }
                                    className="h-8 px-2 rounded-lg border border-slate-200 bg-white text-xs font-medium text-navy-900 focus:outline-none focus:ring-2 focus:ring-emerald-600"
                                  >
                                    <option value={ChargerStatus.AVAILABLE}>
                                      Available
                                    </option>
                                    <option value={ChargerStatus.RESERVED}>
                                      Reserved
                                    </option>
                                    <option value={ChargerStatus.OCCUPIED}>
                                      Occupied
                                    </option>
                                    <option value={ChargerStatus.OUT_OF_SERVICE}>
                                      Out of Service
                                    </option>
                                  </select>
                                  <button
                                    type="button"
                                    disabled={busy}
                                    title="Run Simulated IoT status sync"
                                    onClick={() =>
                                      void handleSimulatedIoTSync(
                                        station.id,
                                        charger,
                                        false
                                      )
                                    }
                                    className="h-8 px-2 rounded-lg border border-slate-200 hover:border-emerald-600 disabled:opacity-50 text-[11px] font-semibold text-slate-700 inline-flex items-center gap-1"
                                  >
                                    <Radio className="w-3 h-3 text-emerald-600" />
                                    <span>IoT</span>
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busy}
                                    title="Simulate IoT offline (preserve last known status & timestamp)"
                                    onClick={() =>
                                      void handleSimulatedIoTSync(
                                        station.id,
                                        charger,
                                        true
                                      )
                                    }
                                    className="h-8 px-2 rounded-lg border border-slate-200 hover:border-amber-600 disabled:opacity-50 text-[11px] font-semibold text-slate-600 inline-flex items-center gap-1"
                                  >
                                    <WifiOff className="w-3 h-3 text-amber-600" />
                                  </button>
                                </div>
                              </td>
                              <td className="py-3 px-5 text-right whitespace-nowrap">
                                <div className="inline-flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      openEditChargerForm(station.id, charger)
                                    }
                                    aria-label={`Edit ${charger.portId}`}
                                    className="p-1.5 rounded-lg border border-slate-200 hover:border-navy-900 text-slate-600 hover:text-navy-900"
                                  >
                                    <Edit3 className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setConfirmDeleteCharger(
                                        isConfirmingDelete
                                          ? null
                                          : {
                                              stationId: station.id,
                                              chargerId: charger.id,
                                            }
                                      )
                                    }
                                    aria-label={`Delete ${charger.portId}`}
                                    className="p-1.5 rounded-lg border border-slate-200 hover:border-red-300 text-red-600 hover:bg-red-50"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </td>
                            </tr>
                            {isConfirmingDelete && (
                              <tr className="bg-red-50/70">
                                <td colSpan={6} className="px-5 py-2.5 text-xs">
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <span className="text-red-900">
                                      Delete charger port{' '}
                                      <strong>{charger.portId}</strong>?
                                      Historical records remain preserved.
                                    </span>
                                    <div className="flex items-center gap-2">
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setConfirmDeleteCharger(null)
                                        }
                                        className="px-2.5 py-1 rounded bg-white border border-slate-300 text-slate-700 font-semibold"
                                      >
                                        Cancel
                                      </button>
                                      <button
                                        type="button"
                                        disabled={busy}
                                        onClick={() =>
                                          void handleDeleteCharger(
                                            station.id,
                                            charger.id,
                                            charger.portId
                                          )
                                        }
                                        className="px-3 py-1 rounded bg-red-600 disabled:opacity-50 text-white font-semibold"
                                      >
                                        Confirm Remove
                                      </button>
                                    </div>
                                  </div>
                                </td>
                              </tr>
                            )}
                          </React.Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
};
