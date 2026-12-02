/**
 * Simulated Payment Gateway Service
 *
 * Placeholder billing, pre-authorization, voiding, and payment capture service.
 * Uses tokenized payment method identifiers only; no real card networks or
 * live merchant charges are executed.
 */

import {
  PaymentMethod,
  SimulatedGatewayBehavior,
} from '../types/chargespot';

export interface SessionCostBreakdown {
  energyDeliveredKwh: number;
  ratePerKwh: number;
  totalCost: number;
}

export interface SimulatedPreAuthResult {
  authorized: boolean;
  outcome: SimulatedGatewayBehavior;
  preAuthReference: string;
  amountUsd: number;
  tokenLabel: string;
  processedAt: string;
  simulated: true;
  message: string;
}

export interface SimulatedVoidResult {
  voided: boolean;
  voidReference: string;
  processedAt: string;
  simulated: true;
  message: string;
}

export interface SimulatedPaymentResult {
  success: boolean;
  outcome: SimulatedGatewayBehavior;
  referenceId: string;
  chargedTokenLabel: string;
  amountUsd: number;
  processedAt: string;
  simulated: true;
  notice: string;
}

export function calculateSessionCost(params: {
  energyDeliveredKwh: number;
  pricePerKwh: number;
}): SessionCostBreakdown {
  const totalCost = Number(
    (params.energyDeliveredKwh * params.pricePerKwh).toFixed(2)
  );

  return {
    energyDeliveredKwh: Number(params.energyDeliveredKwh.toFixed(4)),
    ratePerKwh: params.pricePerKwh,
    totalCost,
  };
}

export function preAuthorizeSimulatedPayment(params: {
  amountUsd: number;
  paymentMethod: PaymentMethod;
  behavior?: SimulatedGatewayBehavior;
}): SimulatedPreAuthResult {
  const { amountUsd, paymentMethod, behavior = 'approve' } = params;
  const tokenLabel = `${paymentMethod.brand} •••• ${paymentMethod.last4}`;

  if (behavior === 'decline' || paymentMethod.last4 === '0000') {
    return {
      authorized: false,
      outcome: 'decline',
      preAuthReference: '',
      amountUsd: Number(amountUsd.toFixed(2)),
      tokenLabel,
      processedAt: new Date().toISOString(),
      simulated: true,
      message: `Simulated payment authorization declined for ${tokenLabel}. No reservation was created.`,
    };
  }

  if (behavior === 'timeout') {
    return {
      authorized: false,
      outcome: 'timeout',
      preAuthReference: '',
      amountUsd: Number(amountUsd.toFixed(2)),
      tokenLabel,
      processedAt: new Date().toISOString(),
      simulated: true,
      message:
        'Simulated payment gateway timed out before confirming pre-authorization. Please try again.',
    };
  }

  const randomDigits = Math.floor(100000 + Math.random() * 900000);
  return {
    authorized: true,
    outcome: 'approve',
    preAuthReference: `SIM-AUTH-${randomDigits}`,
    amountUsd: Number(amountUsd.toFixed(2)),
    tokenLabel,
    processedAt: new Date().toISOString(),
    simulated: true,
    message: `Pre-authorized $${amountUsd.toFixed(2)} on ${tokenLabel} via Simulated Payment Gateway.`,
  };
}

export function voidSimulatedAuthorization(params: {
  preAuthReference: string;
  simulateVoidFailure?: boolean;
}): SimulatedVoidResult {
  if (params.simulateVoidFailure) {
    return {
      voided: false,
      voidReference: '',
      processedAt: new Date().toISOString(),
      simulated: true,
      message:
        'Simulated authorization void failed; flagged for administrator billing review.',
    };
  }

  const randomDigits = Math.floor(100000 + Math.random() * 900000);
  return {
    voided: true,
    voidReference: `SIM-VOID-${randomDigits}`,
    processedAt: new Date().toISOString(),
    simulated: true,
    message: `Authorization ${params.preAuthReference} voided with $0.00 fee.`,
  };
}

export function processSimulatedPayment(
  amountUsd: number,
  paymentMethod?: PaymentMethod,
  behavior: SimulatedGatewayBehavior = 'approve'
): SimulatedPaymentResult {
  const chargedTokenLabel = paymentMethod
    ? `${paymentMethod.brand} •••• ${paymentMethod.last4}`
    : 'Account Default Token (Simulated)';

  if (behavior === 'decline') {
    return {
      success: false,
      outcome: 'decline',
      referenceId: '',
      chargedTokenLabel,
      amountUsd: Number(amountUsd.toFixed(2)),
      processedAt: new Date().toISOString(),
      simulated: true,
      notice: `Simulated payment capture declined for ${chargedTokenLabel}. Retry payment to settle session.`,
    };
  }

  if (behavior === 'timeout') {
    return {
      success: false,
      outcome: 'timeout',
      referenceId: '',
      chargedTokenLabel,
      amountUsd: Number(amountUsd.toFixed(2)),
      processedAt: new Date().toISOString(),
      simulated: true,
      notice:
        'Simulated Payment Gateway timed out while settling final charge. Retry payment.',
    };
  }

  const randomDigits = Math.floor(100000 + Math.random() * 900000);

  return {
    success: true,
    outcome: 'approve',
    referenceId: `SIM-PAY-${randomDigits}`,
    chargedTokenLabel,
    amountUsd: Number(amountUsd.toFixed(2)),
    processedAt: new Date().toISOString(),
    simulated: true,
    notice: `Settled $${amountUsd.toFixed(2)} via Simulated Payment Gateway (${chargedTokenLabel}).`,
  };
}
