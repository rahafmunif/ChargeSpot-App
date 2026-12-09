/**
 * Centralized Reporting, Utilization, Trends & Entity Analysis Service
 *
 * Computes all KPIs, utilization percentages, reservation/cancellation/no-show
 * trends, usage/revenue ledgers, and entity rankings strictly from stored
 * application records (stations, reservations, sessions, chargerFlags).
 * Zero fabricated or hardcoded series.
 */

import {
  Charger,
  ChargerFlag,
  ChargerStatus,
  ChargingSession,
  Reservation,
  ReservationStatus,
  SessionPaymentStatus,
  SessionStatus,
  Station,
} from '../types/chargespot';

export type ReportingPeriod = 'daily' | 'weekly' | 'monthly';

export function getPeriodWindow(
  period: ReportingPeriod,
  nowMs: number = Date.now()
): { startMs: number; endMs: number; hours: number; label: string } {
  const hourMs = 3600_000;
  const dayMs = 24 * hourMs;
  if (period === 'daily') {
    return {
      startMs: nowMs - dayMs,
      endMs: nowMs,
      hours: 24,
      label: 'Last 24 Hours (Daily)',
    };
  }
  if (period === 'weekly') {
    return {
      startMs: nowMs - 7 * dayMs,
      endMs: nowMs,
      hours: 7 * 24,
      label: 'Last 7 Days (Weekly)',
    };
  }
  return {
    startMs: nowMs - 30 * dayMs,
    endMs: nowMs,
    hours: 30 * 24,
    label: 'Last 30 Days (Monthly)',
  };
}

export function isSessionPaidCompleted(session: ChargingSession): boolean {
  return (
    session.status === SessionStatus.COMPLETED &&
    session.paymentStatus === SessionPaymentStatus.PAID
  );
}

export interface DashboardMetrics {
  totalStations: number;
  totalChargers: number;
  availableChargers: number;
  reservedChargers: number;
  occupiedChargers: number;
  outOfServiceChargers: number;
  flaggedChargers: number;
  openFlagsCount: number;
  activeSessionCount: number;
  completedPaidSessionCount: number;
  totalReservations: number;
  activeOrReservedBookings: number;
  cancelledCount: number;
  noShowCount: number;
  collectedRevenueUsd: number;
  totalEnergyDeliveredKwh: number;
  liveOccupancyPct: number;
}

export function computeDashboardMetrics(params: {
  stations: Station[];
  reservations: Reservation[];
  sessions: ChargingSession[];
  chargerFlags: ChargerFlag[];
}): DashboardMetrics {
  const { stations, reservations, sessions, chargerFlags } = params;
  const allChargers = stations.flatMap((s) => s.chargers);

  const availableChargers = allChargers.filter(
    (c) => c.status === ChargerStatus.AVAILABLE
  ).length;
  const reservedChargers = allChargers.filter(
    (c) => c.status === ChargerStatus.RESERVED
  ).length;
  const occupiedChargers = allChargers.filter(
    (c) => c.status === ChargerStatus.OCCUPIED
  ).length;
  const outOfServiceChargers = allChargers.filter(
    (c) => c.status === ChargerStatus.OUT_OF_SERVICE
  ).length;
  const flaggedChargers = allChargers.filter((c) => c.isFlagged).length;

  const paidSessions = sessions.filter(isSessionPaidCompleted);
  const collectedRevenueUsd = Number(
    paidSessions.reduce((sum, s) => sum + s.totalCost, 0).toFixed(2)
  );
  const totalEnergyDeliveredKwh = Number(
    paidSessions
      .reduce((sum, s) => sum + (s.energyDeliveredKwh ?? 0), 0)
      .toFixed(2)
  );

  const activeSessionCount = sessions.filter(
    (s) => s.status === SessionStatus.ACTIVE && !s.endedAt
  ).length;

  const totalChargers = allChargers.length;
  const operationalTotal = Math.max(0, totalChargers - outOfServiceChargers);
  const liveOccupancyPct =
    operationalTotal > 0
      ? Number(
          (((occupiedChargers + reservedChargers) / operationalTotal) * 100).toFixed(
            1
          )
        )
      : 0;

  return {
    totalStations: stations.length,
    totalChargers,
    availableChargers,
    reservedChargers,
    occupiedChargers,
    outOfServiceChargers,
    flaggedChargers,
    openFlagsCount: chargerFlags.filter((f) => !f.resolved).length,
    activeSessionCount,
    completedPaidSessionCount: paidSessions.length,
    totalReservations: reservations.length,
    activeOrReservedBookings: reservations.filter(
      (r) =>
        r.status === ReservationStatus.RESERVED ||
        r.status === ReservationStatus.ACTIVE
    ).length,
    cancelledCount: reservations.filter(
      (r) => r.status === ReservationStatus.CANCELLED
    ).length,
    noShowCount: reservations.filter(
      (r) => r.status === ReservationStatus.NO_SHOW
    ).length,
    collectedRevenueUsd,
    totalEnergyDeliveredKwh,
    liveOccupancyPct,
  };
}

