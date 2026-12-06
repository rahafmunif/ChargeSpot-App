import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SAMPLE_CHARGER_FLAGS,
  SAMPLE_HISTORICAL_RECORDS,
  SAMPLE_PAYMENT_METHODS,
  SAMPLE_STATIONS,
  SAMPLE_USERS,
  SAMPLE_VEHICLES,
  createInitialSampleReservations,
  createInitialSampleSessions,
} from '../src/data/sampleData';
import { buildCsvString, buildXlsxUint8Array } from '../src/lib/exportUtils';
import {
  STORAGE_KEYS,
  StorageAdapter,
  migrateStationsSchema,
  readStoredJson,
  writeStoredJson,
} from '../src/lib/storage';
import {
  createBackupSnapshot,
  validateAndParseBackupJson,
} from '../src/services/backupService';
import {
  addChargerOperation,
  createStationOperation,
  deleteChargerOperation,
  deleteStationOperation,
  getEffectiveChargerPrice,
  resolveFlagAndRestoreOperation,
  toggleUserStatusOperation,
  updateChargerOperation,
  updateChargerStatusOperation,
  updateStationOperation,
  updateUserRoleOperation,
} from '../src/services/domainOperations';
import {
  computeDashboardMetrics,
  computeEntityUsageAnalysis,
  computeReservationTrends,
  computeUsageRevenueReport,
} from '../src/services/reportingService';
import {
  computeSocFromEnergy,
  simulateSessionTelemetry,
} from '../src/services/simulatedIoT';
import {
  calculateSessionCost,
  preAuthorizeSimulatedPayment,
  processSimulatedPayment,
  voidSimulatedAuthorization,
} from '../src/services/simulatedPayment';
import {
  ensureAuthenticatedSession,
  formatSupabaseError,
  modifyReservationWithClient,
  sanitizeSupabaseErrorForLog,
  syncActiveSessionTelemetryWithClient,
} from '../src/services/supabaseDataService';
import {
  AccountStatus,
  ChargerStatus,
  ChargingCurrentType,
  ConnectorType,
  PreAuthStatus,
  ReservationStatus,
  SessionPaymentStatus,
  SessionStatus,
  UserRole,
} from '../src/types/chargespot';

