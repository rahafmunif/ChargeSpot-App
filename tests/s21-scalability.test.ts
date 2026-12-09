
import assert from 'node:assert/strict';
import test from 'node:test';
import { performance } from 'node:perf_hooks';

import {
  SAMPLE_STATIONS,
  createInitialSampleReservations,
  createInitialSampleSessions,
} from '../src/data/sampleData';

import {
  computeUsageRevenueReport,
  computeReservationTrends,
  computeDashboardMetrics,
} from '../src/services/reportingService';

import {
  ReservationStatus,
  SessionStatus,
  SessionPaymentStatus,
} from '../src/types/chargespot';

const sizes = [100, 1000, 5000, 10000, 50000];

for (const size of sizes) {
  test(`S21: Reporting scalability - ${size} records`, () => {
    const nowMs = Date.now();

    const baseReservation =
      createInitialSampleReservations(nowMs)[0];

    const baseSession =
      createInitialSampleSessions(nowMs)[0];

    const station = SAMPLE_STATIONS.find(
      (s) => s.chargers.length > 0
    )!;

    const charger = station.chargers[0];

    const reservations = Array.from(
      { length: size },
      (_, i) => ({
        ...baseReservation,
        id: `s21-res-${i}`,
        confirmationCode: `S21-${i}`,
        stationId: station.id,
        chargerId: charger.id,
        startTime: new Date(nowMs - 3600000).toISOString(),
        endTime: new Date(nowMs - 1800000).toISOString(),
        status: ReservationStatus.COMPLETED,
      })
    );

    const sessions = Array.from(
      { length: size },
      (_, i) => ({
        ...baseSession,
        id: `s21-session-${i}`,
        reservationId: reservations[i].id,
        stationId: station.id,
        chargerId: charger.id,
        startedAt: reservations[i].startTime,
        endedAt: reservations[i].endTime,
        elapsedSeconds: 1800,
        energyDeliveredKwh: 10,
        totalCost: 4,
        status: SessionStatus.COMPLETED,
        paymentStatus: SessionPaymentStatus.PAID,
      })
    );

    const memoryBefore = process.memoryUsage().heapUsed;
    const start = performance.now();

    const report = computeUsageRevenueReport({
      stations: SAMPLE_STATIONS,
      reservations,
      sessions,
      period: 'monthly',
      nowMs,
    });

    const trends = computeReservationTrends({
      reservations,
      period: 'monthly',
      nowMs,
    });

    const dashboard = computeDashboardMetrics({
      stations: SAMPLE_STATIONS,
      reservations,
      sessions,
      chargerFlags: [],
    });

    const elapsed = performance.now() - start;

    const memoryAfter = process.memoryUsage().heapUsed;

    assert.equal(report.totals.sessionsCount, size);
    assert.equal(report.totals.reservationsCount, size);
    assert.equal(report.totals.revenueUsd, size * 4);
    assert.equal(report.totals.energyDeliveredKwh, size * 10);
    assert.equal(trends.totalReservations, size);
    assert.equal(trends.totalCancellations, 0);
    assert.equal(trends.totalNoShows, 0);
    assert.equal(dashboard.collectedRevenueUsd, size * 4);
    assert.equal(dashboard.totalReservations, size);

    console.log(JSON.stringify({
      reservations: size,
      sessions: size,
      totalRecords: size * 2,
      revenueUsd: report.totals.revenueUsd,
      executionTimeMs: Number(elapsed.toFixed(2)),
      heapChangeMB: Number(
        ((memoryAfter - memoryBefore) / 1024 / 1024).toFixed(2)
      ),
      result: 'PASS',
    }));
  });
}

