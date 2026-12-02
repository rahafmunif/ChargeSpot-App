/**
 * Pure Domain Operations for ChargeSpot Admin & Core Workflows
 *
 * Encapsulates validation, conflict checks, charger-specific pricing,
 * transactional audit-history recording, and state transitions so both
 * AppStateContext and automated unit tests execute the exact same logic.
 */

import {
  STORAGE_KEYS,
  StorageAdapter,
} from '../lib/storage';
import {
  AccountStatus,
  Charger,
  ChargerFlag,
  ChargerStatus,
  ChargingCurrentType,
  ChargingSession,
  ConnectorType,
  HistoricalRecord,
  Reservation,
  ReservationStatus,
  SessionPaymentStatus,
  SessionStatus,
  Station,
  UserAccount,
  UserRole,
} from '../types/chargespot';
import {
  CreateHistoricalRecordInput,
  commitEntityChangeWithHistory,
  commitSimulatedIoTChangeWithRetry,
} from './auditHistoryService';

export const CHECK_IN_EARLY_MS = 15 * 60_000;
export const CHECK_IN_LATE_MS = 10 * 60_000;
export const MODIFY_CUTOFF_MS = 30 * 60_000;
export const HOLD_VISIBILITY_MS = 2 * 60 * 60_000;

export interface OperationResult<T = undefined> {
  ok: boolean;
  data?: T;
  stations?: Station[];
  reservations?: Reservation[];
  sessions?: ChargingSession[];
  chargerFlags?: ChargerFlag[];
  users?: UserAccount[];
  historicalRecords?: HistoricalRecord[];
  error?: string;
  warning?: string;
}

export function getEffectiveChargerPrice(
  charger?: Pick<Charger, 'pricePerKwh'> | null,
  station?: Pick<Station, 'pricePerKwh'> | null
): number {
  if (
    charger &&
    typeof charger.pricePerKwh === 'number' &&
    Number.isFinite(charger.pricePerKwh) &&
    charger.pricePerKwh > 0
  ) {
    return charger.pricePerKwh;
  }
  if (
    station &&
    typeof station.pricePerKwh === 'number' &&
    Number.isFinite(station.pricePerKwh) &&
    station.pricePerKwh > 0
  ) {
    return station.pricePerKwh;
  }
  return 0.4;
}

export function hasImminentReservationHold(
  chargerId: string,
  reservations: Reservation[],
  nowMs: number = Date.now()
): boolean {
  return reservations.some((r) => {
    if (r.chargerId !== chargerId || r.status !== ReservationStatus.RESERVED) {
      return false;
    }
    const startMs = new Date(r.startTime).getTime();
    return (
      nowMs >= startMs - HOLD_VISIBILITY_MS &&
      nowMs <= startMs + CHECK_IN_LATE_MS
    );
  });
}

export function hasActiveSessionOnCharger(
  chargerId: string,
  sessions: ChargingSession[]
): boolean {
  return sessions.some(
    (s) => s.chargerId === chargerId && s.status === SessionStatus.ACTIVE
  );
}

// --- UC16: Station Management ---

export interface StationMutationInput {
  name: string;
  address: string;
  city: string;
  latitude: number;
  longitude: number;
  distanceKm: number;
  operatingHours: string;
  amenities: string[];
}

export function validateStationInput(input: StationMutationInput): string | null {
  if (!input.name.trim()) return 'Station name is required.';
  if (!input.address.trim()) return 'Street address is required.';
  if (!input.city.trim()) return 'City / location is required.';
  if (!input.operatingHours.trim()) return 'Operating hours are required.';
  if (
    !Number.isFinite(input.latitude) ||
    input.latitude < -90 ||
    input.latitude > 90
  ) {
    return 'Latitude must be between -90 and 90.';
  }
  if (
    !Number.isFinite(input.longitude) ||
    input.longitude < -180 ||
    input.longitude > 180
  ) {
    return 'Longitude must be between -180 and 180.';
  }
  if (!Number.isFinite(input.distanceKm) || input.distanceKm < 0) {
    return 'Distance must be 0 km or greater.';
  }
  return null;
}

export function createStationOperation(params: {
  stations: Station[];
  historicalRecords: HistoricalRecord[];
  input: StationMutationInput;
  actor: { id: string; fullName: string };
  storage?: StorageAdapter | null;
  simulateHistoryWriteFailure?: boolean;
}): OperationResult<Station> {
  const err = validateStationInput(params.input);
  if (err) return { ok: false, error: err };

  const nowIso = new Date().toISOString();
  const newStation: Station = {
    id: `stn-${Date.now()}-${Math.floor(100 + Math.random() * 900)}`,
    name: params.input.name.trim(),
    address: params.input.address.trim(),
    city: params.input.city.trim(),
    distanceKm: Number(params.input.distanceKm.toFixed(1)),
    mapX: Math.floor(20 + Math.random() * 60),
    mapY: Math.floor(20 + Math.random() * 60),
    latitude: Number(params.input.latitude.toFixed(4)),
    longitude: Number(params.input.longitude.toFixed(4)),
    pricePerKwh: 0.4,
    operatingHours: params.input.operatingHours.trim(),
    amenities:
      params.input.amenities.length > 0
        ? params.input.amenities
        : ['24/7 Access'],
    chargers: [], // UC16: Never auto-generate a charger on station creation
    createdAt: nowIso,
    updatedAt: nowIso,
    isDemoSeed: false,
  };

  const nextStations = [newStation, ...params.stations];
  const commit = commitEntityChangeWithHistory({
    storageKey: STORAGE_KEYS.STATIONS,
    previousEntitySnapshot: params.stations,
    nextEntitySnapshot: nextStations,
    existingHistory: params.historicalRecords,
    storage: params.storage,
    simulateHistoryWriteFailure: params.simulateHistoryWriteFailure,
    recordInput: {
      entityType: 'station',
      entityId: newStation.id,
      entityLabel: newStation.name,
      action: 'create',
      previousValues: null,
      newValues: {
        name: newStation.name,
        address: newStation.address,
        city: newStation.city,
        latitude: newStation.latitude,
        longitude: newStation.longitude,
        operatingHours: newStation.operatingHours,
        chargerCount: 0,
      },
      source: 'admin_ui',
      actorId: params.actor.id,
      actorName: params.actor.fullName,
      note: 'Created charging station with 0 initial charger ports.',
    },
  });

  if (!commit.ok) {
    return { ok: false, error: commit.error };
  }

  return {
    ok: true,
    data: newStation,
    stations: nextStations,
    historicalRecords: commit.historyRecords,
  };
}

