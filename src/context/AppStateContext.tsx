import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  fetchSupabaseProfile,
  isSupabaseConfigured,
  supabase,
} from '../lib/supabase';
import {
  SAMPLE_CHARGER_FLAGS,
  SAMPLE_HISTORICAL_RECORDS,
  SAMPLE_PAYMENT_METHODS,
  SAMPLE_STATIONS,
  SAMPLE_USERS,
  SAMPLE_VEHICLES,
  createInitialSampleReservations,
  createInitialSampleSessions,
} from '../data/sampleData';
import {
  STORAGE_KEYS,
  migrateStationsSchema,
  readStoredJson,
  sanitizePaymentMethodsForStorage,
  sanitizeUsersForStorage,
  writeStoredJson,
} from '../lib/storage';
import {
  buildHistoricalRecord,
  loadStoredHistoricalRecords,
} from '../services/auditHistoryService';
import {
  createBackupSnapshot,
  loadLocalBackupSnapshots,
  saveSnapshotToLocalList,
  validateAndParseBackupJson,
} from '../services/backupService';
import {
  CHECK_IN_EARLY_MS,
  CHECK_IN_LATE_MS,
  ChargerMutationInput,
  HOLD_VISIBILITY_MS,
  MODIFY_CUTOFF_MS,
  StationMutationInput,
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
} from '../services/domainOperations';
import {
  computeSocFromEnergy,
  probeSimulatedIoTStatus,
  simulateSessionTelemetry,
  validateChargerConnection,
} from '../services/simulatedIoT';
import {
  calculateSessionCost,
  preAuthorizeSimulatedPayment,
  processSimulatedPayment,
  voidSimulatedAuthorization,
} from '../services/simulatedPayment';
import {
  loadOperationalDataFromSupabase,
  sbAddCharger,
  sbAddPaymentMethod,
  sbAddVehicle,
  sbCancelReservation,
  sbCheckInAndStartSession,
  sbCreateReservation,
  sbCreateStation,
  sbDeleteCharger,
  sbDeletePaymentMethod,
  sbDeleteStation,
  sbDeleteVehicle,
  sbEndChargingSession,
  sbFlagCharger,
  sbModifyReservation,
  sbReconcileExpiredReservations,
  sbResolveFlagAndRestoreCharger,
  sbRetrySessionPayment,
  sbSetDefaultPaymentMethod,
  sbSetDefaultVehicle,
  sbStartWalkUpSession,
  sbSyncActiveSessionTelemetry,
  sbSyncChargerIoTStatus,
  sbToggleFlagBlockingSeverity,
  sbToggleProfileStatus,
  sbUpdateCharger,
  sbUpdateChargerStatus,
  sbUpdateFlagMaintenanceNote,
  sbUpdateProfileRole,
  sbUpdateOwnProfile,
  sbUpdateStation,
  sbUpdateVehicle,
} from '../services/supabaseDataService';
import {
  AccountStatus,
  BackupSnapshot,
  Charger,
  ChargerFlag,
  ChargerStatus,
  ChargingSession,
  ConnectorType,
  HistoricalRecord,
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

export { CHECK_IN_EARLY_MS, CHECK_IN_LATE_MS, MODIFY_CUTOFF_MS };

export interface ActionResult<T = undefined> {
  ok: boolean;
  data?: T;
  error?: string;
  warning?: string;
}

interface AppStateContextValue {
  currentUser: UserAccount | null;
  users: UserAccount[];
  stations: Station[];
  vehicles: Vehicle[];
  paymentMethods: PaymentMethod[];
  reservations: Reservation[];
  sessions: ChargingSession[];
  chargerFlags: ChargerFlag[];
  historicalRecords: HistoricalRecord[];
  backupSnapshots: BackupSnapshot[];
  lastCompletedSession: ChargingSession | null;
  clearLastCompletedSession: () => void;

  // Data loading & sync
  dataLoading: boolean;
  dataError: string | null;
  refreshOperationalData: () => Promise<void>;

  // Auth
  authLoading: boolean;
  authSessionError: string | null;
  clearAuthSessionError: () => void;
  signInWithEmail: (
    email: string,
    password?: string
  ) => Promise<{ ok: boolean; error?: string }>;
  registerDriver: (input: {
    fullName: string;
    email: string;
    phone: string;
    password?: string;
  }) => Promise<{ ok: boolean; error?: string; notice?: string }>;
  enterDemoRole: (role: UserRole) => void;
  switchRole: (role: UserRole) => void;
  signOut: () => Promise<void>;

  // Driver Profile: Vehicles & Payment Methods
  addVehicle: (
    vehicle: Omit<Vehicle, 'id' | 'userId'>
  ) => Promise<ActionResult<Vehicle>>;
  updateVehicle: (vehicle: Vehicle) => Promise<ActionResult<Vehicle>>;
  deleteVehicle: (vehicleId: string) => Promise<ActionResult>;
  setDefaultVehicle: (vehicleId: string) => Promise<ActionResult>;
  addPaymentMethod: (
    method: Omit<PaymentMethod, 'id' | 'userId' | 'simulatedToken'>
  ) => Promise<ActionResult<PaymentMethod>>;
  deletePaymentMethod: (methodId: string) => Promise<ActionResult>;
  setDefaultPaymentMethod: (methodId: string) => Promise<ActionResult>;

  // Driver Booking & Charging
  createReservation: (input: {
    stationId: string;
    chargerId: string;
    vehicleId: string;
    paymentMethodId: string;
    startTime: string;
    durationMinutes: number;
    gatewayBehavior?: SimulatedGatewayBehavior;
  }) => Promise<ActionResult<Reservation>>;
  modifyReservation: (input: {
    reservationId: string;
    startTime: string;
    durationMinutes: number;
    vehicleId: string;
  }) => Promise<ActionResult<Reservation>>;
  cancelReservation: (
    reservationId: string,
    options?: { simulateVoidFailure?: boolean }
  ) => Promise<ActionResult>;
  checkInAndStartSession: (
    reservationId: string,
    options?: { simulateIoTFault?: boolean }
  ) => Promise<ActionResult<ChargingSession>>;
  startWalkUpSession: (input: {
    stationId: string;
    chargerId: string;
    vehicleId: string;
    paymentMethodId?: string;
    simulateIoTFault?: boolean;
  }) => Promise<ActionResult<ChargingSession>>;
  endChargingSession: (
    sessionId: string,
    options?: {
      gatewayBehavior?: SimulatedGatewayBehavior;
      simulateMissingEnergy?: boolean;
    }
  ) => Promise<ActionResult<ChargingSession>>;
  retrySessionPayment: (
    sessionId: string,
    gatewayBehavior?: SimulatedGatewayBehavior
  ) => Promise<ActionResult<ChargingSession>>;
  flagCharger: (input: {
    stationId: string;
    chargerId: string;
    reason: string;
    isBlockingFault?: boolean;
  }) => Promise<ActionResult<ChargerFlag>>;

  // Admin Operations
  addStation: (input: StationMutationInput) => Promise<ActionResult<Station>>;
  updateStation: (
    stationId: string,
    input: StationMutationInput
  ) => Promise<ActionResult<Station>>;
  deleteStation: (stationId: string) => Promise<ActionResult>;
  addChargerToStation: (
    stationId: string,
    input: ChargerMutationInput
  ) => Promise<ActionResult<Charger>>;
  updateCharger: (
    stationId: string,
    chargerId: string,
    input: ChargerMutationInput
  ) => Promise<ActionResult<Charger>>;
  deleteCharger: (stationId: string, chargerId: string) => Promise<ActionResult>;
  updateChargerStatus: (
    stationId: string,
    chargerId: string,
    status: ChargerStatus,
    options?: {
      source?: 'admin_ui' | 'simulated_iot';
      iotFailuresRemaining?: number;
      iotOffline?: boolean;
    }
  ) => Promise<ActionResult>;
  syncChargerIoTStatus: (
    stationId: string,
    chargerId: string,
    options?: {
      targetStatus?: ChargerStatus;
      simulateOffline?: boolean;
      simulateAuditFailureCount?: number;
    }
  ) => Promise<ActionResult>;
  updateFlagMaintenanceNote: (
    flagId: string,
    note: string
  ) => Promise<ActionResult>;
  toggleFlagBlockingSeverity: (
    flagId: string,
    isBlockingFault: boolean
  ) => Promise<ActionResult>;
  resolveFlagAndRestoreCharger: (flagId: string) => Promise<ActionResult>;
  toggleUserAccountStatus: (
    userId: string
  ) => Promise<ActionResult<UserAccount>>;
  updateUserRole: (
    userId: string,
    role: UserRole
  ) => Promise<ActionResult<UserAccount>>;
    updateOwnProfile: (
    fullName: string,
    phone: string
  ) => Promise<ActionResult<UserAccount>>;

  // Backup & Recovery
  createManualBackup: () => BackupSnapshot;
  restoreFromBackupSnapshot: (snapshot: BackupSnapshot) => ActionResult;
  importAndValidateBackupJson: (
    rawJson: string
  ) => { ok: boolean; snapshot?: BackupSnapshot; error?: string };
}

const AppStateContext = createContext<AppStateContextValue | undefined>(undefined);

// S23: track inactivity per login session, not just per account.
// The JWT payload is used only as a storage identifier, never for authorization.
function idleSessionKey(session: { access_token: string; user: { id: string; last_sign_in_at?: string } } | null | undefined): string | null {
  if (!session) return null;
  try {
    const payload = session.access_token.split('.')[1];
    const base64 = payload.replace(/-/g, '+').replace(/_/g, '/');
    const claims = JSON.parse(atob(base64));
    if (typeof claims.session_id === 'string' && claims.session_id) {
      return `chargespot_idle_v2_${session.user.id}_${claims.session_id}`;
    }
  } catch {
    // Fall back to the login timestamp for older tokens.
  }
  return `chargespot_idle_v2_${session.user.id}_${session.user.last_sign_in_at ?? 'legacy'}`;
}

function readIdleActivity(key: string): number | null {
  try {
    const value = Number(localStorage.getItem(key));
    return Number.isFinite(value) && value > 0 && value <= Date.now() ? value : null;
  } catch {
    return null;
  }
}

function writeIdleActivity(key: string, value: number): void {
  try { localStorage.setItem(key, String(value)); } catch { /* Storage unavailable. */ }
}

function clearIdleActivity(key: string | null): void {
  if (!key) return;
  try { localStorage.removeItem(key); } catch { /* Storage unavailable. */ }
}


function isOverlappingInterval(
  startA: number,
  endA: number,
  startB: number,
  endB: number
): boolean {
  return startA < endB && endA > startB;
}

function deriveReconciledState(
  inputStations: Station[],
  inputReservations: Reservation[],
  inputSessions: ChargingSession[]
): {
  stations: Station[];
  reservations: Reservation[];
  changed: boolean;
} {
  const now = Date.now();
  let reservationsChanged = false;

  const chargerLookup = new Map<
    string,
    { status: ChargerStatus; hasBlockingFault: boolean }
  >();
  inputStations.forEach((st) =>
    st.chargers.forEach((ch) =>
      chargerLookup.set(ch.id, {
        status: ch.status,
        hasBlockingFault: Boolean(ch.hasBlockingFault),
      })
    )
  );

  const nextReservations = inputReservations.map((res) => {
    const startMs = new Date(res.startTime).getTime();
    const chargerMeta = chargerLookup.get(res.chargerId);

    if (
      res.status === ReservationStatus.RESERVED &&
      now > startMs + CHECK_IN_LATE_MS
    ) {
      reservationsChanged = true;
      const voidRes = voidSimulatedAuthorization({
        preAuthReference: res.preAuthReference,
      });
      return {
        ...res,
        status: ReservationStatus.NO_SHOW,
        preAuthStatus: voidRes.voided
          ? PreAuthStatus.VOIDED
          : PreAuthStatus.VOID_PENDING_REVIEW,
        updatedAt: new Date(now).toISOString(),
      };
    }

    const impactedByFault =
      chargerMeta?.status === ChargerStatus.OUT_OF_SERVICE ||
      chargerMeta?.hasBlockingFault;

    if (
      res.status === ReservationStatus.RESERVED &&
      impactedByFault &&
      !res.faultNotice
    ) {
      reservationsChanged = true;
      return {
        ...res,
        faultNotice:
          chargerMeta?.status === ChargerStatus.OUT_OF_SERVICE
            ? 'This charger is currently Out of Service due to a hardware fault. You may cancel with $0 fee.'
            : 'This charger has an unresolved blocking safety fault. You may cancel with $0 fee.',
      };
    }

    if (
      res.status === ReservationStatus.RESERVED &&
      !impactedByFault &&
      res.faultNotice
    ) {
      reservationsChanged = true;
      return {
        ...res,
        faultNotice: undefined,
      };
    }

    return res;
  });

  let stationsChanged = false;
  const nextStations = inputStations.map((st) => {
    let stationDirty = false;
    const nextChargers = st.chargers.map((ch) => {
      if (ch.status === ChargerStatus.OUT_OF_SERVICE) {
        return ch;
      }

      const hasActiveSession = inputSessions.some(
        (s) => s.chargerId === ch.id && s.status === SessionStatus.ACTIVE
      );
      if (hasActiveSession) {
        if (ch.status !== ChargerStatus.OCCUPIED) {
          stationDirty = true;
          return {
            ...ch,
            status: ChargerStatus.OCCUPIED,
            lastStatusChangedAt: new Date(now).toISOString(),
            lastStatusSource: 'System Reconciliation (Active Session)',
          };
        }
        return ch;
      }

      const hasImminentReservation = nextReservations.some((r) => {
        if (r.chargerId !== ch.id || r.status !== ReservationStatus.RESERVED) {
          return false;
        }
        const startMs = new Date(r.startTime).getTime();
        return (
          now >= startMs - HOLD_VISIBILITY_MS && now <= startMs + CHECK_IN_LATE_MS
        );
      });

      if (hasImminentReservation) {
        if (ch.status !== ChargerStatus.RESERVED) {
          stationDirty = true;
          return {
            ...ch,
            status: ChargerStatus.RESERVED,
            lastStatusChangedAt: new Date(now).toISOString(),
            lastStatusSource: 'System Reconciliation (Reservation Hold)',
          };
        }
        return ch;
      }

      if (
        ch.status === ChargerStatus.RESERVED ||
        ch.status === ChargerStatus.OCCUPIED
      ) {
        stationDirty = true;
        return {
          ...ch,
          status: ChargerStatus.AVAILABLE,
          lastStatusChangedAt: new Date(now).toISOString(),
          lastStatusSource: 'System Reconciliation (Hold Released)',
        };
      }

      return ch;
    });

    if (!stationDirty) return st;
    stationsChanged = true;
    return { ...st, chargers: nextChargers };
  });

  return {
    stations: nextStations,
    reservations: nextReservations,
    changed: reservationsChanged || stationsChanged,
  };
}

export const AppStateProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const supabaseConnected = isSupabaseConfigured();

  const [users, setUsers] = useState<UserAccount[]>(() =>
    supabaseConnected
      ? []
      : readStoredJson<UserAccount[]>(STORAGE_KEYS.USERS, SAMPLE_USERS)
  );
  const [currentUserId, setCurrentUserId] = useState<string | null>(() =>
    supabaseConnected
      ? null
      : readStoredJson<string | null>(STORAGE_KEYS.CURRENT_USER_ID, 'usr-driver-1')
  );
  const [supabaseProfile, setSupabaseProfile] = useState<UserAccount | null>(null);
  const [authLoading, setAuthLoading] = useState<boolean>(supabaseConnected);
  const [authSessionError, setAuthSessionError] = useState<string | null>(null);
  const authSyncSeqRef = useRef(0);
  const signingInRef = useRef(false);
  const signingOutRef = useRef(false);
  const idleSessionKeyRef = useRef<string | null>(null);
  const [idleAuthKey, setIdleAuthKey] = useState<string | null>(null);
  const updateIdleAuthKey = useCallback((key: string | null) => {
    idleSessionKeyRef.current = key;
    setIdleAuthKey(key);
  }, []);
  const clearAuthSessionError = useCallback(() => setAuthSessionError(null), []);

  const [dataLoading, setDataLoading] = useState<boolean>(false);
  const [dataError, setDataError] = useState<string | null>(null);
  const dataFetchSeqRef = useRef(0);
  const serverClockOffsetMsRef = useRef(0);
  const endingSessionIdsRef = useRef<Set<string>>(new Set());
  const telemetrySyncInFlightRef = useRef(false);

  const [vehicles, setVehicles] = useState<Vehicle[]>(() =>
    supabaseConnected
      ? []
      : readStoredJson<Vehicle[]>(STORAGE_KEYS.VEHICLES, SAMPLE_VEHICLES)
  );
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethod[]>(() =>
    supabaseConnected
      ? []
      : readStoredJson<PaymentMethod[]>(
          STORAGE_KEYS.PAYMENT_METHODS,
          SAMPLE_PAYMENT_METHODS
        )
  );
  const [chargerFlags, setChargerFlags] = useState<ChargerFlag[]>(() =>
    supabaseConnected
      ? []
      : readStoredJson<ChargerFlag[]>(
          STORAGE_KEYS.CHARGER_FLAGS,
          SAMPLE_CHARGER_FLAGS
        )
  );
  const [historicalRecords, setHistoricalRecords] = useState<HistoricalRecord[]>(
    () =>
      supabaseConnected
        ? []
        : loadStoredHistoricalRecords(SAMPLE_HISTORICAL_RECORDS)
  );
  const [backupSnapshots, setBackupSnapshots] = useState<BackupSnapshot[]>(() =>
    supabaseConnected ? [] : loadLocalBackupSnapshots()
  );

  // Hydrate stations, reservations, and sessions ONLY in local preview mode
  const initialReconciled = useMemo(() => {
    if (supabaseConnected) {
      return {
        stations: [] as Station[],
        reservations: [] as Reservation[],
        sessions: [] as ChargingSession[],
      };
    }
    const rawStoredStations = readStoredJson<Station[]>(
      STORAGE_KEYS.STATIONS,
      SAMPLE_STATIONS
    );
    const storedStations = migrateStationsSchema(rawStoredStations);
    const storedReservations = readStoredJson<Reservation[]>(
      STORAGE_KEYS.RESERVATIONS,
      createInitialSampleReservations()
    );
    const storedSessions = readStoredJson<ChargingSession[]>(
      STORAGE_KEYS.SESSIONS,
      createInitialSampleSessions()
    );
    const result = deriveReconciledState(
      storedStations,
      storedReservations,
      storedSessions
    );
    return {
      stations: result.stations,
      reservations: result.reservations,
      sessions: storedSessions,
    };
  }, [supabaseConnected]);

  const [stations, setStations] = useState<Station[]>(initialReconciled.stations);
  const [reservations, setReservations] = useState<Reservation[]>(
    initialReconciled.reservations
  );
  const [sessions, setSessions] = useState<ChargingSession[]>(
    initialReconciled.sessions
  );
  const [lastCompletedSession, setLastCompletedSession] =
    useState<ChargingSession | null>(null);

  // Persist domain entities to localStorage ONLY when Supabase is NOT configured
  useEffect(() => {
    if (!supabaseConnected) {
      writeStoredJson(STORAGE_KEYS.USERS, sanitizeUsersForStorage(users));
    }
  }, [users, supabaseConnected]);

  useEffect(() => {
    if (!supabaseConnected) {
      writeStoredJson(STORAGE_KEYS.CURRENT_USER_ID, currentUserId);
    }
  }, [currentUserId, supabaseConnected]);

  useEffect(() => {
    if (!supabaseConnected) {
      writeStoredJson(STORAGE_KEYS.STATIONS, stations);
    }
  }, [stations, supabaseConnected]);

  useEffect(() => {
    if (!supabaseConnected) {
      writeStoredJson(STORAGE_KEYS.VEHICLES, vehicles);
    }
  }, [vehicles, supabaseConnected]);

  useEffect(() => {
    if (!supabaseConnected) {
      writeStoredJson(
        STORAGE_KEYS.PAYMENT_METHODS,
        sanitizePaymentMethodsForStorage(paymentMethods)
      );
    }
  }, [paymentMethods, supabaseConnected]);

  useEffect(() => {
    if (!supabaseConnected) {
      writeStoredJson(STORAGE_KEYS.RESERVATIONS, reservations);
    }
  }, [reservations, supabaseConnected]);

  useEffect(() => {
    if (!supabaseConnected) {
      writeStoredJson(STORAGE_KEYS.SESSIONS, sessions);
    }
  }, [sessions, supabaseConnected]);

  useEffect(() => {
    if (!supabaseConnected) {
      writeStoredJson(STORAGE_KEYS.CHARGER_FLAGS, chargerFlags);
    }
  }, [chargerFlags, supabaseConnected]);

  useEffect(() => {
    if (!supabaseConnected) {
      writeStoredJson(STORAGE_KEYS.HISTORICAL_RECORDS, historicalRecords);
    }
  }, [historicalRecords, supabaseConnected]);

  useEffect(() => {
    if (!supabaseConnected) {
      writeStoredJson(STORAGE_KEYS.BACKUPS, backupSnapshots);
    }
  }, [backupSnapshots, supabaseConnected]);

  const clearOperationalState = useCallback(() => {
    setUsers([]);
    setStations([]);
    setVehicles([]);
    setPaymentMethods([]);
    setReservations([]);
    setSessions([]);
    setChargerFlags([]);
    setHistoricalRecords([]);
    setLastCompletedSession(null);
    setDataError(null);
    setDataLoading(false);
  }, []);

  const handleSessionExpiryIfNeeded = useCallback(
    (res: { requiresReauth?: boolean; error?: string }) => {
      if (res.requiresReauth && supabaseConnected) {
        authSyncSeqRef.current += 1;
        setSupabaseProfile(null);
        setAuthSessionError(
          res.error ??
            'Your authenticated session is missing or has expired. Please sign in again to continue.'
        );
      }
    },
    [supabaseConnected]
  );

  const refreshOperationalData = useCallback(async () => {
    if (!supabaseConnected) return;
    if (!supabaseProfile) {
      clearOperationalState();
      return;
    }

    const seq = ++dataFetchSeqRef.current;
    setDataLoading(true);
    setDataError(null);

    const res = await loadOperationalDataFromSupabase(supabaseProfile);
    if (seq !== dataFetchSeqRef.current) return;

    if (!res.ok || !res.data) {
      setDataError(res.error ?? 'Failed to synchronize data with Supabase.');
      setDataLoading(false);
      return;
    }

    const loaded = res.data;
    setUsers(loaded.users);
    setStations(loaded.stations);
    setVehicles(loaded.vehicles);
    setPaymentMethods(loaded.paymentMethods);
    setReservations(loaded.reservations);
    setChargerFlags(loaded.chargerFlags);
    setHistoricalRecords(loaded.historicalRecords);

    const calibrateFromSessions = (list: ChargingSession[]) => {
      for (const dbSession of list) {
        if (
          dbSession.userId === supabaseProfile.id &&
          dbSession.status === SessionStatus.ACTIVE &&
          !dbSession.endedAt
        ) {
          const startedMs = new Date(dbSession.startedAt).getTime();
          if (!Number.isFinite(startedMs)) continue;
          if (dbSession.elapsedSeconds === 0) {
            serverClockOffsetMsRef.current = startedMs - Date.now();
          } else {
            const approxServerNowMs =
              startedMs + dbSession.elapsedSeconds * 1000 + 500;
            if (
              Math.abs(
                Date.now() + serverClockOffsetMsRef.current - approxServerNowMs
              ) > 2000
            ) {
              serverClockOffsetMsRef.current = approxServerNowMs - Date.now();
            }
          }
          break;
        }
      }
    };
    calibrateFromSessions(loaded.sessions);
    setSessions(loaded.sessions);

    setDataLoading(false);
  }, [supabaseConnected, supabaseProfile, clearOperationalState]);

  const syncSupabaseUser = useCallback(
    async (userId: string | null) => {
      if (!supabaseConnected || !supabase) {
        setAuthLoading(false);
        return;
      }

      const seq = ++authSyncSeqRef.current;

      if (!userId) {
        setSupabaseProfile(null);
        setAuthLoading(false);
        return;
      }

      const profileRes = await fetchSupabaseProfile(userId);
      if (seq !== authSyncSeqRef.current) return;

      if (!profileRes.profile) {
        await supabase.auth.signOut();
        if (seq !== authSyncSeqRef.current) return;
        setSupabaseProfile(null);
        setAuthSessionError(
          profileRes.error ??
            'No profile found in public.profiles for this account.'
        );
        setAuthLoading(false);
        return;
      }

      if (profileRes.profile.status === AccountStatus.SUSPENDED) {
        await supabase.auth.signOut();
        if (seq !== authSyncSeqRef.current) return;
        setSupabaseProfile(null);
        setAuthSessionError(
          'This account is currently suspended. Contact a System Administrator.'
        );
        setAuthLoading(false);
        return;
      }

      setSupabaseProfile(profileRes.profile);
      setAuthSessionError(null);
      setAuthLoading(false);
    },
    [supabaseConnected]
  );

  // Restore authenticated Supabase session on reload and listen for auth changes
  useEffect(() => {
    if (!supabaseConnected || !supabase) {
      setAuthLoading(false);
      return;
    }

    const client = supabase;
    let isMounted = true;

    const initSession = async () => {
      try {
        const { data, error } = await client.auth.getSession();
        if (!isMounted || signingInRef.current || signingOutRef.current) return;
        if (error) {
          setAuthSessionError(error.message);
          setSupabaseProfile(null);
          setAuthLoading(false);
          return;
        }
        const activeUserId =
          data.session?.user?.id && data.session?.access_token
            ? data.session.user.id
            : null;
        updateIdleAuthKey(idleSessionKey(data.session));
        await syncSupabaseUser(activeUserId);
      } catch (err) {
        if (!isMounted) return;
        setAuthSessionError(
          err instanceof Error ? err.message : 'Failed to restore session.'
        );
        setSupabaseProfile(null);
        setAuthLoading(false);
      }
    };

    void initSession();

    const {
      data: { subscription },
    } = client.auth.onAuthStateChange((event, session) => {
      if (!isMounted) return;
      if (event === 'SIGNED_OUT') {
        clearIdleActivity(idleSessionKeyRef.current);
        updateIdleAuthKey(null);
        authSyncSeqRef.current += 1;
        setSupabaseProfile(null);
        setAuthLoading(false);
        return;
      }
      if (signingInRef.current || signingOutRef.current) return;
      updateIdleAuthKey(idleSessionKey(session));
      const activeUserId =
        session?.user?.id && session?.access_token ? session.user.id : null;
      queueMicrotask(() => {
        if (isMounted && !signingInRef.current && !signingOutRef.current) {
          void syncSupabaseUser(activeUserId);
        }
      });
    });

    return () => {
      isMounted = false;
      subscription.unsubscribe();
    };
  }, [supabaseConnected, syncSupabaseUser, updateIdleAuthKey]);

  // Automatically hydrate operational data whenever authenticated profile changes
  useEffect(() => {
    if (!supabaseConnected) return;
    if (supabaseProfile) {
      void refreshOperationalData();
    } else {
      dataFetchSeqRef.current += 1;
      clearOperationalState();
    }
  }, [supabaseConnected, supabaseProfile, refreshOperationalData, clearOperationalState]);

  const currentUser = useMemo(() => {
    if (supabaseConnected) {
      return supabaseProfile;
    }
    return users.find((u) => u.id === currentUserId) ?? null;
  }, [supabaseConnected, supabaseProfile, users, currentUserId]);

  // Periodic background reconciliation (DB RPC in connected mode, local derivation in preview mode)
  useEffect(() => {
    if (supabaseConnected) {
      if (!supabaseProfile) return;
      const interval = window.setInterval(async () => {
        const res = await sbReconcileExpiredReservations();
        if (
          res.ok &&
          res.data &&
          (res.data.expiredNoShows > 0 ||
            res.data.releasedChargers > 0 ||
            res.data.reservedChargers > 0 ||
            res.data.occupiedChargers > 0)
        ) {
          await refreshOperationalData();
        }
      }, 30_000);
      return () => window.clearInterval(interval);
    }

    const interval = window.setInterval(() => {
      const reconciled = deriveReconciledState(stations, reservations, sessions);
      if (reconciled.changed) {
        setReservations(reconciled.reservations);
        setStations(reconciled.stations);
      }
    }, 5000);

    return () => window.clearInterval(interval);
  }, [
    supabaseConnected,
    supabaseProfile,
    refreshOperationalData,
    stations,
    reservations,
    sessions,
  ]);

  // Periodic automatic local browser backup snapshots ONLY in local preview mode
  useEffect(() => {
    if (supabaseConnected) return;

    if (backupSnapshots.length === 0) {
      const initial = createBackupSnapshot(
        {
          users,
          stations,
          vehicles,
          paymentMethods,
          reservations,
          sessions,
          chargerFlags,
          historicalRecords,
        },
        'auto'
      );
      setBackupSnapshots([initial]);
    }

    const timer = window.setInterval(() => {
      const snapshot = createBackupSnapshot(
        {
          users,
          stations,
          vehicles,
          paymentMethods,
          reservations,
          sessions,
          chargerFlags,
          historicalRecords,
        },
        'auto'
      );
      setBackupSnapshots((prev) => saveSnapshotToLocalList(snapshot, prev));
    }, 120_000);

    return () => window.clearInterval(timer);
  }, [
    supabaseConnected,
    backupSnapshots.length,
    users,
    stations,
    vehicles,
    paymentMethods,
    reservations,
    sessions,
    chargerFlags,
    historicalRecords,
  ]);

  const stationsRef = useRef(stations);
  stationsRef.current = stations;
  const vehiclesRef = useRef(vehicles);
  vehiclesRef.current = vehicles;
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  const activeAuthUserId = supabaseConnected
    ? supabaseProfile?.id ?? null
    : currentUserId;

  const activeSessionIdsKey = useMemo(
    () =>
      sessions
        .filter((s) => s.status === SessionStatus.ACTIVE && !s.endedAt)
        .map((s) => s.id)
        .sort()
        .join(','),
    [sessions]
  );

  // Server-authoritative telemetry sync (Supabase connected mode) or local simulation tick (preview mode)
  useEffect(() => {
    if (!activeSessionIdsKey) return;

    const applyLocalTelemetryTick = (advanceOneSecond: boolean) => {
      setSessions((prevSessions) =>
        prevSessions.map((session) => {
          if (session.status !== SessionStatus.ACTIVE || session.endedAt) {
            return session;
          }

          const station = stationsRef.current.find(
            (st) => st.id === session.stationId
          );
          const charger = station?.chargers.find(
            (ch) => ch.id === session.chargerId
          );
          const vehicle = vehiclesRef.current.find(
            (v) => v.id === session.vehicleId
          );

          const maxPowerKw = charger?.maxPowerKw ?? 150;
          const batteryCapacityKwh =
            session.batteryCapacityKwhSnapshot ??
            vehicle?.batteryCapacityKwh ??
            75;
          const pricePerKwh =
            session.pricePerKwhSnapshot ??
            getEffectiveChargerPrice(charger, station);

          const startedMs = new Date(session.startedAt).getTime();
          const wallClockElapsed = Number.isFinite(startedMs)
            ? Math.max(
                session.elapsedSeconds,
                Math.floor(
                  (Date.now() + serverClockOffsetMsRef.current - startedMs) /
                    1000
                )
              )
            : session.elapsedSeconds;

          const nextElapsed = advanceOneSecond
            ? Math.max(session.elapsedSeconds + 1, wallClockElapsed)
            : wallClockElapsed;

          const simulated = simulateSessionTelemetry({
            maxPowerKw,
            batteryCapacityKwh,
            startingSoc: session.startingSoc,
            elapsedSeconds: nextElapsed,
          });

          const nextEnergy = Math.max(
            session.energyDeliveredKwh ?? 0,
            simulated.energyDeliveredKwh
          );
          const nextPeakPowerKw = Math.max(
            session.peakPowerKw,
            session.currentPowerKw,
            simulated.peakPowerKw
          );
          const nextSoc = computeSocFromEnergy({
            startingSoc: session.startingSoc,
            energyDeliveredKwh: nextEnergy,
            batteryCapacityKwh,
          });
          const nextPowerKw = nextSoc >= 100 ? 0 : simulated.currentPowerKw;
          const breakdown = calculateSessionCost({
            energyDeliveredKwh: nextEnergy,
            pricePerKwh,
          });

          return {
            ...session,
            elapsedSeconds: nextElapsed,
            energyDeliveredKwh: nextEnergy,
            currentPowerKw: nextPowerKw,
            peakPowerKw: nextPeakPowerKw,
            currentSoc: nextSoc,
            totalCost: breakdown.totalCost,
            batteryCapacityKwhSnapshot:
              session.batteryCapacityKwhSnapshot ?? batteryCapacityKwh,
          };
        })
      );
    };

    const syncActiveSessionsToSupabase = async () => {
      if (!supabaseConnected || !activeAuthUserId) return;
      if (telemetrySyncInFlightRef.current) return;

      const ownedActive = sessionsRef.current.filter(
        (s) =>
          s.status === SessionStatus.ACTIVE &&
          !s.endedAt &&
          s.userId === activeAuthUserId &&
          !endingSessionIdsRef.current.has(s.id)
      );
      if (ownedActive.length === 0) return;

      telemetrySyncInFlightRef.current = true;
      try {
        for (const active of ownedActive) {
          if (endingSessionIdsRef.current.has(active.id)) continue;
          const res = await sbSyncActiveSessionTelemetry(active.id);
          if (!res.ok || !res.data) {
            if (res.requiresReauth) {
              handleSessionExpiryIfNeeded(res);
            }
            continue;
          }
          const synced = res.data;
          setSessions((prev) =>
            prev.map((s) => {
              if (s.id !== synced.id) return s;
              if (synced.status !== SessionStatus.ACTIVE || synced.endedAt) {
                return synced;
              }
              // Keep non-decreasing monotonic values while adopting server-calculated telemetry
              return {
                ...synced,
                elapsedSeconds: Math.max(s.elapsedSeconds, synced.elapsedSeconds),
                energyDeliveredKwh: Math.max(
                  s.energyDeliveredKwh ?? 0,
                  synced.energyDeliveredKwh ?? 0
                ),
                peakPowerKw: Math.max(s.peakPowerKw, synced.peakPowerKw),
              };
            })
          );
        }
      } finally {
        telemetrySyncInFlightRef.current = false;
      }
    };

    if (supabaseConnected) {
      const serverSyncTimer = window.setInterval(() => {
        void syncActiveSessionsToSupabase();
      }, 1000);

      const handleVisibilityChange = () => {
        if (document.visibilityState === 'visible') {
          void syncActiveSessionsToSupabase();
        }
      };
      document.addEventListener('visibilitychange', handleVisibilityChange);

      return () => {
        window.clearInterval(serverSyncTimer);
        document.removeEventListener('visibilitychange', handleVisibilityChange);
      };
    }

    const localTickTimer = window.setInterval(() => {
      applyLocalTelemetryTick(true);
    }, 1000);

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        applyLocalTelemetryTick(false);
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      window.clearInterval(localTickTimer);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [
    activeSessionIdsKey,
    supabaseConnected,
    activeAuthUserId,
    handleSessionExpiryIfNeeded,
  ]);

  // --- Auth Actions ---

  const signInWithEmail = async (
    email: string,
    password = ''
  ): Promise<{ ok: boolean; error?: string }> => {
    if (signingInRef.current || signingOutRef.current) {
      return { ok: false, error: 'Please wait for the current authentication operation.' };
    }
    signingInRef.current = true;
    authSyncSeqRef.current += 1;
    try {
      const normalized = email.trim().toLowerCase();

      if (supabaseConnected && supabase) {
        if (!normalized.includes('@')) {
          return { ok: false, error: 'Please enter a valid email address.' };
        }
        if (!password) {
          return { ok: false, error: 'Please enter your password.' };
        }

        setAuthSessionError(null);
        const { data, error } = await supabase.auth.signInWithPassword({
          email: normalized,
          password,
        });

        if (error) {
          return { ok: false, error: error.message };
        }

        if (!data.user || !data.session) {
          return {
            ok: false,
            error: 'Authentication failed: no user session returned.',
          };
        }

        const profileRes = await fetchSupabaseProfile(data.user.id);
        if (!profileRes.profile) {
          authSyncSeqRef.current += 1;
          await supabase.auth.signOut();
          setSupabaseProfile(null);
          const msg =
            profileRes.error ??
            'No profile found in public.profiles for this account.';
          setAuthSessionError(msg);
          return { ok: false, error: msg };
        }

        if (profileRes.profile.status === AccountStatus.SUSPENDED) {
          authSyncSeqRef.current += 1;
          await supabase.auth.signOut();
          setSupabaseProfile(null);
          const msg =
            'This account is currently suspended. Contact a System Administrator.';
          setAuthSessionError(msg);
          return { ok: false, error: msg };
        }
        const key = idleSessionKey(data.session);
        if (key) writeIdleActivity(key, Date.now());
        updateIdleAuthKey(key);
        authSyncSeqRef.current += 1;
        setSupabaseProfile(profileRes.profile);
        setAuthSessionError(null);
        setAuthLoading(false);
        return { ok: true };
      }

      const matched = users.find((u) => u.email.toLowerCase() === normalized);
      if (!matched) {
        return {
          ok: false,
          error:
            'No account found for that email. Try one of the sample accounts or register as a new driver.',
        };
      }
      if (matched.status === AccountStatus.SUSPENDED) {
        return {
          ok: false,
          error: 'This account is currently suspended. Contact a System Admin.',
        };
      }
      writeIdleActivity(`chargespot_idle_v2_demo_${matched.id}`, Date.now());
      setCurrentUserId(matched.id);
      return { ok: true };
    } finally {
      signingInRef.current = false;
      setAuthLoading(false);
    }
  };

  const registerDriver = async (input: {
    fullName: string;
    email: string;
    phone: string;
    password?: string;
  }): Promise<{ ok: boolean; error?: string; notice?: string }> => {
    const normalized = input.email.trim().toLowerCase();
    if (!input.fullName.trim() || !normalized.includes('@')) {
      return { ok: false, error: 'Please provide a valid full name and email.' };
    }

    if (supabaseConnected && supabase) {
      const password = input.password ?? '';
      if (password.length < 6) {
        return {
          ok: false,
          error: 'Password must be at least 6 characters long.',
        };
      }

      setAuthSessionError(null);
      const { data, error } = await supabase.auth.signUp({
        email: normalized,
        password,
        options: {
          data: {
            full_name: input.fullName.trim(),
            phone: input.phone.trim(),
          },
        },
      });

      if (error) {
        return { ok: false, error: error.message };
      }

      if (
        data.user &&
        Array.isArray(data.user.identities) &&
        data.user.identities.length === 0
      ) {
        return {
          ok: false,
          error:
            'An account with this email already exists. Please sign in instead.',
        };
      }

      if (!data.session) {
        return {
          ok: true,
          notice:
            'Account created. Please check your email inbox to confirm your address before signing in.',
        };
      }

      if (data.user) {
        let profileRes = await fetchSupabaseProfile(data.user.id);
        if (!profileRes.profile) {
          await new Promise((resolve) => setTimeout(resolve, 250));
          profileRes = await fetchSupabaseProfile(data.user.id);
        }
        if (!profileRes.profile) {
          authSyncSeqRef.current += 1;
          await supabase.auth.signOut();
          setSupabaseProfile(null);
          return {
            ok: false,
            error:
              profileRes.error ??
              'Driver profile could not be loaded from public.profiles.',
          };
        }
        if (profileRes.profile.status === AccountStatus.SUSPENDED) {
          authSyncSeqRef.current += 1;
          await supabase.auth.signOut();
          setSupabaseProfile(null);
          return {
            ok: false,
            error:
              'This account is currently suspended. Contact a System Administrator.',
          };
        }
        const key = idleSessionKey(data.session);
        if (key) writeIdleActivity(key, Date.now());
        updateIdleAuthKey(key);
        authSyncSeqRef.current += 1;
        setSupabaseProfile(profileRes.profile);
        setAuthSessionError(null);
      }

      return { ok: true };
    }

    if (users.some((u) => u.email.toLowerCase() === normalized)) {
      return {
        ok: false,
        error: 'An account with this email already exists. Please sign in instead.',
      };
    }

    const newUser: UserAccount = {
      id: `usr-${Date.now()}`,
      email: normalized,
      fullName: input.fullName.trim(),
      phone: input.phone.trim() || '+1 (415) 555-0100',
      role: UserRole.DRIVER,
      status: AccountStatus.ACTIVE,
      createdAt: new Date().toISOString(),
    };

    setUsers((prev) => [newUser, ...prev]);
    setCurrentUserId(newUser.id);
    return { ok: true };
  };

  const enterDemoRole = (role: UserRole) => {
    if (supabaseConnected) return;
    const target = users.find(
      (u) => u.role === role && u.status === AccountStatus.ACTIVE
    );
    if (target) {
      setCurrentUserId(target.id);
    }
  };

  const switchRole = (role: UserRole) => {
    if (supabaseConnected) return;
    const target = users.find(
      (u) => u.role === role && u.status === AccountStatus.ACTIVE
    );
    if (target) {
      setCurrentUserId(target.id);
    }
  };

  const signOut = async (scope: 'global' | 'local' = 'global') => {
    if (signingOutRef.current || signingInRef.current) return;
    signingOutRef.current = true;
    const key = supabaseConnected
      ? idleSessionKeyRef.current
      : currentUser?.id ? `chargespot_idle_v2_demo_${currentUser.id}` : null;
    try {
      if (supabaseConnected && supabase) {
        authSyncSeqRef.current += 1;
        const { error } = await supabase.auth.signOut({ scope });
        if (error) {
          setAuthSessionError(error.message);
          return;
        }
        clearIdleActivity(key);
        updateIdleAuthKey(null);
        setSupabaseProfile(null);
        setAuthSessionError(null);
        clearOperationalState();
        return;
      }
      clearIdleActivity(key);
      setCurrentUserId(null);
    } catch (error) {
      setAuthSessionError(error instanceof Error ? error.message : 'Failed to sign out.');
    } finally {
      signingOutRef.current = false;
    }
  };

  // S23 - Automatic logout after inactivity (temporary 30-second test).
  const signOutRef = useRef(signOut);
  useEffect(() => {
    signOutRef.current = signOut;
  });

  useEffect(() => {
    if (!currentUser?.id) return;
    const storageKey = supabaseConnected
      ? idleAuthKey
      : `chargespot_idle_v2_demo_${currentUser.id}`;
    if (!storageKey) return;

    const IDLE_TIMEOUT_MS = 15 * 60 * 1000;
    let lastActivity = readIdleActivity(storageKey) ?? Date.now();
    let checking = false;
    let disposed = false;
    writeIdleActivity(storageKey, lastActivity);

    const isCurrent = () => !disposed && !signingInRef.current &&
      !signingOutRef.current && (!supabaseConnected || idleSessionKeyRef.current === storageKey);

    const refreshActivity = () => {
      const saved = readIdleActivity(storageKey);
      if (saved !== null) lastActivity = Math.max(lastActivity, saved);
    };

    const resetTimer = () => {
      if (!isCurrent()) return;
      refreshActivity();
      if (Date.now() - lastActivity >= IDLE_TIMEOUT_MS) return;
      lastActivity = Date.now();
      writeIdleActivity(storageKey, lastActivity);
    };

    const checkTimeout = async () => {
      if (!isCurrent() || checking) return;
      refreshActivity();
      if (Date.now() - lastActivity < IDLE_TIMEOUT_MS) return;
      checking = true;
      try {
        if (supabaseConnected && supabase) {
          const { data, error } = await supabase.auth.getSession();
          if (error || idleSessionKey(data.session) !== storageKey) return;
        }
        if (!isCurrent()) return;
        refreshActivity();
        if (Date.now() - lastActivity >= IDLE_TIMEOUT_MS) {
          await signOutRef.current('local');
        }
      } catch (error) {
        console.warn('Idle session check failed:', error);
      } finally {
        checking = false;
      }
    };

    const events = ['mousemove', 'mousedown', 'keydown', 'touchstart', 'scroll'];
    events.forEach((event) => window.addEventListener(event, resetTimer, true));
    const timer = window.setInterval(() => { void checkTimeout(); }, 1000);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') void checkTimeout();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    void checkTimeout();

    return () => {
      disposed = true;
      window.clearInterval(timer);
      events.forEach((event) => window.removeEventListener(event, resetTimer, true));
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [currentUser?.id, supabaseConnected, idleAuthKey]);

  // --- Vehicles (UC03) ---

  const validateVehicleInput = (input: {
    make: string;
    model: string;
    year: number;
    licensePlate: string;
    connectorType: ConnectorType;
    batteryCapacityKwh: number;
  }): string | null => {
    if (!input.make.trim() || !input.model.trim()) {
      return 'Vehicle make and model are required.';
    }
    if (!Number.isInteger(input.year) || input.year < 2008 || input.year > 2027) {
      return 'Model year must be between 2008 and 2027.';
    }
    const cleanPlate = input.licensePlate.trim().toUpperCase();
    if (!/^[A-Z0-9 -]{2,12}$/.test(cleanPlate)) {
      return 'Enter a valid license plate (2–12 alphanumeric characters).';
    }
    if (!Object.values(ConnectorType).includes(input.connectorType)) {
      return 'Select a valid connector type.';
    }
    if (
      !Number.isFinite(input.batteryCapacityKwh) ||
      input.batteryCapacityKwh <= 0 ||
      input.batteryCapacityKwh > 300
    ) {
      return 'Battery capacity must be greater than 0 kWh (up to 300 kWh).';
    }
    return null;
  };

  const addVehicle = async (
    vehicleInput: Omit<Vehicle, 'id' | 'userId'>
  ): Promise<ActionResult<Vehicle>> => {
    if (!currentUser) {
      return { ok: false, error: 'You must be signed in to add a vehicle.' };
    }
    const err = validateVehicleInput(vehicleInput);
    if (err) return { ok: false, error: err };

    if (supabaseConnected) {
      const userVehicleCount = vehicles.filter(
        (v) => v.userId === currentUser.id
      ).length;
      const res = await sbAddVehicle(
        currentUser.id,
        vehicleInput,
        userVehicleCount
      );
      if (!res.ok) return { ok: false, error: res.error };
      await refreshOperationalData();
      return { ok: true, data: res.data };
    }

    const newVehicle: Vehicle = {
      ...vehicleInput,
      make: vehicleInput.make.trim(),
      model: vehicleInput.model.trim(),
      licensePlate: vehicleInput.licensePlate.trim().toUpperCase(),
      id: `veh-${Date.now()}`,
      userId: currentUser.id,
    };

    setVehicles((prev) => {
      const updated = newVehicle.isDefault
        ? prev.map((v) =>
            v.userId === currentUser.id ? { ...v, isDefault: false } : v
          )
        : prev;
      return [...updated, newVehicle];
    });
    return { ok: true, data: newVehicle };
  };

  const updateVehicle = async (
    updatedVehicle: Vehicle
  ): Promise<ActionResult<Vehicle>> => {
    const err = validateVehicleInput(updatedVehicle);
    if (err) return { ok: false, error: err };

    if (supabaseConnected) {
      if (!currentUser) {
        return { ok: false, error: 'You must be signed in to update a vehicle.' };
      }
      const res = await sbUpdateVehicle(currentUser.id, updatedVehicle);
      if (!res.ok) return { ok: false, error: res.error };
      await refreshOperationalData();
      return { ok: true, data: res.data };
    }

    const normalized: Vehicle = {
      ...updatedVehicle,
      make: updatedVehicle.make.trim(),
      model: updatedVehicle.model.trim(),
      licensePlate: updatedVehicle.licensePlate.trim().toUpperCase(),
    };

    setVehicles((prev) =>
      prev.map((v) => {
        if (v.id === normalized.id) return normalized;
        if (normalized.isDefault && v.userId === normalized.userId) {
          return { ...v, isDefault: false };
        }
        return v;
      })
    );
    return { ok: true, data: normalized };
  };

  const deleteVehicle = async (vehicleId: string): Promise<ActionResult> => {
    if (supabaseConnected) {
      if (!currentUser) {
        return { ok: false, error: 'You must be signed in to delete a vehicle.' };
      }
      const res = await sbDeleteVehicle(currentUser.id, vehicleId);
      if (!res.ok) return { ok: false, error: res.error };
      await refreshOperationalData();
      return { ok: true };
    }

    setVehicles((prev) => {
      const target = prev.find((v) => v.id === vehicleId);
      const remaining = prev.filter((v) => v.id !== vehicleId);
      if (target?.isDefault) {
        const nextUserVehicle = remaining.find(
          (v) => v.userId === target.userId
        );
        if (nextUserVehicle) {
          return remaining.map((v) =>
            v.id === nextUserVehicle.id ? { ...v, isDefault: true } : v
          );
        }
      }
      return remaining;
    });
    return { ok: true };
  };

  const setDefaultVehicle = async (vehicleId: string): Promise<ActionResult> => {
    if (!currentUser) {
      return { ok: false, error: 'Authentication required.' };
    }

    if (supabaseConnected) {
      const res = await sbSetDefaultVehicle(currentUser.id, vehicleId);
      if (!res.ok) return { ok: false, error: res.error };
      await refreshOperationalData();
      return { ok: true };
    }

    setVehicles((prev) =>
      prev.map((v) =>
        v.userId === currentUser.id ? { ...v, isDefault: v.id === vehicleId } : v
      )
    );
    return { ok: true };
  };

  // --- Payment Methods (UC03 - Simulated Tokens only) ---

  const addPaymentMethod = async (
    methodInput: Omit<PaymentMethod, 'id' | 'userId' | 'simulatedToken'>
  ): Promise<ActionResult<PaymentMethod>> => {
    if (!currentUser) {
      return { ok: false, error: 'You must be signed in to add a payment method.' };
    }
    const cleanLast4 = methodInput.last4.replace(/\D/g, '');
    if (cleanLast4.length !== 4) {
      return {
        ok: false,
        error: 'Enter exactly 4 digits for the simulated card suffix.',
      };
    }
    if (!methodInput.cardholderName.trim()) {
      return { ok: false, error: 'Cardholder name is required.' };
    }
    if (
      !Number.isInteger(methodInput.expMonth) ||
      methodInput.expMonth < 1 ||
      methodInput.expMonth > 12
    ) {
      return { ok: false, error: 'Expiration month must be between 1 and 12.' };
    }
    const nowDate = new Date();
    const currentYear = nowDate.getFullYear();
    const currentMonth = nowDate.getMonth() + 1;
    if (
      !Number.isInteger(methodInput.expYear) ||
      methodInput.expYear < currentYear ||
      (methodInput.expYear === currentYear &&
        methodInput.expMonth < currentMonth)
    ) {
      return {
        ok: false,
        error: 'Simulated payment method expiration date cannot be in the past.',
      };
    }

    if (supabaseConnected) {
      const userMethodCount = paymentMethods.filter(
        (pm) => pm.userId === currentUser.id
      ).length;
      const res = await sbAddPaymentMethod(
        currentUser.id,
        { ...methodInput, last4: cleanLast4 },
        userMethodCount
      );
      if (!res.ok) return { ok: false, error: res.error };
      await refreshOperationalData();
      return { ok: true, data: res.data };
    }

    const tokenSuffix = Math.random().toString(36).slice(2, 7);
    const newMethod: PaymentMethod = {
      ...methodInput,
      cardholderName: methodInput.cardholderName.trim(),
      last4: cleanLast4,
      id: `pm-${Date.now()}`,
      userId: currentUser.id,
      simulatedToken: `tok_sim_${methodInput.brand.toLowerCase()}_${cleanLast4}_${tokenSuffix}`,
    };

    setPaymentMethods((prev) => {
      const updated = newMethod.isDefault
        ? prev.map((pm) =>
            pm.userId === currentUser.id ? { ...pm, isDefault: false } : pm
          )
        : prev;
      return [...updated, newMethod];
    });
    return { ok: true, data: newMethod };
  };

  const deletePaymentMethod = async (
    methodId: string
  ): Promise<ActionResult> => {
    if (supabaseConnected) {
      if (!currentUser) {
        return { ok: false, error: 'Authentication required.' };
      }
      const res = await sbDeletePaymentMethod(currentUser.id, methodId);
      if (!res.ok) return { ok: false, error: res.error };
      await refreshOperationalData();
      return { ok: true };
    }

    setPaymentMethods((prev) => {
      const target = prev.find((pm) => pm.id === methodId);
      const remaining = prev.filter((pm) => pm.id !== methodId);
      if (target?.isDefault) {
        const nextMethod = remaining.find((pm) => pm.userId === target.userId);
        if (nextMethod) {
          return remaining.map((pm) =>
            pm.id === nextMethod.id ? { ...pm, isDefault: true } : pm
          );
        }
      }
      return remaining;
    });
    return { ok: true };
  };

  const setDefaultPaymentMethod = async (
    methodId: string
  ): Promise<ActionResult> => {
    if (!currentUser) {
      return { ok: false, error: 'Authentication required.' };
    }

    if (supabaseConnected) {
      const res = await sbSetDefaultPaymentMethod(currentUser.id, methodId);
      if (!res.ok) return { ok: false, error: res.error };
      await refreshOperationalData();
      return { ok: true };
    }

    setPaymentMethods((prev) =>
      prev.map((pm) =>
        pm.userId === currentUser.id
          ? { ...pm, isDefault: pm.id === methodId }
          : pm
      )
    );
    return { ok: true };
  };

  // --- Booking & Charging Workflows ---

  const createReservation = async (input: {
    stationId: string;
    chargerId: string;
    vehicleId: string;
    paymentMethodId: string;
    startTime: string;
    durationMinutes: number;
    gatewayBehavior?: SimulatedGatewayBehavior;
  }): Promise<ActionResult<Reservation>> => {
    if (!currentUser) {
      return { ok: false, error: 'You must be signed in to reserve a charger.' };
    }

    if (supabaseConnected) {
      const res = await sbCreateReservation(input);
      if (!res.ok) {
        handleSessionExpiryIfNeeded(res);
        return { ok: false, error: res.error };
      }
      await refreshOperationalData();
      return { ok: true, data: res.data };
    }

    const station = stations.find((s) => s.id === input.stationId);
    const charger = station?.chargers.find((c) => c.id === input.chargerId);
    if (!station || !charger) {
      return { ok: false, error: 'Selected station or charger port was not found.' };
    }

    if (charger.status === ChargerStatus.OUT_OF_SERVICE) {
      return {
        ok: false,
        error: `${charger.portId} (${charger.bayCode}) is currently Out of Service and cannot be reserved.`,
      };
    }

    if (charger.hasBlockingFault) {
      return {
        ok: false,
        error: `${charger.portId} (${charger.bayCode}) is flagged with a blocking safety fault and cannot be reserved.`,
      };
    }

    const userVehicle = vehicles.find(
      (v) => v.id === input.vehicleId && v.userId === currentUser.id
    );
    if (!userVehicle) {
      return {
        ok: false,
        error:
          'A registered vehicle is required before reserving. Add a vehicle in Account.',
      };
    }

    const userPayment = paymentMethods.find(
      (pm) => pm.id === input.paymentMethodId && pm.userId === currentUser.id
    );
    if (!userPayment) {
      return {
        ok: false,
        error:
          'A saved simulated payment method is required before reserving. Add one in Account.',
      };
    }

    const startMs = new Date(input.startTime).getTime();
    if (!Number.isFinite(startMs)) {
      return { ok: false, error: 'Please enter a valid reservation start time.' };
    }

    if (startMs < Date.now()) {
      return {
        ok: false,
        error: 'Reservations cannot be scheduled in the past.',
      };
    }

    if (!Number.isFinite(input.durationMinutes) || input.durationMinutes <= 0) {
      return {
        ok: false,
        error: 'Reservation end time must be after the start time.',
      };
    }

    const endMs = startMs + input.durationMinutes * 60_000;
    if (endMs <= startMs) {
      return {
        ok: false,
        error: 'Reservation end time must be strictly after start time.',
      };
    }

    const hasOverlap = reservations.some((r) => {
      if (r.chargerId !== charger.id) return false;
      if (
        r.status !== ReservationStatus.RESERVED &&
        r.status !== ReservationStatus.ACTIVE
      ) {
        return false;
      }
      const rStart = new Date(r.startTime).getTime();
      const rEnd = new Date(r.endTime).getTime();
      return isOverlappingInterval(startMs, endMs, rStart, rEnd);
    });

    if (hasOverlap) {
      return {
        ok: false,
        error: `${charger.portId} already has a reservation overlapping this time window.`,
      };
    }

    const hasActiveSession = sessions.some(
      (s) => s.chargerId === charger.id && s.status === SessionStatus.ACTIVE
    );
    if (hasActiveSession && startMs < Date.now() + 30 * 60_000) {
      return {
        ok: false,
        error: `${charger.portId} is currently Occupied. Choose a later time slot or another port.`,
      };
    }

    const chargerRate = getEffectiveChargerPrice(charger, station);
    const estimatedKwh = Math.min(
      (charger.maxPowerKw * 0.45 * input.durationMinutes) / 60,
      userVehicle.batteryCapacityKwh
    );
    const estimatedCost = Number((estimatedKwh * chargerRate).toFixed(2));
    const preAuthorizedAmount = estimatedCost;

    const authResult = preAuthorizeSimulatedPayment({
      amountUsd: preAuthorizedAmount,
      paymentMethod: userPayment,
      behavior: input.gatewayBehavior ?? 'approve',
    });

    if (!authResult.authorized) {
      return { ok: false, error: authResult.message };
    }

    const existingCodes = new Set(reservations.map((r) => r.confirmationCode));
    let confirmationCode = `CS-${Math.floor(100000 + Math.random() * 900000)}`;
    while (existingCodes.has(confirmationCode)) {
      confirmationCode = `CS-${Math.floor(100000 + Math.random() * 900000)}`;
    }

    const newReservation: Reservation = {
      id: `res-${Date.now()}-${Math.floor(100 + Math.random() * 900)}`,
      confirmationCode,
      userId: currentUser.id,
      stationId: input.stationId,
      chargerId: input.chargerId,
      vehicleId: userVehicle.id,
      paymentMethodId: userPayment.id,
      stationNameSnapshot: station.name,
      stationAddressSnapshot: `${station.address}, ${station.city}`,
      chargerPortIdSnapshot: charger.portId,
      chargerBayCodeSnapshot: charger.bayCode,
      pricePerKwhSnapshot: chargerRate,
      startTime: new Date(startMs).toISOString(),
      endTime: new Date(endMs).toISOString(),
      durationMinutes: input.durationMinutes,
      estimatedCost,
      preAuthorizedAmount,
      preAuthReference: authResult.preAuthReference,
      preAuthStatus: PreAuthStatus.AUTHORIZED,
      status: ReservationStatus.RESERVED,
      createdAt: new Date().toISOString(),
    };

    const nextReservations = [newReservation, ...reservations];
    const reconciled = deriveReconciledState(
      stations,
      nextReservations,
      sessions
    );
    setReservations(reconciled.reservations);
    setStations(reconciled.stations);

    return { ok: true, data: newReservation };
  };

  const modifyReservation = async (input: {
    reservationId: string;
    startTime: string;
    durationMinutes: number;
    vehicleId: string;
  }): Promise<ActionResult<Reservation>> => {
    if (!currentUser) {
      return {
        ok: false,
        error: 'You must be signed in to modify a reservation.',
      };
    }

    if (supabaseConnected) {
      const res = await sbModifyReservation(input);
      if (!res.ok) {
        handleSessionExpiryIfNeeded(res);
        return { ok: false, error: res.error };
      }
      await refreshOperationalData();
      return { ok: true, data: res.data };
    }

    const existing = reservations.find((r) => r.id === input.reservationId);
    if (!existing) {
      return { ok: false, error: 'Reservation record not found.' };
    }

    if (existing.status !== ReservationStatus.RESERVED) {
      return {
        ok: false,
        error: `Only Reserved bookings can be modified (current status: ${existing.status}).`,
      };
    }

    const originalStartMs = new Date(existing.startTime).getTime();
    if (originalStartMs - Date.now() < MODIFY_CUTOFF_MS) {
      return {
        ok: false,
        error:
          'Modifications require at least 30 minutes remaining before the original start time.',
      };
    }

    const newStartMs = new Date(input.startTime).getTime();
    if (!Number.isFinite(newStartMs) || newStartMs < Date.now()) {
      return {
        ok: false,
        error: 'New reservation start time cannot be in the past.',
      };
    }

    if (!Number.isFinite(input.durationMinutes) || input.durationMinutes <= 0) {
      return {
        ok: false,
        error: 'Reservation end time must be after the start time.',
      };
    }

    const newEndMs = newStartMs + input.durationMinutes * 60_000;
    const station = stations.find((s) => s.id === existing.stationId);
    const charger = station?.chargers.find((c) => c.id === existing.chargerId);
    if (!station || !charger) {
      return { ok: false, error: 'Associated station or charger not found.' };
    }

    if (
      charger.status === ChargerStatus.OUT_OF_SERVICE ||
      charger.hasBlockingFault
    ) {
      return {
        ok: false,
        error: `${charger.portId} is currently unavailable due to a fault or Out of Service status.`,
      };
    }

    const vehicle = vehicles.find((v) => v.id === input.vehicleId);
    if (!vehicle) {
      return { ok: false, error: 'Select a valid registered vehicle.' };
    }

    const hasOverlap = reservations.some((r) => {
      if (r.id === existing.id) return false;
      if (r.chargerId !== existing.chargerId) return false;
      if (
        r.status !== ReservationStatus.RESERVED &&
        r.status !== ReservationStatus.ACTIVE
      ) {
        return false;
      }
      const rStart = new Date(r.startTime).getTime();
      const rEnd = new Date(r.endTime).getTime();
      return isOverlappingInterval(newStartMs, newEndMs, rStart, rEnd);
    });

    if (hasOverlap) {
      return {
        ok: false,
        error:
          'The requested new time slot overlaps another reservation on this charger. Original booking preserved.',
      };
    }

    const chargerRate = getEffectiveChargerPrice(charger, station);
    const estimatedKwh = Math.min(
      (charger.maxPowerKw * 0.45 * input.durationMinutes) / 60,
      vehicle.batteryCapacityKwh
    );
    const estimatedCost = Number((estimatedKwh * chargerRate).toFixed(2));

    const updatedReservation: Reservation = {
      ...existing,
      startTime: new Date(newStartMs).toISOString(),
      endTime: new Date(newEndMs).toISOString(),
      durationMinutes: input.durationMinutes,
      vehicleId: vehicle.id,
      pricePerKwhSnapshot: chargerRate,
      estimatedCost,
      preAuthorizedAmount: estimatedCost,
      updatedAt: new Date().toISOString(),
    };

    const nextReservations = reservations.map((r) =>
      r.id === existing.id ? updatedReservation : r
    );
    const reconciled = deriveReconciledState(
      stations,
      nextReservations,
      sessions
    );
    setReservations(reconciled.reservations);
    setStations(reconciled.stations);

    return { ok: true, data: updatedReservation };
  };

  const cancelReservation = async (
    reservationId: string,
    options?: { simulateVoidFailure?: boolean }
  ): Promise<ActionResult> => {
    if (!currentUser) {
      return {
        ok: false,
        error: 'You must be signed in to cancel a reservation.',
      };
    }

    if (supabaseConnected) {
      const res = await sbCancelReservation(
        reservationId,
        Boolean(options?.simulateVoidFailure)
      );
      if (!res.ok) {
        handleSessionExpiryIfNeeded(res);
        return { ok: false, error: res.error };
      }
      await refreshOperationalData();
      return { ok: true, warning: res.warning };
    }

    const target = reservations.find((r) => r.id === reservationId);
    if (!target) {
      return { ok: false, error: 'Reservation not found.' };
    }
    if (target.status !== ReservationStatus.RESERVED) {
      return {
        ok: false,
        error: 'Only reservations with status Reserved can be cancelled.',
      };
    }
    if (Date.now() >= new Date(target.startTime).getTime()) {
      return {
        ok: false,
        error:
          'Cancellation is only permitted before the scheduled reservation start time.',
      };
    }

    const voidResult = voidSimulatedAuthorization({
      preAuthReference: target.preAuthReference,
      simulateVoidFailure: options?.simulateVoidFailure,
    });

    const nextReservations = reservations.map((res) =>
      res.id === reservationId
        ? {
            ...res,
            status: ReservationStatus.CANCELLED,
            preAuthStatus: voidResult.voided
              ? PreAuthStatus.VOIDED
              : PreAuthStatus.VOID_PENDING_REVIEW,
            updatedAt: new Date().toISOString(),
          }
        : res
    );

    const reconciled = deriveReconciledState(
      stations,
      nextReservations,
      sessions
    );
    setReservations(reconciled.reservations);
    setStations(reconciled.stations);

    if (!voidResult.voided) {
      return {
        ok: true,
        warning:
          'Reservation cancelled and slot released, but pre-authorization voiding failed and has been marked for Admin review.',
      };
    }

    return { ok: true };
  };

  const startSessionInternal = (params: {
    reservationId?: string;
    station: Station;
    charger: Station['chargers'][number];
    vehicleId: string;
    paymentMethodId?: string;
    initialPowerKw: number;
  }): ChargingSession | null => {
    if (!currentUser) return null;

    const initialSoc = 28;
    const nowIso = new Date().toISOString();
    const chargerRate = getEffectiveChargerPrice(params.charger, params.station);
    const vehicle = vehicles.find((v) => v.id === params.vehicleId);

    const newSession: ChargingSession = {
      id: `ses-${Date.now()}`,
      reservationId: params.reservationId,
      userId: currentUser.id,
      stationId: params.station.id,
      chargerId: params.charger.id,
      vehicleId: params.vehicleId,
      paymentMethodId: params.paymentMethodId,
      stationNameSnapshot: params.station.name,
      chargerPortIdSnapshot: params.charger.portId,
      chargerBayCodeSnapshot: params.charger.bayCode,
      pricePerKwhSnapshot: chargerRate,
      batteryCapacityKwhSnapshot: vehicle?.batteryCapacityKwh ?? 75,
      startedAt: nowIso,
      elapsedSeconds: 0,
      energyDeliveredKwh: 0,
      currentPowerKw: params.initialPowerKw,
      peakPowerKw: params.initialPowerKw,
      startingSoc: initialSoc,
      currentSoc: initialSoc,
      totalCost: 0,
      paymentStatus: SessionPaymentStatus.PENDING,
      status: SessionStatus.ACTIVE,
      simulatedNotice:
        'Live telemetry simulated locally via Simulated Charger IoT Sensor service.',
    };

    const nextSessions = [newSession, ...sessions];
    setSessions(nextSessions);

    const iotRecord = buildHistoricalRecord({
      entityType: 'charger',
      entityId: params.charger.id,
      entityLabel: `${params.station.name} · ${params.charger.portId}`,
      action: 'status_change',
      previousValues: { status: params.charger.status },
      newValues: { status: ChargerStatus.OCCUPIED },
      source: 'simulated_iot',
      actorId: 'simulated-iot-service',
      actorName: 'Simulated IoT Service',
      note: `Session ${newSession.id} started.`,
    });
    setHistoricalRecords((prev) => [iotRecord, ...prev]);

    setStations((prev) =>
      prev.map((st) =>
        st.id !== params.station.id
          ? st
          : {
              ...st,
              chargers: st.chargers.map((ch) =>
                ch.id === params.charger.id
                  ? {
                      ...ch,
                      status: ChargerStatus.OCCUPIED,
                      lastTelemetryAt: nowIso,
                      lastStatusChangedAt: nowIso,
                      lastStatusSource: 'Simulated IoT Service',
                    }
                  : ch
              ),
            }
      )
    );

    return newSession;
  };

  const checkInAndStartSession = async (
    reservationId: string,
    options?: { simulateIoTFault?: boolean }
  ): Promise<ActionResult<ChargingSession>> => {
    if (!currentUser) {
      return {
        ok: false,
        error: 'You must be signed in to check in and start a session.',
      };
    }

    if (supabaseConnected) {
      const res = await sbCheckInAndStartSession(
        reservationId,
        Boolean(options?.simulateIoTFault)
      );
      if (!res.ok) {
        handleSessionExpiryIfNeeded(res);
        if (!res.requiresReauth) {
          await refreshOperationalData();
        }
        return { ok: false, error: res.error };
      }
      if (res.data) {
        const startedMs = new Date(res.data.startedAt).getTime();
        if (Number.isFinite(startedMs) && res.data.elapsedSeconds === 0) {
          serverClockOffsetMsRef.current = startedMs - Date.now();
        }
      }
      await refreshOperationalData();
      return { ok: true, data: res.data };
    }

    const res = reservations.find((r) => r.id === reservationId);
    if (!res) {
      return { ok: false, error: 'Reservation not found.' };
    }
    if (res.status !== ReservationStatus.RESERVED) {
      return {
        ok: false,
        error: `Cannot check in because reservation status is ${res.status}.`,
      };
    }

    const now = Date.now();
    const startMs = new Date(res.startTime).getTime();
    const earliestCheckIn = startMs - CHECK_IN_EARLY_MS;
    const latestCheckIn = startMs + CHECK_IN_LATE_MS;

    if (now < earliestCheckIn) {
      const openTimeStr = new Date(earliestCheckIn).toLocaleTimeString('en-US', {
        hour: '2-digit',
        minute: '2-digit',
      });
      return {
        ok: false,
        error: `Too early to check in. Your check-in window opens 15 minutes before start time (at ${openTimeStr}).`,
      };
    }

    if (now > latestCheckIn) {
      const reconciled = deriveReconciledState(stations, reservations, sessions);
      setReservations(reconciled.reservations);
      setStations(reconciled.stations);
      return {
        ok: false,
        error:
          'Check-in window expired (10 minutes past start time). Reservation has been marked as No-show.',
      };
    }

    const station = stations.find((s) => s.id === res.stationId);
    const charger = station?.chargers.find((c) => c.id === res.chargerId);
    if (!station || !charger) {
      return { ok: false, error: 'Station or charger bay not found.' };
    }

    const handshake = validateChargerConnection(charger, {
      simulateFault: options?.simulateIoTFault,
    });

    if (!handshake.connected || !handshake.chargerReady) {
      return { ok: false, error: handshake.message };
    }

    const nextReservations = reservations.map((r) =>
      r.id === reservationId
        ? { ...r, status: ReservationStatus.ACTIVE }
        : r
    );
    setReservations(nextReservations);

    const started = startSessionInternal({
      reservationId: res.id,
      station,
      charger,
      vehicleId: res.vehicleId,
      paymentMethodId: res.paymentMethodId,
      initialPowerKw: handshake.initialPowerKw,
    });

    if (!started) {
      return { ok: false, error: 'Unable to initialize charging session.' };
    }

    return { ok: true, data: started };
  };

  const startWalkUpSession = async (input: {
    stationId: string;
    chargerId: string;
    vehicleId: string;
    paymentMethodId?: string;
    simulateIoTFault?: boolean;
  }): Promise<ActionResult<ChargingSession>> => {
    if (!currentUser) {
      return {
        ok: false,
        error: 'You must be signed in to start a charging session.',
      };
    }

    if (supabaseConnected) {
      const res = await sbStartWalkUpSession(input);
      if (!res.ok) {
        handleSessionExpiryIfNeeded(res);
        return { ok: false, error: res.error };
      }
      if (res.data) {
        const startedMs = new Date(res.data.startedAt).getTime();
        if (Number.isFinite(startedMs) && res.data.elapsedSeconds === 0) {
          serverClockOffsetMsRef.current = startedMs - Date.now();
        }
      }
      await refreshOperationalData();
      return { ok: true, data: res.data };
    }

    const station = stations.find((s) => s.id === input.stationId);
    const charger = station?.chargers.find((c) => c.id === input.chargerId);
    if (!station || !charger) {
      return { ok: false, error: 'Station or charger port not found.' };
    }

    const handshake = validateChargerConnection(charger, {
      simulateFault: input.simulateIoTFault,
    });
    if (!handshake.connected || !handshake.chargerReady) {
      return { ok: false, error: handshake.message };
    }

    const userCards = paymentMethods.filter(
      (pm) => pm.userId === currentUser?.id
    );
    const chosenPm =
      input.paymentMethodId ??
      userCards.find((pm) => pm.isDefault)?.id ??
      userCards[0]?.id;

    if (!chosenPm) {
      return {
        ok: false,
        error:
          'A saved simulated payment method is required to start a charging session.',
      };
    }

    const started = startSessionInternal({
      station,
      charger,
      vehicleId: input.vehicleId,
      paymentMethodId: chosenPm,
      initialPowerKw: handshake.initialPowerKw,
    });

    if (!started) {
      return { ok: false, error: 'Unable to initialize walk-up session.' };
    }

    return { ok: true, data: started };
  };

  const endChargingSession = async (
    sessionId: string,
    options?: {
      gatewayBehavior?: SimulatedGatewayBehavior;
      simulateMissingEnergy?: boolean;
    }
  ): Promise<ActionResult<ChargingSession>> => {
    if (supabaseConnected) {
      if (endingSessionIdsRef.current.has(sessionId)) {
        return {
          ok: false,
          error: 'Session settlement is already in progress.',
        };
      }
      endingSessionIdsRef.current.add(sessionId);
      try {
        const res = await sbEndChargingSession(sessionId, options);
        if (res.requiresReauth) {
          handleSessionExpiryIfNeeded(res);
          return res;
        }
        await refreshOperationalData();
        if (
          res.data &&
          (res.ok || res.data.status === SessionStatus.FLAGGED_MISSING_ENERGY)
        ) {
          setLastCompletedSession(res.data);
        }
        return res;
      } finally {
        endingSessionIdsRef.current.delete(sessionId);
      }
    }

    const target = sessions.find((s) => s.id === sessionId);
    if (!target) {
      return { ok: false, error: 'Charging session not found.' };
    }

    if (
      target.paymentStatus === SessionPaymentStatus.PAID ||
      target.status === SessionStatus.COMPLETED
    ) {
      return {
        ok: false,
        error: 'Payment for this session has already been settled.',
      };
    }

    if (
      target.status === SessionStatus.FLAGGED_MISSING_ENERGY ||
      target.paymentStatus === SessionPaymentStatus.FLAGGED_REVIEW
    ) {
      return {
        ok: false,
        error:
          'This session is flagged for missing meter telemetry and requires System Admin review.',
      };
    }

    const station = stations.find((s) => s.id === target.stationId);
    const charger = station?.chargers.find((c) => c.id === target.chargerId);
    const endedAt = target.endedAt ?? new Date().toISOString();

    const hasMissingEnergy =
      options?.simulateMissingEnergy ||
      target.energyDeliveredKwh === null ||
      target.energyDeliveredKwh === undefined ||
      Number.isNaN(target.energyDeliveredKwh) ||
      target.energyDeliveredKwh < 0;

    if (hasMissingEnergy) {
      const flaggedSession: ChargingSession = {
        ...target,
        endedAt,
        currentPowerKw: 0,
        energyDeliveredKwh: null,
        totalCost: 0,
        paymentStatus: SessionPaymentStatus.FLAGGED_REVIEW,
        paymentError:
          'Missing energy reading from charger meter. Session flagged for Admin review.',
        status: SessionStatus.FLAGGED_MISSING_ENERGY,
        simulatedNotice:
          'Missing telemetry prevented automated billing; flagged for administrator audit.',
      };

      const nextSessions = sessions.map((s) =>
        s.id === sessionId ? flaggedSession : s
      );
      setSessions(nextSessions);

      const newFlag: ChargerFlag = {
        id: `flg-${Date.now()}`,
        chargerId: target.chargerId,
        stationId: target.stationId,
        stationNameSnapshot: station?.name ?? target.stationNameSnapshot,
        chargerPortIdSnapshot:
          charger?.portId ?? target.chargerPortIdSnapshot,
        chargerBayCodeSnapshot:
          charger?.bayCode ?? target.chargerBayCodeSnapshot,
        reportedByUserId: currentUser?.id ?? target.userId,
        reportedByName: currentUser?.fullName ?? 'System Telemetry Check',
        reason: `Missing energy data on session ${target.id}; billing paused for admin review.`,
        maintenanceNote: 'Verify meter log before manual settlement.',
        isBlockingFault: true,
        resolved: false,
        createdAt: new Date().toISOString(),
      };
      setChargerFlags((prev) => [newFlag, ...prev]);

      const stationsWithFlag = stations.map((st) =>
        st.id !== target.stationId
          ? st
          : {
              ...st,
              chargers: st.chargers.map((ch) =>
                ch.id === target.chargerId
                  ? { ...ch, isFlagged: true, hasBlockingFault: true }
                  : ch
              ),
            }
      );

      const nextReservations = target.reservationId
        ? reservations.map((r) =>
            r.id === target.reservationId
              ? { ...r, status: ReservationStatus.COMPLETED }
              : r
          )
        : reservations;

      const reconciled = deriveReconciledState(
        stationsWithFlag,
        nextReservations,
        nextSessions
      );
      setReservations(reconciled.reservations);
      setStations(reconciled.stations);
      setLastCompletedSession(flaggedSession);

      return {
        ok: false,
        data: flaggedSession,
        error:
          'Energy reading missing from charger meter. Session stopped and flagged for Admin review.',
      };
    }

    const energyKwh = target.energyDeliveredKwh ?? 0;
    const vehicle = vehicles.find((v) => v.id === target.vehicleId);
    const batteryCapacityKwh =
      target.batteryCapacityKwhSnapshot ?? vehicle?.batteryCapacityKwh ?? 75;
    const finalPeakKw = Math.max(target.peakPowerKw, target.currentPowerKw);
    const finalSoc = computeSocFromEnergy({
      startingSoc: target.startingSoc,
      energyDeliveredKwh: energyKwh,
      batteryCapacityKwh,
    });
    const effectivePrice =
      target.pricePerKwhSnapshot ?? getEffectiveChargerPrice(charger, station);
    const breakdown = calculateSessionCost({
      energyDeliveredKwh: energyKwh,
      pricePerKwh: effectivePrice,
    });

    const chosenPm =
      paymentMethods.find((pm) => pm.id === target.paymentMethodId) ??
      paymentMethods.find(
        (pm) => pm.userId === target.userId && pm.isDefault
      );

    const paymentResult = processSimulatedPayment(
      breakdown.totalCost,
      chosenPm,
      options?.gatewayBehavior ?? 'approve'
    );

    if (!paymentResult.success) {
      const failedPaymentSession: ChargingSession = {
        ...target,
        endedAt,
        currentPowerKw: 0,
        peakPowerKw: finalPeakKw,
        currentSoc: finalSoc,
        batteryCapacityKwhSnapshot: batteryCapacityKwh,
        energyDeliveredKwh: energyKwh,
        totalCost: breakdown.totalCost,
        paymentStatus: SessionPaymentStatus.FAILED,
        paymentError: paymentResult.notice,
        simulatedNotice: paymentResult.notice,
      };
      const nextSessions = sessions.map((s) =>
        s.id === sessionId ? failedPaymentSession : s
      );
      setSessions(nextSessions);

      return {
        ok: false,
        data: failedPaymentSession,
        error: paymentResult.notice,
      };
    }

    const completedSession: ChargingSession = {
      ...target,
      endedAt,
      currentPowerKw: 0,
      peakPowerKw: finalPeakKw,
      currentSoc: finalSoc,
      batteryCapacityKwhSnapshot: batteryCapacityKwh,
      energyDeliveredKwh: energyKwh,
      totalCost: breakdown.totalCost,
      pricePerKwhSnapshot: effectivePrice,
      paymentReference: target.paymentReference ?? paymentResult.referenceId,
      paymentStatus: SessionPaymentStatus.PAID,
      paymentError: undefined,
      status: SessionStatus.COMPLETED,
      simulatedNotice: paymentResult.notice,
    };

    const nextSessions = sessions.map((s) =>
      s.id === sessionId ? completedSession : s
    );
    const nextReservations = target.reservationId
      ? reservations.map((r) =>
          r.id === target.reservationId
            ? {
                ...r,
                status: ReservationStatus.COMPLETED,
                preAuthStatus: PreAuthStatus.CAPTURED,
              }
            : r
        )
      : reservations;

    const reconciled = deriveReconciledState(
      stations,
      nextReservations,
      nextSessions
    );
    setSessions(nextSessions);
    setReservations(reconciled.reservations);
    setStations(reconciled.stations);
    setLastCompletedSession(completedSession);

    return { ok: true, data: completedSession };
  };

  const retrySessionPayment = async (
    sessionId: string,
    gatewayBehavior: SimulatedGatewayBehavior = 'approve'
  ): Promise<ActionResult<ChargingSession>> => {
    if (supabaseConnected) {
      if (endingSessionIdsRef.current.has(sessionId)) {
        return {
          ok: false,
          error: 'Payment settlement is already in progress.',
        };
      }
      endingSessionIdsRef.current.add(sessionId);
      try {
        const res = await sbRetrySessionPayment(sessionId, gatewayBehavior);
        if (res.requiresReauth) {
          handleSessionExpiryIfNeeded(res);
          return res;
        }
        await refreshOperationalData();
        if (res.ok && res.data) {
          setLastCompletedSession(res.data);
        }
        return res;
      } finally {
        endingSessionIdsRef.current.delete(sessionId);
      }
    }

    return endChargingSession(sessionId, { gatewayBehavior });
  };

  const clearLastCompletedSession = () => {
    setLastCompletedSession(null);
  };

  const flagCharger = async (input: {
    stationId: string;
    chargerId: string;
    reason: string;
    isBlockingFault?: boolean;
  }): Promise<ActionResult<ChargerFlag>> => {
    if (supabaseConnected) {
      if (!currentUser) {
        return { ok: false, error: 'You must be signed in to flag a charger.' };
      }
      const res = await sbFlagCharger({
        stationId: input.stationId,
        chargerId: input.chargerId,
        reason: input.reason,
        isBlockingFault: input.isBlockingFault,
        actor: currentUser,
      });
      if (!res.ok) return { ok: false, error: res.error };
      await refreshOperationalData();
      return { ok: true, data: res.data };
    }

    const station = stations.find((s) => s.id === input.stationId);
    const charger = station?.chargers.find((c) => c.id === input.chargerId);
    const nowIso = new Date().toISOString();
    const isBlocking = Boolean(input.isBlockingFault);

    const newFlag: ChargerFlag = {
      id: `flg-${Date.now()}`,
      stationId: input.stationId,
      chargerId: input.chargerId,
      stationNameSnapshot: station?.name,
      chargerPortIdSnapshot: charger?.portId,
      chargerBayCodeSnapshot: charger?.bayCode,
      reportedByUserId: currentUser?.id ?? 'usr-driver-1',
      reportedByName: currentUser?.fullName ?? 'Driver',
      reason: input.reason.trim(),
      maintenanceNote: isBlocking
        ? 'Blocking safety fault reported; pending admin inspection.'
        : 'Advisory issue reported; pending admin triage.',
      isBlockingFault: isBlocking,
      resolved: false,
      createdAt: nowIso,
    };

    setChargerFlags((prev) => [newFlag, ...prev]);

    const nextStations = stations.map((st) =>
      st.id !== input.stationId
        ? st
        : {
            ...st,
            chargers: st.chargers.map((ch) =>
              ch.id === input.chargerId
                ? {
                    ...ch,
                    isFlagged: true,
                    hasBlockingFault: Boolean(ch.hasBlockingFault || isBlocking),
                    lastTelemetryAt: nowIso,
                  }
                : ch
            ),
          }
    );

    const reconciled = deriveReconciledState(
      nextStations,
      reservations,
      sessions
    );
    setStations(reconciled.stations);
    setReservations(reconciled.reservations);

    const auditRec = buildHistoricalRecord({
      entityType: 'charger',
      entityId: input.chargerId,
      entityLabel: `${station?.name ?? 'Station'} · ${charger?.portId ?? input.chargerId}`,
      action: 'flag_reported',
      previousValues: {
        isFlagged: charger?.isFlagged ?? false,
        hasBlockingFault: charger?.hasBlockingFault ?? false,
      },
      newValues: {
        isFlagged: true,
        hasBlockingFault: Boolean(charger?.hasBlockingFault || isBlocking),
      },
      source: 'driver_report',
      actorId: currentUser?.id ?? 'usr-driver-1',
      actorName: currentUser?.fullName ?? 'Driver',
      note: input.reason.trim(),
      timestamp: nowIso,
    });
    setHistoricalRecords((prev) => [auditRec, ...prev]);

    return { ok: true, data: newFlag };
  };

  // --- Admin Operations ---

  const actorInfo = {
    id: currentUser?.id ?? 'usr-admin-1',
    fullName: currentUser?.fullName ?? 'System Admin',
  };

  const addStation = async (
    input: StationMutationInput
  ): Promise<ActionResult<Station>> => {
    if (supabaseConnected) {
      const res = await sbCreateStation(input);
      if (!res.ok) return { ok: false, error: res.error };
      await refreshOperationalData();
      return { ok: true, data: res.data };
    }

    const res = createStationOperation({
      stations,
      historicalRecords,
      input,
      actor: actorInfo,
    });
    if (!res.ok) return { ok: false, error: res.error };
    if (res.stations) setStations(res.stations);
    if (res.historicalRecords) setHistoricalRecords(res.historicalRecords);
    return { ok: true, data: res.data };
  };

  const updateStation = async (
    stationId: string,
    input: StationMutationInput
  ): Promise<ActionResult<Station>> => {
    if (supabaseConnected) {
      const res = await sbUpdateStation(stationId, input);
      if (!res.ok) return { ok: false, error: res.error };
      await refreshOperationalData();
      return { ok: true, data: res.data };
    }

    const res = updateStationOperation({
      stationId,
      stations,
      historicalRecords,
      input,
      actor: actorInfo,
    });
    if (!res.ok) return { ok: false, error: res.error };
    if (res.stations) setStations(res.stations);
    if (res.historicalRecords) setHistoricalRecords(res.historicalRecords);
    return { ok: true, data: res.data };
  };

  const deleteStation = async (stationId: string): Promise<ActionResult> => {
    if (supabaseConnected) {
      const res = await sbDeleteStation(stationId);
      if (!res.ok) return { ok: false, error: res.error };
      await refreshOperationalData();
      return { ok: true };
    }

    const res = deleteStationOperation({
      stationId,
      stations,
      reservations,
      sessions,
      chargerFlags,
      historicalRecords,
      actor: actorInfo,
    });
    if (!res.ok) return { ok: false, error: res.error };
    if (res.stations) setStations(res.stations);
    if (res.reservations) setReservations(res.reservations);
    if (res.sessions) setSessions(res.sessions);
    if (res.chargerFlags) setChargerFlags(res.chargerFlags);
    if (res.historicalRecords) setHistoricalRecords(res.historicalRecords);
    return { ok: true };
  };

  const addChargerToStation = async (
    stationId: string,
    input: ChargerMutationInput
  ): Promise<ActionResult<Charger>> => {
    if (supabaseConnected) {
      const res = await sbAddCharger(stationId, input, actorInfo.fullName);
      if (!res.ok) return { ok: false, error: res.error };
      await refreshOperationalData();
      return { ok: true, data: res.data };
    }

    const res = addChargerOperation({
      stationId,
      stations,
      historicalRecords,
      input,
      actor: actorInfo,
    });
    if (!res.ok) return { ok: false, error: res.error };
    if (res.stations) setStations(res.stations);
    if (res.historicalRecords) setHistoricalRecords(res.historicalRecords);
    return { ok: true, data: res.data };
  };

  const updateCharger = async (
    stationId: string,
    chargerId: string,
    input: ChargerMutationInput
  ): Promise<ActionResult<Charger>> => {
    if (supabaseConnected) {
      const res = await sbUpdateCharger(chargerId, input);
      if (!res.ok) return { ok: false, error: res.error };
      await refreshOperationalData();
      return { ok: true, data: res.data };
    }

    const res = updateChargerOperation({
      stationId,
      chargerId,
      stations,
      historicalRecords,
      input,
      actor: actorInfo,
    });
    if (!res.ok) return { ok: false, error: res.error };
    if (res.stations) setStations(res.stations);
    if (res.historicalRecords) setHistoricalRecords(res.historicalRecords);
    return { ok: true, data: res.data };
  };

  const deleteCharger = async (
    stationId: string,
    chargerId: string
  ): Promise<ActionResult> => {
    if (supabaseConnected) {
      const res = await sbDeleteCharger(chargerId);
      if (!res.ok) return { ok: false, error: res.error };
      await refreshOperationalData();
      return { ok: true };
    }

    const res = deleteChargerOperation({
      stationId,
      chargerId,
      stations,
      reservations,
      sessions,
      chargerFlags,
      historicalRecords,
      actor: actorInfo,
    });
    if (!res.ok) return { ok: false, error: res.error };
    if (res.stations) setStations(res.stations);
    if (res.reservations) setReservations(res.reservations);
    if (res.sessions) setSessions(res.sessions);
    if (res.chargerFlags) setChargerFlags(res.chargerFlags);
    if (res.historicalRecords) setHistoricalRecords(res.historicalRecords);
    return { ok: true };
  };

  const updateChargerStatus = useCallback(
    async (
      stationId: string,
      chargerId: string,
      status: ChargerStatus,
      options?: {
        source?: 'admin_ui' | 'simulated_iot';
        iotFailuresRemaining?: number;
        iotOffline?: boolean;
      }
    ): Promise<ActionResult> => {
      const source = options?.source ?? 'admin_ui';
      const actor =
        source === 'simulated_iot'
          ? { id: 'simulated-iot-service', fullName: 'Simulated IoT Service' }
          : {
              id: currentUser?.id ?? 'usr-admin-1',
              fullName: currentUser?.fullName ?? 'System Admin',
            };

      if (supabaseConnected) {
        const res = await sbUpdateChargerStatus({
          chargerId,
          nextStatus: status,
          source,
          actorName: actor.fullName,
          iotOnline:
            options?.iotOffline !== undefined ? !options.iotOffline : undefined,
        });
        if (!res.ok) return { ok: false, error: res.error };
        await refreshOperationalData();
        return { ok: true, warning: res.warning };
      }

      const res = updateChargerStatusOperation({
        stationId,
        chargerId,
        nextStatus: status,
        stations,
        reservations,
        sessions,
        chargerFlags,
        historicalRecords,
        source,
        actor,
        iotOnline:
          options?.iotOffline !== undefined ? !options.iotOffline : undefined,
        iotFailuresRemaining: options?.iotFailuresRemaining,
      });

      if (res.historicalRecords) setHistoricalRecords(res.historicalRecords);
      if (!res.ok) return { ok: false, error: res.error };
      if (res.stations) setStations(res.stations);
      if (res.reservations) setReservations(res.reservations);
      return { ok: true, warning: res.warning };
    },
    [
      supabaseConnected,
      refreshOperationalData,
      stations,
      reservations,
      sessions,
      chargerFlags,
      historicalRecords,
      currentUser,
    ]
  );

  const syncChargerIoTStatus = async (
    stationId: string,
    chargerId: string,
    options?: {
      targetStatus?: ChargerStatus;
      simulateOffline?: boolean;
      simulateAuditFailureCount?: number;
    }
  ): Promise<ActionResult> => {
    const station = stations.find((s) => s.id === stationId);
    const charger = station?.chargers.find((c) => c.id === chargerId);
    if (!station || !charger) {
      return { ok: false, error: 'Charger not found.' };
    }

    if (supabaseConnected) {
      const res = await sbSyncChargerIoTStatus({
        charger,
        targetStatus: options?.targetStatus,
        simulateOffline: options?.simulateOffline,
      });
      await refreshOperationalData();
      if (!res.ok) {
        return { ok: false, warning: res.warning, error: res.error };
      }
      return { ok: true, warning: res.warning };
    }

    const probe = probeSimulatedIoTStatus(charger, {
      targetStatus: options?.targetStatus,
      simulateOffline: options?.simulateOffline,
    });

    if (!probe.reachable) {
      setStations((prev) =>
        prev.map((st) =>
          st.id !== stationId
            ? st
            : {
                ...st,
                chargers: st.chargers.map((ch) =>
                  ch.id === chargerId ? { ...ch, iotOnline: false } : ch
                ),
              }
        )
      );
      return { ok: false, warning: probe.message, error: probe.message };
    }

    return updateChargerStatus(stationId, chargerId, probe.reportedStatus, {
      source: 'simulated_iot',
      iotFailuresRemaining: options?.simulateAuditFailureCount ?? 0,
      iotOffline: false,
    });
  };

  const updateFlagMaintenanceNote = async (
    flagId: string,
    note: string
  ): Promise<ActionResult> => {
    if (supabaseConnected) {
      const res = await sbUpdateFlagMaintenanceNote(flagId, note);
      if (!res.ok) return { ok: false, error: res.error };
      await refreshOperationalData();
      return { ok: true };
    }

    setChargerFlags((prev) =>
      prev.map((f) => (f.id === flagId ? { ...f, maintenanceNote: note } : f))
    );
    return { ok: true };
  };

  const toggleFlagBlockingSeverity = async (
    flagId: string,
    isBlockingFault: boolean
  ): Promise<ActionResult> => {
    if (supabaseConnected) {
      const res = await sbToggleFlagBlockingSeverity(flagId, isBlockingFault);
      if (!res.ok) return { ok: false, error: res.error };
      await refreshOperationalData();
      return { ok: true };
    }

    const targetFlag = chargerFlags.find((f) => f.id === flagId);
    if (!targetFlag) return { ok: false, error: 'Flag incident not found.' };

    const nextFlags = chargerFlags.map((f) =>
      f.id === flagId ? { ...f, isBlockingFault } : f
    );
    setChargerFlags(nextFlags);

    const stillBlocking = nextFlags.some(
      (f) =>
        f.chargerId === targetFlag.chargerId && !f.resolved && f.isBlockingFault
    );

    const nextStations = stations.map((st) =>
      st.id !== targetFlag.stationId
        ? st
        : {
            ...st,
            chargers: st.chargers.map((ch) =>
              ch.id === targetFlag.chargerId
                ? { ...ch, hasBlockingFault: stillBlocking }
                : ch
            ),
          }
    );

    const reconciled = deriveReconciledState(
      nextStations,
      reservations,
      sessions
    );
    setStations(reconciled.stations);
    setReservations(reconciled.reservations);
    return { ok: true };
  };

  const resolveFlagAndRestoreCharger = async (
    flagId: string
  ): Promise<ActionResult> => {
    if (supabaseConnected) {
      const res = await sbResolveFlagAndRestoreCharger(
        flagId,
        actorInfo.fullName
      );
      if (!res.ok) return { ok: false, error: res.error };
      await refreshOperationalData();
      return { ok: true, warning: res.warning };
    }

    const res = resolveFlagAndRestoreOperation({
      flagId,
      stations,
      reservations,
      sessions,
      chargerFlags,
      historicalRecords,
      actor: actorInfo,
    });
    if (!res.ok) return { ok: false, error: res.error };
    if (res.stations) setStations(res.stations);
    if (res.reservations) setReservations(res.reservations);
    if (res.chargerFlags) setChargerFlags(res.chargerFlags);
    if (res.historicalRecords) setHistoricalRecords(res.historicalRecords);
    return { ok: true, warning: res.warning };
  };

  const toggleUserAccountStatus = async (
    userId: string
  ): Promise<ActionResult<UserAccount>> => {
    if (supabaseConnected) {
      if (!currentUser || currentUser.role !== UserRole.ADMIN) {
        return {
          ok: false,
          error: 'Administrator role required for account management actions.',
        };
      }
      if (userId === currentUser.id) {
        return {
          ok: false,
          error:
            'Administrators cannot suspend or deactivate their own current account.',
        };
      }
      const target = users.find((u) => u.id === userId);
      if (!target) {
        return { ok: false, error: 'User account not found.' };
      }
      const nextStatus =
        target.status === AccountStatus.ACTIVE
          ? AccountStatus.SUSPENDED
          : AccountStatus.ACTIVE;

      const res = await sbToggleProfileStatus(userId, nextStatus);
      if (!res.ok) return { ok: false, error: res.error };
      await refreshOperationalData();
      return { ok: true, data: res.data };
    }

    const res = toggleUserStatusOperation({
      targetUserId: userId,
      users,
      actor: currentUser,
      historicalRecords,
    });
    if (!res.ok) return { ok: false, error: res.error };
    if (res.users) setUsers(res.users);
    if (res.historicalRecords) setHistoricalRecords(res.historicalRecords);
    return { ok: true, data: res.data };
  };

  const updateUserRole = async (
    userId: string,
    role: UserRole
  ): Promise<ActionResult<UserAccount>> => {
    if (supabaseConnected) {
      if (!currentUser || currentUser.role !== UserRole.ADMIN) {
        return {
          ok: false,
          error: 'Administrator role required for account management actions.',
        };
      }
      const res = await sbUpdateProfileRole(userId, role);
      if (!res.ok) return { ok: false, error: res.error };
      await refreshOperationalData();
      return { ok: true, data: res.data };
    }

    const res = updateUserRoleOperation({
      targetUserId: userId,
      nextRole: role,
      users,
      actor: currentUser,
      historicalRecords,
    });
    if (!res.ok) return { ok: false, error: res.error };
    if (res.users) setUsers(res.users);
    if (res.historicalRecords) setHistoricalRecords(res.historicalRecords);
    return { ok: true, data: res.data };
  };


  const updateOwnProfile = async (
    fullName: string,
    phone: string
  ): Promise<ActionResult<UserAccount>> => {
    if (!currentUser) {
      return { ok: false, error: 'Please sign in first.' };
    }

    const name = fullName.trim();
    const mobile = phone.trim();

    if (!name) {
      return { ok: false, error: 'Full name is required.' };
    }

    if (!/^\+?[0-9]{8,15}$/.test(mobile)) {
      return { ok: false, error: 'Invalid phone number.' };
    }

    if (supabaseConnected) {
      const res = await sbUpdateOwnProfile(name, mobile);

      if (!res.ok || !res.data) {
        return {
          ok: false,
          error: res.error ?? 'Failed to update profile.',
        };
      }

      setSupabaseProfile(res.data);
      await refreshOperationalData();
      return { ok: true, data: res.data };
    }

    const updatedUser = {
      ...currentUser,
      fullName: name,
      phone: mobile,
    };

    setUsers((previous) =>
      previous.map((user) =>
        user.id === currentUser.id ? updatedUser : user
      )
    );

    return { ok: true, data: updatedUser };
  };


  // --- Backup & Recovery ---

  const createManualBackup = (): BackupSnapshot => {
    const snapshot = createBackupSnapshot(
      {
        users,
        stations,
        vehicles,
        paymentMethods,
        reservations,
        sessions,
        chargerFlags,
        historicalRecords,
      },
      'manual'
    );
    if (supabaseConnected) {
      setBackupSnapshots((prev) => [snapshot, ...prev].slice(0, 10));
    } else {
      setBackupSnapshots((prev) => saveSnapshotToLocalList(snapshot, prev));
    }
    return snapshot;
  };

  const restoreFromBackupSnapshot = (
    snapshot: BackupSnapshot
  ): ActionResult => {
    if (supabaseConnected) {
      return {
        ok: false,
        error:
          'Browser snapshot restore is disabled when Supabase Connected mode is active. Supabase PostgreSQL is the authoritative datastore.',
      };
    }

    const sanitizedUsers = sanitizeUsersForStorage(snapshot.data.users);
    const migratedStations = migrateStationsSchema(snapshot.data.stations);
    const sanitizedPayments = sanitizePaymentMethodsForStorage(
      snapshot.data.paymentMethods
    );

    const restoreAudit = buildHistoricalRecord({
      entityType: 'system',
      entityId: snapshot.id,
      entityLabel: `Backup Snapshot ${snapshot.id}`,
      action: 'update',
      previousValues: {
        stations: stations.length,
        reservations: reservations.length,
        sessions: sessions.length,
      },
      newValues: snapshot.summary,
      source: 'admin_ui',
      actorId: actorInfo.id,
      actorName: actorInfo.fullName,
      note: `Restored browser backup from ${snapshot.createdAt} (${snapshot.checksum}).`,
    });

    setUsers(sanitizedUsers);
    setStations(migratedStations);
    setVehicles(snapshot.data.vehicles);
    setPaymentMethods(sanitizedPayments);
    setReservations(snapshot.data.reservations);
    setSessions(snapshot.data.sessions);
    setChargerFlags(snapshot.data.chargerFlags);
    setHistoricalRecords([restoreAudit, ...snapshot.data.historicalRecords]);

    if (
      currentUserId &&
      !sanitizedUsers.some((u) => u.id === currentUserId)
    ) {
      const activeAdmin = sanitizedUsers.find(
        (u) => u.role === UserRole.ADMIN && u.status === AccountStatus.ACTIVE
      );
      setCurrentUserId(activeAdmin?.id ?? sanitizedUsers[0]?.id ?? null);
    }

    setBackupSnapshots((prev) =>
      prev.map((b) => (b.id === snapshot.id ? { ...b, status: 'restored' } : b))
    );

    return { ok: true };
  };

  const importAndValidateBackupJson = (rawJson: string) => {
    const validation = validateAndParseBackupJson(rawJson);
    if (!validation.valid || !validation.snapshot) {
      return {
        ok: false,
        error: validation.error ?? 'Invalid backup JSON file.',
      };
    }
    return {
      ok: true,
      snapshot: validation.snapshot,
    };
  };

  return (
    <AppStateContext.Provider
      value={{
        currentUser,
        users,
        stations,
        vehicles,
        paymentMethods,
        reservations,
        sessions,
        chargerFlags,
        historicalRecords,
        backupSnapshots,
        lastCompletedSession,
        clearLastCompletedSession,
        dataLoading,
        dataError,
        refreshOperationalData,
        authLoading,
        authSessionError,
        clearAuthSessionError,
        signInWithEmail,
        registerDriver,
        enterDemoRole,
        switchRole,
        signOut,
        addVehicle,
        updateVehicle,
        deleteVehicle,
        setDefaultVehicle,
        addPaymentMethod,
        deletePaymentMethod,
        setDefaultPaymentMethod,
        createReservation,
        modifyReservation,
        cancelReservation,
        checkInAndStartSession,
        startWalkUpSession,
        endChargingSession,
        retrySessionPayment,
        flagCharger,
        addStation,
        updateStation,
        deleteStation,
        addChargerToStation,
        updateCharger,
        deleteCharger,
        updateChargerStatus,
        syncChargerIoTStatus,
        updateFlagMaintenanceNote,
        toggleFlagBlockingSeverity,
        resolveFlagAndRestoreCharger,
        toggleUserAccountStatus,
        updateUserRole,
        updateOwnProfile,
        createManualBackup,
        restoreFromBackupSnapshot,
        importAndValidateBackupJson,
      }}
    >
      {children}
    </AppStateContext.Provider>
  );
};

export function useAppState(): AppStateContextValue {
  const ctx = useContext(AppStateContext);
  if (!ctx) {
    throw new Error('useAppState must be used within AppStateProvider');
  }
  return ctx;
}
