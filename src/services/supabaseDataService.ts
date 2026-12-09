import type { SupabaseClient } from '@supabase/supabase-js';
import {
  SUPABASE_TABLES,
  supabase,
} from '../lib/supabase';
import {
  AccountStatus,
  Charger,
  ChargerFlag,
  ChargerStatus,
  ChargingCurrentType,
  ChargingSession,
  ConnectorType,
  HistoricalActionType,
  HistoricalEntityType,
  HistoricalRecord,
  HistoricalSourceType,
  PaymentMethod,
  PreAuthStatus,
  Reservation,
  ReservationStatus,
  SessionPaymentStatus,
  SessionStatus,
  SimulatedGatewayBehavior,
  Station,
  UserAccount,
  UserRole,
  Vehicle,
} from '../types/chargespot';
import {
  CHECK_IN_LATE_MS,
  ChargerMutationInput,
  HOLD_VISIBILITY_MS,
  StationMutationInput,
  validateStationInput,
} from './domainOperations';
import { probeSimulatedIoTStatus } from './simulatedIoT';

export interface DataResult<T = undefined> {
  ok: boolean;
  data?: T;
  error?: string;
  warning?: string;
  requiresReauth?: boolean;
}

export interface LoadedOperationalData {
  users: UserAccount[];
  stations: Station[];
  vehicles: Vehicle[];
  paymentMethods: PaymentMethod[];
  reservations: Reservation[];
  sessions: ChargingSession[];
  chargerFlags: ChargerFlag[];
  historicalRecords: HistoricalRecord[];
}

// --- Raw Database Row Types ---

interface DbProfileRow {
  id: string;
  email: string;
  full_name: string;
  phone: string | null;
  role: string;
  status: string;
  is_demo_seed?: boolean;
  created_at: string;
}

interface DbChargerRow {
  id: string;
  port_id: string;
  station_id: string;
  bay_code: string;
  connector_type: string;
  charging_type: string;
  max_power_kw: number | string;
  price_per_kwh: number | string;
  status: string;
  is_flagged: boolean;
  has_blocking_fault: boolean;
  last_telemetry_at: string;
  last_status_changed_at: string;
  last_status_source: string;
  iot_online: boolean;
  is_demo_seed?: boolean;
}

interface DbStationRow {
  id: string;
  name: string;
  address: string;
  city: string;
  distance_km: number | string;
  map_x: number | string;
  map_y: number | string;
  latitude: number | string;
  longitude: number | string;
  price_per_kwh: number | string;
  operating_hours: string;
  amenities: string[] | null;
  is_demo_seed?: boolean;
  created_at?: string;
  updated_at?: string;
  chargers?: DbChargerRow[];
}

interface DbVehicleRow {
  id: string;
  user_id: string;
  make: string;
  model: string;
  year: number | string;
  license_plate: string;
  connector_type: string;
  battery_capacity_kwh: number | string;
  is_default: boolean;
}

interface DbPaymentMethodRow {
  id: string;
  user_id: string;
  brand: string;
  last4: string;
  exp_month: number | string;
  exp_year: number | string;
  cardholder_name: string;
  simulated_token: string;
  is_default: boolean;
}

interface DbReservationRow {
  id: string;
  confirmation_code: string;
  user_id: string;
  station_id: string | null;
  charger_id: string | null;
  vehicle_id: string | null;
  payment_method_id: string | null;
  station_name_snapshot: string | null;
  station_address_snapshot: string | null;
  charger_port_id_snapshot: string | null;
  charger_bay_code_snapshot: string | null;
  price_per_kwh_snapshot: number | string | null;
  start_time: string;
  end_time: string;
  duration_minutes: number | string;
  estimated_cost: number | string;
  pre_authorized_amount: number | string;
  pre_auth_reference: string;
  pre_auth_status: string;
  status: string;
  fault_notice: string | null;
  is_demo_seed?: boolean;
  created_at: string;
  updated_at?: string;
}

interface DbChargingSessionRow {
  id: string;
  reservation_id: string | null;
  user_id: string;
  station_id: string | null;
  charger_id: string | null;
  vehicle_id: string | null;
  payment_method_id: string | null;
  station_name_snapshot: string | null;
  charger_port_id_snapshot: string | null;
  charger_bay_code_snapshot: string | null;
  price_per_kwh_snapshot: number | string | null;
  battery_capacity_kwh_snapshot?: number | string | null;
  started_at: string;
  ended_at: string | null;
  elapsed_seconds: number | string;
  energy_delivered_kwh: number | string | null;
  current_power_kw: number | string;
  peak_power_kw: number | string;
  starting_soc: number | string;
  current_soc: number | string;
  total_cost: number | string;
  payment_reference: string | null;
  payment_status: string;
  payment_error: string | null;
  status: string;
  simulated_notice: string;
  is_demo_seed?: boolean;
}

interface DbChargerFlagRow {
  id: string;
  charger_id: string | null;
  station_id: string | null;
  station_name_snapshot: string | null;
  charger_port_id_snapshot: string | null;
  charger_bay_code_snapshot: string | null;
  reported_by_user_id: string | null;
  reported_by_name: string;
  reason: string;
  maintenance_note: string;
  is_blocking_fault: boolean;
  resolved: boolean;
  created_at: string;
  resolved_at: string | null;
  is_demo_seed?: boolean;
}

interface DbHistoricalRecordRow {
  id: string;
  entity_type: string;
  entity_id: string;
  entity_label: string;
  action: string;
  previous_values: Record<string, unknown> | null;
  new_values: Record<string, unknown> | null;
  timestamp: string;
  source: string;
  actor_id: string;
  actor_name: string;
  note: string | null;
  retry_count: number | string;
  unresolved_failure: boolean;
}

// --- Mapping Helpers ---

function toNum(val: number | string | null | undefined, fallback = 0): number {
  if (val === null || val === undefined || val === '') return fallback;
  const parsed = Number(val);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function toNullableNum(val: number | string | null | undefined): number | null {
  if (val === null || val === undefined || val === '') return null;
  const parsed = Number(val);
  return Number.isFinite(parsed) ? parsed : null;
}

export interface SupabaseErrorLike {
  message?: string | null;
  code?: string | null;
  details?: string | null;
  hint?: string | null;
}

export interface SafeSupabaseErrorLog {
  operation: string;
  code: string | null;
  message: string | null;
  details: string | null;
  hint: string | null;
  hasSession?: boolean;
  hasUser?: boolean;
  refreshedSession?: boolean;
  retryAttempted?: boolean;
}

export function sanitizeSupabaseErrorForLog(
  operation: string,
  err: SupabaseErrorLike | null | undefined,
  meta?: {
    hasSession?: boolean;
    hasUser?: boolean;
    refreshedSession?: boolean;
    retryAttempted?: boolean;
  }
): SafeSupabaseErrorLog {
  return {
    operation,
    code: err?.code ?? null,
    message: err?.message ?? null,
    details: err?.details ?? null,
    hint: err?.hint ?? null,
    ...(meta?.hasSession !== undefined ? { hasSession: meta.hasSession } : {}),
    ...(meta?.hasUser !== undefined ? { hasUser: meta.hasUser } : {}),
    ...(meta?.refreshedSession !== undefined
      ? { refreshedSession: meta.refreshedSession }
      : {}),
    ...(meta?.retryAttempted !== undefined
      ? { retryAttempted: meta.retryAttempted }
      : {}),
  };
}

function logSafeSupabaseRpcError(
  operation: string,
  err: SupabaseErrorLike | null | undefined,
  meta?: {
    hasSession?: boolean;
    hasUser?: boolean;
    refreshedSession?: boolean;
    retryAttempted?: boolean;
  }
) {
  console.error(
    `[ChargeSpot Supabase RPC Error]`,
    sanitizeSupabaseErrorForLog(operation, err, meta)
  );
}

export function formatSupabaseError(
  err: SupabaseErrorLike | null | undefined,
  fallback: string
): string {
  if (!err) return fallback;
  if (err.code === '23505' && err.message?.includes('chargers_port_id_unique')) {
    return 'A charger with that Port ID already exists. Choose a unique Port ID.';
  }

  const message = err.message?.trim() || '';
  const details = err.details?.trim() || '';
  const hint = err.hint?.trim() || '';

  if (err.code === '42501') {
    const diagnosticParts = [
      message || 'Permission denied for database operation.',
      details ? `Details: ${details}` : '',
      hint ? `Hint: ${hint}` : '',
      '(code 42501)',
    ].filter(Boolean);
    return diagnosticParts.join(' ');
  }

  if (err.code === 'PGRST301') {
    return 'Your authenticated session has expired. Please sign in again to continue.';
  }

  if (message) {
    if (details && !message.includes(details) && err.code !== 'P0001') {
      return `${message} (${details})`;
    }
    return message;
  }

  if (details) return details;
  if (hint) return hint;
  return fallback;
}

function mapProfile(row: DbProfileRow): UserAccount {
  return {
    id: row.id,
    email: row.email,
    fullName: row.full_name,
    phone: row.phone ?? '',
    role: row.role === UserRole.ADMIN ? UserRole.ADMIN : UserRole.DRIVER,
    status:
      row.status === AccountStatus.SUSPENDED
        ? AccountStatus.SUSPENDED
        : AccountStatus.ACTIVE,
    createdAt: row.created_at,
    ...(row.is_demo_seed ? { isDemoSeed: true } : {}),
  };
}

function mapCharger(row: DbChargerRow): Charger {
  return {
    id: row.id,
    portId: row.port_id,
    stationId: row.station_id,
    bayCode: row.bay_code,
    connectorType: row.connector_type as ConnectorType,
    chargingType: row.charging_type as ChargingCurrentType,
    maxPowerKw: toNum(row.max_power_kw),
    pricePerKwh: toNum(row.price_per_kwh, 0.4),
    status: row.status as ChargerStatus,
    isFlagged: Boolean(row.is_flagged),
    hasBlockingFault: Boolean(row.has_blocking_fault),
    lastTelemetryAt: row.last_telemetry_at,
    lastStatusChangedAt: row.last_status_changed_at,
    lastStatusSource: row.last_status_source,
    iotOnline: Boolean(row.iot_online),
    ...(row.is_demo_seed ? { isDemoSeed: true } : {}),
  };
}

function mapStation(row: DbStationRow, chargers?: Charger[]): Station {
  const mappedChargers =
    chargers ??
    (row.chargers ? row.chargers.map(mapCharger) : []).sort((a, b) =>
      a.portId.localeCompare(b.portId)
    );

  return {
    id: row.id,
    name: row.name,
    address: row.address,
    city: row.city,
    distanceKm: toNum(row.distance_km),
    mapX: toNum(row.map_x, 50),
    mapY: toNum(row.map_y, 50),
    latitude: toNum(row.latitude),
    longitude: toNum(row.longitude),
    pricePerKwh: toNum(row.price_per_kwh, 0.4),
    operatingHours: row.operating_hours,
    amenities: Array.isArray(row.amenities) ? row.amenities : [],
    chargers: mappedChargers,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.is_demo_seed ? { isDemoSeed: true } : {}),
  };
}