export function updateStationOperation(params: {
  stationId: string;
  stations: Station[];
  historicalRecords: HistoricalRecord[];
  input: StationMutationInput;
  actor: { id: string; fullName: string };
  storage?: StorageAdapter | null;
  simulateHistoryWriteFailure?: boolean;
}): OperationResult<Station> {
  const existing = params.stations.find((s) => s.id === params.stationId);
  if (!existing) {
    return { ok: false, error: 'Charging station not found.' };
  }

  const err = validateStationInput(params.input);
  if (err) return { ok: false, error: err };

  const updatedStation: Station = {
    ...existing,
    name: params.input.name.trim(),
    address: params.input.address.trim(),
    city: params.input.city.trim(),
    latitude: Number(params.input.latitude.toFixed(4)),
    longitude: Number(params.input.longitude.toFixed(4)),
    distanceKm: Number(params.input.distanceKm.toFixed(1)),
    operatingHours: params.input.operatingHours.trim(),
    amenities:
      params.input.amenities.length > 0
        ? params.input.amenities
        : existing.amenities,
    updatedAt: new Date().toISOString(),
  };

  const nextStations = params.stations.map((s) =>
    s.id === existing.id ? updatedStation : s
  );

  const commit = commitEntityChangeWithHistory({
    storageKey: STORAGE_KEYS.STATIONS,
    previousEntitySnapshot: params.stations,
    nextEntitySnapshot: nextStations,
    existingHistory: params.historicalRecords,
    storage: params.storage,
    simulateHistoryWriteFailure: params.simulateHistoryWriteFailure,
    recordInput: {
      entityType: 'station',
      entityId: existing.id,
      entityLabel: updatedStation.name,
      action: 'update',
      previousValues: {
        name: existing.name,
        address: existing.address,
        city: existing.city,
        latitude: existing.latitude,
        longitude: existing.longitude,
        distanceKm: existing.distanceKm,
        operatingHours: existing.operatingHours,
      },
      newValues: {
        name: updatedStation.name,
        address: updatedStation.address,
        city: updatedStation.city,
        latitude: updatedStation.latitude,
        longitude: updatedStation.longitude,
        distanceKm: updatedStation.distanceKm,
        operatingHours: updatedStation.operatingHours,
      },
      source: 'admin_ui',
      actorId: params.actor.id,
      actorName: params.actor.fullName,
    },
  });

  if (!commit.ok) {
    return { ok: false, error: commit.error };
  }

  return {
    ok: true,
    data: updatedStation,
    stations: nextStations,
    historicalRecords: commit.historyRecords,
  };
}

