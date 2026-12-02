/**
 * Temporary Local Browser Backup & Recovery Service (S25)
 *
 * Creates versioned browser-local snapshots, exports sanitized JSON backups,
 * validates structure/checksum integrity before restore, and strips any secrets.
 * Distinct from automated cloud database backups planned for Supabase integration.
 */

import {
  STORAGE_KEYS,
  StorageAdapter,
  readStoredJson,
  sanitizePaymentMethodsForStorage,
  sanitizeUsersForStorage,
  writeStoredJson,
} from '../lib/storage';
import {
  BackupSnapshot,
  ChargeSpotBackupPayload,
} from '../types/chargespot';

export const BACKUP_SCHEMA_VERSION = 'chargespot-backup-v2.1';
const MAX_LOCAL_SNAPSHOTS = 10;

const FORBIDDEN_SECRET_KEYS = [
  'password',
  'passwordhash',
  'secret',
  'apikey',
  'privatekey',
  'access_token',
  'refresh_token',
  'cardnumber',
  'pan',
  'cvv',
  'cvc',
];

export function sanitizeBackupPayload(
  payload: ChargeSpotBackupPayload
): ChargeSpotBackupPayload {
  return {
    users: sanitizeUsersForStorage(payload.users),
    stations: payload.stations,
    vehicles: payload.vehicles,
    paymentMethods: sanitizePaymentMethodsForStorage(payload.paymentMethods),
    reservations: payload.reservations,
    sessions: payload.sessions,
    chargerFlags: payload.chargerFlags,
    historicalRecords: payload.historicalRecords,
  };
}

/**
 * Deterministic FNV-1a 32-bit hex checksum over canonical JSON string of backup data.
 */
export function computeBackupChecksum(payload: ChargeSpotBackupPayload): string {
  const serialized = JSON.stringify(sanitizeBackupPayload(payload));
  let hash = 0x811c9dc5;
  for (let i = 0; i < serialized.length; i += 1) {
    hash ^= serialized.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `fnv1a-${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

export function createBackupSnapshot(
  rawPayload: ChargeSpotBackupPayload,
  trigger: 'auto' | 'manual' | 'imported' = 'manual'
): BackupSnapshot {
  const sanitized = sanitizeBackupPayload(rawPayload);
  const chargerCount = sanitized.stations.reduce(
    (sum, st) => sum + (st.chargers?.length ?? 0),
    0
  );

  return {
    id: `bak-${Date.now()}-${Math.floor(100 + Math.random() * 900)}`,
    version: BACKUP_SCHEMA_VERSION,
    createdAt: new Date().toISOString(),
    trigger,
    status: 'valid',
    checksum: computeBackupChecksum(sanitized),
    summary: {
      stations: sanitized.stations.length,
      chargers: chargerCount,
      users: sanitized.users.length,
      reservations: sanitized.reservations.length,
      sessions: sanitized.sessions.length,
      historicalRecords: sanitized.historicalRecords.length,
    },
    data: sanitized,
  };
}

export function saveSnapshotToLocalList(
  snapshot: BackupSnapshot,
  existing: BackupSnapshot[],
  storage?: StorageAdapter | null
): BackupSnapshot[] {
  const next = [snapshot, ...existing].slice(0, MAX_LOCAL_SNAPSHOTS);
  writeStoredJson(STORAGE_KEYS.BACKUPS, next, storage);
  return next;
}

export function loadLocalBackupSnapshots(
  storage?: StorageAdapter | null
): BackupSnapshot[] {
  return readStoredJson<BackupSnapshot[]>(STORAGE_KEYS.BACKUPS, [], storage);
}

export interface BackupValidationResult {
  valid: boolean;
  snapshot?: BackupSnapshot;
  error?: string;
}

function containsForbiddenSecretKeys(value: unknown, depth = 0): string | null {
  if (depth > 8 || value === null || typeof value !== 'object') return null;

  if (Array.isArray(value)) {
    for (const item of value) {
      const found = containsForbiddenSecretKeys(item, depth + 1);
      if (found) return found;
    }
    return null;
  }

  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    const lower = key.toLowerCase();
    if (FORBIDDEN_SECRET_KEYS.some((forbidden) => lower.includes(forbidden))) {
      return key;
    }
    const nested = containsForbiddenSecretKeys(val, depth + 1);
    if (nested) return nested;
  }
  return null;
}

export function validateAndParseBackupJson(
  rawJson: string
): BackupValidationResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return {
      valid: false,
      error: 'Backup file is not valid JSON and was rejected.',
    };
  }

  if (!parsed || typeof parsed !== 'object') {
    return { valid: false, error: 'Backup root must be a JSON object.' };
  }

  const candidate = parsed as Partial<BackupSnapshot> & {
    data?: Partial<ChargeSpotBackupPayload>;
  };

  if (candidate.version !== BACKUP_SCHEMA_VERSION) {
    return {
      valid: false,
      error: `Unsupported or missing backup schema version (expected ${BACKUP_SCHEMA_VERSION}).`,
    };
  }

  if (!candidate.data || typeof candidate.data !== 'object') {
    return { valid: false, error: 'Backup payload is missing the data object.' };
  }

  const secretKey = containsForbiddenSecretKeys(candidate.data);
  if (secretKey) {
    return {
      valid: false,
      error: `Backup rejected because it contains disallowed sensitive field "${secretKey}".`,
    };
  }

  const requiredArrays: (keyof ChargeSpotBackupPayload)[] = [
    'users',
    'stations',
    'vehicles',
    'paymentMethods',
    'reservations',
    'sessions',
    'chargerFlags',
    'historicalRecords',
  ];

  for (const key of requiredArrays) {
    if (!Array.isArray(candidate.data[key])) {
      return {
        valid: false,
        error: `Backup data integrity error: "${key}" must be an array.`,
      };
    }
  }

  const typedPayload = candidate.data as ChargeSpotBackupPayload;

  // Validate basic record structure for stations/users/reservations/sessions
  for (const st of typedPayload.stations) {
    if (!st || typeof st.id !== 'string' || typeof st.name !== 'string' || !Array.isArray(st.chargers)) {
      return {
        valid: false,
        error: 'Backup contains corrupted station records.',
      };
    }
  }

  for (const usr of typedPayload.users) {
    if (!usr || typeof usr.id !== 'string' || typeof usr.email !== 'string') {
      return {
        valid: false,
        error: 'Backup contains corrupted user account records.',
      };
    }
  }

  // Verify checksum matches payload
  const expectedChecksum = computeBackupChecksum(typedPayload);
  if (!candidate.checksum || candidate.checksum !== expectedChecksum) {
    return {
      valid: false,
      error:
        'Backup integrity checksum mismatch. The file may have been modified or corrupted.',
    };
  }

  const validatedSnapshot = createBackupSnapshot(typedPayload, 'imported');
  return {
    valid: true,
    snapshot: {
      ...validatedSnapshot,
      createdAt:
        typeof candidate.createdAt === 'string'
          ? candidate.createdAt
          : validatedSnapshot.createdAt,
      status: 'restored',
    },
  };
}