function mapVehicle(row: DbVehicleRow): Vehicle {
  return {
    id: row.id,
    userId: row.user_id,
    make: row.make,
    model: row.model,
    year: toNum(row.year, 2025),
    licensePlate: row.license_plate,
    connectorType: row.connector_type as ConnectorType,
    batteryCapacityKwh: toNum(row.battery_capacity_kwh, 75),
    isDefault: Boolean(row.is_default),
  };
}

function mapPaymentMethod(row: DbPaymentMethodRow): PaymentMethod {
  return {
    id: row.id,
    userId: row.user_id,
    brand: row.brand,
    last4: row.last4,
    expMonth: toNum(row.exp_month, 12),
    expYear: toNum(row.exp_year, 2028),
    cardholderName: row.cardholder_name,
    simulatedToken: row.simulated_token,
    isDefault: Boolean(row.is_default),
  };
}

function mapReservation(row: DbReservationRow): Reservation {
  return {
    id: row.id,
    confirmationCode: row.confirmation_code,
    userId: row.user_id,
    stationId: row.station_id ?? '',
    chargerId: row.charger_id ?? '',
    vehicleId: row.vehicle_id ?? '',
    paymentMethodId: row.payment_method_id ?? '',
    stationNameSnapshot: row.station_name_snapshot ?? undefined,
    stationAddressSnapshot: row.station_address_snapshot ?? undefined,
    chargerPortIdSnapshot: row.charger_port_id_snapshot ?? undefined,
    chargerBayCodeSnapshot: row.charger_bay_code_snapshot ?? undefined,
    pricePerKwhSnapshot:
      row.price_per_kwh_snapshot != null
        ? toNum(row.price_per_kwh_snapshot)
        : undefined,
    startTime: row.start_time,
    endTime: row.end_time,
    durationMinutes: toNum(row.duration_minutes, 60),
    estimatedCost: toNum(row.estimated_cost),
    preAuthorizedAmount: toNum(row.pre_authorized_amount),
    preAuthReference: row.pre_auth_reference,
    preAuthStatus: row.pre_auth_status as PreAuthStatus,
    status: row.status as ReservationStatus,
    faultNotice: row.fault_notice ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.is_demo_seed ? { isDemoSeed: true } : {}),
  };
}

function mapSession(row: DbChargingSessionRow): ChargingSession {
  return {
    id: row.id,
    reservationId: row.reservation_id ?? undefined,
    userId: row.user_id,
    stationId: row.station_id ?? '',
    chargerId: row.charger_id ?? '',
    vehicleId: row.vehicle_id ?? '',
    paymentMethodId: row.payment_method_id ?? undefined,
    stationNameSnapshot: row.station_name_snapshot ?? undefined,
    chargerPortIdSnapshot: row.charger_port_id_snapshot ?? undefined,
    chargerBayCodeSnapshot: row.charger_bay_code_snapshot ?? undefined,
    pricePerKwhSnapshot:
      row.price_per_kwh_snapshot != null
        ? toNum(row.price_per_kwh_snapshot)
        : undefined,
    batteryCapacityKwhSnapshot:
      row.battery_capacity_kwh_snapshot != null
        ? toNum(row.battery_capacity_kwh_snapshot)
        : undefined,
    startedAt: row.started_at,
    endedAt: row.ended_at ?? undefined,
    elapsedSeconds: toNum(row.elapsed_seconds),
    energyDeliveredKwh: toNullableNum(row.energy_delivered_kwh),
    currentPowerKw: toNum(row.current_power_kw),
    peakPowerKw: toNum(row.peak_power_kw),
    startingSoc: toNum(row.starting_soc, 28),
    currentSoc: toNum(row.current_soc, 28),
    totalCost: toNum(row.total_cost),
    paymentReference: row.payment_reference ?? undefined,
    paymentStatus: row.payment_status as SessionPaymentStatus,
    paymentError: row.payment_error ?? undefined,
    status: row.status as SessionStatus,
    simulatedNotice: row.simulated_notice,
    ...(row.is_demo_seed ? { isDemoSeed: true } : {}),
  };
}

function mapChargerFlag(row: DbChargerFlagRow): ChargerFlag {
  return {
    id: row.id,
    chargerId: row.charger_id ?? '',
    stationId: row.station_id ?? '',
    stationNameSnapshot: row.station_name_snapshot ?? undefined,
    chargerPortIdSnapshot: row.charger_port_id_snapshot ?? undefined,
    chargerBayCodeSnapshot: row.charger_bay_code_snapshot ?? undefined,
    reportedByUserId: row.reported_by_user_id ?? '',
    reportedByName: row.reported_by_name,
    reason: row.reason,
    maintenanceNote: row.maintenance_note,
    isBlockingFault: Boolean(row.is_blocking_fault),
    resolved: Boolean(row.resolved),
    createdAt: row.created_at,
    resolvedAt: row.resolved_at ?? undefined,
    ...(row.is_demo_seed ? { isDemoSeed: true } : {}),
  };
}

function mapHistoricalRecord(row: DbHistoricalRecordRow): HistoricalRecord {
  return {
    id: row.id,
    entityType: row.entity_type as HistoricalEntityType,
    entityId: row.entity_id,
    entityLabel: row.entity_label,
    action: row.action as HistoricalActionType,
    previousValues: row.previous_values ?? null,
    newValues: row.new_values ?? null,
    timestamp: row.timestamp,
    source: row.source as HistoricalSourceType,
    actorId: row.actor_id,
    actorName: row.actor_name,
    note: row.note ?? undefined,
    retryCount: toNum(row.retry_count),
    unresolvedFailure: Boolean(row.unresolved_failure),
  };
}

function requireClient(): SupabaseClient {
  if (!supabase) {
    throw new Error('Supabase client is not configured.');
  }
  return supabase;
}

const SESSION_EXPIRY_LEEWAY_MS = 30_000;