export function deleteStationOperation(params: {
  stationId: string;
  stations: Station[];
  reservations: Reservation[];
  sessions: ChargingSession[];
  chargerFlags: ChargerFlag[];
  historicalRecords: HistoricalRecord[];
  actor: { id: string; fullName: string };
  storage?: StorageAdapter | null;
  simulateHistoryWriteFailure?: boolean;
}): OperationResult {
  const target = params.stations.find((s) => s.id === params.stationId);
  if (!target) {
    return { ok: false, error: 'Station not found.' };
  }

  const blockingReservation = params.reservations.find(
    (r) =>
      r.stationId === target.id &&
      (r.status === ReservationStatus.RESERVED ||
        r.status === ReservationStatus.ACTIVE)
  );
  if (blockingReservation) {
    return {
      ok: false,
      error: `Cannot delete "${target.name}" because it has active or upcoming reservations (e.g. ${blockingReservation.confirmationCode}).`,
    };
  }

  const blockingSession = params.sessions.find(
    (s) =>
      s.stationId === target.id &&
      (s.status === SessionStatus.ACTIVE ||
        s.paymentStatus === SessionPaymentStatus.FAILED)
  );
  if (blockingSession) {
    return {
      ok: false,
      error: `Cannot delete "${target.name}" while a charging session or pending payment settlement is active.`,
    };
  }

  // Preserve snapshot metadata on all historical bookings, sessions, and flags
  const chargerById = new Map(target.chargers.map((c) => [c.id, c]));

  const nextReservations = params.reservations.map((r) => {
    if (r.stationId !== target.id) return r;
    const ch = chargerById.get(r.chargerId);
    return {
      ...r,
      stationNameSnapshot: r.stationNameSnapshot ?? target.name,
      stationAddressSnapshot:
        r.stationAddressSnapshot ?? `${target.address}, ${target.city}`,
      chargerPortIdSnapshot: r.chargerPortIdSnapshot ?? ch?.portId,
      chargerBayCodeSnapshot: r.chargerBayCodeSnapshot ?? ch?.bayCode,
      pricePerKwhSnapshot:
        r.pricePerKwhSnapshot ?? getEffectiveChargerPrice(ch, target),
    };
  });

  const nextSessions = params.sessions.map((s) => {
    if (s.stationId !== target.id) return s;
    const ch = chargerById.get(s.chargerId);
    return {
      ...s,
      stationNameSnapshot: s.stationNameSnapshot ?? target.name,
      chargerPortIdSnapshot: s.chargerPortIdSnapshot ?? ch?.portId,
      chargerBayCodeSnapshot: s.chargerBayCodeSnapshot ?? ch?.bayCode,
      pricePerKwhSnapshot:
        s.pricePerKwhSnapshot ?? getEffectiveChargerPrice(ch, target),
    };
  });

  const nextFlags = params.chargerFlags.map((f) => {
    if (f.stationId !== target.id) return f;
    const ch = chargerById.get(f.chargerId);
    return {
      ...f,
      stationNameSnapshot: f.stationNameSnapshot ?? target.name,
      chargerPortIdSnapshot: f.chargerPortIdSnapshot ?? ch?.portId,
      chargerBayCodeSnapshot: f.chargerBayCodeSnapshot ?? ch?.bayCode,
      resolved: true,
      resolvedAt: f.resolvedAt ?? new Date().toISOString(),
      maintenanceNote: f.resolved
        ? f.maintenanceNote
        : `${f.maintenanceNote} (Archived when station was deleted)`,
    };
  });

  const nextStations = params.stations.filter((s) => s.id !== target.id);

  const commit = commitEntityChangeWithHistory({
    storageKey: STORAGE_KEYS.STATIONS,
    previousEntitySnapshot: params.stations,
    nextEntitySnapshot: nextStations,
    existingHistory: params.historicalRecords,
    storage: params.storage,
    simulateHistoryWriteFailure: params.simulateHistoryWriteFailure,
    recordInput: {
      entityType: 'station',
      entityId: target.id,
      entityLabel: target.name,
      action: 'delete',
      previousValues: {
        name: target.name,
        address: target.address,
        city: target.city,
        operatingHours: target.operatingHours,
        removedChargerPorts: target.chargers.map((c) => c.portId),
      },
      newValues: null,
      source: 'admin_ui',
      actorId: params.actor.id,
      actorName: params.actor.fullName,
      note: `Deleted station and ${target.chargers.length} associated charger port(s); historical reservations and charging sessions preserved.`,
    },
  });

  if (!commit.ok) {
    return { ok: false, error: commit.error };
  }

  return {
    ok: true,
    stations: nextStations,
    reservations: nextReservations,
    sessions: nextSessions,
    chargerFlags: nextFlags,
    historicalRecords: commit.historyRecords,
  };
}

// --- UC17: Charger Management ---

export interface ChargerMutationInput {
  portId: string;
  bayCode: string;
  connectorType: ConnectorType;
  chargingType: ChargingCurrentType;
  maxPowerKw: number;
  pricePerKwh: number;
  status?: ChargerStatus;
}

export function validateChargerInput(params: {
  input: ChargerMutationInput;
  stations: Station[];
  excludeChargerId?: string;
}): string | null {
  const { input, stations, excludeChargerId } = params;
  const normalizedPortId = input.portId.trim().toUpperCase();
  if (!normalizedPortId || !/^[A-Z0-9_-]{2,24}$/.test(normalizedPortId)) {
    return 'Port ID must be 2–24 characters (letters, numbers, hyphens, or underscores).';
  }

  const duplicate = stations.some((st) =>
    st.chargers.some(
      (ch) =>
        ch.id !== excludeChargerId &&
        ch.portId.trim().toUpperCase() === normalizedPortId
    )
  );
  if (duplicate) {
    return `Port ID "${normalizedPortId}" already exists. Choose a unique Port ID.`;
  }

  if (!Object.values(ConnectorType).includes(input.connectorType)) {
    return 'Select a valid connector type.';
  }
  if (!Object.values(ChargingCurrentType).includes(input.chargingType)) {
    return 'Select AC or DC charging type.';
  }
  if (
    !Number.isFinite(input.maxPowerKw) ||
    input.maxPowerKw <= 0 ||
    input.maxPowerKw > 1000
  ) {
    return 'Maximum power must be greater than 0 kW and at most 1000 kW.';
  }
  if (
    !Number.isFinite(input.pricePerKwh) ||
    input.pricePerKwh <= 0 ||
    input.pricePerKwh > 20
  ) {
    return 'Price per kWh must be greater than $0.00 and at most $20.00.';
  }
  if (
    input.status &&
    input.status !== ChargerStatus.AVAILABLE &&
    input.status !== ChargerStatus.OUT_OF_SERVICE &&
    !excludeChargerId
  ) {
    return 'Initial operational status for a new charger must be Available or Out of Service.';
  }
  return null;
}