export interface ReservationTrendBucket {
  key: string;
  label: string;
  reservations: number;
  cancellations: number;
  noShows: number;
  completed: number;
}

export interface ReservationTrendSummary {
  buckets: ReservationTrendBucket[];
  totalReservations: number;
  totalCancellations: number;
  totalNoShows: number;
  cancellationRatePct: number;
  noShowRatePct: number;
}

export function computeReservationTrends(params: {
  reservations: Reservation[];
  period: ReportingPeriod;
  stationId?: string;
  nowMs?: number;
}): ReservationTrendSummary {
  const { reservations, period, stationId = 'ALL', nowMs = Date.now() } = params;
  const window = getPeriodWindow(period, nowMs);

  const scoped = reservations.filter((r) => {
    if (stationId !== 'ALL' && r.stationId !== stationId) return false;
    const t = new Date(r.startTime).getTime();
    return Number.isFinite(t) && t >= window.startMs && t <= window.endMs;
  });

  const bucketCount = period === 'daily' ? 8 : period === 'weekly' ? 7 : 10;
  const spanMs = window.endMs - window.startMs;
  const bucketMs = spanMs / bucketCount;

  const buckets: ReservationTrendBucket[] = Array.from(
    { length: bucketCount },
    (_, i) => {
      const bucketEnd = new Date(window.startMs + (i + 1) * bucketMs);
      const label =
        period === 'daily'
          ? bucketEnd.toLocaleTimeString('en-US', {
              hour: 'numeric',
            })
          : bucketEnd.toLocaleDateString('en-US', {
              month: 'short',
              day: 'numeric',
            });
      return {
        key: `${period}-${i}`,
        label,
        reservations: 0,
        cancellations: 0,
        noShows: 0,
        completed: 0,
      };
    }
  );

  scoped.forEach((r) => {
    const t = Math.min(
      window.endMs - 1,
      Math.max(window.startMs, new Date(r.startTime).getTime())
    );
    const idx = Math.min(
      bucketCount - 1,
      Math.max(0, Math.floor((t - window.startMs) / bucketMs))
    );
    buckets[idx].reservations += 1;
    if (r.status === ReservationStatus.CANCELLED) {
      buckets[idx].cancellations += 1;
    } else if (r.status === ReservationStatus.NO_SHOW) {
      buckets[idx].noShows += 1;
    } else if (r.status === ReservationStatus.COMPLETED) {
      buckets[idx].completed += 1;
    }
  });

  const totalReservations = scoped.length;
  const totalCancellations = scoped.filter(
    (r) => r.status === ReservationStatus.CANCELLED
  ).length;
  const totalNoShows = scoped.filter(
    (r) => r.status === ReservationStatus.NO_SHOW
  ).length;

  return {
    buckets,
    totalReservations,
    totalCancellations,
    totalNoShows,
    cancellationRatePct:
      totalReservations > 0
        ? Number(((totalCancellations / totalReservations) * 100).toFixed(1))
        : 0,
    noShowRatePct:
      totalReservations > 0
        ? Number(((totalNoShows / totalReservations) * 100).toFixed(1))
        : 0,
  };
}

export interface ChargerUtilizationRow {
  chargerId: string;
  portId: string;
  bayCode: string;
  stationId: string;
  stationName: string;
  status: ChargerStatus;
  isFlagged: boolean;
  chargingSeconds: number;
  operationalSeconds: number;
  utilizationPct: number | null;
  sessionCount: number;
}

export interface StationReportRow {
  stationId: string;
  stationName: string;
  bays: number;
  availableNow: number;
  reservedNow: number;
  occupiedNow: number;
  outOfServiceNow: number;
  sessionsCount: number;
  missingEnergySessionsCount: number;
  reservationsCount: number;
  cancellationsCount: number;
  noShowsCount: number;
  energyDeliveredKwh: number;
  chargingSeconds: number;
  utilizationPct: number | null;
  revenueUsd: number;
}