export interface SessionVerificationResult {
  ok: boolean;
  userId?: string;
  error?: string;
  requiresReauth?: boolean;
  hasSession: boolean;
  hasUser: boolean;
  refreshedSession: boolean;
}

function isSessionTokenUsable(
  session: {
    access_token?: string | null;
    expires_at?: number | null;
    user?: { id?: string | null } | null;
  } | null
): boolean {
  if (!session?.access_token || !session.user?.id) {
    return false;
  }
  if (typeof session.expires_at === 'number') {
    return session.expires_at * 1000 > Date.now() + SESSION_EXPIRY_LEEWAY_MS;
  }
  return true;
}

export async function ensureAuthenticatedSession(
  client: Pick<SupabaseClient, 'auth'>
): Promise<SessionVerificationResult> {
  const { data: sessionData, error: sessionError } =
    await client.auth.getSession();
  const initialSession = sessionData?.session ?? null;

  if (!sessionError && isSessionTokenUsable(initialSession)) {
    return {
      ok: true,
      userId: initialSession!.user.id,
      hasSession: true,
      hasUser: true,
      refreshedSession: false,
    };
  }

  // Attempt one session refresh if missing, expired, or nearing expiry so
  // supabase-js never falls back to sending an unauthenticated anon header.
  const { data: refreshedData, error: refreshError } =
    await client.auth.refreshSession();
  const refreshedSession = refreshedData?.session ?? null;

  if (
    !refreshError &&
    refreshedSession?.access_token &&
    refreshedSession?.user?.id
  ) {
    return {
      ok: true,
      userId: refreshedSession.user.id,
      hasSession: true,
      hasUser: true,
      refreshedSession: true,
    };
  }

  logSafeSupabaseRpcError(
    'auth.session_check',
    refreshError || sessionError || {
      code: 'SESSION_REQUIRED',
      message: 'No valid authenticated Supabase session is active.',
      hint: 'Sign in again to obtain a valid authenticated session.',
    },
    {
      hasSession: Boolean(initialSession),
      hasUser: Boolean(initialSession?.user?.id),
      refreshedSession: false,
    }
  );

  return {
    ok: false,
    requiresReauth: true,
    error:
      'Your authenticated session is missing or has expired. Please sign in again to continue.',
    hasSession: Boolean(initialSession),
    hasUser: Boolean(initialSession?.user?.id),
    refreshedSession: false,
  };
}

function isAuthOrPermissionError(err: SupabaseErrorLike | null | undefined): boolean {
  if (!err) return false;
  if (err.code === '42501' || err.code === 'PGRST301') return true;
  const msg = (err.message ?? '').toLowerCase();
  return msg.includes('jwt expired') || msg.includes('permission denied');
}

export async function invokeAuthenticatedRpc<TRow>(
  client: Pick<SupabaseClient, 'auth' | 'rpc'>,
  rpcName: string,
  params: Record<string, unknown>,
  fallbackError: string
): Promise<DataResult<TRow>> {
  const authCheck = await ensureAuthenticatedSession(client);
  if (!authCheck.ok) {
    return {
      ok: false,
      error: authCheck.error ?? fallbackError,
      requiresReauth: true,
    };
  }

  let { data, error } = await client.rpc(rpcName, params);
  let retryAttempted = false;
  let refreshedSession = authCheck.refreshedSession;

  if (error && isAuthOrPermissionError(error)) {
    logSafeSupabaseRpcError(rpcName, error, {
      hasSession: authCheck.hasSession,
      hasUser: authCheck.hasUser,
      refreshedSession,
      retryAttempted: false,
    });

    const { data: refreshData, error: refreshError } =
      await client.auth.refreshSession();
    if (
      !refreshError &&
      refreshData?.session?.access_token &&
      refreshData?.session?.user?.id
    ) {
      retryAttempted = true;
      refreshedSession = true;
      const retryResult = await client.rpc(rpcName, params);
      data = retryResult.data;
      error = retryResult.error;
    }
  }

  if (error || data === null || data === undefined) {
    if (error) {
      logSafeSupabaseRpcError(rpcName, error, {
        hasSession: authCheck.hasSession,
        hasUser: authCheck.hasUser,
        refreshedSession,
        retryAttempted,
      });
    }
    return {
      ok: false,
      error: formatSupabaseError(error, fallbackError),
      requiresReauth: error?.code === 'PGRST301',
    };
  }

  return { ok: true, data: data as TRow };
}

// --- Full Operational State Loader ---

export async function sbReconcileExpiredReservations(): Promise<
  DataResult<{
    expiredNoShows: number;
    releasedChargers: number;
    reservedChargers: number;
    occupiedChargers: number;
  }>
> {
  try {
    const client = requireClient();
    const res = await invokeAuthenticatedRpc<Record<string, unknown>>(
      client,
      'reconcile_expired_reservations',
      {},
      'Failed to reconcile reservations.'
    );
    if (!res.ok || !res.data) {
      return {
        ok: false,
        error: res.error ?? 'Failed to reconcile reservations.',
        requiresReauth: res.requiresReauth,
      };
    }
    const payload = res.data;
    return {
      ok: true,
      data: {
        expiredNoShows: toNum(payload.expired_no_shows as number),
        releasedChargers: toNum(payload.released_chargers as number),
        reservedChargers: toNum(payload.reserved_chargers as number),
        occupiedChargers: toNum(payload.occupied_chargers as number),
      },
    };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error ? err.message : 'Failed to reconcile reservations.',
    };
  }
}

export async function loadOperationalDataFromSupabase(
  currentUser: UserAccount
): Promise<DataResult<LoadedOperationalData>> {
  try {
    const client = requireClient();

    // Run server-side reconciliation first when an authenticated session is active
    const authCheck = await ensureAuthenticatedSession(client);
    if (authCheck.ok) {
      await client.rpc('reconcile_expired_reservations');
    }

    const isAdmin = currentUser.role === UserRole.ADMIN;

    const [
      stationsRes,
      chargersRes,
      vehiclesRes,
      paymentsRes,
      reservationsRes,
      sessionsRes,
      flagsRes,
      profilesRes,
      historyRes,
    ] = await Promise.all([
      client
        .from(SUPABASE_TABLES.STATIONS)
        .select('*')
        .order('distance_km', { ascending: true })
        .order('name', { ascending: true }),
      client
        .from(SUPABASE_TABLES.CHARGERS)
        .select('*')
        .order('port_id', { ascending: true }),
      client
        .from(SUPABASE_TABLES.VEHICLES)
        .select('*')
        .order('is_default', { ascending: false })
        .order('created_at', { ascending: true }),
      client
        .from(SUPABASE_TABLES.PAYMENT_METHODS)
        .select('*')
        .order('is_default', { ascending: false })
        .order('created_at', { ascending: true }),
      client
        .from(SUPABASE_TABLES.RESERVATIONS)
        .select('*')
        .order('created_at', { ascending: false }),
      client
        .from(SUPABASE_TABLES.CHARGING_SESSIONS)
        .select('*')
        .order('started_at', { ascending: false }),
      client
        .from(SUPABASE_TABLES.CHARGER_FLAGS)
        .select('*')
        .order('created_at', { ascending: false }),
      isAdmin
        ? client
            .from(SUPABASE_TABLES.PROFILES)
            .select('id, email, full_name, phone, role, status, is_demo_seed, created_at')
            .order('created_at', { ascending: true })
        : Promise.resolve({ data: null, error: null }),
      isAdmin
        ? client
            .from(SUPABASE_TABLES.HISTORICAL_RECORDS)
            .select('*')
            .order('timestamp', { ascending: false })
            .limit(500)
        : Promise.resolve({ data: null, error: null }),
    ]);

    const firstError =
      stationsRes.error ||
      chargersRes.error ||
      vehiclesRes.error ||
      paymentsRes.error ||
      reservationsRes.error ||
      sessionsRes.error ||
      flagsRes.error ||
      profilesRes.error ||
      historyRes.error;

    if (firstError) {
      return {
        ok: false,
        error: formatSupabaseError(
          firstError,
          'Failed to load operational data from Supabase.'
        ),
      };
    }

    const chargersByStation = new Map<string, Charger[]>();
    for (const row of (chargersRes.data ?? []) as DbChargerRow[]) {
      const mapped = mapCharger(row);
      const list = chargersByStation.get(mapped.stationId) ?? [];
      list.push(mapped);
      chargersByStation.set(mapped.stationId, list);
    }

    const stations = ((stationsRes.data ?? []) as DbStationRow[]).map((row) =>
      mapStation(row, chargersByStation.get(row.id) ?? [])
    );

    const users = isAdmin
      ? ((profilesRes.data ?? []) as DbProfileRow[]).map(mapProfile)
      : [currentUser];

    const historicalRecords = isAdmin
      ? ((historyRes.data ?? []) as DbHistoricalRecordRow[]).map(
          mapHistoricalRecord
        )
      : [];

    const rawSessions = ((sessionsRes.data ?? []) as DbChargingSessionRow[]).map(
      mapSession
    );

    const sessions = authCheck.ok
      ? await Promise.all(
          rawSessions.map(async (session) => {
            if (
              session.userId === currentUser.id &&
              session.status === SessionStatus.ACTIVE &&
              !session.endedAt
            ) {
              const synced = await syncActiveSessionTelemetryWithClient(
                client,
                session.id
              );
              if (synced.ok && synced.data) {
                return synced.data;
              }
            }
            return session;
          })
        )
      : rawSessions;

    return {
      ok: true,
      data: {
        users,
        stations,
        vehicles: ((vehiclesRes.data ?? []) as DbVehicleRow[]).map(mapVehicle),
        paymentMethods: (
          (paymentsRes.data ?? []) as DbPaymentMethodRow[]
        ).map(mapPaymentMethod),
        reservations: (
          (reservationsRes.data ?? []) as DbReservationRow[]
        ).map(mapReservation),
        sessions,
        chargerFlags: ((flagsRes.data ?? []) as DbChargerFlagRow[]).map(
          mapChargerFlag
        ),
        historicalRecords,
      },
    };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : 'Unexpected error loading Supabase operational data.',
    };
  }
}