export function addChargerOperation(params: {
  stationId: string;
  stations: Station[];
  historicalRecords: HistoricalRecord[];
  input: ChargerMutationInput;
  actor: { id: string; fullName: string };
  storage?: StorageAdapter | null;
  simulateHistoryWriteFailure?: boolean;
}): OperationResult<Charger> {
  const station = params.stations.find((s) => s.id === params.stationId);
  if (!station) {
    return { ok: false, error: 'Target station not found.' };
  }

  const err = validateChargerInput({
    input: params.input,
    stations: params.stations,
  });
  if (err) return { ok: false, error: err };

  const nowIso = new Date().toISOString();
  const normalizedPortId = params.input.portId.trim().toUpperCase();
  const initialStatus = params.input.status ?? ChargerStatus.AVAILABLE;

  const newCharger: Charger = {
    id: `chg-${Date.now()}-${Math.floor(100 + Math.random() * 900)}`,
    portId: normalizedPortId,
    stationId: station.id,
    bayCode: params.input.bayCode.trim() || normalizedPortId,
    connectorType: params.input.connectorType,
    chargingType: params.input.chargingType,
    maxPowerKw: Number(params.input.maxPowerKw),
    pricePerKwh: Number(params.input.pricePerKwh.toFixed(2)),
    status: initialStatus,
    isFlagged: false,
    hasBlockingFault: false,
    lastTelemetryAt: nowIso,
    lastStatusChangedAt: nowIso,
    lastStatusSource: `Admin: ${params.actor.fullName}`,
    iotOnline: initialStatus !== ChargerStatus.OUT_OF_SERVICE,
    isDemoSeed: false,
  };

  const nextStations = params.stations.map((st) => {
    if (st.id !== station.id) return st;
    const nextChargers = [...st.chargers, newCharger];
    const minRate = Math.min(...nextChargers.map((c) => c.pricePerKwh));
    return {
      ...st,
      pricePerKwh: minRate,
      chargers: nextChargers,
      updatedAt: nowIso,
    };
  });

  const commit = commitEntityChangeWithHistory({
    storageKey: STORAGE_KEYS.STATIONS,
    previousEntitySnapshot: params.stations,
    nextEntitySnapshot: nextStations,
    existingHistory: params.historicalRecords,
    storage: params.storage,
    simulateHistoryWriteFailure: params.simulateHistoryWriteFailure,
    recordInput: {
      entityType: 'charger',
      entityId: newCharger.id,
      entityLabel: `${station.name} · ${newCharger.portId}`,
      action: 'create',
      previousValues: null,
      newValues: {
        portId: newCharger.portId,
        bayCode: newCharger.bayCode,
        connectorType: newCharger.connectorType,
        chargingType: newCharger.chargingType,
        maxPowerKw: newCharger.maxPowerKw,
        pricePerKwh: newCharger.pricePerKwh,
        status: newCharger.status,
      },
      source: 'admin_ui',
      actorId: params.actor.id,
      actorName: params.actor.fullName,
    },
  });

  if (!commit.ok) {
    return { ok: false, error: commit.error };
  }

  return {
    ok: true,
    data: newCharger,
    stations: nextStations,
    historicalRecords: commit.historyRecords,
  };
}

export function updateChargerOperation(params: {
  stationId: string;
  chargerId: string;
  stations: Station[];
  historicalRecords: HistoricalRecord[];
  input: ChargerMutationInput;
  actor: { id: string; fullName: string };
  storage?: StorageAdapter | null;
  simulateHistoryWriteFailure?: boolean;
}): OperationResult<Charger> {
  const station = params.stations.find((s) => s.id === params.stationId);
  const existing = station?.chargers.find((c) => c.id === params.chargerId);
  if (!station || !existing) {
    return { ok: false, error: 'Station or charger port not found.' };
  }

  const err = validateChargerInput({
    input: params.input,
    stations: params.stations,
    excludeChargerId: existing.id,
  });
  if (err) return { ok: false, error: err };

  const normalizedPortId = params.input.portId.trim().toUpperCase();
  const updatedCharger: Charger = {
    ...existing,
    portId: normalizedPortId,
    bayCode: params.input.bayCode.trim() || normalizedPortId,
    connectorType: params.input.connectorType,
    chargingType: params.input.chargingType,
    maxPowerKw: Number(params.input.maxPowerKw),
    pricePerKwh: Number(params.input.pricePerKwh.toFixed(2)),
  };

  const nextStations = params.stations.map((st) => {
    if (st.id !== station.id) return st;
    const nextChargers = st.chargers.map((ch) =>
      ch.id === existing.id ? updatedCharger : ch
    );
    const minRate = Math.min(...nextChargers.map((c) => c.pricePerKwh));
    return {
      ...st,
      pricePerKwh: minRate,
      chargers: nextChargers,
      updatedAt: new Date().toISOString(),
    };
  });

  const commit = commitEntityChangeWithHistory({
    storageKey: STORAGE_KEYS.STATIONS,
    previousEntitySnapshot: params.stations,
    nextEntitySnapshot: nextStations,
    existingHistory: params.historicalRecords,
    storage: params.storage,
    simulateHistoryWriteFailure: params.simulateHistoryWriteFailure,
    recordInput: {
      entityType: 'charger',
      entityId: existing.id,
      entityLabel: `${station.name} · ${updatedCharger.portId}`,
      action: 'update',
      previousValues: {
        portId: existing.portId,
        bayCode: existing.bayCode,
        connectorType: existing.connectorType,
        chargingType: existing.chargingType,
        maxPowerKw: existing.maxPowerKw,
        pricePerKwh: existing.pricePerKwh,
      },
      newValues: {
        portId: updatedCharger.portId,
        bayCode: updatedCharger.bayCode,
        connectorType: updatedCharger.connectorType,
        chargingType: updatedCharger.chargingType,
        maxPowerKw: updatedCharger.maxPowerKw,
        pricePerKwh: updatedCharger.pricePerKwh,
      },
      source: 'admin_ui',
      actorId: params.actor.id,
      actorName: params.actor.fullName,
    },
  });

  if (!commit.ok) {
    return { ok: false, error: commit.error };
  }

  return {
    ok: true,
    data: updatedCharger,
    stations: nextStations,
    historicalRecords: commit.historyRecords,
  };
}

