import {
  Charger,
  ChargingCurrentType,
  PaymentMethod,
  Station,
  UserAccount,
} from '../types/chargespot';

const STORAGE_PREFIX = 'chargespot_v2_';

export const STORAGE_KEYS = {
  USERS: `${STORAGE_PREFIX}users`,
  CURRENT_USER_ID: `${STORAGE_PREFIX}current_user_id`,
  STATIONS: `${STORAGE_PREFIX}stations`,
  VEHICLES: `${STORAGE_PREFIX}vehicles`,
  PAYMENT_METHODS: `${STORAGE_PREFIX}payment_methods`,
  RESERVATIONS: `${STORAGE_PREFIX}reservations`,
  SESSIONS: `${STORAGE_PREFIX}sessions`,
  CHARGER_FLAGS: `${STORAGE_PREFIX}charger_flags`,
  HISTORICAL_RECORDS: `${STORAGE_PREFIX}historical_records`,
  BACKUPS: `${STORAGE_PREFIX}backups`,
  DRIVER_TAB: `${STORAGE_PREFIX}driver_tab`,
  ADMIN_SECTION: `${STORAGE_PREFIX}admin_section`,
} as const;

export interface StorageAdapter {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

function getDefaultStorage(): StorageAdapter | null {
  if (typeof window !== 'undefined' && window.localStorage) {
    return window.localStorage;
  }
  return null;
}

export function readStoredJson<T>(
  key: string,
  fallback: T,
  storage: StorageAdapter | null = getDefaultStorage()
): T {
  try {
    if (!storage) return fallback;
    const raw = storage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function writeStoredJson<T>(
  key: string,
  value: T,
  storage: StorageAdapter | null = getDefaultStorage()
): boolean {
  try {
    if (!storage) return false;
    if (value === null || value === undefined) {
      storage.removeItem(key);
      return true;
    }
    storage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export function sanitizeUsersForStorage(users: UserAccount[]): UserAccount[] {
  return users.map((u) => ({
    id: u.id,
    email: u.email,
    fullName: u.fullName,
    phone: u.phone,
    role: u.role,
    status: u.status,
    createdAt: u.createdAt,
    ...(u.isDemoSeed ? { isDemoSeed: true } : {}),
  }));
}

export function sanitizePaymentMethodsForStorage(
  methods: PaymentMethod[]
): PaymentMethod[] {
  return methods.map((pm) => ({
    id: pm.id,
    userId: pm.userId,
    brand: pm.brand,
    last4: pm.last4,
    expMonth: pm.expMonth,
    expYear: pm.expYear,
    cardholderName: pm.cardholderName,
    simulatedToken: pm.simulatedToken,
    isDefault: pm.isDefault,
  }));
}

/**
 * Safely migrate previously stored V2 station/charger objects to include
 * charger-level portId, chargingType, pricePerKwh, and status audit metadata
 * without resetting existing user data.
 */
export function migrateStationsSchema(stations: Station[]): Station[] {
  return stations.map((st) => ({
    ...st,
    chargers: (st.chargers ?? []).map((ch: Charger) => ({
      ...ch,
      portId:
        ch.portId ??
        `CS-${st.id.replace(/[^a-zA-Z0-9]/g, '').toUpperCase()}-${ch.bayCode
          .replace(/[^a-zA-Z0-9]/g, '')
          .toUpperCase()}`,
      chargingType:
        ch.chargingType ??
        (ch.maxPowerKw >= 50
          ? ChargingCurrentType.DC
          : ChargingCurrentType.AC),
      pricePerKwh:
        typeof ch.pricePerKwh === 'number' && ch.pricePerKwh > 0
          ? ch.pricePerKwh
          : st.pricePerKwh,
      hasBlockingFault: Boolean(ch.hasBlockingFault),
      lastStatusChangedAt: ch.lastStatusChangedAt ?? ch.lastTelemetryAt,
      lastStatusSource: ch.lastStatusSource ?? 'Initial Schema Migration',
      iotOnline: ch.iotOnline ?? true,
    })),
  }));
}