// --- Vehicles CRUD ---

export async function sbAddVehicle(
  userId: string,
  input: Omit<Vehicle, 'id' | 'userId'>,
  existingUserVehicleCount: number
): Promise<DataResult<Vehicle>> {
  try {
    const client = requireClient();
    const shouldBeDefault = input.isDefault || existingUserVehicleCount === 0;

    if (shouldBeDefault) {
      const { error: clearErr } = await client
        .from(SUPABASE_TABLES.VEHICLES)
        .update({ is_default: false })
        .eq('user_id', userId)
        .eq('is_default', true);
      if (clearErr) {
        return {
          ok: false,
          error: formatSupabaseError(clearErr, 'Failed to update default vehicle.'),
        };
      }
    }

    const { data, error } = await client
      .from(SUPABASE_TABLES.VEHICLES)
      .insert({
        user_id: userId,
        make: input.make.trim(),
        model: input.model.trim(),
        year: input.year,
        license_plate: input.licensePlate.trim().toUpperCase(),
        connector_type: input.connectorType,
        battery_capacity_kwh: input.batteryCapacityKwh,
        is_default: shouldBeDefault,
      })
      .select('*')
      .single();

    if (error || !data) {
      return {
        ok: false,
        error: formatSupabaseError(error, 'Failed to add vehicle.'),
      };
    }

    return { ok: true, data: mapVehicle(data as DbVehicleRow) };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to add vehicle.',
    };
  }
}

export async function sbUpdateVehicle(
  userId: string,
  vehicle: Vehicle
): Promise<DataResult<Vehicle>> {
  try {
    const client = requireClient();
    if (vehicle.isDefault) {
      const { error: clearErr } = await client
        .from(SUPABASE_TABLES.VEHICLES)
        .update({ is_default: false })
        .eq('user_id', userId)
        .eq('is_default', true)
        .neq('id', vehicle.id);
      if (clearErr) {
        return {
          ok: false,
          error: formatSupabaseError(clearErr, 'Failed to update default vehicle.'),
        };
      }
    }

    const { data, error } = await client
      .from(SUPABASE_TABLES.VEHICLES)
      .update({
        make: vehicle.make.trim(),
        model: vehicle.model.trim(),
        year: vehicle.year,
        license_plate: vehicle.licensePlate.trim().toUpperCase(),
        connector_type: vehicle.connectorType,
        battery_capacity_kwh: vehicle.batteryCapacityKwh,
        is_default: vehicle.isDefault,
      })
      .eq('id', vehicle.id)
      .eq('user_id', userId)
      .select('*')
      .single();

    if (error || !data) {
      return {
        ok: false,
        error: formatSupabaseError(error, 'Failed to update vehicle.'),
      };
    }

    return { ok: true, data: mapVehicle(data as DbVehicleRow) };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to update vehicle.',
    };
  }
}

export async function sbDeleteVehicle(
  userId: string,
  vehicleId: string
): Promise<DataResult> {
  try {
    const client = requireClient();
    const { data: deletedRow, error } = await client
      .from(SUPABASE_TABLES.VEHICLES)
      .delete()
      .eq('id', vehicleId)
      .eq('user_id', userId)
      .select('id, is_default')
      .single();

    if (error) {
      return {
        ok: false,
        error: formatSupabaseError(error, 'Failed to delete vehicle.'),
      };
    }

    if (deletedRow?.is_default) {
      const { data: nextRows } = await client
        .from(SUPABASE_TABLES.VEHICLES)
        .select('id')
        .eq('user_id', userId)
        .order('created_at', { ascending: true })
        .limit(1);

      if (nextRows && nextRows.length > 0) {
        await client
          .from(SUPABASE_TABLES.VEHICLES)
          .update({ is_default: true })
          .eq('id', nextRows[0].id);
      }
    }

    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to delete vehicle.',
    };
  }
}

export async function sbSetDefaultVehicle(
  userId: string,
  vehicleId: string
): Promise<DataResult> {
  try {
    const client = requireClient();
    const { error: clearErr } = await client
      .from(SUPABASE_TABLES.VEHICLES)
      .update({ is_default: false })
      .eq('user_id', userId)
      .eq('is_default', true);
    if (clearErr) {
      return {
        ok: false,
        error: formatSupabaseError(clearErr, 'Failed to update default vehicle.'),
      };
    }

    const { error } = await client
      .from(SUPABASE_TABLES.VEHICLES)
      .update({ is_default: true })
      .eq('id', vehicleId)
      .eq('user_id', userId);

    if (error) {
      return {
        ok: false,
        error: formatSupabaseError(error, 'Failed to set default vehicle.'),
      };
    }

    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to set default vehicle.',
    };
  }
}

// --- Payment Methods CRUD ---

export async function sbAddPaymentMethod(
  userId: string,
  input: Omit<PaymentMethod, 'id' | 'userId' | 'simulatedToken'>,
  existingUserMethodCount: number
): Promise<DataResult<PaymentMethod>> {
  try {
    const client = requireClient();
    const cleanLast4 = input.last4.replace(/\D/g, '').slice(-4);
    if (!/^\d{4}$/.test(cleanLast4)) {
      return { ok: false, error: 'Card last 4 digits must be exactly 4 numbers.' };
    }

    const shouldBeDefault = input.isDefault || existingUserMethodCount === 0;
    if (shouldBeDefault) {
      const { error: clearErr } = await client
        .from(SUPABASE_TABLES.PAYMENT_METHODS)
        .update({ is_default: false })
        .eq('user_id', userId)
        .eq('is_default', true);
      if (clearErr) {
        return {
          ok: false,
          error: formatSupabaseError(
            clearErr,
            'Failed to update default payment method.'
          ),
        };
      }
    }

    const simToken = `tok_sim_${input.brand.toLowerCase().replace(/\s+/g, '')}_${cleanLast4}_${crypto.randomUUID().slice(0, 8)}`;

    const { data, error } = await client
      .from(SUPABASE_TABLES.PAYMENT_METHODS)
      .insert({
        user_id: userId,
        brand: input.brand.trim(),
        last4: cleanLast4,
        exp_month: input.expMonth,
        exp_year: input.expYear,
        cardholder_name: input.cardholderName.trim(),
        simulated_token: simToken,
        is_default: shouldBeDefault,
      })
      .select('*')
      .single();

    if (error || !data) {
      return {
        ok: false,
        error: formatSupabaseError(error, 'Failed to add simulated payment method.'),
      };
    }

    return { ok: true, data: mapPaymentMethod(data as DbPaymentMethodRow) };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : 'Failed to add simulated payment method.',
    };
  }
}