export function deleteChargerOperation(params: {
  stationId: string;
  chargerId: string;
  stations: Station[];
  reservations: Reservation[];
  sessions: ChargingSession[];
  chargerFlags: ChargerFlag[];
  historicalRecords: HistoricalRecord[];
  actor: { id: string; fullName: string };
  storage?: StorageAdapter | null;
  simulateHistoryWriteFailure?: boolean;
}): OperationResult {
  const station = params.stations.find((s) => s.id === params.stationId);
  const target = station?.chargers.find((c) => c.id === params.chargerId);
  if (!station || !target) {
    return { ok: false, error: 'Station or charger port not found.' };
  }

  const blockingRes = params.reservations.find(
    (r) =>
      r.chargerId === target.id &&
      (r.status === ReservationStatus.RESERVED ||
        r.status === ReservationStatus.ACTIVE)
  );
  if (blockingRes) {
    return {
      ok: false,
      error: `Cannot delete ${target.portId} while reservation ${blockingRes.confirmationCode} is active or upcoming.`,
    };
  }

  const blockingSession = params.sessions.find(
    (s) =>
      s.chargerId === target.id &&
      (s.status === SessionStatus.ACTIVE ||
        s.paymentStatus === SessionPaymentStatus.FAILED)
  );
  if (blockingSession) {
    return {
      ok: false,
      error: `Cannot delete ${target.portId} while a charging session or pending payment settlement is active.`,
    };
  }

  const nextReservations = params.reservations.map((r) =>
    r.chargerId === target.id
      ? {
          ...r,
          stationNameSnapshot: r.stationNameSnapshot ?? station.name,
          stationAddressSnapshot:
            r.stationAddressSnapshot ?? `${station.address}, ${station.city}`,
          chargerPortIdSnapshot: r.chargerPortIdSnapshot ?? target.portId,
          chargerBayCodeSnapshot: r.chargerBayCodeSnapshot ?? target.bayCode,
          pricePerKwhSnapshot: r.pricePerKwhSnapshot ?? target.pricePerKwh,
        }
      : r
  );

  const nextSessions = params.sessions.map((s) =>
    s.chargerId === target.id
      ? {
          ...s,
          stationNameSnapshot: s.stationNameSnapshot ?? station.name,
          chargerPortIdSnapshot: s.chargerPortIdSnapshot ?? target.portId,
          chargerBayCodeSnapshot: s.chargerBayCodeSnapshot ?? target.bayCode,
          pricePerKwhSnapshot: s.pricePerKwhSnapshot ?? target.pricePerKwh,
        }
      : s
  );

  const nextFlags = params.chargerFlags.map((f) =>
    f.chargerId === target.id
      ? {
          ...f,
          stationNameSnapshot: f.stationNameSnapshot ?? station.name,
          chargerPortIdSnapshot: f.chargerPortIdSnapshot ?? target.portId,
          chargerBayCodeSnapshot: f.chargerBayCodeSnapshot ?? target.bayCode,
          resolved: true,
          resolvedAt: f.resolvedAt ?? new Date().toISOString(),
          maintenanceNote: f.resolved
            ? f.maintenanceNote
            : `${f.maintenanceNote} (Archived on charger deletion)`,
        }
      : f
  );

  const nextStations = params.stations.map((st) => {
    if (st.id !== station.id) return st;
    const remaining = st.chargers.filter((c) => c.id !== target.id);
    const minRate =
      remaining.length > 0
        ? Math.min(...remaining.map((c) => c.pricePerKwh))
        : st.pricePerKwh;
    return {
      ...st,
      pricePerKwh: minRate,
      chargers: remaining,
      updatedAt: new Date().toISOString(),
    };
  });

  const commit = commitEntityChangeWithHistory({
    storageKey: STORAGE_KEYS.STATIONS,
    previousEntitySnapshot: params.stations,
    nextEntitySnapshot: nextStations,
    existingHistory: params.historicalRecords,
    storage: params.storage,
    simulateHistoryWriteFailure: params.simulateHistoryWriteFailure,
    recordInput: {
      entityType: 'charger',
      entityId: target.id,
      entityLabel: `${station.name} · ${target.portId}`,
      action: 'delete',
      previousValues: {
        portId: target.portId,
        bayCode: target.bayCode,
        connectorType: target.connectorType,
        chargingType: target.chargingType,
        maxPowerKw: target.maxPowerKw,
        pricePerKwh: target.pricePerKwh,
        status: target.status,
      },
      newValues: null,
      source: 'admin_ui',
      actorId: params.actor.id,
      actorName: params.actor.fullName,
      note: 'Deleted charger port; historical bookings and sessions preserved.',
    },
  });

  if (!commit.ok) {
    return { ok: false, error: commit.error };
  }

  return {
    ok: true,
    stations: nextStations,
    reservations: nextReservations,
    sessions: nextSessions,
    chargerFlags: nextFlags,
    historicalRecords: commit.historyRecords,
  };
}

// --- UC15, UC18: Update Charger Status ---

