/**
 * Simulated Charger IoT Sensor Service
 *
 * Placeholder telemetry service representing future OCPP / hardware IoT sensor
 * streams. Provides charger handshake validation, simulated status probes, and
 * physically consistent energy delivery calculations.
 */

import { Charger, ChargerStatus } from '../types/chargespot';

export interface IoTTelemetryFrame {
  currentPowerKw: number;
  energyDeltaKwh: number;
  estimatedSocDelta: number;
  sensorTimestamp: string;
  simulated: true;
}

export interface IoTHandshakeResult {
  connected: boolean;
  chargerReady: boolean;
  initialPowerKw: number;
  errorCode?: 'OFFLINE' | 'FAULT' | 'CONNECTION_TIMEOUT' | 'BUSY';
  message: string;
  simulated: true;
}

export interface IoTStatusProbeResult {
  reachable: boolean;
  reportedStatus: ChargerStatus;
  probedAt: string;
  source: 'Simulated IoT Service';
  message: string;
  simulated: true;
}

export function validateChargerConnection(
  charger: Charger,
  options?: { simulateFault?: boolean }
): IoTHandshakeResult {
  if (options?.simulateFault || charger.iotOnline === false) {
    return {
      connected: false,
      chargerReady: false,
      initialPowerKw: 0,
      errorCode: 'CONNECTION_TIMEOUT',
      message:
        'Simulated IoT handshake failed: charger controller did not respond.',
      simulated: true,
    };
  }

  if (charger.status === ChargerStatus.OUT_OF_SERVICE) {
    return {
      connected: false,
      chargerReady: false,
      initialPowerKw: 0,
      errorCode: 'OFFLINE',
      message: 'Charger is currently Out of Service and cannot start a session.',
      simulated: true,
    };
  }

  if (charger.hasBlockingFault) {
    return {
      connected: false,
      chargerReady: false,
      initialPowerKw: 0,
      errorCode: 'FAULT',
      message: `${charger.portId} (${charger.bayCode}) is flagged with a blocking safety fault and cannot be used until cleared.`,
      simulated: true,
    };
  }

  if (charger.status === ChargerStatus.OCCUPIED) {
    return {
      connected: false,
      chargerReady: false,
      initialPowerKw: 0,
      errorCode: 'BUSY',
      message: 'Charger is already occupied by an active charging session.',
      simulated: true,
    };
  }

  const initialPowerKw = Number((charger.maxPowerKw * 0.65).toFixed(1));

  return {
    connected: true,
    chargerReady: true,
    initialPowerKw,
    message: `Simulated IoT handshake confirmed for ${charger.portId} (${initialPowerKw} kW ready).`,
    simulated: true,
  };
}

export function probeSimulatedIoTStatus(
  charger: Charger,
  options?: {
    targetStatus?: ChargerStatus;
    simulateOffline?: boolean;
  }
): IoTStatusProbeResult {
  const nowIso = new Date().toISOString();
  if (options?.simulateOffline) {
    return {
      reachable: false,
      reportedStatus: charger.status,
      probedAt: nowIso,
      source: 'Simulated IoT Service',
      message: `IoT heartbeat unavailable for ${charger.portId}; displaying last known status (${charger.status}).`,
      simulated: true,
    };
  }

  const nextStatus = options?.targetStatus ?? charger.status;
  return {
    reachable: true,
    reportedStatus: nextStatus,
    probedAt: nowIso,
    source: 'Simulated IoT Service',
    message: `Simulated IoT heartbeat received for ${charger.portId}: ${nextStatus}.`,
    simulated: true,
  };
}

export function computeSocFromEnergy(params: {
  startingSoc: number;
  energyDeliveredKwh: number;
  batteryCapacityKwh: number;
}): number {
  const start = Math.min(100, Math.max(0, params.startingSoc));
  if (!Number.isFinite(params.batteryCapacityKwh) || params.batteryCapacityKwh <= 0) {
    return Number(start.toFixed(2));
  }
  const energy = Math.max(0, params.energyDeliveredKwh);
  const rawSoc = start + (energy / params.batteryCapacityKwh) * 100;
  return Math.min(100, Number(rawSoc.toFixed(2)));
}

export interface SimulatedSessionTelemetryState {
  elapsedSeconds: number;
  energyDeliveredKwh: number;
  currentPowerKw: number;
  peakPowerKw: number;
  currentSoc: number;
}

