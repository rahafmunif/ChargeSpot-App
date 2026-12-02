/**
 * Centralized Historical Records & Audit Log Service (UC26 – S3, S4)
 *
 * Uses snapshot-based atomic localStorage persistence for the browser prototype.
 * Prepared for transactional database RPCs / triggers when Supabase is integrated.
 */

import {
  STORAGE_KEYS,
  StorageAdapter,
  readStoredJson,
  writeStoredJson,
} from '../lib/storage';
import {
  HistoricalActionType,
  HistoricalEntityType,
  HistoricalRecord,
  HistoricalSourceType,
} from '../types/chargespot';

export interface CreateHistoricalRecordInput {
  entityType: HistoricalEntityType;
  entityId: string;
  entityLabel: string;
  action: HistoricalActionType;
  previousValues: Record<string, unknown> | null;
  newValues: Record<string, unknown> | null;
  source: HistoricalSourceType;
  actorId: string;
  actorName: string;
  note?: string;
  retryCount?: number;
  unresolvedFailure?: boolean;
  timestamp?: string;
}

export function buildHistoricalRecord(
  input: CreateHistoricalRecordInput
): HistoricalRecord {
  return {
    id: `hist-${Date.now()}-${Math.floor(1000 + Math.random() * 9000)}`,
    entityType: input.entityType,
    entityId: input.entityId,
    entityLabel: input.entityLabel,
    action: input.action,
    previousValues: input.previousValues,
    newValues: input.newValues,
    timestamp: input.timestamp ?? new Date().toISOString(),
    source: input.source,
    actorId: input.actorId,
    actorName: input.actorName,
    ...(input.note ? { note: input.note } : {}),
    ...(typeof input.retryCount === 'number'
      ? { retryCount: input.retryCount }
      : {}),
    ...(input.unresolvedFailure ? { unresolvedFailure: true } : {}),
  };
}

export interface TransactionalCommitResult<T> {
  ok: boolean;
  data?: T;
  historyRecords?: HistoricalRecord[];
  error?: string;
}

/**
 * Atomically saves both the updated entity snapshot and its historical audit record.
 * If writing the historical record fails, the entity snapshot is rolled back and
 * the change is NOT applied.
 */
export function commitEntityChangeWithHistory<T>(params: {
  storageKey: string;
  previousEntitySnapshot: T;
  nextEntitySnapshot: T;
  existingHistory: HistoricalRecord[];
  recordInput: CreateHistoricalRecordInput;
  storage?: StorageAdapter | null;
  simulateHistoryWriteFailure?: boolean;
}): TransactionalCommitResult<T> {
  const {
    storageKey,
    previousEntitySnapshot,
    nextEntitySnapshot,
    existingHistory,
    recordInput,
    storage,
    simulateHistoryWriteFailure = false,
  } = params;

  const newRecord = buildHistoricalRecord(recordInput);
  const nextHistory = [newRecord, ...existingHistory];

  // Attempt history write first (or rollback entity if either fails)
  if (simulateHistoryWriteFailure) {
    return {
      ok: false,
      error:
        'Historical audit record could not be persisted; change was aborted and previous state preserved.',
    };
  }

  const savedHistory = writeStoredJson(
    STORAGE_KEYS.HISTORICAL_RECORDS,
    nextHistory,
    storage
  );

  if (!savedHistory && storage !== undefined && storage !== null) {
    return {
      ok: false,
      error:
        'Failed to save historical record to storage; corresponding change was not applied.',
    };
  }

  const savedEntity = writeStoredJson(storageKey, nextEntitySnapshot, storage);
  if (!savedEntity && storage !== undefined && storage !== null) {
    // Rollback history snapshot to preserve atomicity
    writeStoredJson(STORAGE_KEYS.HISTORICAL_RECORDS, existingHistory, storage);
    writeStoredJson(storageKey, previousEntitySnapshot, storage);
    return {
      ok: false,
      error:
        'Failed to persist entity snapshot; both entity and audit history were rolled back.',
    };
  }

  return {
    ok: true,
    data: nextEntitySnapshot,
    historyRecords: nextHistory,
  };
}

/**
 * Executes a simulated IoT status change with one automatic retry if history
 * persistence fails transiently. If the retry also fails, records an unresolved
 * failure incident for administrator review (when fallback log storage succeeds).
 */
export function commitSimulatedIoTChangeWithRetry<T>(params: {
  storageKey: string;
  previousEntitySnapshot: T;
  nextEntitySnapshot: T;
  existingHistory: HistoricalRecord[];
  recordInput: CreateHistoricalRecordInput;
  storage?: StorageAdapter | null;
  failuresRemaining?: number;
}): {
  ok: boolean;
  retried: boolean;
  attempts: number;
  data?: T;
  historyRecords: HistoricalRecord[];
  error?: string;
} {
  let remainingFailures = params.failuresRemaining ?? 0;

  // Attempt 1
  const firstAttempt = commitEntityChangeWithHistory({
    ...params,
    simulateHistoryWriteFailure: remainingFailures > 0,
  });

  if (firstAttempt.ok && firstAttempt.historyRecords) {
    return {
      ok: true,
      retried: false,
      attempts: 1,
      data: firstAttempt.data,
      historyRecords: firstAttempt.historyRecords,
    };
  }

  // Retry once for Simulated IoT changes
  remainingFailures = Math.max(0, remainingFailures - 1);
  const retryAttempt = commitEntityChangeWithHistory({
    ...params,
    recordInput: {
      ...params.recordInput,
      retryCount: 1,
      note: params.recordInput.note
        ? `${params.recordInput.note} (Succeeded after 1 automatic IoT audit retry)`
        : 'Succeeded after 1 automatic IoT audit retry.',
    },
    simulateHistoryWriteFailure: remainingFailures > 0,
  });

  if (retryAttempt.ok && retryAttempt.historyRecords) {
    return {
      ok: true,
      retried: true,
      attempts: 2,
      data: retryAttempt.data,
      historyRecords: retryAttempt.historyRecords,
    };
  }

  // Both attempt and retry failed: preserve previous entity snapshot and record unresolved failure
  const failureIncident = buildHistoricalRecord({
    entityType: params.recordInput.entityType,
    entityId: params.recordInput.entityId,
    entityLabel: params.recordInput.entityLabel,
    action: 'iot_sync_failure',
    previousValues: params.recordInput.previousValues,
    newValues: null,
    source: 'simulated_iot',
    actorId: 'simulated-iot-service',
    actorName: 'Simulated IoT Service',
    retryCount: 1,
    unresolvedFailure: true,
    note: 'Simulated IoT status persistence failed after 1 retry; previous state preserved for Admin review.',
  });

  const historyWithFailure = [failureIncident, ...params.existingHistory];
  writeStoredJson(
    STORAGE_KEYS.HISTORICAL_RECORDS,
    historyWithFailure,
    params.storage
  );

  return {
    ok: false,
    retried: true,
    attempts: 2,
    historyRecords: historyWithFailure,
    error:
      'Simulated IoT status update failed after 1 retry. Previous charger state was preserved and the unresolved failure was logged for Admin review.',
  };
}

export function loadStoredHistoricalRecords(
  fallback: HistoricalRecord[],
  storage?: StorageAdapter | null
): HistoricalRecord[] {
  return readStoredJson<HistoricalRecord[]>(
    STORAGE_KEYS.HISTORICAL_RECORDS,
    fallback,
    storage
  );
}