export function updateChargerStatusOperation(params: {
  stationId: string;
  chargerId: string;
  nextStatus: ChargerStatus;
  stations: Station[];
  reservations: Reservation[];
  sessions: ChargingSession[];
  chargerFlags: ChargerFlag[];
  historicalRecords: HistoricalRecord[];
  source: 'admin_ui' | 'simulated_iot';
  actor: { id: string; fullName: string };
  iotOnline?: boolean;
  storage?: StorageAdapter | null;
  simulateHistoryWriteFailure?: boolean;
  iotFailuresRemaining?: number;
  nowMs?: number;
}): OperationResult<Charger> {
  const {
    stationId,
    chargerId,
    nextStatus,
    stations,
    reservations,
    sessions,
    chargerFlags,
    historicalRecords,
    source,
    actor,
    iotOnline,
    storage,
    simulateHistoryWriteFailure = false,
    iotFailuresRemaining = 0,
    nowMs = Date.now(),
  } = params;

  const station = stations.find((s) => s.id === stationId);
  const existing = station?.chargers.find((c) => c.id === chargerId);
  if (!station || !existing) {
    return { ok: false, error: 'Station or charger port not found.' };
  }

  const activeSession = hasActiveSessionOnCharger(chargerId, sessions);
  const activeHold = hasImminentReservationHold(chargerId, reservations, nowMs);
  const unresolvedBlockingFlag = chargerFlags.some(
    (f) => f.chargerId === chargerId && !f.resolved && f.isBlockingFault
  );

  // Guard conflicting status transitions (UC18 / UC20)
  if (
    activeSession &&
    (nextStatus === ChargerStatus.AVAILABLE ||
      nextStatus === ChargerStatus.RESERVED)
  ) {
    return {
      ok: false,
      error: `Cannot set ${existing.portId} to ${nextStatus} while an active charging session is in progress.`,
    };
  }

  if (source === 'admin_ui' && activeSession && nextStatus !== ChargerStatus.OCCUPIED) {
    return {
      ok: false,
      error: `Cannot move ${existing.portId} out of Occupied while a charging session is active. End the session first.`,
    };
  }

  if (activeHold && nextStatus === ChargerStatus.AVAILABLE) {
    return {
      ok: false,
      error: `Cannot set ${existing.portId} to Available while an active reservation hold is in effect.`,
    };
  }

  if (
    unresolvedBlockingFlag &&
    nextStatus === ChargerStatus.AVAILABLE
  ) {
    return {
      ok: false,
      error: `Cannot restore ${existing.portId} to Available while an unresolved blocking safety fault exists.`,
    };
  }

  if (
    source === 'admin_ui' &&
    nextStatus === ChargerStatus.OCCUPIED &&
    !activeSession
  ) {
    return {
      ok: false,
      error: `Cannot manually set ${existing.portId} to Occupied without an active charging session.`,
    };
  }

  if (
    source === 'admin_ui' &&
    nextStatus === ChargerStatus.RESERVED &&
    !activeHold
  ) {
    return {
      ok: false,
      error: `Cannot manually set ${existing.portId} to Reserved without an active reservation hold.`,
    };
  }

  const nowIso = new Date(nowMs).toISOString();
  const sourceLabel =
    source === 'simulated_iot'
      ? 'Simulated IoT Service'
      : `Admin: ${actor.fullName}`;

  const updatedCharger: Charger = {
    ...existing,
    status: nextStatus,
    lastTelemetryAt: nowIso,
    lastStatusChangedAt: nowIso,
    lastStatusSource: sourceLabel,
    iotOnline: iotOnline ?? nextStatus !== ChargerStatus.OUT_OF_SERVICE,
  };

  const nextStations = stations.map((st) =>
    st.id !== stationId
      ? st
      : {
          ...st,
          chargers: st.chargers.map((ch) =>
            ch.id === chargerId ? updatedCharger : ch
          ),
        }
  );

  // Notify affected drivers if charger went Out of Service during a reservation
  let nextReservations = reservations;
  if (nextStatus === ChargerStatus.OUT_OF_SERVICE) {
    nextReservations = reservations.map((r) =>
      r.chargerId === chargerId && r.status === ReservationStatus.RESERVED
        ? {
            ...r,
            faultNotice:
              'This charger is currently Out of Service due to a hardware fault. You may cancel with $0 fee.',
          }
        : r
    );
  }

  const recordInput: CreateHistoricalRecordInput = {
    entityType: 'charger',
    entityId: existing.id,
    entityLabel: `${station.name} · ${existing.portId}`,
    action: 'status_change',
    previousValues: {
      status: existing.status,
      iotOnline: existing.iotOnline ?? true,
    },
    newValues: {
      status: updatedCharger.status,
      iotOnline: updatedCharger.iotOnline ?? true,
    },
    source,
    actorId: actor.id,
    actorName: actor.fullName,
    timestamp: nowIso,
  };

  if (source === 'simulated_iot') {
    const iotCommit = commitSimulatedIoTChangeWithRetry({
      storageKey: STORAGE_KEYS.STATIONS,
      previousEntitySnapshot: stations,
      nextEntitySnapshot: nextStations,
      existingHistory: historicalRecords,
      recordInput,
      storage,
      failuresRemaining: iotFailuresRemaining,
    });

    if (!iotCommit.ok) {
      return {
        ok: false,
        stations, // Unchanged!
        historicalRecords: iotCommit.historyRecords,
        error: iotCommit.error,
      };
    }

    return {
      ok: true,
      data: updatedCharger,
      stations: nextStations,
      reservations: nextReservations,
      historicalRecords: iotCommit.historyRecords,
      warning: iotCommit.retried
        ? 'Simulated IoT status change succeeded after 1 automatic retry.'
        : undefined,
    };
  }

  const commit = commitEntityChangeWithHistory({
    storageKey: STORAGE_KEYS.STATIONS,
    previousEntitySnapshot: stations,
    nextEntitySnapshot: nextStations,
    existingHistory: historicalRecords,
    recordInput,
    storage,
    simulateHistoryWriteFailure,
  });

  if (!commit.ok) {
    return { ok: false, error: commit.error };
  }

  return {
    ok: true,
    data: updatedCharger,
    stations: nextStations,
    reservations: nextReservations,
    historicalRecords: commit.historyRecords,
  };
}

