import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  Car,
  CreditCard,
  Edit3,
  LogOut,
  Plus,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { useAppState } from '../../context/AppStateContext';
import { isSupabaseConfigured } from '../../lib/supabase';
import { ConnectorType, UserRole, Vehicle } from '../../types/chargespot';
import { SimulationNotice } from '../shared/SimulationNotice';

export const DriverProfileView: React.FC = () => {
  const {
    currentUser,
    vehicles,
    paymentMethods,
    addVehicle,
    updateVehicle,
    deleteVehicle,
    setDefaultVehicle,
    addPaymentMethod,
    deletePaymentMethod,
    setDefaultPaymentMethod,
    updateOwnProfile,
    switchRole,
    signOut,
  } = useAppState();
  const supabaseConnected = isSupabaseConfigured();

  const userVehicles = useMemo(
    () => vehicles.filter((v) => v.userId === currentUser?.id),
    [vehicles, currentUser]
  );

  const userPayments = useMemo(
    () => paymentMethods.filter((p) => p.userId === currentUser?.id),
    [paymentMethods, currentUser]
  );

   // Edit profile form state
  const [showEditProfile, setShowEditProfile] = useState(false);
  const [profileName, setProfileName] = useState('');
  const [profilePhone, setProfilePhone] = useState('');
  const [profileError, setProfileError] = useState<string | null>(null);
  const [profileSuccess, setProfileSuccess] = useState<string | null>(null);
  // Add / Edit vehicle form state
  const [showAddVehicle, setShowAddVehicle] = useState(false);
  const [editingVehicleId, setEditingVehicleId] = useState<string | null>(null);
  const [make, setMake] = useState('');
  const [model, setModel] = useState('');
  const [year, setYear] = useState(2025);
  const [licensePlate, setLicensePlate] = useState('');
  const [connectorType, setConnectorType] = useState<ConnectorType>(
    ConnectorType.CCS2
  );
  const [batteryCapacityKwh, setBatteryCapacityKwh] = useState(75);
  const [vehicleError, setVehicleError] = useState<string | null>(null);

  // Add payment method form state
  const [showAddCard, setShowAddCard] = useState(false);
  const [brand, setBrand] = useState('Visa');
  const [last4, setLast4] = useState('');
  const [expMonth, setExpMonth] = useState(10);
  const [expYear, setExpYear] = useState(2029);
  const [cardholderName, setCardholderName] = useState(
    currentUser?.fullName ?? ''
  );
  const [paymentError, setPaymentError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);


  const openEditProfile = () => {
    setProfileName(currentUser?.fullName ?? '');
    setProfilePhone(currentUser?.phone ?? '');
    setProfileError(null);
    setProfileSuccess(null);
    setShowEditProfile(true);
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;

    setProfileError(null);
    setProfileSuccess(null);
    setBusy(true);

    try {
      const result = await updateOwnProfile(
        profileName,
        profilePhone
      );

      if (!result.ok) {
        setProfileError(result.error ?? 'Failed to update profile.');
        return;
      }

      setShowEditProfile(false);
      setProfileSuccess('Profile updated successfully.');
    } catch (e) {
      setProfileError(
        e instanceof Error ? e.message : 'Failed to update profile.'
      );
    } finally {
      setBusy(false);
    }
  };


  const resetVehicleForm = () => {
    setMake('');
    setModel('');
    setYear(2025);
    setLicensePlate('');
    setConnectorType(ConnectorType.CCS2);
    setBatteryCapacityKwh(75);
    setVehicleError(null);
    setEditingVehicleId(null);
    setShowAddVehicle(false);
  };

  const openEditVehicle = (vehicle: Vehicle) => {
    setShowAddVehicle(false);
    setEditingVehicleId(vehicle.id);
    setMake(vehicle.make);
    setModel(vehicle.model);
    setYear(vehicle.year);
    setLicensePlate(vehicle.licensePlate);
    setConnectorType(vehicle.connectorType);
    setBatteryCapacityKwh(vehicle.batteryCapacityKwh);
    setVehicleError(null);
  };

  const handleSaveVehicle = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setVehicleError(null);
    setBusy(true);
    try {
      if (editingVehicleId) {
        const existing = userVehicles.find((v) => v.id === editingVehicleId);
        if (!existing) return;
        const result = await updateVehicle({
          ...existing,
          make,
          model,
          year,
          licensePlate,
          connectorType,
          batteryCapacityKwh,
        });
        if (!result.ok) {
          setVehicleError(result.error ?? 'Invalid vehicle details.');
          return;
        }
        resetVehicleForm();
        return;
      }

      const result = await addVehicle({
        make,
        model,
        year,
        licensePlate,
        connectorType,
        batteryCapacityKwh,
        isDefault: userVehicles.length === 0,
      });
      if (!result.ok) {
        setVehicleError(result.error ?? 'Invalid vehicle details.');
        return;
      }
      resetVehicleForm();
    } finally {
      setBusy(false);
    }
  };

  const handleSetDefaultVehicle = async (vehicleId: string) => {
    if (busy) return;
    setVehicleError(null);
    setBusy(true);
    try {
      const res = await setDefaultVehicle(vehicleId);
      if (!res.ok) {
        setVehicleError(res.error ?? 'Unable to set default vehicle.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteVehicle = async (vehicleId: string) => {
    if (busy) return;
    setVehicleError(null);
    setBusy(true);
    try {
      const res = await deleteVehicle(vehicleId);
      if (!res.ok) {
        setVehicleError(res.error ?? 'Unable to remove vehicle.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleCreateCard = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setPaymentError(null);
    setBusy(true);
    try {
      const result = await addPaymentMethod({
        brand,
        last4,
        expMonth,
        expYear,
        cardholderName,
        isDefault: userPayments.length === 0,
      });
      if (!result.ok) {
        setPaymentError(result.error ?? 'Invalid simulated payment details.');
        return;
      }
      setLast4('');
      setPaymentError(null);
      setShowAddCard(false);
    } finally {
      setBusy(false);
    }
  };

  const handleSetDefaultPayment = async (methodId: string) => {
    if (busy) return;
    setPaymentError(null);
    setBusy(true);
    try {
      const res = await setDefaultPaymentMethod(methodId);
      if (!res.ok) {
        setPaymentError(res.error ?? 'Unable to update default payment method.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleDeletePayment = async (methodId: string) => {
    if (busy) return;
    setPaymentError(null);
    setBusy(true);
    try {
      const res = await deletePaymentMethod(methodId);
      if (!res.ok) {
        setPaymentError(res.error ?? 'Unable to remove simulated payment method.');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Driver Account Header */}
      <section className="bg-white border border-slate-200 rounded-2xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold text-navy-900">
            {currentUser?.fullName}
          </h1>
          <p className="text-sm text-slate-600 mt-0.5">
            {currentUser?.email} · {currentUser?.phone}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">

          <button
            type="button"
            onClick={openEditProfile}
            disabled={busy || !currentUser}
            className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 min-h-[40px]"
          >
            <Edit3 className="w-4 h-4" />
            <span>Edit Profile</span>
          </button>

          {!supabaseConnected && (
            <button
              type="button"
              onClick={() => switchRole(UserRole.ADMIN)}
              className="px-4 py-2 rounded-xl border border-slate-200 hover:border-navy-900 text-navy-900 text-xs font-semibold inline-flex items-center gap-1.5 min-h-[40px]"
            >
              <ShieldCheck className="w-4 h-4 text-emerald-600" />
              <span>Switch to Admin View</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void signOut()}
            className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 min-h-[40px]"
          >
            <LogOut className="w-4 h-4" />
            <span>Sign Out</span>
          </button>
        </div>
      </section>


      {profileSuccess && (
        <div
          role="status"
          className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-sm text-emerald-800"
        >
          {profileSuccess}
        </div>
      )}

      {showEditProfile && (
        <section className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
          <h2 className="font-display text-lg font-bold text-navy-900">
            Edit Profile
          </h2>

          <form
            onSubmit={(e) => void handleSaveProfile(e)}
            className="space-y-4"
          >
            {profileError && (
              <div
                role="alert"
                className="p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800"
              >
                {profileError}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="space-y-1">
                <span className="text-sm font-medium">
                  Full Name
                </span>
                <input
                  type="text"
                  required
                  disabled={busy}
                  value={profileName}
                  onChange={(e) => setProfileName(e.target.value)}
                  className="w-full h-10 px-3 rounded-lg border border-slate-300"
                />
              </label>

              <label className="space-y-1">
                <span className="text-sm font-medium">
                  Phone Number
                </span>
                <input
                  type="tel"
                  required
                  disabled={busy}
                  value={profilePhone}
                  onChange={(e) => setProfilePhone(e.target.value)}
                  className="w-full h-10 px-3 rounded-lg border border-slate-300"
                />
              </label>
            </div>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setShowEditProfile(false);
                  setProfileError(null);
                }}
                className="px-4 py-2 text-sm text-slate-600"
              >
                Cancel
              </button>

              <button
                type="submit"
                disabled={busy}
                className="px-4 py-2 rounded-lg bg-emerald-600 text-white text-sm font-semibold disabled:opacity-50"
              >
                {busy ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </form>
        </section>
      )}


      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        {/* Vehicle Garage */}
        <section className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Car className="w-5 h-5 text-emerald-600" />
              <h2 className="font-display text-lg font-bold text-navy-900">
                My Vehicles
              </h2>
            </div>
            <button
              type="button"
              onClick={() => {
                if (showAddVehicle) {
                  resetVehicleForm();
                } else {
                  setEditingVehicleId(null);
                  setVehicleError(null);
                  setShowAddVehicle(true);
                }
              }}
              className="px-3 py-1.5 rounded-lg bg-navy-900 hover:bg-navy-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 min-h-[36px]"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Vehicle</span>
            </button>
          </div>

          {vehicleError && !(showAddVehicle || editingVehicleId) && (
            <div
              role="alert"
              className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800 flex items-start gap-2"
            >
              <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              <span>{vehicleError}</span>
            </div>
          )}

          {(showAddVehicle || editingVehicleId) && (
            <form
              onSubmit={(e) => void handleSaveVehicle(e)}
              className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3"
            >
              <p className="text-xs font-semibold text-navy-900">
                {editingVehicleId ? 'Edit Vehicle' : 'Register New Vehicle'}
              </p>
              {vehicleError && (
                <div
                  role="alert"
                  className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800 flex items-start gap-2"
                >
                  <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                  <span>{vehicleError}</span>
                </div>
              )}
              <div className="grid grid-cols-2 gap-3">
                <input
                  type="text"
                  required
                  placeholder="Make (e.g. Kia)"
                  value={make}
                  onChange={(e) => setMake(e.target.value)}
                  className="h-10 px-3 rounded-lg border border-slate-300 bg-white text-xs"
                />
                <input
                  type="text"
                  required
                  placeholder="Model (e.g. EV6)"
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  className="h-10 px-3 rounded-lg border border-slate-300 bg-white text-xs"
                />
                <input
                  type="number"
                  value={year}
                  onChange={(e) => setYear(Number(e.target.value))}
                  placeholder="Year"
                  className="h-10 px-3 rounded-lg border border-slate-300 bg-white text-xs font-mono"
                />
                <input
                  type="text"
                  required
                  placeholder="Plate (e.g. EV-5521)"
                  value={licensePlate}
                  onChange={(e) => setLicensePlate(e.target.value)}
                  className="h-10 px-3 rounded-lg border border-slate-300 bg-white text-xs font-mono"
                />
                <select
                  value={connectorType}
                  onChange={(e) =>
                    setConnectorType(e.target.value as ConnectorType)
                  }
                  className="h-10 px-3 rounded-lg border border-slate-300 bg-white text-xs"
                >
                  {Object.values(ConnectorType).map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  step={0.5}
                  value={batteryCapacityKwh}
                  onChange={(e) =>
                    setBatteryCapacityKwh(Number(e.target.value))
                  }
                  placeholder="Battery kWh"
                  className="h-10 px-3 rounded-lg border border-slate-300 bg-white text-xs font-mono"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={resetVehicleForm}
                  className="px-3 py-1.5 text-xs text-slate-600"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="px-4 py-1.5 rounded-lg bg-emerald-600 disabled:opacity-50 text-white text-xs font-semibold min-h-[36px]"
                >
                  {editingVehicleId ? 'Update Vehicle' : 'Save Vehicle'}
                </button>
              </div>
            </form>
          )}

          {userVehicles.length === 0 ? (
            <p className="text-sm text-slate-500 py-4">
              No vehicles registered yet. Add your EV for connector matching
              and reservations.
            </p>
          ) : (
            <div className="divide-y divide-slate-100">
              {userVehicles.map((v) => (
                <div
                  key={v.id}
                  className="py-3.5 first:pt-0 last:pb-0 flex items-center justify-between gap-3"
                >
                  <div>
                    <p className="text-sm font-semibold text-navy-900">
                      {v.year} {v.make} {v.model}
                      {v.isDefault && (
                        <span className="ml-2 text-xs font-medium text-emerald-700">
                          · Default
                        </span>
                      )}
                    </p>
                    <p className="text-xs text-slate-500 mt-0.5 font-mono tabular-nums">
                      {v.licensePlate} · {v.connectorType} ·{' '}
                      {v.batteryCapacityKwh} kWh
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {!v.isDefault && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleSetDefaultVehicle(v.id)}
                        className="text-xs font-medium text-navy-900 hover:text-emerald-700 disabled:opacity-50 px-2 py-1"
                      >
                        Set Default
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => openEditVehicle(v)}
                      aria-label={`Edit ${v.make} ${v.model}`}
                      className="p-2 text-slate-400 hover:text-navy-900 rounded-lg"
                    >
                      <Edit3 className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleDeleteVehicle(v.id)}
                      aria-label={`Remove ${v.make} ${v.model}`}
                      className="p-2 text-slate-400 hover:text-red-600 disabled:opacity-50 rounded-lg"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Simulated Payment Information */}
        <section className="bg-white border border-slate-200 rounded-2xl p-6 space-y-4">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <CreditCard className="w-5 h-5 text-emerald-600" />
              <h2 className="font-display text-lg font-bold text-navy-900">
                Simulated Payment Methods
              </h2>
            </div>
            <button
              type="button"
              onClick={() => {
                setShowAddCard((v) => !v);
                setPaymentError(null);
              }}
              className="px-3 py-1.5 rounded-lg bg-navy-900 hover:bg-navy-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 min-h-[36px]"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Simulated Card</span>
            </button>
          </div>

          {paymentError && !showAddCard && (
            <div
              role="alert"
              className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800 flex items-start gap-2"
            >
              <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              <span>{paymentError}</span>
            </div>
          )}

          {showAddCard && (
            <form
              onSubmit={(e) => void handleCreateCard(e)}
              className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3"
            >
              {paymentError && (
                <div
                  role="alert"
                  className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800 flex items-start gap-2"
                >
                  <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                  <span>{paymentError}</span>
                </div>
              )}
              <div className="grid grid-cols-2 gap-3">
                <select
                  value={brand}
                  onChange={(e) => setBrand(e.target.value)}
                  className="h-10 px-3 rounded-lg border border-slate-300 bg-white text-xs"
                >
                  <option value="Visa">Visa</option>
                  <option value="Mastercard">Mastercard</option>
                  <option value="Amex">Amex</option>
                </select>
                <input
                  type="text"
                  required
                  maxLength={4}
                  placeholder="Last 4 digits (e.g. 9012)"
                  value={last4}
                  onChange={(e) => setLast4(e.target.value)}
                  className="h-10 px-3 rounded-lg border border-slate-300 bg-white text-xs font-mono"
                />
                <input
                  type="text"
                  required
                  placeholder="Cardholder Name"
                  value={cardholderName}
                  onChange={(e) => setCardholderName(e.target.value)}
                  className="col-span-2 h-10 px-3 rounded-lg border border-slate-300 bg-white text-xs"
                />
                <input
                  type="number"
                  value={expMonth}
                  onChange={(e) => setExpMonth(Number(e.target.value))}
                  placeholder="Exp Month"
                  className="h-10 px-3 rounded-lg border border-slate-300 bg-white text-xs font-mono"
                />
                <input
                  type="number"
                  value={expYear}
                  onChange={(e) => setExpYear(Number(e.target.value))}
                  placeholder="Exp Year"
                  className="h-10 px-3 rounded-lg border border-slate-300 bg-white text-xs font-mono"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowAddCard(false);
                    setPaymentError(null);
                  }}
                  className="px-3 py-1.5 text-xs text-slate-600"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="px-4 py-1.5 rounded-lg bg-emerald-600 disabled:opacity-50 text-white text-xs font-semibold min-h-[36px]"
                >
                  Save Simulated Method
                </button>
              </div>
            </form>
          )}

          {userPayments.length === 0 ? (
            <p className="text-sm text-slate-500 py-4">
              No saved simulated payment methods. Add one for pre-authorization
              and session billing.
            </p>
          ) : (
            <div className="divide-y divide-slate-100">
              {userPayments.map((pm) => (
                <div
                  key={pm.id}
                  className="py-3.5 first:pt-0 last:pb-0 flex items-center justify-between gap-3"
                >
                  <div>
                    <p className="text-sm font-semibold text-navy-900 font-mono tabular-nums">
                      {pm.brand} •••• {pm.last4}
                      {pm.isDefault && (
                        <span className="ml-2 font-sans text-xs font-medium text-emerald-700">
                          · Default
                        </span>
                      )}
                    </p>
                    <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                      {pm.cardholderName} · Expires{' '}
                      {String(pm.expMonth).padStart(2, '0')}/{pm.expYear}
                    </p>
                    <p className="text-[11px] font-mono text-slate-400 mt-0.5">
                      Token: {pm.simulatedToken}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    {!pm.isDefault && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleSetDefaultPayment(pm.id)}
                        className="text-xs font-medium text-navy-900 hover:text-emerald-700 disabled:opacity-50 px-2 py-1"
                      >
                        Set Default
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleDeletePayment(pm.id)}
                      aria-label={`Remove ${pm.brand} ending in ${pm.last4}`}
                      className="p-2 text-slate-400 hover:text-red-600 disabled:opacity-50 rounded-lg"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          <SimulationNotice
            message={
              supabaseConnected
                ? 'Only non-sensitive simulated tokens and last-4 labels are persisted in Supabase PostgreSQL. Real card numbers and secrets are never stored.'
                : 'Only non-sensitive simulated tokens and last-4 labels are persisted in browser localStorage. Real card numbers and secrets are never stored.'
            }
          />
        </section>
      </div>
    </div>
  );
};
