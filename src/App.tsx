import React, { useEffect, useState } from 'react';
import { ActionResult, AppStateProvider, useAppState } from './context/AppStateContext';
import { STORAGE_KEYS, readStoredJson, writeStoredJson } from './lib/storage';
import { AuthView } from './components/shared/AuthView';
import { DriverLayout, DriverTab } from './components/driver/DriverLayout';
import { StationLocator } from './components/driver/StationLocator';
import { StationDetailModal } from './components/driver/StationDetailModal';
import { ReservationModal } from './components/driver/ReservationModal';
import { BookingsView } from './components/driver/BookingsView';
import { ActiveSessionView } from './components/driver/ActiveSessionView';
import { DriverProfileView } from './components/driver/DriverProfileView';
import { AdminLayout, AdminSection } from './components/admin/AdminLayout';
import { AdminOverview } from './components/admin/AdminOverview';
import { StationsManager } from './components/admin/StationsManager';
import { FlaggedChargersView } from './components/admin/FlaggedChargersView';
import { UsersManager } from './components/admin/UsersManager';
import { ReportsAnalyticsView } from './components/admin/ReportsAnalyticsView';
import { SystemLogsBackupView } from './components/admin/SystemLogsBackupView';
import {
  AccountStatus,
  ChargingSession,
  Reservation,
  Station,
  UserRole,
} from './types/chargespot';

const VALID_DRIVER_TABS: DriverTab[] = [
  'locate',
  'bookings',
  'charging',
  'account',
];
const VALID_ADMIN_SECTIONS: AdminSection[] = [
  'overview',
  'stations',
  'flagged',
  'users',
  'reports',
  'logs_backup',
];

const ChargeSpotShell: React.FC = () => {
  const { currentUser, authLoading, vehicles, startWalkUpSession } =
    useAppState();
  const [driverTab, setDriverTab] = useState<DriverTab>(() => {
    const saved = readStoredJson<DriverTab>(STORAGE_KEYS.DRIVER_TAB, 'locate');
    return VALID_DRIVER_TABS.includes(saved) ? saved : 'locate';
  });
  const [adminSection, setAdminSection] = useState<AdminSection>(() => {
    const saved = readStoredJson<AdminSection>(
      STORAGE_KEYS.ADMIN_SECTION,
      'overview'
    );
    return VALID_ADMIN_SECTIONS.includes(saved) ? saved : 'overview';
  });

  useEffect(() => {
    writeStoredJson(STORAGE_KEYS.DRIVER_TAB, driverTab);
  }, [driverTab]);

  useEffect(() => {
    writeStoredJson(STORAGE_KEYS.ADMIN_SECTION, adminSection);
  }, [adminSection]);

  // Driver modals state
  const [inspectedStation, setInspectedStation] = useState<Station | null>(
    null
  );
  const [reservationContext, setReservationContext] = useState<{
    station: Station;
    chargerId: string;
    existingReservation?: Reservation | null;
  } | null>(null);

  if (authLoading) {
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center p-6">
        <div className="bg-white border border-slate-200 rounded-2xl px-8 py-7 flex flex-col items-center gap-3 shadow-sm">
          <div className="w-10 h-10 rounded-xl bg-navy-900 flex items-center justify-center animate-pulse">
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-400" />
          </div>
          <p className="font-display text-base font-semibold text-navy-900">
            ChargeSpot
          </p>
          <p className="text-xs text-slate-500">
            Verifying your session...
          </p>
        </div>
      </div>
    );
  }

  if (!currentUser || currentUser.status !== AccountStatus.ACTIVE) {
    return <AuthView />;
  }

  if (currentUser.role === UserRole.ADMIN) {
    return (
      <AdminLayout
        activeSection={adminSection}
        onSelectSection={setAdminSection}
      >
        {adminSection === 'overview' && (
          <AdminOverview onNavigate={setAdminSection} />
        )}
        {adminSection === 'stations' && <StationsManager />}
        {adminSection === 'flagged' && <FlaggedChargersView />}
        {adminSection === 'users' && <UsersManager />}
        {adminSection === 'reports' && <ReportsAnalyticsView />}
        {adminSection === 'logs_backup' && <SystemLogsBackupView />}
      </AdminLayout>
    );
  }

  const handleStartWalkUp = async (
    stationId: string,
    chargerId: string,
    simulateIoTFault?: boolean
  ): Promise<ActionResult<ChargingSession>> => {
    const userVehicles = vehicles.filter((v) => v.userId === currentUser.id);
    const defaultVehicle =
      userVehicles.find((v) => v.isDefault) ?? userVehicles[0];
    if (!defaultVehicle) {
      return {
        ok: false,
        error:
          'A registered vehicle is required before starting a session. Add one in Account.',
      };
    }

    const res = await startWalkUpSession({
      stationId,
      chargerId,
      vehicleId: defaultVehicle.id,
      simulateIoTFault,
    });
    if (res.ok) {
      setInspectedStation(null);
      setDriverTab('charging');
    }
    return res;
  };

  return (
    <DriverLayout activeTab={driverTab} onSelectTab={setDriverTab}>
      {driverTab === 'locate' && (
        <StationLocator
          onInspectStation={(station) => setInspectedStation(station)}
          onQuickReserve={(station, chargerId) =>
            setReservationContext({ station, chargerId })
          }
        />
      )}

      {driverTab === 'bookings' && (
        <BookingsView
          onModifyReservation={(reservation, station) =>
            setReservationContext({
              station,
              chargerId: reservation.chargerId,
              existingReservation: reservation,
            })
          }
          onSessionStarted={() => setDriverTab('charging')}
          onFindStations={() => setDriverTab('locate')}
        />
      )}

      {driverTab === 'charging' && (
        <ActiveSessionView
          onLocateStations={() => setDriverTab('locate')}
          onViewBookings={() => setDriverTab('bookings')}
        />
      )}

      {driverTab === 'account' && <DriverProfileView />}

      {inspectedStation && (
        <StationDetailModal
          station={inspectedStation}
          onClose={() => setInspectedStation(null)}
          onReserveBay={(station, chargerId) => {
            setInspectedStation(null);
            setReservationContext({ station, chargerId });
          }}
          onStartWalkUp={handleStartWalkUp}
        />
      )}

      {reservationContext && (
        <ReservationModal
          station={reservationContext.station}
          initialChargerId={reservationContext.chargerId}
          existingReservation={reservationContext.existingReservation}
          onClose={() => setReservationContext(null)}
          onConfirmed={() => {
            setReservationContext(null);
            setDriverTab('bookings');
          }}
          onGoToAccount={() => {
            setReservationContext(null);
            setDriverTab('account');
          }}
        />
      )}
    </DriverLayout>
  );
};

export default function App() {
  return (
    <AppStateProvider>
      <ChargeSpotShell />
    </AppStateProvider>
  );
}