// --- UC19: User Account Management ---

/**
 * Authorization boundary placeholder for next iteration's Supabase Edge Function / RLS.
 * Note: Changing roles in local preview state does NOT enforce backend security.
 */
export function verifyLocalAdminActionGuard(
  actor: UserAccount | null
): string | null {
  if (!actor) return 'Authentication session required.';
  if (actor.role !== UserRole.ADMIN) {
    return 'Administrator role required for account management actions.';
  }
  if (actor.status !== AccountStatus.ACTIVE) {
    return 'Suspended administrator accounts cannot perform management actions.';
  }
  return null;
}

export function toggleUserStatusOperation(params: {
  targetUserId: string;
  users: UserAccount[];
  actor: UserAccount | null;
  historicalRecords: HistoricalRecord[];
  storage?: StorageAdapter | null;
  simulateHistoryWriteFailure?: boolean;
}): OperationResult<UserAccount> {
  const authErr = verifyLocalAdminActionGuard(params.actor);
  if (authErr || !params.actor) {
    return { ok: false, error: authErr ?? 'Unauthorized' };
  }

  const target = params.users.find((u) => u.id === params.targetUserId);
  if (!target) {
    return { ok: false, error: 'User account not found.' };
  }

  if (target.id === params.actor.id) {
    return {
      ok: false,
      error: 'Administrators cannot suspend or deactivate their own current account.',
    };
  }

  const nextStatus =
    target.status === AccountStatus.ACTIVE
      ? AccountStatus.SUSPENDED
      : AccountStatus.ACTIVE;

  const activeAdminCount = params.users.filter(
    (u) => u.role === UserRole.ADMIN && u.status === AccountStatus.ACTIVE
  ).length;

  if (
    target.role === UserRole.ADMIN &&
    target.status === AccountStatus.ACTIVE &&
    nextStatus === AccountStatus.SUSPENDED &&
    activeAdminCount <= 1
  ) {
    return {
      ok: false,
      error: 'Cannot suspend the last active System Administrator.',
    };
  }

  const updatedUser: UserAccount = { ...target, status: nextStatus };
  const nextUsers = params.users.map((u) =>
    u.id === target.id ? updatedUser : u
  );

  const commit = commitEntityChangeWithHistory({
    storageKey: STORAGE_KEYS.USERS,
    previousEntitySnapshot: params.users,
    nextEntitySnapshot: nextUsers,
    existingHistory: params.historicalRecords,
    storage: params.storage,
    simulateHistoryWriteFailure: params.simulateHistoryWriteFailure,
    recordInput: {
      entityType: 'user',
      entityId: target.id,
      entityLabel: `${target.fullName} (${target.email})`,
      action: 'account_status_change',
      previousValues: { status: target.status },
      newValues: { status: nextStatus },
      source: 'admin_ui',
      actorId: params.actor.id,
      actorName: params.actor.fullName,
      note:
        nextStatus === AccountStatus.SUSPENDED
          ? 'Account suspended by System Admin.'
          : 'Account reactivated by System Admin.',
    },
  });

  if (!commit.ok) {
    return { ok: false, error: commit.error };
  }

  return {
    ok: true,
    data: updatedUser,
    users: nextUsers,
    historicalRecords: commit.historyRecords,
  };
}

export function updateUserRoleOperation(params: {
  targetUserId: string;
  nextRole: UserRole;
  users: UserAccount[];
  actor: UserAccount | null;
  historicalRecords: HistoricalRecord[];
  storage?: StorageAdapter | null;
  simulateHistoryWriteFailure?: boolean;
}): OperationResult<UserAccount> {
  const authErr = verifyLocalAdminActionGuard(params.actor);
  if (authErr || !params.actor) {
    return { ok: false, error: authErr ?? 'Unauthorized' };
  }

  const target = params.users.find((u) => u.id === params.targetUserId);
  if (!target) {
    return { ok: false, error: 'User account not found.' };
  }

  if (target.role === params.nextRole) {
    return { ok: true, data: target, users: params.users, historicalRecords: params.historicalRecords };
  }

  const activeAdminCount = params.users.filter(
    (u) => u.role === UserRole.ADMIN && u.status === AccountStatus.ACTIVE
  ).length;

  if (
    target.role === UserRole.ADMIN &&
    target.status === AccountStatus.ACTIVE &&
    params.nextRole !== UserRole.ADMIN &&
    activeAdminCount <= 1
  ) {
    return {
      ok: false,
      error: 'Cannot remove the last active System Administrator role.',
    };
  }

  const updatedUser: UserAccount = { ...target, role: params.nextRole };
  const nextUsers = params.users.map((u) =>
    u.id === target.id ? updatedUser : u
  );

  const commit = commitEntityChangeWithHistory({
    storageKey: STORAGE_KEYS.USERS,
    previousEntitySnapshot: params.users,
    nextEntitySnapshot: nextUsers,
    existingHistory: params.historicalRecords,
    storage: params.storage,
    simulateHistoryWriteFailure: params.simulateHistoryWriteFailure,
    recordInput: {
      entityType: 'user',
      entityId: target.id,
      entityLabel: `${target.fullName} (${target.email})`,
      action: 'role_change',
      previousValues: { role: target.role },
      newValues: { role: params.nextRole },
      source: 'admin_ui',
      actorId: params.actor.id,
      actorName: params.actor.fullName,
      note: 'Demo preview role updated; real access control requires server-side authorization.',
    },
  });

  if (!commit.ok) {
    return { ok: false, error: commit.error };
  }

  return {
    ok: true,
    data: updatedUser,
    users: nextUsers,
    historicalRecords: commit.historyRecords,
  };
}