export interface UsageRevenueReportResult {
  periodLabel: string;
  rows: StationReportRow[];
  chargerRows: ChargerUtilizationRow[];
  totals: {
    sessionsCount: number;
    reservationsCount: number;
    cancellationsCount: number;
    noShowsCount: number;
    energyDeliveredKwh: number;
    revenueUsd: number;
    avgUtilizationPct: number | null;
  };
}

export function computeUsageRevenueReport(params: {
  stations: Station[];
  reservations: Reservation[];
  sessions: ChargingSession[];
  period: ReportingPeriod;
  stationFilter?: string;
  nowMs?: number;
}): UsageRevenueReportResult {
  const {
    stations,
    reservations,
    sessions,
    period,
    stationFilter = 'ALL',
    nowMs = Date.now(),
  } = params;
  const window = getPeriodWindow(period, nowMs);
  const periodSeconds = window.hours * 3600;

  const targetStations =
    stationFilter === 'ALL'
      ? stations
      : stations.filter((s) => s.id === stationFilter);

  const chargerRows: ChargerUtilizationRow[] = [];

  const rows: StationReportRow[] = targetStations.map((st) => {
    const stationSessions = sessions.filter((s) => {
      if (s.stationId !== st.id) return false;
      const t = new Date(s.startedAt).getTime();
      return Number.isFinite(t) && t >= window.startMs && t <= window.endMs;
    });

    const paidSessions = stationSessions.filter(isSessionPaidCompleted);
    const missingEnergySessionsCount = stationSessions.filter(
      (s) => s.status === SessionStatus.FLAGGED_MISSING_ENERGY
    ).length;

    const stationReservations = reservations.filter((r) => {
      if (r.stationId !== st.id) return false;
      const t = new Date(r.startTime).getTime();
      return Number.isFinite(t) && t >= window.startMs && t <= window.endMs;
    });

    let stationChargingSeconds = 0;
    let stationOperationalSeconds = 0;

    st.chargers.forEach((ch: Charger) => {
      const chSessions = stationSessions.filter(
        (s) =>
          s.chargerId === ch.id &&
          (s.status === SessionStatus.COMPLETED ||
            s.status === SessionStatus.ACTIVE)
      );
      const chSeconds = chSessions.reduce(
        (sum, s) => sum + Math.max(0, s.elapsedSeconds),
        0
      );
      const opSeconds =
        ch.status === ChargerStatus.OUT_OF_SERVICE ? 0 : periodSeconds;
      const util =
        opSeconds > 0 && chSessions.length > 0
          ? Number(Math.min(100, (chSeconds / opSeconds) * 100).toFixed(2))
          : opSeconds > 0
          ? 0
          : null;

      stationChargingSeconds += chSeconds;
      stationOperationalSeconds += opSeconds;

      chargerRows.push({
        chargerId: ch.id,
        portId: ch.portId,
        bayCode: ch.bayCode,
        stationId: st.id,
        stationName: st.name,
        status: ch.status,
        isFlagged: ch.isFlagged,
        chargingSeconds: chSeconds,
        operationalSeconds: opSeconds,
        utilizationPct: util,
        sessionCount: chSessions.length,
      });
    });

    const stationUtilizationPct =
      stationOperationalSeconds > 0 && st.chargers.length > 0
        ? Number(
            Math.min(
              100,
              (stationChargingSeconds / stationOperationalSeconds) * 100
            ).toFixed(2)
          )
        : null;

    const energyDeliveredKwh = Number(
      paidSessions
        .reduce((sum, s) => sum + (s.energyDeliveredKwh ?? 0), 0)
        .toFixed(2)
    );
    const revenueUsd = Number(
      paidSessions.reduce((sum, s) => sum + s.totalCost, 0).toFixed(2)
    );

    return {
      stationId: st.id,
      stationName: st.name,
      bays: st.chargers.length,
      availableNow: st.chargers.filter(
        (c) => c.status === ChargerStatus.AVAILABLE
      ).length,
      reservedNow: st.chargers.filter(
        (c) => c.status === ChargerStatus.RESERVED
      ).length,
      occupiedNow: st.chargers.filter(
        (c) => c.status === ChargerStatus.OCCUPIED
      ).length,
      outOfServiceNow: st.chargers.filter(
        (c) => c.status === ChargerStatus.OUT_OF_SERVICE
      ).length,
      sessionsCount: paidSessions.length,
      missingEnergySessionsCount,
      reservationsCount: stationReservations.length,
      cancellationsCount: stationReservations.filter(
        (r) => r.status === ReservationStatus.CANCELLED
      ).length,
      noShowsCount: stationReservations.filter(
        (r) => r.status === ReservationStatus.NO_SHOW
      ).length,
      energyDeliveredKwh,
      chargingSeconds: stationChargingSeconds,
      utilizationPct: stationUtilizationPct,
      revenueUsd,
    };
  });

  // Preserve historical financial/reservation records without inventing live ports.
  if (stationFilter === 'ALL') {
    const currentIds = new Set(stations.map((st) => st.id));
    const inPeriod = (value: string) => {
      const t = new Date(value).getTime();
      return Number.isFinite(t) && t >= window.startMs && t <= window.endMs;
    };
    const historicalSessions = sessions.filter(
      (s) => !currentIds.has(s.stationId) && inPeriod(s.startedAt)
    );
    const historicalReservations = reservations.filter(
      (r) => !currentIds.has(r.stationId) && inPeriod(r.startTime)
    );
    const paid = historicalSessions.filter(isSessionPaidCompleted);
    if (historicalSessions.length || historicalReservations.length) {
      rows.push({
        stationId: '__historical_removed_stations__',
        stationName: 'Historical / Removed Stations',
        bays: 0, availableNow: 0, reservedNow: 0, occupiedNow: 0, outOfServiceNow: 0,
        sessionsCount: paid.length,
        missingEnergySessionsCount: historicalSessions.filter(
          (s) => s.status === SessionStatus.FLAGGED_MISSING_ENERGY
        ).length,
        reservationsCount: historicalReservations.length,
        cancellationsCount: historicalReservations.filter((r) => r.status === ReservationStatus.CANCELLED).length,
        noShowsCount: historicalReservations.filter((r) => r.status === ReservationStatus.NO_SHOW).length,
        energyDeliveredKwh: Number(paid.reduce((sum, s) => sum + (s.energyDeliveredKwh ?? 0), 0).toFixed(2)),
        chargingSeconds: 0,
        utilizationPct: null,
        revenueUsd: Number(paid.reduce((sum, s) => sum + s.totalCost, 0).toFixed(2)),
      });
    }
  }

  const totalSessions = rows.reduce((s, r) => s + r.sessionsCount, 0);
  const totalReservations = rows.reduce((s, r) => s + r.reservationsCount, 0);
  const totalCancellations = rows.reduce((s, r) => s + r.cancellationsCount, 0);
  const totalNoShows = rows.reduce((s, r) => s + r.noShowsCount, 0);
  const totalEnergy = Number(
    rows.reduce((s, r) => s + r.energyDeliveredKwh, 0).toFixed(2)
  );
  const totalRevenue = Number(
    rows.reduce((s, r) => s + r.revenueUsd, 0).toFixed(2)
  );

  const totalOpSec = chargerRows.reduce((s, c) => s + c.operationalSeconds, 0);
  const totalChgSec = chargerRows.reduce((s, c) => s + c.chargingSeconds, 0);
  const avgUtilizationPct =
    totalOpSec > 0
      ? Number(Math.min(100, (totalChgSec / totalOpSec) * 100).toFixed(2))
      : null;

  return {
    periodLabel: window.label,
    rows,
    chargerRows,
    totals: {
      sessionsCount: totalSessions,
      reservationsCount: totalReservations,
      cancellationsCount: totalCancellations,
      noShowsCount: totalNoShows,
      energyDeliveredKwh: totalEnergy,
      revenueUsd: totalRevenue,
      avgUtilizationPct,
    },
  };
}