export async function sbDeletePaymentMethod(
  userId: string,
  methodId: string
): Promise<DataResult> {
  try {
    const client = requireClient();
    const { data: deletedRow, error } = await client
      .from(SUPABASE_TABLES.PAYMENT_METHODS)
      .delete()
      .eq('id', methodId)
      .eq('user_id', userId)
      .select('id, is_default')
      .single();

    if (error) {
      return {
        ok: false,
        error: formatSupabaseError(error, 'Failed to remove payment method.'),
      };
    }

    if (deletedRow?.is_default) {
      const { data: nextRows } = await client
        .from(SUPABASE_TABLES.PAYMENT_METHODS)
        .select('id')
        .eq('user_id', userId)
        .order('created_at', { ascending: true })
        .limit(1);

      if (nextRows && nextRows.length > 0) {
        await client
          .from(SUPABASE_TABLES.PAYMENT_METHODS)
          .update({ is_default: true })
          .eq('id', nextRows[0].id);
      }
    }

    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error ? err.message : 'Failed to remove payment method.',
    };
  }
}

export async function sbSetDefaultPaymentMethod(
  userId: string,
  methodId: string
): Promise<DataResult> {
  try {
    const client = requireClient();
    const { error: clearErr } = await client
      .from(SUPABASE_TABLES.PAYMENT_METHODS)
      .update({ is_default: false })
      .eq('user_id', userId)
      .eq('is_default', true);
    if (clearErr) {
      return {
        ok: false,
        error: formatSupabaseError(
          clearErr,
          'Failed to update default payment method.'
        ),
      };
    }

    const { error } = await client
      .from(SUPABASE_TABLES.PAYMENT_METHODS)
      .update({ is_default: true })
      .eq('id', methodId)
      .eq('user_id', userId);

    if (error) {
      return {
        ok: false,
        error: formatSupabaseError(error, 'Failed to set default payment method.'),
      };
    }

    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : 'Failed to set default payment method.',
    };
  }
}

// --- Stations & Chargers CRUD (Admin) ---

export async function sbCreateStation(
  input: StationMutationInput
): Promise<DataResult<Station>> {
  const err = validateStationInput(input);
  if (err) return { ok: false, error: err };

  try {
    const client = requireClient();
    const mapX = Math.floor(20 + Math.random() * 60);
    const mapY = Math.floor(20 + Math.random() * 60);

    const { data, error } = await client
      .from(SUPABASE_TABLES.STATIONS)
      .insert({
        name: input.name.trim(),
        address: input.address.trim(),
        city: input.city.trim(),
        distance_km: Number(input.distanceKm.toFixed(2)),
        map_x: mapX,
        map_y: mapY,
        latitude: Number(input.latitude.toFixed(6)),
        longitude: Number(input.longitude.toFixed(6)),
        price_per_kwh: 0.4,
        operating_hours: input.operatingHours.trim(),
        amenities:
          input.amenities.length > 0 ? input.amenities : ['24/7 Access'],
        is_demo_seed: false,
      })
      .select('*')
      .single();

    if (error || !data) {
      return {
        ok: false,
        error: formatSupabaseError(error, 'Failed to create charging station.'),
      };
    }

    return { ok: true, data: mapStation(data as DbStationRow, []) };
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? e.message : 'Failed to create station.',
    };
  }
}

export async function sbUpdateStation(
  stationId: string,
  input: StationMutationInput
): Promise<DataResult<Station>> {
  const err = validateStationInput(input);
  if (err) return { ok: false, error: err };

  try {
    const client = requireClient();
    const { data, error } = await client
      .from(SUPABASE_TABLES.STATIONS)
      .update({
        name: input.name.trim(),
        address: input.address.trim(),
        city: input.city.trim(),
        distance_km: Number(input.distanceKm.toFixed(2)),
        latitude: Number(input.latitude.toFixed(6)),
        longitude: Number(input.longitude.toFixed(6)),
        operating_hours: input.operatingHours.trim(),
        ...(input.amenities.length > 0 ? { amenities: input.amenities } : {}),
      })
      .eq('id', stationId)
      .select('*')
      .single();

    if (error || !data) {
      return {
        ok: false,
        error: formatSupabaseError(error, 'Failed to update charging station.'),
      };
    }

    return { ok: true, data: mapStation(data as DbStationRow, []) };
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? e.message : 'Failed to update station.',
    };
  }
}

export async function sbDeleteStation(stationId: string): Promise<DataResult> {
  try {
    const client = requireClient();
    const { error } = await client
      .from(SUPABASE_TABLES.STATIONS)
      .delete()
      .eq('id', stationId);

    if (error) {
      return {
        ok: false,
        error: formatSupabaseError(error, 'Failed to delete charging station.'),
      };
    }

    return { ok: true };
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? e.message : 'Failed to delete station.',
    };
  }
}

export async function sbAddCharger(
  stationId: string,
  input: ChargerMutationInput,
  actorName: string
): Promise<DataResult<Charger>> {
  const normalizedPortId = input.portId.trim().toUpperCase();
  if (!normalizedPortId || !/^[A-Z0-9_-]{2,24}$/.test(normalizedPortId)) {
    return {
      ok: false,
      error:
        'Port ID must be 2–24 characters (letters, numbers, hyphens, or underscores).',
    };
  }

  const initialStatus = input.status ?? ChargerStatus.AVAILABLE;
  if (
    initialStatus !== ChargerStatus.AVAILABLE &&
    initialStatus !== ChargerStatus.OUT_OF_SERVICE
  ) {
    return {
      ok: false,
      error:
        'Initial operational status for a new charger must be Available or Out of Service.',
    };
  }

  try {
    const client = requireClient();
    const { data, error } = await client
      .from(SUPABASE_TABLES.CHARGERS)
      .insert({
        station_id: stationId,
        port_id: normalizedPortId,
        bay_code: input.bayCode.trim() || normalizedPortId,
        connector_type: input.connectorType,
        charging_type: input.chargingType,
        max_power_kw: Number(input.maxPowerKw),
        price_per_kwh: Number(input.pricePerKwh.toFixed(2)),
        status: initialStatus,
        is_flagged: false,
        has_blocking_fault: false,
        last_status_source: `Admin: ${actorName}`,
        iot_online: initialStatus !== ChargerStatus.OUT_OF_SERVICE,
        is_demo_seed: false,
      })
      .select('*')
      .single();

    if (error || !data) {
      return {
        ok: false,
        error: formatSupabaseError(error, 'Failed to register charger port.'),
      };
    }

    return { ok: true, data: mapCharger(data as DbChargerRow) };
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? e.message : 'Failed to register charger port.',
    };
  }
}

export async function sbUpdateCharger(
  chargerId: string,
  input: ChargerMutationInput
): Promise<DataResult<Charger>> {
  const normalizedPortId = input.portId.trim().toUpperCase();
  if (!normalizedPortId || !/^[A-Z0-9_-]{2,24}$/.test(normalizedPortId)) {
    return {
      ok: false,
      error:
        'Port ID must be 2–24 characters (letters, numbers, hyphens, or underscores).',
    };
  }

  try {
    const client = requireClient();
    const { data, error } = await client
      .from(SUPABASE_TABLES.CHARGERS)
      .update({
        port_id: normalizedPortId,
        bay_code: input.bayCode.trim() || normalizedPortId,
        connector_type: input.connectorType,
        charging_type: input.chargingType,
        max_power_kw: Number(input.maxPowerKw),
        price_per_kwh: Number(input.pricePerKwh.toFixed(2)),
      })
      .eq('id', chargerId)
      .select('*')
      .single();

    if (error || !data) {
      return {
        ok: false,
        error: formatSupabaseError(error, 'Failed to update charger port.'),
      };
    }

    return { ok: true, data: mapCharger(data as DbChargerRow) };
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? e.message : 'Failed to update charger port.',
    };
  }
}

export async function sbDeleteCharger(chargerId: string): Promise<DataResult> {
  try {
    const client = requireClient();
    const { error } = await client
      .from(SUPABASE_TABLES.CHARGERS)
      .delete()
      .eq('id', chargerId);

    if (error) {
      return {
        ok: false,
        error: formatSupabaseError(error, 'Failed to delete charger port.'),
      };
    }

    return { ok: true };
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? e.message : 'Failed to delete charger port.',
    };
  }
}

// --- Charger Status & Simulated IoT Sync ---

