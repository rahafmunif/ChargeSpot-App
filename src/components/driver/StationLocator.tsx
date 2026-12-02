import React, { useMemo, useState } from 'react';
import {
  ChevronRight,
  MapPin,
  Navigation,
  Search,
  SlidersHorizontal,
  Zap,
} from 'lucide-react';
import { useAppState } from '../../context/AppStateContext';
import { isSupabaseConfigured } from '../../lib/supabase';
import {
  Charger,
  ChargerStatus,
  ConnectorType,
  Station,
} from '../../types/chargespot';
import { ChargerStatusIndicator } from '../shared/StatusIndicator';
import { SimulationNotice } from '../shared/SimulationNotice';

interface StationLocatorProps {
  onInspectStation: (station: Station) => void;
  onQuickReserve: (station: Station, chargerId: string) => void;
}

export const StationLocator: React.FC<StationLocatorProps> = ({
  onInspectStation,
  onQuickReserve,
}) => {
  const { stations } = useAppState();
  const [searchQuery, setSearchQuery] = useState('');
  const [connectorFilter, setConnectorFilter] = useState<'ALL' | ConnectorType>(
    'ALL'
  );
  const [maxDistanceKm, setMaxDistanceKm] = useState<number>(10);
  const [maxPricePerKwh, setMaxPricePerKwh] = useState<number>(0.6);
  const [availableOnly, setAvailableOnly] = useState<boolean>(false);
  const [selectedStationId, setSelectedStationId] = useState<string>(
    stations[0]?.id ?? ''
  );
  const [showFiltersMobile, setShowFiltersMobile] = useState(false);

  const getMatchingChargers = (station: Station): Charger[] => {
    return station.chargers.filter((c) => {
      if (connectorFilter !== 'ALL' && c.connectorType !== connectorFilter) {
        return false;
      }
      if ((c.pricePerKwh ?? station.pricePerKwh) > maxPricePerKwh) {
        return false;
      }
      if (availableOnly && (c.status !== ChargerStatus.AVAILABLE || c.hasBlockingFault)) {
        return false;
      }
      return true;
    });
  };

  const getStationPriceLabel = (station: Station, chargersList: Charger[]): string => {
    const rates = (chargersList.length > 0 ? chargersList : station.chargers).map(
      (c) => c.pricePerKwh ?? station.pricePerKwh
    );
    if (rates.length === 0) return `$${station.pricePerKwh.toFixed(2)}/kWh`;
    const min = Math.min(...rates);
    const max = Math.max(...rates);
    return min === max
      ? `$${min.toFixed(2)}/kWh`
      : `$${min.toFixed(2)}–$${max.toFixed(2)}/kWh`;
  };

  const filteredStations = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return stations
      .filter((st) => {
        if (q) {
          const matchesText =
            st.name.toLowerCase().includes(q) ||
            st.address.toLowerCase().includes(q) ||
            st.city.toLowerCase().includes(q);
          if (!matchesText) return false;
        }
        if (st.distanceKm > maxDistanceKm) return false;

        const matchingChargers = st.chargers.filter((c) => {
          if (connectorFilter !== 'ALL' && c.connectorType !== connectorFilter) {
            return false;
          }
          if ((c.pricePerKwh ?? st.pricePerKwh) > maxPricePerKwh) {
            return false;
          }
          if (availableOnly && (c.status !== ChargerStatus.AVAILABLE || c.hasBlockingFault)) {
            return false;
          }
          return true;
        });

        return matchingChargers.length > 0;
      })
      .sort((a, b) => a.distanceKm - b.distanceKm);
  }, [
    stations,
    searchQuery,
    maxDistanceKm,
    maxPricePerKwh,
    connectorFilter,
    availableOnly,
  ]);

  const highlightedStation =
    filteredStations.find((s) => s.id === selectedStationId) ??
    filteredStations[0] ??
    null;

  const { totalMatchingChargers, totalMatchingAvailable } = useMemo(() => {
    let total = 0;
    let available = 0;
    filteredStations.forEach((st) => {
      const matching = st.chargers.filter((c) => {
        if (connectorFilter !== 'ALL' && c.connectorType !== connectorFilter) {
          return false;
        }
        if ((c.pricePerKwh ?? st.pricePerKwh) > maxPricePerKwh) {
          return false;
        }
        if (availableOnly && (c.status !== ChargerStatus.AVAILABLE || c.hasBlockingFault)) {
          return false;
        }
        return true;
      });
      total += matching.length;
      available += matching.filter(
        (c) => c.status === ChargerStatus.AVAILABLE && !c.hasBlockingFault
      ).length;
    });
    return {
      totalMatchingChargers: total,
      totalMatchingAvailable: available,
    };
  }, [filteredStations, connectorFilter, maxPricePerKwh, availableOnly]);

  return (
    <div className="space-y-6">
      {/* Header & Search Controls */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-navy-900 tracking-tight text-balance">
            Find & Reserve EV Chargers
          </h1>
          <p className="text-sm text-slate-600 mt-1 tabular-nums">
            Showing {filteredStations.length} stations · {totalMatchingChargers}{' '}
            matching chargers ({totalMatchingAvailable} available)
          </p>
        </div>

        <div className="flex items-center gap-2.5 w-full lg:w-auto">
          <div className="relative flex-1 lg:w-80">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search station, street, or district..."
              aria-label="Search charging stations"
              className="w-full h-11 pl-10 pr-4 bg-white border border-slate-200 rounded-xl text-sm text-navy-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-600 focus:border-emerald-600"
            />
          </div>
          <button
            type="button"
            onClick={() => setShowFiltersMobile((v) => !v)}
            className="lg:hidden h-11 px-3.5 rounded-xl bg-white border border-slate-200 text-slate-700 text-xs font-semibold flex items-center gap-1.5 shrink-0"
          >
            <SlidersHorizontal className="w-4 h-4" />
            <span>Filters</span>
          </button>
        </div>
      </div>

      {/* Filter Bar */}
      <div
        className={`bg-white border border-slate-200 rounded-xl p-4 ${
          showFiltersMobile ? 'block' : 'hidden lg:block'
        }`}
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 items-end">
          {/* Connector Type */}
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1.5">
              Connector Type
            </label>
            <div className="flex flex-wrap gap-1 p-1 bg-slate-100 rounded-lg">
              {(['ALL', ...Object.values(ConnectorType)] as const).map(
                (type) => (
                  <button
                    key={type}
                    type="button"
                    onClick={() => setConnectorFilter(type)}
                    className={`flex-1 px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap min-h-[34px] ${
                      connectorFilter === type
                        ? 'bg-white text-navy-900 shadow-sm'
                        : 'text-slate-600 hover:text-navy-900'
                    }`}
                  >
                    {type === 'ALL' ? 'All' : type}
                  </button>
                )
              )}
            </div>
          </div>

          {/* Max Distance */}
          <div>
            <label
              htmlFor="filter-distance"
              className="block text-xs font-medium text-slate-600 mb-1.5"
            >
              Distance Range
            </label>
            <select
              id="filter-distance"
              value={maxDistanceKm}
              onChange={(e) => setMaxDistanceKm(Number(e.target.value))}
              className="w-full h-11 px-3 rounded-lg border border-slate-200 bg-white text-sm text-navy-900 focus:outline-none focus:ring-2 focus:ring-emerald-600"
            >
              <option value={10}>All distances (up to 10 km)</option>
              <option value={2.5}>Within 2.5 km</option>
              <option value={5}>Within 5.0 km</option>
            </select>
          </div>

          {/* Maximum Price */}
          <div>
            <label
              htmlFor="filter-price"
              className="block text-xs font-medium text-slate-600 mb-1.5"
            >
              Maximum Price
            </label>
            <select
              id="filter-price"
              value={maxPricePerKwh}
              onChange={(e) => setMaxPricePerKwh(Number(e.target.value))}
              className="w-full h-11 px-3 rounded-lg border border-slate-200 bg-white text-sm text-navy-900 focus:outline-none focus:ring-2 focus:ring-emerald-600"
            >
              <option value={0.6}>Any price ($/kWh)</option>
              <option value={0.38}>Up to $0.38 / kWh</option>
              <option value={0.45}>Up to $0.45 / kWh</option>
            </select>
          </div>

          {/* Availability Toggle */}
          <div className="flex items-center justify-between gap-3 h-11 px-3.5 rounded-lg border border-slate-200 bg-slate-50/70">
            <span className="text-sm font-medium text-slate-700">
              Available Bays Only
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={availableOnly}
              onClick={() => setAvailableOnly((v) => !v)}
              className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${
                availableOnly ? 'bg-emerald-600' : 'bg-slate-300'
              }`}
            >
              <span
                className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-sm transition-transform ${
                  availableOnly ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
          </div>
        </div>
      </div>

      {/* Main Split: Spatial Locator Map + Station Directory */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Interactive Spatial Station Map */}
        <section className="lg:col-span-5 bg-white border border-slate-200 rounded-2xl overflow-hidden lg:sticky lg:top-24">
          <div className="px-4 py-3.5 border-b border-slate-200 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Navigation className="w-4 h-4 text-emerald-600" />
              <h2 className="font-display text-sm font-semibold text-navy-900">
                Metro Station Map
              </h2>
            </div>
            <span className="text-xs text-slate-500">Tap pin to inspect</span>
          </div>

          <div className="relative h-72 sm:h-80 lg:h-[410px] bg-slate-100 select-none overflow-hidden">
            {/* Stylized Metro Vector Map Grid */}
            <svg
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
              className="absolute inset-0 w-full h-full"
              aria-hidden="true"
            >
              <rect width="100" height="100" fill="#f1f5f9" />
              {/* Waterfront & parks */}
              <path
                d="M 75,0 L 100,0 L 100,100 L 82,100 Q 86,52 75,0 Z"
                fill="#dbeafe"
                opacity="0.7"
              />
              <rect
                x="6"
                y="12"
                width="20"
                height="16"
                rx="3"
                fill="#dcfce7"
                opacity="0.75"
              />
              {/* Arterial street lines */}
              <g stroke="#cbd5e1" strokeWidth="0.6" fill="none">
                <line x1="0" y1="22" x2="82" y2="22" />
                <line x1="0" y1="44" x2="86" y2="44" />
                <line x1="0" y1="68" x2="86" y2="68" />
                <line x1="22" y1="0" x2="22" y2="100" />
                <line x1="46" y1="0" x2="46" y2="100" />
                <line x1="68" y1="0" x2="68" y2="100" />
                <path
                  d="M 12,88 L 78,20"
                  strokeWidth="0.9"
                  stroke="#94a3b8"
                  opacity="0.45"
                />
              </g>
            </svg>

            {/* Current Driver Location Marker */}
            <div
              className="absolute -translate-x-1/2 -translate-y-1/2 pointer-events-none"
              style={{ left: '48%', top: '42%' }}
            >
              <div className="w-7 h-7 rounded-full bg-navy-900/15 flex items-center justify-center">
                <div className="w-3 h-3 rounded-full bg-navy-900 border-2 border-white shadow" />
              </div>
              <span className="block text-[10px] font-medium text-navy-900 text-center mt-0.5 whitespace-nowrap">
                You
              </span>
            </div>

            {/* Station Pins synced with active filters */}
            {filteredStations.map((st) => {
              const matchingChargers = getMatchingChargers(st);
              const availableCount = matchingChargers.filter(
                (c) => c.status === ChargerStatus.AVAILABLE
              ).length;
              const isSelected = highlightedStation?.id === st.id;

              return (
                <button
                  key={st.id}
                  type="button"
                  onClick={() => setSelectedStationId(st.id)}
                  style={{ left: `${st.mapX}%`, top: `${st.mapY}%` }}
                  aria-label={`${st.name}, ${availableCount} available matching bays`}
                  className={`absolute -translate-x-1/2 -translate-y-1/2 min-h-[36px] px-2.5 py-1 rounded-lg font-mono text-xs font-semibold flex items-center gap-1.5 shadow-sm transition-transform ${
                    isSelected
                      ? 'bg-navy-900 text-white scale-105 z-20 ring-2 ring-emerald-500'
                      : availableCount > 0
                      ? 'bg-white text-navy-900 border border-slate-300 hover:border-emerald-600 z-10'
                      : 'bg-slate-200 text-slate-600 border border-slate-300 z-10'
                  }`}
                >
                  <Zap
                    className={`w-3 h-3 shrink-0 ${
                      availableCount > 0 ? 'text-emerald-500' : 'text-slate-400'
                    }`}
                  />
                  <span className="tabular-nums">{availableCount}</span>
                </button>
              );
            })}
          </div>

          {/* Highlighted Station Summary Footer */}
          {highlightedStation ? (
            <div className="p-4 border-t border-slate-200 bg-white">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="font-display text-sm font-bold text-navy-900 truncate">
                    {highlightedStation.name}
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5 truncate">
                    {highlightedStation.address} ·{' '}
                    {highlightedStation.distanceKm} km
                  </p>
                </div>
                <span className="font-mono text-xs font-semibold text-navy-900 tabular-nums shrink-0">
                  {getStationPriceLabel(
                    highlightedStation,
                    getMatchingChargers(highlightedStation)
                  )}
                </span>
              </div>
              <div className="mt-3 flex items-center justify-between gap-3">
                <span className="text-xs text-slate-600 tabular-nums">
                  {
                    getMatchingChargers(highlightedStation).filter(
                      (c) => c.status === ChargerStatus.AVAILABLE
                    ).length
                  }{' '}
                  of {getMatchingChargers(highlightedStation).length} matching
                  bays available
                </span>
                <button
                  type="button"
                  onClick={() => onInspectStation(highlightedStation)}
                  className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition-colors whitespace-nowrap min-h-[36px]"
                >
                  View Bays & Reserve
                </button>
              </div>
            </div>
          ) : (
            <div className="p-4 border-t border-slate-200 text-xs text-slate-500">
              No stations match the active filters.
            </div>
          )}
        </section>

        {/* Station Directory Cards */}
        <section className="lg:col-span-7 space-y-4">
          {stations.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center">
              <MapPin className="w-8 h-8 text-slate-400 mx-auto mb-3" />
              <h3 className="font-display text-base font-semibold text-navy-900">
                No charging stations are currently registered in ChargeSpot
              </h3>
              <p className="text-sm text-slate-600 mt-1">
                A System Admin can add charging stations and charger ports in
                the Admin Console before drivers reserve or charge.
              </p>
            </div>
          ) : filteredStations.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center">
              <MapPin className="w-8 h-8 text-slate-400 mx-auto mb-3" />
              <h3 className="font-display text-base font-semibold text-navy-900">
                No charging stations match your active filters
              </h3>
              <p className="text-sm text-slate-600 mt-1">
                Try widening your distance range, increasing the Maximum Price,
                or resetting the connector and availability filters.
              </p>
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setConnectorFilter('ALL');
                  setMaxDistanceKm(10);
                  setMaxPricePerKwh(0.6);
                  setAvailableOnly(false);
                }}
                className="mt-4 px-4 py-2 rounded-lg bg-navy-900 text-white text-xs font-semibold min-h-[40px]"
              >
                Reset All Filters
              </button>
            </div>
          ) : (
            filteredStations.map((station) => {
              const matchingChargers = getMatchingChargers(station);
              const availableChargers = matchingChargers.filter(
                (c) => c.status === ChargerStatus.AVAILABLE && !c.hasBlockingFault
              );
              const firstReservable =
                availableChargers[0] ??
                matchingChargers.find(
                  (c) =>
                    c.status !== ChargerStatus.OUT_OF_SERVICE &&
                    !c.hasBlockingFault
                );
              const isSelected = highlightedStation?.id === station.id;

              return (
                <article
                  key={station.id}
                  className={`bg-white rounded-2xl border transition-colors p-5 ${
                    isSelected
                      ? 'border-navy-900'
                      : 'border-slate-200 hover:border-slate-300'
                  }`}
                >
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedStationId(station.id);
                          onInspectStation(station);
                        }}
                        className="text-left group"
                      >
                        <h3 className="font-display text-lg font-bold text-navy-900 group-hover:text-emerald-700 transition-colors">
                          {station.name}
                        </h3>
                      </button>
                      <p className="text-sm text-slate-600 mt-0.5">
                        {station.address} · {station.city}
                      </p>
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 mt-2 text-xs text-slate-500 tabular-nums">
                        <span className="font-medium text-navy-900">
                          {station.distanceKm.toFixed(1)} km away
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{getStationPriceLabel(station, matchingChargers)}</span>
                        <span aria-hidden="true">·</span>
                        <span>{station.operatingHours}</span>
                      </div>
                    </div>

                    <div className="flex sm:flex-col items-center sm:items-end justify-between gap-2 shrink-0">
                      <span
                        className={`font-mono text-sm font-semibold tabular-nums ${
                          availableChargers.length > 0
                            ? 'text-emerald-700'
                            : 'text-slate-500'
                        }`}
                      >
                        {availableChargers.length}/{matchingChargers.length}{' '}
                        Available
                      </span>
                      <button
                        type="button"
                        onClick={() => onInspectStation(station)}
                        className="text-xs font-semibold text-navy-900 hover:text-emerald-700 inline-flex items-center gap-1 min-h-[32px]"
                      >
                        <span>Station Details</span>
                        <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Matching Bay List */}
                  <div className="mt-4 pt-4 border-t border-slate-100 divide-y divide-slate-100">
                    {matchingChargers.map((charger) => (
                      <div
                        key={charger.id}
                        className="py-2.5 first:pt-0 last:pb-0 flex items-center justify-between gap-3"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <span className="font-mono text-xs font-semibold text-navy-900 w-14 shrink-0">
                            {charger.bayCode}
                          </span>
                          <span className="text-xs text-slate-600 truncate">
                            {charger.portId} · {charger.connectorType} ({charger.chargingType ?? 'DC'}) ·{' '}
                            <span className="font-mono tabular-nums">
                              {charger.maxPowerKw} kW
                            </span>{' '}
                            ·{' '}
                            <span className="font-mono tabular-nums text-navy-900">
                              ${(charger.pricePerKwh ?? station.pricePerKwh).toFixed(2)}/kWh
                            </span>
                          </span>
                        </div>

                        <div className="flex items-center gap-3 shrink-0">
                          <ChargerStatusIndicator
                            status={charger.status}
                            isFlagged={charger.isFlagged}
                            compact
                          />
                          {charger.status !== ChargerStatus.OUT_OF_SERVICE &&
                            !charger.hasBlockingFault && (
                              <button
                                type="button"
                                onClick={() => onQuickReserve(station, charger.id)}
                                className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition-colors whitespace-nowrap min-h-[34px]"
                              >
                                Reserve
                              </button>
                            )}
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Quick CTA footer */}
                  {firstReservable && (
                    <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between gap-3 text-xs text-slate-500">
                      <span className="truncate">
                        Amenities: {station.amenities.join(' · ')}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          onQuickReserve(station, firstReservable.id)
                        }
                        className="px-3.5 py-2 rounded-lg border border-slate-200 hover:border-navy-900 text-navy-900 font-semibold transition-colors whitespace-nowrap shrink-0 min-h-[36px]"
                      >
                        Book {firstReservable.bayCode}
                      </button>
                    </div>
                  )}
                </article>
              );
            })
          )}

          <SimulationNotice
            message={
              isSupabaseConfigured()
                ? 'Stations and charger ports are loaded live from Supabase PostgreSQL. Telemetry status updates use the Simulated Charger IoT Sensor service.'
                : 'Live bay availability and kW ratings are driven by sample network state and the Simulated Charger IoT Sensor service.'
            }
          />
        </section>
      </div>
    </div>
  );
};
