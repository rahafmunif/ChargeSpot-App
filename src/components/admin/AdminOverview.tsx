import React, { useMemo, useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { useAppState } from '../../context/AppStateContext';
import { isSupabaseConfigured } from '../../lib/supabase';
import {
  computeDashboardMetrics,
  computeReservationTrends,
} from '../../services/reportingService';
import { ChargerStatus } from '../../types/chargespot';
import { AdminSection } from './AdminLayout';
import { ChargerStatusIndicator } from '../shared/StatusIndicator';
import { SimulationNotice } from '../shared/SimulationNotice';

interface AdminOverviewProps {
  onNavigate: (section: AdminSection) => void;
}

export const AdminOverview: React.FC<AdminOverviewProps> = ({ onNavigate }) => {
  const { stations, sessions, reservations, chargerFlags } = useAppState();
  const [hoveredBucketKey, setHoveredBucketKey] = useState<string | null>(null);

  const metrics = useMemo(
    () =>
      computeDashboardMetrics({
        stations,
        reservations,
        sessions,
        chargerFlags,
      }),
    [stations, reservations, sessions, chargerFlags]
  );

  const trendSummary = useMemo(
    () =>
      computeReservationTrends({
        reservations,
        period: 'monthly',
      }),
    [reservations]
  );

  const maxBucketReservations = Math.max(
    ...trendSummary.buckets.map((b) => b.reservations),
    1
  );

  const hoveredBucket =
    trendSummary.buckets.find((b) => b.key === hoveredBucketKey) ?? null;

  return (
    <div className="space-y-8">
      {/* KPI Row computed strictly from stored records */}
      <section className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">
            All-Time Collected Revenue (Completed & Paid)
          </p>
          <p className="font-mono text-2xl font-bold text-navy-900 tabular-nums mt-2">
            $
            {metrics.collectedRevenueUsd.toLocaleString('en-US', {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2,
            })}
          </p>
          <p className="text-xs text-emerald-700 mt-1.5 tabular-nums">
            {metrics.completedPaidSessionCount} paid sessions ·{' '}
            {metrics.totalEnergyDeliveredKwh.toFixed(1)} kWh
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">
            Live Sessions & All-Time Reservations
          </p>
          <p className="font-mono text-2xl font-bold text-navy-900 tabular-nums mt-2">
            {metrics.activeSessionCount} active · {metrics.totalReservations} bookings
          </p>
          <p className="text-xs text-slate-600 mt-1.5 tabular-nums">
            {metrics.cancelledCount} cancelled · {metrics.noShowCount} no-show
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs font-medium text-slate-500">
            Network Charger Fleet ({metrics.totalStations} stations)
          </p>
          <p className="font-mono text-2xl font-bold text-navy-900 tabular-nums mt-2">
            {metrics.totalChargers} ports ({metrics.liveOccupancyPct}% busy)
          </p>
          <p className="text-xs text-slate-600 mt-1.5 tabular-nums">
            {metrics.availableChargers} Avail · {metrics.reservedChargers} Res ·{' '}
            {metrics.occupiedChargers} Occ · {metrics.outOfServiceChargers} OOS
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between">
          <div>
            <p className="text-xs font-medium text-slate-500">
              Flagged / Out-of-Service Ports
            </p>
            <p
              className={`font-mono text-2xl font-bold tabular-nums mt-2 ${
                metrics.flaggedChargers + metrics.outOfServiceChargers > 0
                  ? 'text-amber-700'
                  : 'text-emerald-700'
              }`}
            >
              {metrics.outOfServiceChargers} OOS · {metrics.flaggedChargers} Flagged
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('flagged')}
            className="text-xs font-semibold text-navy-900 hover:text-emerald-700 inline-flex items-center gap-1 mt-1.5"
          >
            <span>Open Maintenance Queue ({metrics.openFlagsCount})</span>
            <ArrowUpRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </section>

      {/* Main Analytics Split */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Reservation, Cancellation & No-Show Trends */}
        <section className="xl:col-span-7 bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-base font-bold text-navy-900">
                Reservation, Cancellation & No-Show Trends
              </h2>
              <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                Last 30 days: {trendSummary.totalReservations} stored
                reservations (Cancel rate: {trendSummary.cancellationRatePct}% ·
                No-show rate: {trendSummary.noShowRatePct}%)
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <span className="flex items-center gap-1.5 text-navy-900 font-medium">
                <span className="w-2.5 h-2.5 rounded-sm bg-emerald-600 inline-block" />
                Total
              </span>
              <span className="flex items-center gap-1.5 text-amber-800 font-medium">
                <span className="w-2.5 h-2.5 rounded-sm bg-amber-500 inline-block" />
                Cancelled
              </span>
              <span className="flex items-center gap-1.5 text-red-700 font-medium">
                <span className="w-2.5 h-2.5 rounded-sm bg-red-500 inline-block" />
                No-show
              </span>
            </div>
          </div>

          <div className="h-7 flex items-center justify-between text-xs px-3 rounded-lg bg-slate-50 border border-slate-100">
            {hoveredBucket ? (
              <span className="font-mono text-navy-900 tabular-nums">
                {hoveredBucket.label}: {hoveredBucket.reservations} reservations ·{' '}
                {hoveredBucket.cancellations} cancelled · {hoveredBucket.noShows}{' '}
                no-show · {hoveredBucket.completed} completed
              </span>
            ) : (
              <span className="text-slate-500">
                Hover or focus a period bar below to inspect exact reservation
                and cancellation counts
              </span>
            )}
          </div>

          <div className="overflow-x-auto">
            <div className="min-w-[520px] pt-2">
              <div className="flex gap-3">
                {/* Y Axis Labels */}
                <div className="h-48 flex flex-col justify-between text-[10px] font-mono text-slate-400 tabular-nums pr-1 pb-2">
                  <span>{maxBucketReservations}</span>
                  <span>{Math.ceil(maxBucketReservations / 2)}</span>
                  <span>0</span>
                </div>
                <div className="flex-1 h-48 flex items-end gap-2 border-b border-l border-slate-200 px-2 pb-1">
                  {trendSummary.buckets.map((bucket) => {
                    const resPct =
                      bucket.reservations > 0
                        ? Math.max(
                            8,
                            Math.round(
                              (bucket.reservations / maxBucketReservations) * 100
                            )
                          )
                        : 0;
                    const cancelPct =
                      bucket.cancellations > 0
                        ? Math.max(
                            8,
                            Math.round(
                              (bucket.cancellations / maxBucketReservations) *
                                100
                            )
                          )
                        : 0;
                    const noShowPct =
                      bucket.noShows > 0
                        ? Math.max(
                            8,
                            Math.round(
                              (bucket.noShows / maxBucketReservations) * 100
                            )
                          )
                        : 0;

                    return (
                      <div
                        key={bucket.key}
                        tabIndex={0}
                        onMouseEnter={() => setHoveredBucketKey(bucket.key)}
                        onMouseLeave={() => setHoveredBucketKey(null)}
                        onFocus={() => setHoveredBucketKey(bucket.key)}
                        onBlur={() => setHoveredBucketKey(null)}
                        title={`${bucket.label}: ${bucket.reservations} reservations, ${bucket.cancellations} cancelled, ${bucket.noShows} no-show`}
                        className="flex-1 h-full flex flex-col items-center justify-end gap-1 focus:outline-none focus:ring-2 focus:ring-emerald-600 rounded"
                      >
                        <div className="w-full flex items-end justify-center gap-0.5 h-full">
                          <div
                            className="w-2.5 bg-emerald-600 rounded-t transition-opacity hover:opacity-85"
                            style={{ height: `${resPct}%` }}
                          />
                          <div
                            className="w-2 bg-amber-500 rounded-t transition-opacity hover:opacity-85"
                            style={{ height: `${cancelPct}%` }}
                          />
                          <div
                            className="w-2 bg-red-500 rounded-t transition-opacity hover:opacity-85"
                            style={{ height: `${noShowPct}%` }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
              <div className="flex items-center gap-2 pt-2 pl-7">
                {trendSummary.buckets.map((bucket) => (
                  <div
                    key={bucket.key}
                    className="flex-1 text-center font-mono text-[10px] text-slate-500 tabular-nums truncate"
                  >
                    {bucket.label}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* Station Bay Distribution */}
        <section className="xl:col-span-5 bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-base font-bold text-navy-900">
                Station Bay Occupancy & Availability
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Live bay distribution per charging hub
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('stations')}
              className="text-xs font-semibold text-emerald-700 hover:text-emerald-800"
            >
              Manage All
            </button>
          </div>

          <div className="space-y-4 pt-1">
            {stations.map((st) => {
              const total = st.chargers.length;
              const avail = st.chargers.filter(
                (c) => c.status === ChargerStatus.AVAILABLE
              ).length;
              const inUse = st.chargers.filter(
                (c) =>
                  c.status === ChargerStatus.OCCUPIED ||
                  c.status === ChargerStatus.RESERVED
              ).length;
              const busyPct = total > 0 ? Math.round((inUse / total) * 100) : 0;

              return (
                <div key={st.id} className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs gap-2">
                    <span className="font-medium text-navy-900 truncate">
                      {st.name}
                    </span>
                    <span className="font-mono text-slate-600 tabular-nums shrink-0">
                      {total === 0
                        ? '0 ports registered'
                        : `${avail}/${total} free · ${busyPct}% busy`}
                    </span>
                  </div>
                  <div className="h-2 w-full rounded-full bg-slate-100 overflow-hidden">
                    <div
                      className="h-full bg-navy-900 rounded-full"
                      style={{ width: `${busyPct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      </div>

      {/* Live Charger Status Snapshot */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-base font-bold text-navy-900">
              Charger Port Status Snapshot
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Quick inspection across registered ports and pricing
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('reports')}
            className="px-3.5 py-2 rounded-lg bg-navy-900 hover:bg-navy-800 text-white text-xs font-semibold whitespace-nowrap min-h-[36px]"
          >
            View Usage Reports
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 text-xs font-medium text-slate-500 bg-slate-50/70">
                <th className="py-3 px-6">Station</th>
                <th className="py-3 px-4">Port / Bay</th>
                <th className="py-3 px-4">Connector</th>
                <th className="py-3 px-4 text-right">Power & Rate</th>
                <th className="py-3 px-6">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {stations.slice(0, 5).flatMap((st) =>
                st.chargers.slice(0, 2).map((ch) => (
                  <tr key={ch.id} className="hover:bg-slate-50/80">
                    <td className="py-3 px-6 font-medium text-navy-900 whitespace-nowrap">
                      {st.name}
                    </td>
                    <td className="py-3 px-4 font-mono text-xs text-slate-700 whitespace-nowrap">
                      {ch.portId} ({ch.bayCode})
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600 whitespace-nowrap">
                      {ch.connectorType} ({ch.chargingType ?? 'DC'})
                    </td>
                    <td className="py-3 px-4 text-right font-mono text-xs text-navy-900 tabular-nums whitespace-nowrap">
                      {ch.maxPowerKw} kW · ${(ch.pricePerKwh ?? st.pricePerKwh).toFixed(2)}/kWh
                    </td>
                    <td className="py-3 px-6 whitespace-nowrap">
                      <ChargerStatusIndicator
                        status={ch.status}
                        isFlagged={ch.isFlagged}
                        compact
                      />
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      <SimulationNotice
        message={
          isSupabaseConfigured()
            ? 'All dashboard totals and charts are computed strictly from live Supabase PostgreSQL station, reservation, session, and flag records — zero fabricated trend series.'
            : 'All dashboard totals and charts are computed strictly from stored station, reservation, session, and flag records (including labeled demonstration seed records) — zero fabricated trend series.'
        }
      />
    </div>
  );
};