export interface EntityUsageRankingItem {
  entityId: string;
  label: string;
  subLabel: string;
  sessionsCount: number;
  energyDeliveredKwh: number;
  utilizationPct: number;
  revenueUsd: number;
}

export interface EntityUsageAnalysisResult {
  ranked: EntityUsageRankingItem[];
  excludedZeroUsage: { entityId: string; label: string }[];
}

export function computeEntityUsageAnalysis(params: {
  stations: Station[];
  sessions: ChargingSession[];
  level: 'station' | 'charger';
  selectedEntityIds: string[];
  period: ReportingPeriod;
  sortBy?: 'revenue' | 'energy' | 'utilization' | 'sessions';
  nowMs?: number;
}): EntityUsageAnalysisResult {
  const {
    stations,
    sessions,
    level,
    selectedEntityIds,
    period,
    sortBy = 'revenue',
    nowMs = Date.now(),
  } = params;

  const window = getPeriodWindow(period, nowMs);
  const periodSeconds = window.hours * 3600;
  const selectedSet = new Set(selectedEntityIds);

  const periodPaidSessions = sessions.filter((s) => {
    if (!isSessionPaidCompleted(s)) return false;
    const t = new Date(s.startedAt).getTime();
    return Number.isFinite(t) && t >= window.startMs && t <= window.endMs;
  });

  const ranked: EntityUsageRankingItem[] = [];
  const excludedZeroUsage: { entityId: string; label: string }[] = [];

  if (level === 'station') {
    const scope =
      selectedEntityIds.length > 0
        ? stations.filter((s) => selectedSet.has(s.id))
        : stations;

    scope.forEach((st) => {
      const stSessions = periodPaidSessions.filter((s) => s.stationId === st.id);
      if (stSessions.length === 0) {
        excludedZeroUsage.push({ entityId: st.id, label: st.name });
        return;
      }
      const energyDeliveredKwh = Number(
        stSessions
          .reduce((sum, s) => sum + (s.energyDeliveredKwh ?? 0), 0)
          .toFixed(2)
      );
      const revenueUsd = Number(
        stSessions.reduce((sum, s) => sum + s.totalCost, 0).toFixed(2)
      );
      const chgSeconds = stSessions.reduce(
        (sum, s) => sum + Math.max(0, s.elapsedSeconds),
        0
      );
      const operationalBays = st.chargers.filter(
        (c) => c.status !== ChargerStatus.OUT_OF_SERVICE
      ).length;
      const opSeconds = Math.max(1, operationalBays) * periodSeconds;
      const utilizationPct = Number(
        Math.min(100, (chgSeconds / opSeconds) * 100).toFixed(2)
      );

      ranked.push({
        entityId: st.id,
        label: st.name,
        subLabel: `${st.chargers.length} charger ports`,
        sessionsCount: stSessions.length,
        energyDeliveredKwh,
        utilizationPct,
        revenueUsd,
      });
    });
  } else {
    const allChargers = stations.flatMap((st) =>
      st.chargers.map((ch) => ({ station: st, charger: ch }))
    );
    const scope =
      selectedEntityIds.length > 0
        ? allChargers.filter(({ charger }) => selectedSet.has(charger.id))
        : allChargers;

    scope.forEach(({ station, charger }) => {
      const chSessions = periodPaidSessions.filter(
        (s) => s.chargerId === charger.id
      );
      if (chSessions.length === 0) {
        excludedZeroUsage.push({
          entityId: charger.id,
          label: `${station.name} · ${charger.portId}`,
        });
        return;
      }
      const energyDeliveredKwh = Number(
        chSessions
          .reduce((sum, s) => sum + (s.energyDeliveredKwh ?? 0), 0)
          .toFixed(2)
      );
      const revenueUsd = Number(
        chSessions.reduce((sum, s) => sum + s.totalCost, 0).toFixed(2)
      );
      const chgSeconds = chSessions.reduce(
        (sum, s) => sum + Math.max(0, s.elapsedSeconds),
        0
      );
      const utilizationPct = Number(
        Math.min(100, (chgSeconds / periodSeconds) * 100).toFixed(2)
      );

      ranked.push({
        entityId: charger.id,
        label: `${charger.portId} (${charger.bayCode})`,
        subLabel: `${station.name} · $${charger.pricePerKwh.toFixed(2)}/kWh`,
        sessionsCount: chSessions.length,
        energyDeliveredKwh,
        utilizationPct,
        revenueUsd,
      });
    });
  }

  ranked.sort((a, b) => {
    if (sortBy === 'energy') return b.energyDeliveredKwh - a.energyDeliveredKwh;
    if (sortBy === 'utilization') return b.utilizationPct - a.utilizationPct;
    if (sortBy === 'sessions') return b.sessionsCount - a.sessionsCount;
    return b.revenueUsd - a.revenueUsd;
  });

  return { ranked, excludedZeroUsage };
}
