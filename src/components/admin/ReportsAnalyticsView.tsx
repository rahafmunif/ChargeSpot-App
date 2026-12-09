import React, { useMemo, useState } from 'react';
import { Download, FileSpreadsheet } from 'lucide-react';
import { useAppState } from '../../context/AppStateContext';
import { isSupabaseConfigured } from '../../lib/supabase';
import {
  buildCsvString,
  buildXlsxBlob,
  downloadBlobFile,
  downloadTextFile,
} from '../../lib/exportUtils';
import {
  ReportingPeriod,
  computeEntityUsageAnalysis,
  computeReservationTrends,
  computeUsageRevenueReport,
} from '../../services/reportingService';
import { ChargerStatusIndicator } from '../shared/StatusIndicator';
import { SimulationNotice } from '../shared/SimulationNotice';

type ReportTab = 'revenue' | 'utilization' | 'trends' | 'analysis';

export const ReportsAnalyticsView: React.FC = () => {
  const { stations, sessions, reservations } = useAppState();
  const [activeTab, setActiveTab] = useState<ReportTab>('revenue');
  const [period, setPeriod] = useState<ReportingPeriod>('monthly');
  const [stationFilter, setStationFilter] = useState<string>('ALL');

  // UC25 Analysis state
  const [analysisLevel, setAnalysisLevel] = useState<'station' | 'charger'>(
    'station'
  );
  const [selectedEntityIds, setSelectedEntityIds] = useState<string[]>([]);
  const [analysisSort, setAnalysisSort] = useState<
    'revenue' | 'energy' | 'utilization' | 'sessions'
  >('revenue');
  const [hoveredTrendKey, setHoveredTrendKey] = useState<string | null>(null);

  // Use one time boundary and station scope for the period summary and trends.
  const reportNowMs = useMemo(
    () => Date.now(),
    [stations, reservations, sessions, period, stationFilter]
  );
  const report = useMemo(
    () =>
      computeUsageRevenueReport({
        stations,
        reservations,
        sessions,
        period,
        stationFilter,
        nowMs: reportNowMs,
      }),
    [stations, reservations, sessions, period, stationFilter, reportNowMs]
  );

  const trends = useMemo(
    () =>
      computeReservationTrends({
        reservations,
        period,
        stationId: stationFilter,
        nowMs: reportNowMs,
      }),
    [reservations, period, stationFilter, reportNowMs]
  );

  const analysis = useMemo(
    () =>
      computeEntityUsageAnalysis({
        stations,
        sessions,
        level: analysisLevel,
        selectedEntityIds,
        period,
        sortBy: analysisSort,
        nowMs: reportNowMs,
      }),
    [stations, sessions, analysisLevel, selectedEntityIds, period, analysisSort, reportNowMs]
  );

  const allChargersList = useMemo(
    () =>
      stations.flatMap((st) =>
        st.chargers.map((ch) => ({
          id: ch.id,
          label: `${st.name} · ${ch.portId} (${ch.bayCode})`,
        }))
      ),
    [stations]
  );

  const handleToggleEntityId = (id: string) => {
    setSelectedEntityIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleExportUsageRevenue = (format: 'csv' | 'xlsx') => {
    const headers = [
      'Station Name',
      'Total Ports',
      'Available Now',
      'Reserved Holds',
      'Occupied Now',
      'Out of Service',
      'Paid Completed Sessions',
      'Missing Energy Flags',
      'Reservations',
      'Cancellations',
      'No-Shows',
      'Energy Delivered (kWh)',
      'Utilization (%)',
      'Collected Revenue (USD)',
    ];
    const rows = report.rows.map((r) => [
      r.stationName,
      r.bays,
      r.availableNow,
      r.reservedNow,
      r.occupiedNow,
      r.outOfServiceNow,
      r.sessionsCount,
      r.missingEnergySessionsCount,
      r.reservationsCount,
      r.cancellationsCount,
      r.noShowsCount,
      r.energyDeliveredKwh,
      r.utilizationPct === null ? 'N/A' : r.utilizationPct,
      r.revenueUsd,
    ]);

    if (format === 'csv') {
      const csv = buildCsvString(headers, rows);
      downloadTextFile(
        `chargespot-usage-revenue-${period}.csv`,
        csv,
        'text/csv;charset=utf-8;'
      );
      return;
    }

    const blob = buildXlsxBlob({
      sheetName: 'Usage & Revenue',
      headers,
      rows,
    });
    downloadBlobFile(`chargespot-usage-revenue-${period}.xlsx`, blob);
  };

  const handleExportAnalysis = (format: 'csv' | 'xlsx') => {
    const headers = [
      'Rank',
      analysisLevel === 'station' ? 'Station' : 'Charger Port',
      'Context',
      'Completed Paid Sessions',
      'Energy Delivered (kWh)',
      'Utilization (%)',
      'Collected Revenue (USD)',
    ];
    const rows = analysis.ranked.map((item, idx) => [
      idx + 1,
      item.label,
      item.subLabel,
      item.sessionsCount,
      item.energyDeliveredKwh,
      item.utilizationPct,
      item.revenueUsd,
    ]);

    if (format === 'csv') {
      const csv = buildCsvString(headers, rows);
      downloadTextFile(
        `chargespot-${analysisLevel}-usage-analysis-${period}.csv`,
        csv,
        'text/csv;charset=utf-8;'
      );
      return;
    }

    const blob = buildXlsxBlob({
      sheetName: `${analysisLevel} Analysis`,
      headers,
      rows,
    });
    downloadBlobFile(
      `chargespot-${analysisLevel}-usage-analysis-${period}.xlsx`,
      blob
    );
  };

  const maxTrendBar = Math.max(
    ...trends.buckets.map((b) => b.reservations),
    1
  );
  const hoveredBucket =
    trends.buckets.find((b) => b.key === hoveredTrendKey) ?? null;

  const maxAnalysisValue = useMemo(() => {
    if (analysis.ranked.length === 0) return 1;
    return Math.max(
      ...analysis.ranked.map((r) =>
        analysisSort === 'energy'
          ? r.energyDeliveredKwh
          : analysisSort === 'utilization'
          ? r.utilizationPct
          : analysisSort === 'sessions'
          ? r.sessionsCount
          : r.revenueUsd
      ),
      1
    );
  }, [analysis.ranked, analysisSort]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-navy-900">
            Utilization, Trends & Revenue Reports
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Computed from stored sessions, reservations, and charger records (
            {report.periodLabel})
          </p>
        </div>

        {/* Shared Period + Station Filters */}
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-xl">
            {(
              [
                { id: 'daily', label: 'Daily (24h)' },
                { id: 'weekly', label: 'Weekly (7d)' },
                { id: 'monthly', label: 'Monthly (30d)' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setPeriod(opt.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors min-h-[34px] ${
                  period === opt.id
                    ? 'bg-white text-navy-900 shadow-sm'
                    : 'text-slate-600 hover:text-navy-900'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <select
            aria-label="Filter reports by station"
            value={stationFilter}
            onChange={(e) => setStationFilter(e.target.value)}
            className="h-10 px-3 rounded-xl border border-slate-200 bg-white text-xs font-medium text-navy-900"
          >
            <option value="ALL">All Stations ({stations.length})</option>
            {stations.map((st) => (
              <option key={st.id} value={st.id}>
                {st.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Sub-navigation Tabs for UC22 / UC23 / UC24 / UC25 */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-200 pb-3">
        {(
          [
            { id: 'revenue', label: 'Usage & Revenue (UC24)' },
            { id: 'utilization', label: 'Utilization & Occupancy (UC22)' },
            { id: 'trends', label: 'Reservation Trends (UC23)' },
            { id: 'analysis', label: 'Entity Ranking & Analysis (UC25)' },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id)}
            className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors min-h-[36px] ${
              activeTab === tab.id
                ? 'bg-navy-900 text-white'
                : 'bg-white border border-slate-200 text-slate-700 hover:border-navy-900'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <p className="text-xs text-slate-500">
        Period summary: selected date range and station filter. Entity rankings use
        their own entity selection (all stations or ports when none are selected).
        Reservation counts use scheduled start times within the selected period. All Stations includes historical records without a current station; live utilization and entity rankings exclude them.
      </p>

      {/* Period Summary KPIs */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs text-slate-500">
            Collected Revenue (Completed & Paid)
          </p>
          <p className="font-mono text-2xl font-bold text-navy-900 tabular-nums mt-1.5">
            $
            {report.totals.revenueUsd.toLocaleString('en-US', {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2,
            })}
          </p>
          <p className="text-[11px] text-slate-500 mt-1 tabular-nums">
            {report.totals.sessionsCount} paid sessions ·{' '}
            {report.totals.energyDeliveredKwh.toFixed(2)} kWh
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs text-slate-500">Time-Based Utilization</p>
          <p className="font-mono text-2xl font-bold text-emerald-700 tabular-nums mt-1.5">
            {report.totals.avgUtilizationPct === null
              ? 'N/A'
              : `${report.totals.avgUtilizationPct}%`}
          </p>
          <p className="text-[11px] text-slate-500 mt-1">
            Session charging time / operational window
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs text-slate-500">Period Reservations</p>
          <p className="font-mono text-2xl font-bold text-navy-900 tabular-nums mt-1.5">
            {report.totals.reservationsCount}
          </p>
          <p className="text-[11px] text-slate-500 mt-1 tabular-nums">
            {report.totals.cancellationsCount} cancelled ·{' '}
            {report.totals.noShowsCount} no-show
          </p>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <p className="text-xs text-slate-500">Cancellation vs. No-Show Rate</p>
          <p className="font-mono text-2xl font-bold text-amber-700 tabular-nums mt-1.5">
            {trends.cancellationRatePct}% / {trends.noShowRatePct}%
          </p>
          <p className="text-[11px] text-slate-500 mt-1">
            Cancelled vs. expired check-in grace
          </p>
        </div>
      </section>

      {/* TAB 1: UC24 Usage & Revenue Reports */}
      {activeTab === 'revenue' && (
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-base font-bold text-navy-900">
                Station Usage & Collected Revenue Ledger
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Revenue includes completed paid sessions only. Historical records are
                listed separately when All Stations is selected.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => handleExportUsageRevenue('csv')}
                className="h-9 px-3.5 rounded-lg border border-slate-200 hover:border-navy-900 text-navy-900 text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Export CSV</span>
              </button>
              <button
                type="button"
                onClick={() => handleExportUsageRevenue('xlsx')}
                className="h-9 px-3.5 rounded-lg bg-navy-900 hover:bg-navy-800 text-white text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                <span>Export XLSX</span>
              </button>
            </div>
          </div>

          {report.rows.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              No stations match the selected filter.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 px-6">Station</th>
                    <th className="py-3 px-4 text-right">Ports (Avail)</th>
                    <th className="py-3 px-4 text-right">Paid Sessions</th>
                    <th className="py-3 px-4 text-right">Reservations</th>
                    <th className="py-3 px-4 text-right">Cancelled / No-Show</th>
                    <th className="py-3 px-4 text-right">Energy (kWh)</th>
                    <th className="py-3 px-4 text-right">Utilization</th>
                    <th className="py-3 px-6 text-right">Collected Revenue</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {report.rows.map((row) => (
                    <tr key={row.stationId} className="hover:bg-slate-50/80">
                      <td className="py-3.5 px-6 font-medium text-navy-900 whitespace-nowrap">
                        {row.stationName}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono text-xs text-slate-700 tabular-nums whitespace-nowrap">
                        {row.bays} ({row.availableNow})
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono text-xs text-navy-900 tabular-nums whitespace-nowrap">
                        {row.sessionsCount}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono text-xs text-navy-900 tabular-nums whitespace-nowrap">
                        {row.reservationsCount}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono text-xs text-amber-700 tabular-nums whitespace-nowrap">
                        {row.cancellationsCount} / {row.noShowsCount}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono text-xs text-navy-900 tabular-nums whitespace-nowrap">
                        {row.energyDeliveredKwh.toFixed(2)}
                      </td>
                      <td className="py-3.5 px-4 text-right font-mono text-xs text-emerald-700 font-semibold tabular-nums whitespace-nowrap">
                        {row.utilizationPct === null
                          ? 'N/A'
                          : `${row.utilizationPct}%`}
                      </td>
                      <td className="py-3.5 px-6 text-right font-mono text-xs font-bold text-navy-900 tabular-nums whitespace-nowrap">
                        $
                        {row.revenueUsd.toLocaleString('en-US', {
                          minimumFractionDigits: 2,
                          maximumFractionDigits: 2,
                        })}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* TAB 2: UC22 Utilization & Occupancy */}
      {activeTab === 'utilization' && (
        <div className="space-y-5">
          <div className="p-4 rounded-xl bg-slate-100 border border-slate-200 text-xs text-slate-700 grid grid-cols-1 md:grid-cols-4 gap-3">
            <div>
              <p className="font-bold text-navy-900">Time Utilization %</p>
              <p className="mt-0.5">
                Recorded charging seconds divided by operational port seconds
                over {report.periodLabel}.
              </p>
            </div>
            <div>
              <p className="font-bold text-navy-900">Current Occupancy</p>
              <p className="mt-0.5">
                Ports physically Occupied by an active charging session right
                now.
              </p>
            </div>
            <div>
              <p className="font-bold text-navy-900">Reservation Holds</p>
              <p className="mt-0.5">
                Ports currently held for an imminent driver booking check-in.
              </p>
            </div>
            <div>
              <p className="font-bold text-navy-900">Available Ports</p>
              <p className="mt-0.5">
                Operational ports immediately free (excludes Out of Service).
              </p>
            </div>
          </div>

          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200">
              <h2 className="font-display text-base font-bold text-navy-900">
                Station-Level Utilization & Live Occupancy
              </h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                    <th className="py-3 px-6">Station</th>
                    <th className="py-3 px-4 text-right">Available</th>
                    <th className="py-3 px-4 text-right">Reserved Holds</th>
                    <th className="py-3 px-4 text-right">Occupied</th>
                    <th className="py-3 px-4 text-right">Out of Service</th>
                    <th className="py-3 px-4 text-right">Charging Mins</th>
                    <th className="py-3 px-6 text-right">Period Utilization</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {report.rows.filter((r) => r.stationId !== '__historical_removed_stations__').map((r) => (
                    <tr key={r.stationId} className="hover:bg-slate-50/70">
                      <td className="py-3 px-6 font-semibold text-navy-900">
                        {r.stationName}
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-emerald-700 tabular-nums">
                        {r.availableNow}
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-amber-700 tabular-nums">
                        {r.reservedNow}
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-navy-900 tabular-nums">
                        {r.occupiedNow}
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-red-700 tabular-nums">
                        {r.outOfServiceNow}
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-slate-700 tabular-nums">
                        {Math.round(r.chargingSeconds / 60)} min
                      </td>
                      <td className="py-3 px-6 text-right font-mono font-bold text-navy-900 tabular-nums">
                        {r.utilizationPct === null
                          ? 'N/A (0 operational)'
                          : `${r.utilizationPct}%`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200">
              <h2 className="font-display text-base font-bold text-navy-900">
                Individual Charger Utilization ({report.chargerRows.length} ports)
              </h2>
            </div>
            {report.chargerRows.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">
                No charger ports registered for the selected station scope.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                      <th className="py-3 px-6">Port ID / Bay</th>
                      <th className="py-3 px-4">Station</th>
                      <th className="py-3 px-4">Live Status</th>
                      <th className="py-3 px-4 text-right">Sessions</th>
                      <th className="py-3 px-4 text-right">Charging Mins</th>
                      <th className="py-3 px-6 text-right">Utilization</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {report.chargerRows.map((ch) => (
                      <tr key={ch.chargerId} className="hover:bg-slate-50/70">
                        <td className="py-3 px-6 font-mono font-semibold text-navy-900">
                          {ch.portId} ({ch.bayCode})
                        </td>
                        <td className="py-3 px-4 text-slate-700">
                          {ch.stationName}
                        </td>
                        <td className="py-3 px-4">
                          <ChargerStatusIndicator
                            status={ch.status}
                            isFlagged={ch.isFlagged}
                            compact
                          />
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums">
                          {ch.sessionCount}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums">
                          {Math.round(ch.chargingSeconds / 60)} min
                        </td>
                        <td className="py-3 px-6 text-right font-mono font-bold text-navy-900 tabular-nums">
                          {ch.utilizationPct === null
                            ? 'N/A (Offline)'
                            : `${ch.utilizationPct}%`}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      {/* TAB 3: UC23 Reservation & Cancellation Trends */}
      {activeTab === 'trends' && (
        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-base font-bold text-navy-900">
                Reservation, Cancellation & No-Show Trends ({report.periodLabel})
              </h2>
              <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                {trends.totalReservations} reservations ·{' '}
                {trends.totalCancellations} cancelled ({trends.cancellationRatePct}
                %) · {trends.totalNoShows} no-shows ({trends.noShowRatePct}%)
              </p>
            </div>
            <div className="flex items-center gap-4 text-xs">
              <span className="flex items-center gap-1.5 font-medium text-navy-900">
                <span className="w-2.5 h-2.5 rounded-sm bg-emerald-600 inline-block" />
                Reservations
              </span>
              <span className="flex items-center gap-1.5 font-medium text-amber-800">
                <span className="w-2.5 h-2.5 rounded-sm bg-amber-500 inline-block" />
                Cancelled
              </span>
              <span className="flex items-center gap-1.5 font-medium text-red-700">
                <span className="w-2.5 h-2.5 rounded-sm bg-red-500 inline-block" />
                No-Shows
              </span>
            </div>
          </div>

          <div className="h-8 flex items-center px-3 rounded-lg bg-slate-50 border border-slate-100 text-xs font-mono text-navy-900 tabular-nums">
            {hoveredBucket
              ? `${hoveredBucket.label}: ${hoveredBucket.reservations} reservations · ${hoveredBucket.cancellations} cancelled · ${hoveredBucket.noShows} no-shows · ${hoveredBucket.completed} completed`
              : 'Hover or focus any time bucket bar to view exact counts'}
          </div>

          <div className="overflow-x-auto">
            <div className="min-w-[540px]">
              <div className="flex gap-3">
                <div className="h-48 flex flex-col justify-between text-[10px] font-mono text-slate-400 tabular-nums pb-2">
                  <span>{maxTrendBar}</span>
                  <span>{Math.ceil(maxTrendBar / 2)}</span>
                  <span>0</span>
                </div>
                <div className="flex-1 h-48 flex items-end gap-2.5 border-b border-l border-slate-200 px-2 pb-1">
                  {trends.buckets.map((b) => (
                    <div
                      key={b.key}
                      tabIndex={0}
                      onMouseEnter={() => setHoveredTrendKey(b.key)}
                      onMouseLeave={() => setHoveredTrendKey(null)}
                      onFocus={() => setHoveredTrendKey(b.key)}
                      onBlur={() => setHoveredTrendKey(null)}
                      title={`${b.label}: ${b.reservations} total, ${b.cancellations} cancelled, ${b.noShows} no-show`}
                      className="flex-1 h-full flex items-end justify-center gap-1 focus:outline-none focus:ring-2 focus:ring-emerald-600 rounded"
                    >
                      <div
                        className="w-3 bg-emerald-600 rounded-t"
                        style={{
                          height: `${
                            b.reservations > 0
                              ? Math.max(8, (b.reservations / maxTrendBar) * 100)
                              : 0
                          }%`,
                        }}
                      />
                      <div
                        className="w-2.5 bg-amber-500 rounded-t"
                        style={{
                          height: `${
                            b.cancellations > 0
                              ? Math.max(8, (b.cancellations / maxTrendBar) * 100)
                              : 0
                          }%`,
                        }}
                      />
                      <div
                        className="w-2.5 bg-red-500 rounded-t"
                        style={{
                          height: `${
                            b.noShows > 0
                              ? Math.max(8, (b.noShows / maxTrendBar) * 100)
                              : 0
                          }%`,
                        }}
                      />
                    </div>
                  ))}
                </div>
              </div>
              <div className="flex items-center gap-2.5 pt-2 pl-7">
                {trends.buckets.map((b) => (
                  <div
                    key={b.key}
                    className="flex-1 text-center font-mono text-[10px] text-slate-500 tabular-nums truncate"
                  >
                    {b.label}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>
      )}

      {/* TAB 4: UC25 Analyze Station & Charger Usage */}
      {activeTab === 'analysis' && (
        <div className="space-y-5">
          <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                  <button
                    type="button"
                    onClick={() => {
                      setAnalysisLevel('station');
                      setSelectedEntityIds([]);
                    }}
                    className={`px-3 py-1.5 rounded-md text-xs font-semibold ${
                      analysisLevel === 'station'
                        ? 'bg-white text-navy-900 shadow-sm'
                        : 'text-slate-600'
                    }`}
                  >
                    Station Level
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAnalysisLevel('charger');
                      setSelectedEntityIds([]);
                    }}
                    className={`px-3 py-1.5 rounded-md text-xs font-semibold ${
                      analysisLevel === 'charger'
                        ? 'bg-white text-navy-900 shadow-sm'
                        : 'text-slate-600'
                    }`}
                  >
                    Charger Port Level
                  </button>
                </div>

                <select
                  aria-label="Rank entities by metric"
                  value={analysisSort}
                  onChange={(e) =>
                    setAnalysisSort(
                      e.target.value as
                        | 'revenue'
                        | 'energy'
                        | 'utilization'
                        | 'sessions'
                    )
                  }
                  className="h-9 px-3 rounded-lg border border-slate-200 bg-white text-xs font-medium text-navy-900"
                >
                  <option value="revenue">Rank by Collected Revenue</option>
                  <option value="energy">Rank by Energy (kWh)</option>
                  <option value="utilization">Rank by Utilization %</option>
                  <option value="sessions">Rank by Session Count</option>
                </select>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleExportAnalysis('csv')}
                  className="h-9 px-3 rounded-lg border border-slate-200 hover:border-navy-900 text-navy-900 text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Export CSV</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleExportAnalysis('xlsx')}
                  className="h-9 px-3 rounded-lg bg-navy-900 hover:bg-navy-800 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  <span>Export XLSX</span>
                </button>
              </div>
            </div>

            {/* Entity Multi-select Checkboxes */}
            <div>
              <div className="flex items-center justify-between mb-2">
                <span className="text-xs font-semibold text-slate-600">
                  Compare Specific{' '}
                  {analysisLevel === 'station' ? 'Stations' : 'Charger Ports'}{' '}
                  (leave all unchecked to compare entire fleet)
                </span>
                {selectedEntityIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setSelectedEntityIds([])}
                    className="text-xs font-semibold text-emerald-700"
                  >
                    Clear Selection ({selectedEntityIds.length})
                  </button>
                )}
              </div>
              <div className="flex flex-wrap gap-2 max-h-28 overflow-y-auto p-1">
                {(analysisLevel === 'station'
                  ? stations.map((s) => ({ id: s.id, label: s.name }))
                  : allChargersList
                ).map((opt) => {
                  const active = selectedEntityIds.includes(opt.id);
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => handleToggleEntityId(opt.id)}
                      className={`px-2.5 py-1 rounded-lg border text-xs transition-colors ${
                        active
                          ? 'bg-navy-900 text-white border-navy-900 font-semibold'
                          : 'bg-slate-50 text-slate-700 border-slate-200 hover:border-slate-400'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <h2 className="font-display text-base font-bold text-navy-900">
              Ranked Usage Comparison ({analysis.ranked.length} active)
            </h2>

            {analysis.ranked.length === 0 ? (
              <div className="p-6 text-center text-sm text-slate-500">
                No completed & paid sessions recorded for the selected entities
                in {report.periodLabel}.
              </div>
            ) : (
              <div className="space-y-3.5">
                {analysis.ranked.map((item, idx) => {
                  const metricValue =
                    analysisSort === 'energy'
                      ? item.energyDeliveredKwh
                      : analysisSort === 'utilization'
                      ? item.utilizationPct
                      : analysisSort === 'sessions'
                      ? item.sessionsCount
                      : item.revenueUsd;
                  const barPct = Math.max(
                    6,
                    Math.round((metricValue / maxAnalysisValue) * 100)
                  );

                  return (
                    <div
                      key={item.entityId}
                      className="p-3.5 rounded-xl border border-slate-200 space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="font-mono text-xs font-bold text-emerald-700 mr-2">
                            #{idx + 1}
                          </span>
                          <span className="text-sm font-bold text-navy-900">
                            {item.label}
                          </span>
                          <span className="text-xs text-slate-500 ml-2">
                            {item.subLabel}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-3 font-mono text-xs tabular-nums">
                          <span>{item.sessionsCount} sessions</span>
                          <span>{item.energyDeliveredKwh.toFixed(2)} kWh</span>
                          <span className="text-emerald-700 font-semibold">
                            {item.utilizationPct}% util
                          </span>
                          <span className="font-bold text-navy-900">
                            ${item.revenueUsd.toFixed(2)}
                          </span>
                        </div>
                      </div>
                      <div className="h-2 w-full rounded-full bg-slate-100 overflow-hidden">
                        <div
                          className="h-full bg-emerald-600 rounded-full"
                          style={{ width: `${barPct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {analysis.excludedZeroUsage.length > 0 && (
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600">
                <p className="font-semibold text-navy-900">
                  Excluded Zero-Usage Entities ({analysis.excludedZeroUsage.length})
                </p>
                <p className="mt-1">
                  The following entities recorded 0 completed & paid sessions in{' '}
                  {report.periodLabel} and are excluded from active rankings:{' '}
                  {analysis.excludedZeroUsage.map((e) => e.label).join(', ')}.
                </p>
              </div>
            )}
          </section>
        </div>
      )}

      <SimulationNotice
        message={
          isSupabaseConfigured()
            ? 'All analytics, utilization percentages, trend charts, and CSV/XLSX exports are computed directly from live ChargeSpot Supabase PostgreSQL records.'
            : 'All analytics, utilization percentages, trend charts, and CSV/XLSX exports are computed directly from stored ChargeSpot browser records (including labeled demonstration seed records).'
        }
      />
    </div>
  );
};