async function getChargerOperationalGuards(chargerId: string): Promise<{
  charger: DbChargerRow | null;
  activeSession: boolean;
  activeHold: boolean;
  unresolvedBlockingFault: boolean;
  unresolvedFlagCount: number;
  error?: string;
}> {
  const client = requireClient();
  const [chargerRes, sessionsRes, reservationsRes, flagsRes] = await Promise.all([
    client
      .from(SUPABASE_TABLES.CHARGERS)
      .select('*')
      .eq('id', chargerId)
      .single(),
    client
      .from(SUPABASE_TABLES.CHARGING_SESSIONS)
      .select('id')
      .eq('charger_id', chargerId)
      .eq('status', SessionStatus.ACTIVE)
      .limit(1),
    client
      .from(SUPABASE_TABLES.RESERVATIONS)
      .select('id, start_time')
      .eq('charger_id', chargerId)
      .eq('status', ReservationStatus.RESERVED),
    client
      .from(SUPABASE_TABLES.CHARGER_FLAGS)
      .select('id, is_blocking_fault')
      .eq('charger_id', chargerId)
      .eq('resolved', false),
  ]);

  if (chargerRes.error || !chargerRes.data) {
    return {
      charger: null,
      activeSession: false,
      activeHold: false,
      unresolvedBlockingFault: false,
      unresolvedFlagCount: 0,
      error: formatSupabaseError(chargerRes.error, 'Charger port not found.'),
    };
  }

  const nowMs = Date.now();
  const activeHold = (reservationsRes.data ?? []).some((r) => {
    const startMs = new Date(r.start_time as string).getTime();
    return (
      nowMs >= startMs - HOLD_VISIBILITY_MS &&
      nowMs <= startMs + CHECK_IN_LATE_MS
    );
  });

  const openFlags = flagsRes.data ?? [];

  return {
    charger: chargerRes.data as DbChargerRow,
    activeSession: (sessionsRes.data ?? []).length > 0,
    activeHold,
    unresolvedBlockingFault: openFlags.some((f) => Boolean(f.is_blocking_fault)),
    unresolvedFlagCount: openFlags.length,
  };
}

export async function sbUpdateChargerStatus(params: {
  chargerId: string;
  nextStatus: ChargerStatus;
  source: 'admin_ui' | 'simulated_iot';
  actorName: string;
  iotOnline?: boolean;
}): Promise<DataResult<Charger>> {
  try {
    const client = requireClient();
    const guards = await getChargerOperationalGuards(params.chargerId);
    if (!guards.charger) {
      return { ok: false, error: guards.error ?? 'Charger port not found.' };
    }

    const { charger, activeSession, activeHold, unresolvedBlockingFault } = guards;

    if (
      activeSession &&
      (params.nextStatus === ChargerStatus.AVAILABLE ||
        params.nextStatus === ChargerStatus.RESERVED)
    ) {
      return {
        ok: false,
        error: `Cannot set ${charger.port_id} to ${params.nextStatus} while an active charging session is in progress.`,
      };
    }

    if (
      params.source === 'admin_ui' &&
      activeSession &&
      params.nextStatus !== ChargerStatus.OCCUPIED
    ) {
      return {
        ok: false,
        error: `Cannot move ${charger.port_id} out of Occupied while a charging session is active. End the session first.`,
      };
    }

    if (activeHold && params.nextStatus === ChargerStatus.AVAILABLE) {
      return {
        ok: false,
        error: `Cannot set ${charger.port_id} to Available while an active reservation hold is in effect.`,
      };
    }

    if (
      unresolvedBlockingFault &&
      params.nextStatus === ChargerStatus.AVAILABLE
    ) {
      return {
        ok: false,
        error: `Cannot restore ${charger.port_id} to Available while an unresolved blocking safety fault exists.`,
      };
    }

    if (
      params.source === 'admin_ui' &&
      params.nextStatus === ChargerStatus.OCCUPIED &&
      !activeSession
    ) {
      return {
        ok: false,
        error: `Cannot manually set ${charger.port_id} to Occupied without an active charging session.`,
      };
    }

    if (
      params.source === 'admin_ui' &&
      params.nextStatus === ChargerStatus.RESERVED &&
      !activeHold
    ) {
      return {
        ok: false,
        error: `Cannot manually set ${charger.port_id} to Reserved without an active reservation hold.`,
      };
    }

    const nowIso = new Date().toISOString();
    const sourceLabel =
      params.source === 'simulated_iot'
        ? 'Simulated IoT Service'
        : `Admin: ${params.actorName}`;

    const { data, error } = await client
      .from(SUPABASE_TABLES.CHARGERS)
      .update({
        status: params.nextStatus,
        last_telemetry_at: nowIso,
        last_status_source: sourceLabel,
        iot_online:
          params.iotOnline ?? params.nextStatus !== ChargerStatus.OUT_OF_SERVICE,
      })
      .eq('id', params.chargerId)
      .select('*')
      .single();

    if (error || !data) {
      return {
        ok: false,
        error: formatSupabaseError(error, 'Failed to update charger status.'),
      };
    }

    // Reconcile fault notices on affected upcoming reservations
    await client.rpc('reconcile_expired_reservations');

    return { ok: true, data: mapCharger(data as DbChargerRow) };
  } catch (e) {
    return {
      ok: false,
      error:
        e instanceof Error ? e.message : 'Failed to update charger status.',
    };
  }
}

export async function sbSyncChargerIoTStatus(params: {
  charger: Charger;
  targetStatus?: ChargerStatus;
  simulateOffline?: boolean;
}): Promise<DataResult<Charger>> {
  const probe = probeSimulatedIoTStatus(params.charger, {
    targetStatus: params.targetStatus,
    simulateOffline: params.simulateOffline,
  });

  if (!probe.reachable) {
    try {
      const client = requireClient();
      const { error } = await client
        .from(SUPABASE_TABLES.CHARGERS)
        .update({ iot_online: false })
        .eq('id', params.charger.id);

      if (error) {
        return {
          ok: false,
          error: formatSupabaseError(error, probe.message),
        };
      }
      return { ok: false, warning: probe.message, error: probe.message };
    } catch (e) {
      return {
        ok: false,
        error: e instanceof Error ? e.message : probe.message,
      };
    }
  }

  return sbUpdateChargerStatus({
    chargerId: params.charger.id,
    nextStatus: probe.reportedStatus,
    source: 'simulated_iot',
    actorName: 'Simulated IoT Service',
    iotOnline: true,
  });
}

// --- Charger Flags & Maintenance ---

export async function sbFlagCharger(params: {
  stationId: string;
  chargerId: string;
  reason: string;
  isBlockingFault?: boolean;
  actor: UserAccount;
}): Promise<DataResult<ChargerFlag>> {
  const trimmedReason = params.reason.trim();
  if (trimmedReason.length < 3 || trimmedReason.length > 500) {
    return {
      ok: false,
      error: 'Issue description must be between 3 and 500 characters.',
    };
  }

  try {
    const client = requireClient();
    const isBlocking = Boolean(params.isBlockingFault);

    const { data, error } = await client
      .from(SUPABASE_TABLES.CHARGER_FLAGS)
      .insert({
        charger_id: params.chargerId,
        station_id: params.stationId,
        reported_by_user_id: params.actor.id,
        reported_by_name: params.actor.fullName,
        reason: trimmedReason,
        maintenance_note: isBlocking
          ? 'Blocking safety fault reported; pending admin inspection.'
          : 'Advisory issue reported; pending admin triage.',
        is_blocking_fault: isBlocking,
        resolved: false,
        is_demo_seed: false,
      })
      .select('*')
      .single();

    if (error || !data) {
      return {
        ok: false,
        error: formatSupabaseError(error, 'Failed to submit charger issue report.'),
      };
    }

    await client.rpc('reconcile_expired_reservations');

    return { ok: true, data: mapChargerFlag(data as DbChargerFlagRow) };
  } catch (e) {
    return {
      ok: false,
      error:
        e instanceof Error ? e.message : 'Failed to submit charger issue report.',
    };
  }
}

export async function sbUpdateFlagMaintenanceNote(
  flagId: string,
  note: string
): Promise<DataResult> {
  try {
    const client = requireClient();
    const { error } = await client
      .from(SUPABASE_TABLES.CHARGER_FLAGS)
      .update({ maintenance_note: note })
      .eq('id', flagId);

    if (error) {
      return {
        ok: false,
        error: formatSupabaseError(error, 'Failed to save maintenance note.'),
      };
    }

    return { ok: true };
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? e.message : 'Failed to save maintenance note.',
    };
  }
}