// --- UC20: Flagged & Out-of-Service Resolution ---

export function resolveFlagAndRestoreOperation(params: {
  flagId: string;
  stations: Station[];
  reservations: Reservation[];
  sessions: ChargingSession[];
  chargerFlags: ChargerFlag[];
  historicalRecords: HistoricalRecord[];
  actor: { id: string; fullName: string };
  storage?: StorageAdapter | null;
  nowMs?: number;
}): OperationResult {
  const targetFlag = params.chargerFlags.find((f) => f.id === params.flagId);
  if (!targetFlag) {
    return { ok: false, error: 'Flag incident not found.' };
  }

  const nowIso = new Date(params.nowMs ?? Date.now()).toISOString();
  const nextFlags = params.chargerFlags.map((f) =>
    f.id === params.flagId
      ? {
          ...f,
          resolved: true,
          resolvedAt: nowIso,
          maintenanceNote:
            f.maintenanceNote || 'Inspected and resolved by System Admin.',
        }
      : f
  );

  const remainingOpenFlagsForCharger = nextFlags.filter(
    (f) => f.chargerId === targetFlag.chargerId && !f.resolved
  );
  const stillFlagged = remainingOpenFlagsForCharger.length > 0;
  const stillBlocking = remainingOpenFlagsForCharger.some(
    (f) => f.isBlockingFault
  );

  const activeSession = hasActiveSessionOnCharger(
    targetFlag.chargerId,
    params.sessions
  );
  const activeHold = hasImminentReservationHold(
    targetFlag.chargerId,
    params.reservations,
    params.nowMs
  );

  const station = params.stations.find((s) => s.id === targetFlag.stationId);
  const charger = station?.chargers.find((c) => c.id === targetFlag.chargerId);

  let restoredStatus = charger?.status ?? ChargerStatus.AVAILABLE;
  let warning: string | undefined;

  if (stillBlocking) {
    restoredStatus =
      charger?.status === ChargerStatus.OUT_OF_SERVICE
        ? ChargerStatus.OUT_OF_SERVICE
        : charger?.status ?? ChargerStatus.OUT_OF_SERVICE;
    warning =
      'Issue marked resolved, but another unresolved blocking safety fault keeps this charger unavailable.';
  } else if (activeSession) {
    restoredStatus = ChargerStatus.OCCUPIED;
    warning =
      'Flag resolved. Charger remains Occupied because an active charging session is in progress.';
  } else if (activeHold) {
    restoredStatus = ChargerStatus.RESERVED;
    warning =
      'Flag resolved. Charger restored to Reserved due to an active reservation hold.';
  } else {
    restoredStatus = ChargerStatus.AVAILABLE;
  }

  const nextStations = params.stations.map((st) =>
    st.id !== targetFlag.stationId
      ? st
      : {
          ...st,
          chargers: st.chargers.map((ch) =>
            ch.id === targetFlag.chargerId
              ? {
                  ...ch,
                  isFlagged: stillFlagged,
                  hasBlockingFault: stillBlocking,
                  status: restoredStatus,
                  iotOnline: restoredStatus !== ChargerStatus.OUT_OF_SERVICE,
                  lastTelemetryAt: nowIso,
                  lastStatusChangedAt: nowIso,
                  lastStatusSource: `Admin: ${params.actor.fullName}`,
                }
              : ch
          ),
        }
  );

  const nextReservations =
    !stillBlocking && restoredStatus !== ChargerStatus.OUT_OF_SERVICE
      ? params.reservations.map((r) =>
          r.chargerId === targetFlag.chargerId &&
          r.status === ReservationStatus.RESERVED
            ? { ...r, faultNotice: undefined }
            : r
        )
      : params.reservations;

  const commit = commitEntityChangeWithHistory({
    storageKey: STORAGE_KEYS.STATIONS,
    previousEntitySnapshot: params.stations,
    nextEntitySnapshot: nextStations,
    existingHistory: params.historicalRecords,
    storage: params.storage,
    recordInput: {
      entityType: 'charger',
      entityId: targetFlag.chargerId,
      entityLabel: `${station?.name ?? targetFlag.stationNameSnapshot ?? 'Station'} · ${charger?.portId ?? targetFlag.chargerPortIdSnapshot ?? targetFlag.chargerId}`,
      action: 'flag_resolved',
      previousValues: {
        status: charger?.status ?? 'unknown',
        isFlagged: charger?.isFlagged ?? true,
        hasBlockingFault: charger?.hasBlockingFault ?? false,
      },
      newValues: {
        status: restoredStatus,
        isFlagged: stillFlagged,
        hasBlockingFault: stillBlocking,
      },
      source: 'admin_ui',
      actorId: params.actor.id,
      actorName: params.actor.fullName,
      note: warning ?? `Resolved flag: ${targetFlag.reason}`,
    },
  });

  if (!commit.ok) {
    return { ok: false, error: commit.error };
  }

  return {
    ok: true,
    stations: nextStations,
    reservations: nextReservations,
    chargerFlags: nextFlags,
    historicalRecords: commit.historyRecords,
    warning,
  };
}