function createMemoryStorage(): StorageAdapter {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

const ADMIN_ACTOR = { id: 'usr-admin-1', fullName: 'Marcus Chen' };

test('UC16: createStation creates empty station (0 auto-generated chargers), updates, and blocks deletion when active reservation exists', () => {
  const storage = createMemoryStorage();
  const created = createStationOperation({
    stations: SAMPLE_STATIONS,
    historicalRecords: SAMPLE_HISTORICAL_RECORDS,
    actor: ADMIN_ACTOR,
    storage,
    input: {
      name: 'Sunset Express Hub',
      address: '1420 Judah Street',
      city: 'San Francisco, CA',
      latitude: 37.7611,
      longitude: -122.478,
      distanceKm: 6.2,
      operatingHours: '24/7',
      amenities: ['24/7 Access'],
    },
  });

  assert.equal(created.ok, true);
  assert.ok(created.data);
  assert.equal(created.data.chargers.length, 0);
  assert.ok(created.historicalRecords);
  assert.equal(created.historicalRecords[0].action, 'create');
  assert.equal(created.historicalRecords[0].entityType, 'station');

  const updated = updateStationOperation({
    stationId: created.data.id,
    stations: created.stations!,
    historicalRecords: created.historicalRecords!,
    actor: ADMIN_ACTOR,
    storage,
    input: {
      name: 'Sunset Express Hub Renamed',
      address: '1422 Judah Street',
      city: 'San Francisco, CA',
      latitude: 37.7612,
      longitude: -122.4781,
      distanceKm: 6.1,
      operatingHours: '06:00 - 22:00',
      amenities: ['Restrooms'],
    },
  });
  assert.equal(updated.ok, true);
  assert.equal(updated.data?.name, 'Sunset Express Hub Renamed');

  // Block deleting stn-1 which has an active/upcoming reservation
  const sampleRes = createInitialSampleReservations();
  const sampleSes = createInitialSampleSessions();
  const blockedDelete = deleteStationOperation({
    stationId: 'stn-1',
    stations: updated.stations!,
    reservations: sampleRes,
    sessions: sampleSes,
    chargerFlags: SAMPLE_CHARGER_FLAGS,
    historicalRecords: updated.historicalRecords!,
    actor: ADMIN_ACTOR,
    storage,
  });
  assert.equal(blockedDelete.ok, false);
  assert.match(blockedDelete.error ?? '', /active or upcoming reservations/i);

  // Allow deleting stn-4 which only has a cancelled reservation & no active sessions
  const cleanDelete = deleteStationOperation({
    stationId: 'stn-4',
    stations: updated.stations!,
    reservations: sampleRes,
    sessions: sampleSes,
    chargerFlags: SAMPLE_CHARGER_FLAGS,
    historicalRecords: updated.historicalRecords!,
    actor: ADMIN_ACTOR,
    storage,
  });
  assert.equal(cleanDelete.ok, true);
  assert.equal(
    cleanDelete.stations?.some((s) => s.id === 'stn-4'),
    false
  );
  // Preserves snapshot info on historical reservation res-104
  const preservedRes = cleanDelete.reservations?.find(
    (r) => r.id === 'res-104'
  );
  assert.equal(preservedRes?.stationNameSnapshot, 'Presidio Green Corridor');
});

test('UC17: addCharger enforces unique portId and valid power/price, supports edit & safe delete', () => {
  const storage = createMemoryStorage();
  const added = addChargerOperation({
    stationId: 'stn-4',
    stations: SAMPLE_STATIONS,
    historicalRecords: SAMPLE_HISTORICAL_RECORDS,
    actor: ADMIN_ACTOR,
    storage,
    input: {
      portId: 'PRS-P9',
      bayCode: 'Bay P9',
      connectorType: ConnectorType.NACS,
      chargingType: ChargingCurrentType.DC,
      maxPowerKw: 250,
      pricePerKwh: 0.45,
      status: ChargerStatus.AVAILABLE,
    },
  });
  assert.equal(added.ok, true);
  assert.equal(added.data?.portId, 'PRS-P9');
  assert.equal(getEffectiveChargerPrice(added.data), 0.45);

  // Reject duplicate portId across network
  const dup = addChargerOperation({
    stationId: 'stn-2',
    stations: added.stations!,
    historicalRecords: added.historicalRecords!,
    actor: ADMIN_ACTOR,
    storage,
    input: {
      portId: 'prs-p9',
      bayCode: 'Bay Z1',
      connectorType: ConnectorType.CCS2,
      chargingType: ChargingCurrentType.DC,
      maxPowerKw: 150,
      pricePerKwh: 0.39,
    },
  });
  assert.equal(dup.ok, false);
  assert.match(dup.error ?? '', /already exists/i);

  // Reject invalid price
  const invalidPrice = updateChargerOperation({
    stationId: 'stn-4',
    chargerId: added.data!.id,
    stations: added.stations!,
    historicalRecords: added.historicalRecords!,
    actor: ADMIN_ACTOR,
    storage,
    input: {
      portId: 'PRS-P9',
      bayCode: 'Bay P9',
      connectorType: ConnectorType.NACS,
      chargingType: ChargingCurrentType.DC,
      maxPowerKw: 250,
      pricePerKwh: 0,
    },
  });
  assert.equal(invalidPrice.ok, false);

  // Delete newly created charger safely
  const removed = deleteChargerOperation({
    stationId: 'stn-4',
    chargerId: added.data!.id,
    stations: added.stations!,
    reservations: [],
    sessions: [],
    chargerFlags: [],
    historicalRecords: added.historicalRecords!,
    actor: ADMIN_ACTOR,
    storage,
  });
  assert.equal(removed.ok, true);
});

test('UC18 & UC26: status transitions guard conflicts, atomic history rollback aborts mutation, and IoT retries once then logs unresolved failure', () => {
  const storage = createMemoryStorage();
  const sampleRes = createInitialSampleReservations();
  const sampleSes = createInitialSampleSessions();

  // Conflict: cannot set chg-102 (active session) to Available
  const conflict = updateChargerStatusOperation({
    stationId: 'stn-1',
    chargerId: 'chg-102',
    nextStatus: ChargerStatus.AVAILABLE,
    stations: SAMPLE_STATIONS,
    reservations: sampleRes,
    sessions: sampleSes,
    chargerFlags: SAMPLE_CHARGER_FLAGS,
    historicalRecords: SAMPLE_HISTORICAL_RECORDS,
    source: 'admin_ui',
    actor: ADMIN_ACTOR,
    storage,
  });
  assert.equal(conflict.ok, false);
  assert.match(conflict.error ?? '', /active charging session/i);

  // Atomic rollback: simulate history failure during station creation -> no station added
  const aborted = createStationOperation({
    stations: SAMPLE_STATIONS,
    historicalRecords: SAMPLE_HISTORICAL_RECORDS,
    actor: ADMIN_ACTOR,
    storage,
    simulateHistoryWriteFailure: true,
    input: {
      name: 'Should Rollback',
      address: '100 Test Way',
      city: 'San Francisco, CA',
      latitude: 37.77,
      longitude: -122.41,
      distanceKm: 1.0,
      operatingHours: '24/7',
      amenities: [],
    },
  });
  assert.equal(aborted.ok, false);
  assert.equal(readStoredJson(STORAGE_KEYS.STATIONS, [], storage).length, 0);

  // Simulated IoT transient failure succeeds after 1 retry
  const iotRetrySuccess = updateChargerStatusOperation({
    stationId: 'stn-1',
    chargerId: 'chg-103',
    nextStatus: ChargerStatus.OUT_OF_SERVICE,
    stations: SAMPLE_STATIONS,
    reservations: sampleRes,
    sessions: sampleSes,
    chargerFlags: SAMPLE_CHARGER_FLAGS,
    historicalRecords: SAMPLE_HISTORICAL_RECORDS,
    source: 'simulated_iot',
    actor: { id: 'simulated-iot-service', fullName: 'Simulated IoT Service' },
    storage,
    iotFailuresRemaining: 1,
  });
  assert.equal(iotRetrySuccess.ok, true);
  assert.match(iotRetrySuccess.warning ?? '', /1 automatic retry/i);
  assert.equal(iotRetrySuccess.historicalRecords?.[0].retryCount, 1);

  // Simulated IoT persistent failure (2 failures) preserves previous state and logs unresolved failure
  const iotPersistentFail = updateChargerStatusOperation({
    stationId: 'stn-1',
    chargerId: 'chg-104',
    nextStatus: ChargerStatus.OUT_OF_SERVICE,
    stations: SAMPLE_STATIONS,
    reservations: sampleRes,
    sessions: sampleSes,
    chargerFlags: SAMPLE_CHARGER_FLAGS,
    historicalRecords: iotRetrySuccess.historicalRecords!,
    source: 'simulated_iot',
    actor: { id: 'simulated-iot-service', fullName: 'Simulated IoT Service' },
    storage,
    iotFailuresRemaining: 2,
  });
  assert.equal(iotPersistentFail.ok, false);
  assert.equal(
    iotPersistentFail.historicalRecords?.[0].unresolvedFailure,
    true
  );
  assert.equal(
    iotPersistentFail.stations
      ?.find((s) => s.id === 'stn-1')
      ?.chargers.find((c) => c.id === 'chg-104')?.status,
    ChargerStatus.AVAILABLE
  );
});

test('UC19 & UC20: User self/last-admin guards and Flag resolution respects blocking faults & active sessions', () => {
  const storage = createMemoryStorage();
  const adminUser = SAMPLE_USERS.find((u) => u.id === 'usr-admin-1')!;

  const selfSuspend = toggleUserStatusOperation({
    targetUserId: adminUser.id,
    users: SAMPLE_USERS,
    actor: adminUser,
    historicalRecords: SAMPLE_HISTORICAL_RECORDS,
    storage,
  });
  assert.equal(selfSuspend.ok, false);

  const lastAdminDemote = updateUserRoleOperation({
    targetUserId: adminUser.id,
    nextRole: UserRole.DRIVER,
    users: SAMPLE_USERS,
    actor: adminUser,
    historicalRecords: SAMPLE_HISTORICAL_RECORDS,
    storage,
  });
  assert.equal(lastAdminDemote.ok, false);
  assert.match(lastAdminDemote.error ?? '', /last active System Administrator/i);

  // Resolving flg-1 on chg-202 restores Available when no other blocking fault or active session exists
  const resolved = resolveFlagAndRestoreOperation({
    flagId: 'flg-1',
    stations: SAMPLE_STATIONS,
    reservations: [],
    sessions: [],
    chargerFlags: SAMPLE_CHARGER_FLAGS,
    historicalRecords: SAMPLE_HISTORICAL_RECORDS,
    actor: ADMIN_ACTOR,
    storage,
  });
  assert.equal(resolved.ok, true);
  const ch202 = resolved.stations
    ?.find((s) => s.id === 'stn-2')
    ?.chargers.find((c) => c.id === 'chg-202');
  assert.equal(ch202?.status, ChargerStatus.AVAILABLE);
  assert.equal(ch202?.hasBlockingFault, false);
});

test('UC21–UC25: Reporting calculations exclude unpaid/cancelled revenue, handle zero denominators, and export valid CSV & XLSX', () => {
  const nowMs = Date.now();
  const sampleRes = createInitialSampleReservations(nowMs);
  const sampleSes = createInitialSampleSessions(nowMs);

  // Add a failed payment session that MUST be excluded from collected revenue
  const sessionsWithUnpaid = [
    ...sampleSes,
    {
      id: 'ses-unpaid',
      userId: 'usr-driver-1',
      stationId: 'stn-4',
      chargerId: 'chg-401',
      vehicleId: 'veh-1',
      startedAt: new Date(nowMs - 60 * 60_000).toISOString(),
      endedAt: new Date(nowMs - 30 * 60_000).toISOString(),
      elapsedSeconds: 1800,
      energyDeliveredKwh: 20,
      currentPowerKw: 0,
      peakPowerKw: 80,
      startingSoc: 30,
      currentSoc: 60,
      totalCost: 999.99,
      paymentStatus: SessionPaymentStatus.FAILED,
      status: SessionStatus.COMPLETED,
      simulatedNotice: 'Test unpaid session',
    },
  ];

  const metrics = computeDashboardMetrics({
    stations: SAMPLE_STATIONS,
    reservations: sampleRes,
    sessions: sessionsWithUnpaid,
    chargerFlags: SAMPLE_CHARGER_FLAGS,
  });
  // Only paid completed seed sessions (15.41 + 24.96 + 19.5 + 14.49 = 74.36)
  assert.equal(metrics.collectedRevenueUsd, 74.36);

  const report = computeUsageRevenueReport({
    stations: SAMPLE_STATIONS,
    reservations: sampleRes,
    sessions: sessionsWithUnpaid,
    period: 'monthly',
    nowMs,
  });
  assert.equal(report.totals.revenueUsd, 74.36);

  // Zero-usage entities excluded from UC25 ranking
  const analysis = computeEntityUsageAnalysis({
    stations: SAMPLE_STATIONS,
    sessions: sessionsWithUnpaid,
    level: 'station',
    selectedEntityIds: [],
    period: 'monthly',
    nowMs,
  });
  assert.ok(
    analysis.excludedZeroUsage.some((e) => e.entityId === 'stn-4')
  );

  // Trends distinguish cancelled vs no-show
  const trends = computeReservationTrends({
    reservations: sampleRes,
    period: 'monthly',
    nowMs,
  });
  assert.equal(trends.totalCancellations, 2);
  assert.equal(trends.totalNoShows, 1);

  // CSV escaping + UTF-8 BOM
  const csv = buildCsvString(['Station, "Name"', 'Rev'], [['Hub, North', 12.5]]);
  assert.ok(csv.startsWith('\uFEFF'));
  assert.ok(csv.includes('"Station, ""Name"""'));
  assert.ok(csv.includes('"Hub, North"'));

  // XLSX OOXML ZIP magic bytes (PK\x03\x04)
  const xlsx = buildXlsxUint8Array({
    sheetName: 'Usage',
    headers: ['Station', 'Revenue'],
    rows: [['Embarcadero Solar Hub', 14.49]],
  });
  assert.equal(xlsx[0], 0x50); // P
  assert.equal(xlsx[1], 0x4b); // K
});

test('S25 & Storage Migration: Backup creation, integrity checksum rejection, secret-key rejection, and V2 schema migration', () => {
  const payload = {
    users: SAMPLE_USERS,
    stations: SAMPLE_STATIONS,
    vehicles: SAMPLE_VEHICLES,
    paymentMethods: SAMPLE_PAYMENT_METHODS,
    reservations: createInitialSampleReservations(),
    sessions: createInitialSampleSessions(),
    chargerFlags: SAMPLE_CHARGER_FLAGS,
    historicalRecords: SAMPLE_HISTORICAL_RECORDS,
  };

  const snap = createBackupSnapshot(payload, 'manual');
  const validResult = validateAndParseBackupJson(JSON.stringify(snap));
  assert.equal(validResult.valid, true);

  // Tampered checksum should fail
  const tampered = { ...snap, summary: { ...snap.summary, stations: 999 } };
  const tamperedPayload = {
    ...snap,
    data: {
      ...snap.data,
      stations: snap.data.stations.slice(0, 1),
    },
  };
  assert.equal(
    validateAndParseBackupJson(JSON.stringify(tamperedPayload)).valid,
    false
  );
  assert.ok(tampered);

  // Forbidden secret key in backup payload must be rejected
  const withSecret = {
    ...snap,
    data: {
      ...snap.data,
      users: [{ ...SAMPLE_USERS[0], passwordHash: 'leaked' }],
    },
  };
  const secretCheck = validateAndParseBackupJson(JSON.stringify(withSecret));
  assert.equal(secretCheck.valid, false);
  assert.match(secretCheck.error ?? '', /disallowed sensitive field/i);

  // V2 schema migration preserves chargers & adds portId/pricePerKwh
  const legacyStation = {
    ...SAMPLE_STATIONS[0],
    chargers: [
      {
        id: 'legacy-1',
        stationId: 'stn-1',
        bayCode: 'Bay Z1',
        connectorType: ConnectorType.CCS2,
        maxPowerKw: 150,
        status: ChargerStatus.AVAILABLE,
        isFlagged: false,
        lastTelemetryAt: '2026-11-29T10:00:00Z',
      },
    ],
  } as unknown as typeof SAMPLE_STATIONS[number];

  const migrated = migrateStationsSchema([legacyStation]);
  assert.equal(migrated[0].chargers[0].pricePerKwh, 0.42);
  assert.equal(migrated[0].chargers[0].chargingType, ChargingCurrentType.DC);
  assert.ok(migrated[0].chargers[0].portId.length > 0);
});

test('Supabase modify_reservation RPC: blocks unauthenticated anon fallback, refreshes expiring sessions, passes exact RPC args, and formats 42501 safely without tokens', async () => {
  // 1. Missing session -> must NOT call rpc() as anon
  let rpcCalled = false;
  const unauthClient = {
    auth: {
      getSession: async () => ({ data: { session: null }, error: null }),
      refreshSession: async () => ({ data: { session: null }, error: null }),
    },
    rpc: async () => {
      rpcCalled = true;
      return { data: null, error: null };
    },
  } as unknown as Parameters<typeof modifyReservationWithClient>[0];

  const unauthRes = await modifyReservationWithClient(unauthClient, {
    reservationId: '00000000-0000-4000-8000-000000000101',
    startTime: '2026-12-02T12:00:00.000Z',
    durationMinutes: 60,
    vehicleId: '00000000-0000-4000-8000-000000000201',
  });
  assert.equal(unauthRes.ok, false);
  assert.equal(unauthRes.requiresReauth, true);
  assert.equal(rpcCalled, false);

  // 2. Expiring session triggers refreshSession() before invoking modify_reservation with exact param names
  let refreshedCalled = false;
  let capturedRpcName = '';
  let capturedParams: Record<string, unknown> = {};
  const expiringClient = {
    auth: {
      getSession: async () => ({
        data: {
          session: {
            access_token: 'secret-stale-token',
            expires_at: Math.floor(Date.now() / 1000) + 5,
            user: { id: 'usr-driver-uuid' },
          },
        },
        error: null,
      }),
      refreshSession: async () => {
        refreshedCalled = true;
        return {
          data: {
            session: {
              access_token: 'secret-fresh-token',
              expires_at: Math.floor(Date.now() / 1000) + 3600,
              user: { id: 'usr-driver-uuid' },
            },
          },
          error: null,
        };
      },
    },
    rpc: async (fn: string, params: Record<string, unknown>) => {
      capturedRpcName = fn;
      capturedParams = params;
      return {
        data: {
          id: '00000000-0000-4000-8000-000000000101',
          confirmation_code: 'CS-123456',
          user_id: 'usr-driver-uuid',
          station_id: '00000000-0000-4000-8000-000000000301',
          charger_id: '00000000-0000-4000-8000-000000000401',
          vehicle_id: '00000000-0000-4000-8000-000000000201',
          payment_method_id: '00000000-0000-4000-8000-000000000501',
          start_time: '2026-12-02T12:00:00.000Z',
          end_time: '2026-12-02T13:00:00.000Z',
          duration_minutes: 60,
          estimated_cost: 12.5,
          pre_authorized_amount: 12.5,
          pre_auth_reference: 'SIM-AUTH-TEST',
          pre_auth_status: 'authorized',
          status: 'reserved',
          created_at: '2026-12-01T10:00:00.000Z',
        },
        error: null,
      };
    },
  } as unknown as Parameters<typeof modifyReservationWithClient>[0];

  const okRes = await modifyReservationWithClient(expiringClient, {
    reservationId: '00000000-0000-4000-8000-000000000101',
    startTime: '2026-12-02T12:00:00.000Z',
    durationMinutes: 60,
    vehicleId: '00000000-0000-4000-8000-000000000201',
  });
  assert.equal(okRes.ok, true);
  assert.equal(refreshedCalled, true);
  assert.equal(capturedRpcName, 'modify_reservation');
  assert.deepEqual(Object.keys(capturedParams).sort(), [
    'p_duration_minutes',
    'p_reservation_id',
    'p_start_time',
    'p_vehicle_id',
  ]);

  // 3. 42501 error formatting surfaces code/message/details/hint and log sanitizer excludes tokens
  const formatted42501 = formatSupabaseError(
    {
      code: '42501',
      message: 'permission denied for function modify_reservation',
      details: 'role anon lacks EXECUTE',
      hint: 'Ensure authenticated session token is attached',
    },
    'Fallback error'
  );
  assert.match(formatted42501, /permission denied for function modify_reservation/);
  assert.match(formatted42501, /42501/);
  assert.match(formatted42501, /Ensure authenticated session token is attached/);

  const safeLog = sanitizeSupabaseErrorForLog(
    'modify_reservation',
    {
      code: '42501',
      message: 'permission denied for function modify_reservation',
      details: null,
      hint: null,
    },
    { hasSession: true, hasUser: true, refreshedSession: false, retryAttempted: true }
  );
  const serialized = JSON.stringify(safeLog);
  assert.equal(serialized.includes('access_token'), false);
  assert.equal(serialized.includes('refresh_token'), false);
  assert.equal(safeLog.code, '42501');

  const sessionCheck = await ensureAuthenticatedSession(expiringClient);
  assert.equal(sessionCheck.ok, true);
});

test('Charging telemetry: SOC matches min(100, starting + (energy/capacity)*100), tracks true peak_power_kw across ramp/taper, and syncs active sessions cleanly', async () => {
  // 0. Zero-second elapsed delivers 0 kWh (no artificial minimum-duration billing)
  const zeroSim = simulateSessionTelemetry({
    maxPowerKw: 150,
    batteryCapacityKwh: 60,
    startingSoc: 28,
    elapsedSeconds: 0,
  });
  assert.equal(zeroSim.energyDeliveredKwh, 0);
  assert.equal(zeroSim.currentSoc, 28);
  assert.equal(zeroSim.peakPowerKw, 97.5);

  // 1. Exact formula verification matching reported scenario: 28% start, 60 kWh pack, 16.9271 kWh delivered -> 56.21%
  const socFor16_9271 = computeSocFromEnergy({
    startingSoc: 28,
    energyDeliveredKwh: 16.9271,
    batteryCapacityKwh: 60,
  });
  assert.equal(socFor16_9271, 56.21);

  // 2. Cap at 100% SOC
  const socCapped = computeSocFromEnergy({
    startingSoc: 28,
    energyDeliveredKwh: 60,
    batteryCapacityKwh: 60,
  });
  assert.equal(socCapped, 100);

  // 3. Peak power tracks maximum across entire session (exceeds 97.50 kW baseline on 150 kW charger)
  //    and stays >= final instantaneous power even after battery tapers > 65% SOC
  const midSim = simulateSessionTelemetry({
    maxPowerKw: 150,
    batteryCapacityKwh: 60,
    startingSoc: 28,
    elapsedSeconds: 120,
  });
  assert.ok(
    midSim.peakPowerKw > 140,
    `Expected peakPowerKw > 140 kW on 150 kW charger, got ${midSim.peakPowerKw}`
  );
  assert.equal(
    midSim.currentSoc,
    computeSocFromEnergy({
      startingSoc: 28,
      energyDeliveredKwh: midSim.energyDeliveredKwh,
      batteryCapacityKwh: 60,
    })
  );

  // Simulate long enough to cross 80% SOC taper -> final currentPowerKw drops below peakPowerKw
  const taperedSim = simulateSessionTelemetry({
    maxPowerKw: 150,
    batteryCapacityKwh: 60,
    startingSoc: 28,
    elapsedSeconds: 1500,
  });
  assert.ok(taperedSim.currentSoc >= 80);
  assert.ok(
    taperedSim.peakPowerKw > taperedSim.currentPowerKw,
    `Expected peakPowerKw (${taperedSim.peakPowerKw}) to remain above tapered currentPowerKw (${taperedSim.currentPowerKw})`
  );
  assert.ok(taperedSim.peakPowerKw >= midSim.peakPowerKw);

  // 4. syncActiveSessionTelemetryWithClient blocks unauthenticated calls, passes ONLY p_session_id, and maps server telemetry
  let unauthRpcCalled = false;
  const unauthClient = {
    auth: {
      getSession: async () => ({ data: { session: null }, error: null }),
      refreshSession: async () => ({ data: { session: null }, error: null }),
    },
    rpc: async () => {
      unauthRpcCalled = true;
      return { data: null, error: null };
    },
  } as unknown as Parameters<typeof syncActiveSessionTelemetryWithClient>[0];
  const unauthSync = await syncActiveSessionTelemetryWithClient(
    unauthClient,
    '00000000-0000-4000-8000-000000000901'
  );
  assert.equal(unauthSync.ok, false);
  assert.equal(unauthSync.requiresReauth, true);
  assert.equal(unauthRpcCalled, false);

  let capturedRpc = '';
  let capturedArgs: Record<string, unknown> = {};
  const authClient = {
    auth: {
      getSession: async () => ({
        data: {
          session: {
            access_token: 'valid-token',
            expires_at: Math.floor(Date.now() / 1000) + 3600,
            user: { id: 'usr-driver-uuid' },
          },
        },
        error: null,
      }),
      refreshSession: async () => ({ data: { session: null }, error: null }),
    },
    rpc: async (fn: string, params: Record<string, unknown>) => {
      capturedRpc = fn;
      capturedArgs = params;
      return {
        data: {
          id: '00000000-0000-4000-8000-000000000901',
          reservation_id: null,
          user_id: 'usr-driver-uuid',
          station_id: '00000000-0000-4000-8000-000000000301',
          charger_id: '00000000-0000-4000-8000-000000000401',
          vehicle_id: '00000000-0000-4000-8000-000000000201',
          payment_method_id: '00000000-0000-4000-8000-000000000501',
          station_name_snapshot: 'Test Station',
          charger_port_id_snapshot: 'TST-01',
          charger_bay_code_snapshot: 'Bay 1',
          price_per_kwh_snapshot: 0.4,
          battery_capacity_kwh_snapshot: 60,
          started_at: '2026-12-01T10:00:00.000Z',
          ended_at: null,
          elapsed_seconds: 120,
          energy_delivered_kwh: 4.745,
          current_power_kw: 145.8,
          peak_power_kw: 146.2,
          starting_soc: 28,
          current_soc: 35.91,
          total_cost: 1.9,
          payment_reference: null,
          payment_status: 'pending',
          payment_error: null,
          status: 'active',
          simulated_notice: 'Simulated telemetry synced.',
        },
        error: null,
      };
    },
  } as unknown as Parameters<typeof syncActiveSessionTelemetryWithClient>[0];

  const syncRes = await syncActiveSessionTelemetryWithClient(
    authClient,
    '00000000-0000-4000-8000-000000000901'
  );
  assert.equal(syncRes.ok, true);
  assert.equal(capturedRpc, 'sync_active_session_telemetry');
  assert.deepEqual(capturedArgs, {
    p_session_id: '00000000-0000-4000-8000-000000000901',
  });
  assert.equal(syncRes.data?.batteryCapacityKwhSnapshot, 60);
  assert.equal(syncRes.data?.peakPowerKw, 146.2);
  assert.equal(syncRes.data?.currentSoc, 35.91);
});

// ---------------------------------------------------------------------------
// Simulated Payment Gateway unit tests (test data only, no real cards)
// ---------------------------------------------------------------------------

const TEST_CARD = SAMPLE_PAYMENT_METHODS[0]; // Visa •••• 4242 (simulated token)
const DECLINED_TEST_CARD = { ...TEST_CARD, id: 'pm-test-0000', last4: '0000' };

test('Simulated payment: calculateSessionCost multiplies energy delivered by price per kWh and rounds to 2 decimals', () => {
  // 20 kWh x $0.40 = $8.00
  const standard = calculateSessionCost({ energyDeliveredKwh: 20, pricePerKwh: 0.4 });
  assert.equal(standard.totalCost, 8);
  assert.equal(standard.energyDeliveredKwh, 20);
  assert.equal(standard.ratePerKwh, 0.4);

  // No energy delivered -> no cost
  const zero = calculateSessionCost({ energyDeliveredKwh: 0, pricePerKwh: 0.4 });
  assert.equal(zero.totalCost, 0);

  // 10.1234 kWh x $0.40 = 4.04936 -> rounded to $4.05
  const rounded = calculateSessionCost({ energyDeliveredKwh: 10.1234, pricePerKwh: 0.4 });
  assert.equal(rounded.totalCost, 4.05);
  assert.equal(rounded.energyDeliveredKwh, 10.1234);
});

test('UC08: preAuthorizeSimulatedPayment approves, declines, times out, and rejects test cards ending in 0000', () => {
  // Approve -> authorized with a SIM-AUTH reference (random digits, so only the prefix is checked)
  const approved = preAuthorizeSimulatedPayment({
    amountUsd: 12.5,
    paymentMethod: TEST_CARD,
    behavior: 'approve',
  });
  assert.equal(approved.authorized, true);
  assert.equal(approved.outcome, 'approve');
  assert.match(approved.preAuthReference, /^SIM-AUTH-\d{6}$/);
  assert.equal(approved.amountUsd, 12.5);
  assert.equal(approved.tokenLabel, 'Visa •••• 4242');
  assert.equal(approved.simulated, true);

  // No behavior given -> defaults to approve
  const defaultBehavior = preAuthorizeSimulatedPayment({
    amountUsd: 12.5,
    paymentMethod: TEST_CARD,
  });
  assert.equal(defaultBehavior.authorized, true);

  // Decline -> not authorized, no reference
  const declined = preAuthorizeSimulatedPayment({
    amountUsd: 12.5,
    paymentMethod: TEST_CARD,
    behavior: 'decline',
  });
  assert.equal(declined.authorized, false);
  assert.equal(declined.outcome, 'decline');
  assert.equal(declined.preAuthReference, '');

  // Timeout -> not authorized, no reference
  const timedOut = preAuthorizeSimulatedPayment({
    amountUsd: 12.5,
    paymentMethod: TEST_CARD,
    behavior: 'timeout',
  });
  assert.equal(timedOut.authorized, false);
  assert.equal(timedOut.outcome, 'timeout');
  assert.equal(timedOut.preAuthReference, '');

  // Test card ending in 0000 is always declined, even when behavior is approve
  const invalidCard = preAuthorizeSimulatedPayment({
    amountUsd: 12.5,
    paymentMethod: DECLINED_TEST_CARD,
    behavior: 'approve',
  });
  assert.equal(invalidCard.authorized, false);
  assert.equal(invalidCard.outcome, 'decline');
  assert.equal(invalidCard.preAuthReference, '');
});

test('UC27: processSimulatedPayment settles approved charges and fails on decline or timeout', () => {
  // Approve -> success with a SIM-PAY reference
  const paid = processSimulatedPayment(8, TEST_CARD, 'approve');
  assert.equal(paid.success, true);
  assert.equal(paid.outcome, 'approve');
  assert.match(paid.referenceId, /^SIM-PAY-\d{6}$/);
  assert.equal(paid.amountUsd, 8);
  assert.equal(paid.chargedTokenLabel, 'Visa •••• 4242');

  // Decline -> not settled
  const declined = processSimulatedPayment(8, TEST_CARD, 'decline');
  assert.equal(declined.success, false);
  assert.equal(declined.outcome, 'decline');
  assert.equal(declined.referenceId, '');

  // Timeout -> not settled
  const timedOut = processSimulatedPayment(8, TEST_CARD, 'timeout');
  assert.equal(timedOut.success, false);
  assert.equal(timedOut.outcome, 'timeout');
  assert.equal(timedOut.referenceId, '');

  // No payment method given -> charges the account default simulated token
  const defaultToken = processSimulatedPayment(8);
  assert.equal(defaultToken.success, true);
  assert.equal(defaultToken.chargedTokenLabel, 'Account Default Token (Simulated)');
});

test('UC10: voidSimulatedAuthorization voids the pre-authorization or reports a failure for admin review', () => {
  // Void succeeds -> voided with a SIM-VOID reference
  const voided = voidSimulatedAuthorization({
    preAuthReference: 'SIM-AUTH-123456',
    simulateVoidFailure: false,
  });
  assert.equal(voided.voided, true);
  assert.match(voided.voidReference, /^SIM-VOID-\d{6}$/);
  assert.match(voided.message, /SIM-AUTH-123456/);

  // Void fails -> not voided, flagged for review
  const failed = voidSimulatedAuthorization({
    preAuthReference: 'SIM-AUTH-123456',
    simulateVoidFailure: true,
  });
  assert.equal(failed.voided, false);
  assert.equal(failed.voidReference, '');
  assert.match(failed.message, /administrator billing review/i);
});