export async function sbToggleFlagBlockingSeverity(
  flagId: string,
  isBlockingFault: boolean
): Promise<DataResult> {
  try {
    const client = requireClient();
    const { data: updatedFlag, error: flagErr } = await client
      .from(SUPABASE_TABLES.CHARGER_FLAGS)
      .update({ is_blocking_fault: isBlockingFault })
      .eq('id', flagId)
      .select('*')
      .single();

    if (flagErr || !updatedFlag) {
      return {
        ok: false,
        error: formatSupabaseError(flagErr, 'Failed to update fault severity.'),
      };
    }

    if (updatedFlag.charger_id) {
      const { data: openFlags, error: openErr } = await client
        .from(SUPABASE_TABLES.CHARGER_FLAGS)
        .select('id, is_blocking_fault')
        .eq('charger_id', updatedFlag.charger_id)
        .eq('resolved', false);

      if (openErr) {
        return {
          ok: false,
          error: formatSupabaseError(openErr, 'Failed to sync charger fault state.'),
        };
      }

      const stillBlocking = (openFlags ?? []).some((f) =>
        Boolean(f.is_blocking_fault)
      );

      const { error: chErr } = await client
        .from(SUPABASE_TABLES.CHARGERS)
        .update({ has_blocking_fault: stillBlocking })
        .eq('id', updatedFlag.charger_id);

      if (chErr) {
        return {
          ok: false,
          error: formatSupabaseError(chErr, 'Failed to sync charger fault state.'),
        };
      }

      await client.rpc('reconcile_expired_reservations');
    }

    return { ok: true };
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? e.message : 'Failed to update fault severity.',
    };
  }
}

export async function sbResolveFlagAndRestoreCharger(
  flagId: string,
  actorName: string
): Promise<DataResult> {
  try {
    const client = requireClient();
    const { data: existingFlag, error: fetchErr } = await client
      .from(SUPABASE_TABLES.CHARGER_FLAGS)
      .select('*')
      .eq('id', flagId)
      .single();

    if (fetchErr || !existingFlag) {
      return {
        ok: false,
        error: formatSupabaseError(fetchErr, 'Flag incident not found.'),
      };
    }

    const nowIso = new Date().toISOString();
    const nextNote =
      existingFlag.maintenance_note ||
      'Inspected and resolved by System Admin.';

    const { error: resolveErr } = await client
      .from(SUPABASE_TABLES.CHARGER_FLAGS)
      .update({
        resolved: true,
        resolved_at: nowIso,
        maintenance_note: nextNote,
      })
      .eq('id', flagId);

    if (resolveErr) {
      return {
        ok: false,
        error: formatSupabaseError(resolveErr, 'Failed to resolve incident.'),
      };
    }

    if (!existingFlag.charger_id) {
      return { ok: true };
    }

    const guards = await getChargerOperationalGuards(existingFlag.charger_id);
    if (!guards.charger) {
      return { ok: true };
    }

    const stillFlagged = guards.unresolvedFlagCount > 0;
    const stillBlocking = guards.unresolvedBlockingFault;

    let restoredStatus = guards.charger.status as ChargerStatus;
    let warning: string | undefined;

    if (stillBlocking) {
      restoredStatus =
        guards.charger.status === ChargerStatus.OUT_OF_SERVICE
          ? ChargerStatus.OUT_OF_SERVICE
          : ChargerStatus.OUT_OF_SERVICE;
      warning =
        'Issue marked resolved, but another unresolved blocking safety fault keeps this charger unavailable.';
    } else if (guards.activeSession) {
      restoredStatus = ChargerStatus.OCCUPIED;
      warning =
        'Flag resolved. Charger remains Occupied because an active charging session is in progress.';
    } else if (guards.activeHold) {
      restoredStatus = ChargerStatus.RESERVED;
      warning =
        'Flag resolved. Charger restored to Reserved due to an active reservation hold.';
    } else {
      restoredStatus = ChargerStatus.AVAILABLE;
    }

    const { error: chUpdateErr } = await client
      .from(SUPABASE_TABLES.CHARGERS)
      .update({
        is_flagged: stillFlagged,
        has_blocking_fault: stillBlocking,
        status: restoredStatus,
        iot_online: restoredStatus !== ChargerStatus.OUT_OF_SERVICE,
        last_telemetry_at: nowIso,
        last_status_source: `Admin: ${actorName}`,
      })
      .eq('id', existingFlag.charger_id);

    if (chUpdateErr) {
      return {
        ok: false,
        error: formatSupabaseError(
          chUpdateErr,
          'Incident resolved, but failed to update charger status.'
        ),
      };
    }

    await client.rpc('reconcile_expired_reservations');

    return { ok: true, warning };
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? e.message : 'Failed to resolve incident.',
    };
  }
}

// --- User Governance (Admin) ---

export async function sbUpdateProfileRole(
  targetUserId: string,
  nextRole: UserRole
): Promise<DataResult<UserAccount>> {
  try {
    const client = requireClient();
    const { data, error } = await client
      .from(SUPABASE_TABLES.PROFILES)
      .update({ role: nextRole })
      .eq('id', targetUserId)
      .select('id, email, full_name, phone, role, status, is_demo_seed, created_at')
      .single();

    if (error || !data) {
      return {
        ok: false,
        error: formatSupabaseError(error, 'Failed to change user role.'),
      };
    }

    return { ok: true, data: mapProfile(data as DbProfileRow) };
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? e.message : 'Failed to change user role.',
    };
  }
}

export async function sbToggleProfileStatus(
  targetUserId: string,
  nextStatus: AccountStatus
): Promise<DataResult<UserAccount>> {
  try {
    const client = requireClient();
    const { data, error } = await client
      .from(SUPABASE_TABLES.PROFILES)
      .update({ status: nextStatus })
      .eq('id', targetUserId)
      .select('id, email, full_name, phone, role, status, is_demo_seed, created_at')
      .single();

    if (error || !data) {
      return {
        ok: false,
        error: formatSupabaseError(error, 'Failed to update account status.'),
      };
    }

    return { ok: true, data: mapProfile(data as DbProfileRow) };
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? e.message : 'Failed to update account status.',
    };
  }
}

// --- Transactional Booking & Charging Session RPCs ---

export async function sbCreateReservation(input: {
  stationId: string;
  chargerId: string;
  vehicleId: string;
  paymentMethodId: string;
  startTime: string;
  durationMinutes: number;
  gatewayBehavior?: SimulatedGatewayBehavior;
}): Promise<DataResult<Reservation>> {
  try {
    const client = requireClient();
    const res = await invokeAuthenticatedRpc<DbReservationRow>(
      client,
      'create_reservation',
      {
        p_station_id: input.stationId,
        p_charger_id: input.chargerId,
        p_vehicle_id: input.vehicleId,
        p_payment_method_id: input.paymentMethodId,
        p_start_time: input.startTime,
        p_duration_minutes: Math.trunc(input.durationMinutes),
        p_gateway_behavior: input.gatewayBehavior ?? 'approve',
      },
      'Unable to create reservation.'
    );

    if (!res.ok || !res.data) {
      return {
        ok: false,
        error: res.error ?? 'Unable to create reservation.',
        requiresReauth: res.requiresReauth,
      };
    }

    return { ok: true, data: mapReservation(res.data) };
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? e.message : 'Unable to create reservation.',
    };
  }
}

export async function modifyReservationWithClient(
  client: Pick<SupabaseClient, 'auth' | 'rpc'>,
  input: {
    reservationId: string;
    startTime: string;
    durationMinutes: number;
    vehicleId: string;
  }
): Promise<DataResult<Reservation>> {
  const reservationId = input.reservationId?.trim();
  const vehicleId = input.vehicleId?.trim();
  const startMs = new Date(input.startTime).getTime();
  const durationMinutes = Math.trunc(input.durationMinutes);

  if (!reservationId) {
    return { ok: false, error: 'Reservation ID is required.' };
  }
  if (!vehicleId) {
    return { ok: false, error: 'Please select a registered vehicle.' };
  }
  if (!Number.isFinite(startMs)) {
    return { ok: false, error: 'Please provide a valid reservation start time.' };
  }
  if (!Number.isFinite(durationMinutes) || durationMinutes <= 0) {
    return {
      ok: false,
      error: 'Reservation duration must be a positive number of minutes.',
    };
  }

  const res = await invokeAuthenticatedRpc<DbReservationRow>(
    client,
    'modify_reservation',
    {
      p_reservation_id: reservationId,
      p_start_time: new Date(startMs).toISOString(),
      p_duration_minutes: durationMinutes,
      p_vehicle_id: vehicleId,
    },
    'Unable to modify reservation.'
  );

  if (!res.ok || !res.data) {
    return {
      ok: false,
      error: res.error ?? 'Unable to modify reservation.',
      requiresReauth: res.requiresReauth,
    };
  }

  return { ok: true, data: mapReservation(res.data) };
}