export function simulateSessionTelemetry(params: {
  maxPowerKw: number;
  batteryCapacityKwh: number;
  startingSoc: number;
  elapsedSeconds: number;
}): SimulatedSessionTelemetryState {
  const maxPowerKw = Math.max(3.2, Number.isFinite(params.maxPowerKw) && params.maxPowerKw > 0 ? params.maxPowerKw : 150);
  const batteryCapacityKwh =
    Number.isFinite(params.batteryCapacityKwh) && params.batteryCapacityKwh > 0
      ? params.batteryCapacityKwh
      : 75;
  const startingSoc = Math.min(100, Math.max(0, params.startingSoc));
  const totalSeconds = Math.max(0, Math.floor(params.elapsedSeconds));

  const initialPowerKw = Number((maxPowerKw * 0.65).toFixed(1));
  let energyDeliveredKwh = 0;
  let currentSoc = Number(startingSoc.toFixed(2));
  let currentPowerKw = currentSoc >= 100 ? 0 : initialPowerKw;
  let peakPowerKw = currentSoc >= 100 ? 0 : initialPowerKw;

  let t = 0;
  while (t < totalSeconds) {
    if (currentSoc >= 100) {
      currentPowerKw = 0;
      break;
    }

    const step = t < 7200 ? 1 : Math.min(10, totalSeconds - t);
    t += step;

    const rampFactor = t < 5 ? 0.65 + t * 0.07 : 1;
    const taperFactor =
      currentSoc >= 90
        ? 0.3
        : currentSoc >= 80
        ? 0.55
        : currentSoc >= 65
        ? 0.85
        : 0.96;
    const harmonicOffset = Math.sin(t * 0.35) * (maxPowerKw * 0.015);
    const rawPower = Math.max(
      3.2,
      Math.min(maxPowerKw, maxPowerKw * rampFactor * taperFactor + harmonicOffset)
    );
    const stepPowerKw = Math.round((rawPower + Number.EPSILON) * 10) / 10;
    const deltaKwh = Number((stepPowerKw * (step / 3600)).toFixed(4));

    energyDeliveredKwh = Number((energyDeliveredKwh + deltaKwh).toFixed(4));
    currentSoc = computeSocFromEnergy({
      startingSoc,
      energyDeliveredKwh,
      batteryCapacityKwh,
    });
    peakPowerKw = Math.max(peakPowerKw, stepPowerKw);
    currentPowerKw = currentSoc >= 100 ? 0 : stepPowerKw;
  }

  return {
    elapsedSeconds: totalSeconds,
    energyDeliveredKwh,
    currentPowerKw,
    peakPowerKw,
    currentSoc,
  };
}

export function sampleChargerTelemetry(params: {
  maxPowerKw: number;
  currentSoc: number;
  batteryCapacityKwh: number;
  elapsedSeconds: number;
  intervalSeconds: number;
}): IoTTelemetryFrame {
  const {
    maxPowerKw,
    currentSoc,
    batteryCapacityKwh,
    elapsedSeconds,
    intervalSeconds,
  } = params;

  if (currentSoc >= 100) {
    return {
      currentPowerKw: 0,
      energyDeltaKwh: 0,
      estimatedSocDelta: 0,
      sensorTimestamp: new Date().toISOString(),
      simulated: true,
    };
  }

  const rampFactor = elapsedSeconds < 5 ? 0.65 + elapsedSeconds * 0.07 : 1;
  const taperFactor =
    currentSoc >= 90
      ? 0.3
      : currentSoc >= 80
      ? 0.55
      : currentSoc >= 65
      ? 0.85
      : 0.96;

  const harmonicOffset = Math.sin(elapsedSeconds * 0.35) * (maxPowerKw * 0.015);
  const rawPower = Math.max(
    3.2,
    Math.min(maxPowerKw, maxPowerKw * rampFactor * taperFactor + harmonicOffset)
  );
  const currentPowerKw = Number(rawPower.toFixed(1));

  // Physically consistent energy reading: kWh = kW * (seconds / 3600)
  const hoursElapsed = intervalSeconds / 3600;
  const energyDeltaKwh = Number((currentPowerKw * hoursElapsed).toFixed(4));
  const estimatedSocDelta =
    batteryCapacityKwh > 0 ? (energyDeltaKwh / batteryCapacityKwh) * 100 : 0;

  return {
    currentPowerKw,
    energyDeltaKwh,
    estimatedSocDelta,
    sensorTimestamp: new Date().toISOString(),
    simulated: true,
  };
}
