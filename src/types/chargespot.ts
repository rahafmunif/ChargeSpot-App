export enum UserRole {
  DRIVER = 'driver',
  ADMIN = 'admin',
}

export enum AccountStatus {
  ACTIVE = 'active',
  SUSPENDED = 'suspended',
}

export enum ConnectorType {
  CCS2 = 'CCS2',
  TYPE2 = 'Type 2',
  CHADEMO = 'CHAdeMO',
  NACS = 'NACS',
}

export enum ChargingCurrentType {
  AC = 'AC',
  DC = 'DC',
}

export enum ChargerStatus {
  AVAILABLE = 'available',
  RESERVED = 'reserved',
  OCCUPIED = 'occupied',
  OUT_OF_SERVICE = 'out_of_service',
}

export enum ReservationStatus {
  RESERVED = 'reserved',
  ACTIVE = 'active',
  COMPLETED = 'completed',
  CANCELLED = 'cancelled',
  NO_SHOW = 'no_show',
}

export enum PreAuthStatus {
  AUTHORIZED = 'authorized',
  VOIDED = 'voided',
  VOID_PENDING_REVIEW = 'void_pending_review',
  CAPTURED = 'captured',
}

export enum SessionStatus {
  ACTIVE = 'active',
  COMPLETED = 'completed',
  FLAGGED_MISSING_ENERGY = 'flagged_missing_energy',
}

export enum SessionPaymentStatus {
  PENDING = 'pending',
  PAID = 'paid',
  FAILED = 'failed',
  FLAGGED_REVIEW = 'flagged_review',
}

export type SimulatedGatewayBehavior = 'approve' | 'decline' | 'timeout';

export interface UserAccount {
  id: string;
  email: string;
  fullName: string;
  phone: string;
  role: UserRole;
  status: AccountStatus;
  createdAt: string;
  isDemoSeed?: boolean;
}

export interface Vehicle {
  id: string;
  userId: string;
  make: string;
  model: string;
  year: number;
  licensePlate: string;
  connectorType: ConnectorType;
  batteryCapacityKwh: number;
  isDefault: boolean;
}

export interface PaymentMethod {
  id: string;
  userId: string;
  brand: string;
  last4: string;
  expMonth: number;
  expYear: number;
  cardholderName: string;
  simulatedToken: string;
  isDefault: boolean;
}

export interface Charger {
  id: string;
  portId: string;
  stationId: string;
  bayCode: string;
  connectorType: ConnectorType;
  chargingType: ChargingCurrentType;
  maxPowerKw: number;
  pricePerKwh: number;
  status: ChargerStatus;
  isFlagged: boolean;
  hasBlockingFault?: boolean;
  lastTelemetryAt: string;
  lastStatusChangedAt: string;
  lastStatusSource: string;
  iotOnline?: boolean;
  isDemoSeed?: boolean;
}

export interface Station {
  id: string;
  name: string;
  address: string;
  city: string;
  distanceKm: number;
  mapX: number; // Normalized 0-100 coordinate for interactive spatial map
  mapY: number; // Normalized 0-100 coordinate for interactive spatial map
  latitude: number;
  longitude: number;
  pricePerKwh: number; // Default / reference station rate
  operatingHours: string;
  amenities: string[];
  chargers: Charger[];
  createdAt?: string;
  updatedAt?: string;
  isDemoSeed?: boolean;
}

export interface Reservation {
  id: string;
  confirmationCode: string;
  userId: string;
  stationId: string;
  chargerId: string;
  vehicleId: string;
  paymentMethodId: string;
  stationNameSnapshot?: string;
  stationAddressSnapshot?: string;
  chargerPortIdSnapshot?: string;
  chargerBayCodeSnapshot?: string;
  pricePerKwhSnapshot?: number;
  startTime: string; // ISO string
  endTime: string; // ISO string
  durationMinutes: number;
  estimatedCost: number;
  preAuthorizedAmount: number;
  preAuthReference: string;
  preAuthStatus: PreAuthStatus;
  status: ReservationStatus;
  faultNotice?: string;
  createdAt: string;
  updatedAt?: string;
  isDemoSeed?: boolean;
}

export interface ChargingSession {
  id: string;
  reservationId?: string;
  userId: string;
  stationId: string;
  chargerId: string;
  vehicleId: string;
  paymentMethodId?: string;
  stationNameSnapshot?: string;
  chargerPortIdSnapshot?: string;
  chargerBayCodeSnapshot?: string;
  pricePerKwhSnapshot?: number;
  batteryCapacityKwhSnapshot?: number;
  startedAt: string;
  endedAt?: string;
  elapsedSeconds: number;
  energyDeliveredKwh: number | null;
  currentPowerKw: number;
  peakPowerKw: number;
  startingSoc: number;
  currentSoc: number;
  totalCost: number;
  paymentReference?: string;
  paymentStatus: SessionPaymentStatus;
  paymentError?: string;
  status: SessionStatus;
  simulatedNotice: string;
  isDemoSeed?: boolean;
}

export interface ChargerFlag {
  id: string;
  chargerId: string;
  stationId: string;
  stationNameSnapshot?: string;
  chargerPortIdSnapshot?: string;
  chargerBayCodeSnapshot?: string;
  reportedByUserId: string;
  reportedByName: string;
  reason: string;
  maintenanceNote: string;
  isBlockingFault?: boolean;
  resolved: boolean;
  createdAt: string;
  resolvedAt?: string;
  isDemoSeed?: boolean;
}

export type HistoricalEntityType =
  | 'station'
  | 'charger'
  | 'user'
  | 'flag'
  | 'system';

export type HistoricalActionType =
  | 'create'
  | 'update'
  | 'delete'
  | 'status_change'
  | 'role_change'
  | 'account_status_change'
  | 'flag_reported'
  | 'flag_resolved'
  | 'iot_sync_failure';

export type HistoricalSourceType =
  | 'admin_ui'
  | 'simulated_iot'
  | 'driver_report'
  | 'system_reconciliation';

export interface HistoricalRecord {
  id: string;
  entityType: HistoricalEntityType;
  entityId: string;
  entityLabel: string;
  action: HistoricalActionType;
  previousValues: Record<string, unknown> | null;
  newValues: Record<string, unknown> | null;
  timestamp: string;
  source: HistoricalSourceType;
  actorId: string;
  actorName: string;
  note?: string;
  retryCount?: number;
  unresolvedFailure?: boolean;
}

export interface ChargeSpotBackupPayload {
  users: UserAccount[];
  stations: Station[];
  vehicles: Vehicle[];
  paymentMethods: PaymentMethod[];
  reservations: Reservation[];
  sessions: ChargingSession[];
  chargerFlags: ChargerFlag[];
  historicalRecords: HistoricalRecord[];
}

export interface BackupSnapshot {
  id: string;
  version: string;
  createdAt: string;
  trigger: 'auto' | 'manual' | 'imported';
  status: 'valid' | 'restored';
  checksum: string;
  summary: {
    stations: number;
    chargers: number;
    users: number;
    reservations: number;
    sessions: number;
    historicalRecords: number;
  };
  data: ChargeSpotBackupPayload;
}

export interface DailyTrendPoint {
  dateLabel: string;
  reservations: number;
  cancellations: number;
  noShows: number;
  completedSessions: number;
  revenueUsd: number;
  utilizationPct: number;
}