export async function sbModifyReservation(input: {
  reservationId: string;
  startTime: string;
  durationMinutes: number;
  vehicleId: string;
}): Promise<DataResult<Reservation>> {
  try {
    const client = requireClient();
    return await modifyReservationWithClient(client, input);
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? e.message : 'Unable to modify reservation.',
    };
  }
}

export async function sbCancelReservation(
  reservationId: string,
  simulateVoidFailure = false
): Promise<DataResult<Reservation>> {
  try {
    const client = requireClient();
    const res = await invokeAuthenticatedRpc<DbReservationRow>(
      client,
      'cancel_reservation',
      {
        p_reservation_id: reservationId,
        p_simulate_void_failure: simulateVoidFailure,
      },
      'Unable to cancel reservation.'
    );

    if (!res.ok || !res.data) {
      return {
        ok: false,
        error: res.error ?? 'Unable to cancel reservation.',
        requiresReauth: res.requiresReauth,
      };
    }

    const mapped = mapReservation(res.data);
    if (mapped.preAuthStatus === PreAuthStatus.VOID_PENDING_REVIEW) {
      return {
        ok: true,
        data: mapped,
        warning:
          'Reservation cancelled and slot released, but pre-authorization voiding failed and has been marked for Admin review.',
      };
    }

    return { ok: true, data: mapped };
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? e.message : 'Unable to cancel reservation.',
    };
  }
}

export async function sbCheckInAndStartSession(
  reservationId: string,
  simulateIoTFault = false
): Promise<DataResult<ChargingSession>> {
  try {
    const client = requireClient();
    const res = await invokeAuthenticatedRpc<DbChargingSessionRow>(
      client,
      'check_in_and_start_session',
      {
        p_reservation_id: reservationId,
        p_simulate_iot_fault: simulateIoTFault,
      },
      'Unable to check in and start session.'
    );

    if (!res.ok || !res.data) {
      return {
        ok: false,
        error: res.error ?? 'Unable to check in and start session.',
        requiresReauth: res.requiresReauth,
      };
    }

    return { ok: true, data: mapSession(res.data) };
  } catch (e) {
    return {
      ok: false,
      error:
        e instanceof Error ? e.message : 'Unable to check in and start session.',
    };
  }
}

export async function sbStartWalkUpSession(input: {
  stationId: string;
  chargerId: string;
  vehicleId: string;
  paymentMethodId?: string;
  simulateIoTFault?: boolean;
}): Promise<DataResult<ChargingSession>> {
  try {
    const client = requireClient();
    const res = await invokeAuthenticatedRpc<DbChargingSessionRow>(
      client,
      'start_walk_up_session',
      {
        p_station_id: input.stationId,
        p_charger_id: input.chargerId,
        p_vehicle_id: input.vehicleId,
        p_payment_method_id: input.paymentMethodId ?? null,
        p_simulate_iot_fault: Boolean(input.simulateIoTFault),
      },
      'Unable to start walk-up session.'
    );

    if (!res.ok || !res.data) {
      return {
        ok: false,
        error: res.error ?? 'Unable to start walk-up session.',
        requiresReauth: res.requiresReauth,
      };
    }

    return { ok: true, data: mapSession(res.data) };
  } catch (e) {
    return {
      ok: false,
      error:
        e instanceof Error ? e.message : 'Unable to start walk-up session.',
    };
  }
}

export async function syncActiveSessionTelemetryWithClient(
  client: SupabaseClient,
  sessionId: string
): Promise<DataResult<ChargingSession>> {
  const res = await invokeAuthenticatedRpc<DbChargingSessionRow>(
    client,
    'sync_active_session_telemetry',
    {
      p_session_id: sessionId,
    },
    'Unable to synchronize active charging telemetry.'
  );

  if (!res.ok || !res.data) {
    return {
      ok: false,
      error: res.error ?? 'Unable to synchronize active charging telemetry.',
      requiresReauth: res.requiresReauth,
    };
  }

  return { ok: true, data: mapSession(res.data) };
}

export async function sbSyncActiveSessionTelemetry(
  sessionId: string
): Promise<DataResult<ChargingSession>> {
  try {
    const client = requireClient();
    return await syncActiveSessionTelemetryWithClient(client, sessionId);
  } catch (e) {
    return {
      ok: false,
      error:
        e instanceof Error
          ? e.message
          : 'Unable to synchronize active charging telemetry.',
    };
  }
}

export async function sbEndChargingSession(
  sessionId: string,
  options?: {
    gatewayBehavior?: SimulatedGatewayBehavior;
    simulateMissingEnergy?: boolean;
  }
): Promise<DataResult<ChargingSession>> {
  try {
    const client = requireClient();
    const res = await invokeAuthenticatedRpc<DbChargingSessionRow>(
      client,
      'end_charging_session_and_settle',
      {
        p_session_id: sessionId,
        p_gateway_behavior: options?.gatewayBehavior ?? 'approve',
        p_simulate_missing_energy: Boolean(options?.simulateMissingEnergy),
      },
      'Unable to end charging session and settle payment.'
    );

    if (!res.ok || !res.data) {
      return {
        ok: false,
        error:
          res.error ?? 'Unable to end charging session and settle payment.',
        requiresReauth: res.requiresReauth,
      };
    }

    const mapped = mapSession(res.data);

    if (mapped.status === SessionStatus.FLAGGED_MISSING_ENERGY) {
      return {
        ok: false,
        data: mapped,
        error:
          mapped.paymentError ||
          'Energy reading missing from charger meter. Session stopped and flagged for Admin review.',
      };
    }

    if (mapped.paymentStatus === SessionPaymentStatus.FAILED) {
      return {
        ok: false,
        data: mapped,
        error:
          mapped.paymentError ||
          mapped.simulatedNotice ||
          'Simulated payment capture failed.',
      };
    }

    return { ok: true, data: mapped };
  } catch (e) {
    return {
      ok: false,
      error:
        e instanceof Error
          ? e.message
          : 'Unable to end charging session and settle payment.',
    };
  }
}

export async function sbRetrySessionPayment(
  sessionId: string,
  gatewayBehavior: SimulatedGatewayBehavior = 'approve'
): Promise<DataResult<ChargingSession>> {
  try {
    const client = requireClient();
    const res = await invokeAuthenticatedRpc<DbChargingSessionRow>(
      client,
      'retry_session_payment',
      {
        p_session_id: sessionId,
        p_gateway_behavior: gatewayBehavior,
      },
      'Unable to retry session payment.'
    );

    if (!res.ok || !res.data) {
      return {
        ok: false,
        error: res.error ?? 'Unable to retry session payment.',
        requiresReauth: res.requiresReauth,
      };
    }

    const mapped = mapSession(res.data);
    if (mapped.paymentStatus === SessionPaymentStatus.FAILED) {
      return {
        ok: false,
        data: mapped,
        error:
          mapped.paymentError ||
          mapped.simulatedNotice ||
          'Simulated payment capture declined.',
      };
    }

    return { ok: true, data: mapped };
  } catch (e) {
    return {
      ok: false,
      error:
        e instanceof Error ? e.message : 'Unable to retry session payment.',
    };
  }
}


export async function sbUpdateOwnProfile(
  fullName: string,
  phone: string
): Promise<DataResult<UserAccount>> {
  try {
    const client = requireClient();

    const { data: authData, error: authError } =
      await client.auth.getUser();

    if (authError || !authData.user) {
      return { ok: false, error: 'Please sign in again.' };
    }

    const name = fullName.trim();
    const mobile = phone.trim();

    if (!name) {
      return { ok: false, error: 'Full name is required.' };
    }

    if (!/^\+?[0-9]{8,15}$/.test(mobile)) {
      return { ok: false, error: 'Invalid phone number.' };
    }

    const { data, error } = await client
      .from(SUPABASE_TABLES.PROFILES)
      .update({
        full_name: name,
        phone: mobile,
      })
      .eq('id', authData.user.id)
      .select('id, email, full_name, phone, role, status, is_demo_seed, created_at')
      .single();

    if (error || !data) {
      return {
        ok: false,
        error: formatSupabaseError(error, 'Failed to update profile.'),
      };
    }

    return {
      ok: true,
      data: mapProfile(data as DbProfileRow),
    };
  } catch (e) {
    return {
      ok: false,
      error: e instanceof Error ? e.message : 'Failed to update profile.',
    };
  }
}