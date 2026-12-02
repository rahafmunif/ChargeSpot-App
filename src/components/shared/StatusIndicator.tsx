import React from 'react';
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Clock,
  Zap,
} from 'lucide-react';
import { ChargerStatus, ReservationStatus } from '../../types/chargespot';

interface ChargerStatusIndicatorProps {
  status: ChargerStatus;
  isFlagged?: boolean;
  compact?: boolean;
}

const CHARGER_STATUS_META: Record<
  ChargerStatus,
  {
    label: string;
    textClass: string;
    icon: React.ReactNode;
  }
> = {
  [ChargerStatus.AVAILABLE]: {
    label: 'Available',
    textClass: 'text-emerald-700',
    icon: <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />,
  },
  [ChargerStatus.OCCUPIED]: {
    label: 'Occupied',
    textClass: 'text-navy-800',
    icon: <Zap className="w-3.5 h-3.5 text-navy-700 shrink-0" />,
  },
  [ChargerStatus.RESERVED]: {
    label: 'Reserved',
    textClass: 'text-amber-700',
    icon: <Clock className="w-3.5 h-3.5 text-amber-600 shrink-0" />,
  },
  [ChargerStatus.OUT_OF_SERVICE]: {
    label: 'Out of Service',
    textClass: 'text-red-700',
    icon: <Ban className="w-3.5 h-3.5 text-red-600 shrink-0" />,
  },
};

export const ChargerStatusIndicator: React.FC<ChargerStatusIndicatorProps> = ({
  status,
  isFlagged = false,
  compact = false,
}) => {
  const meta = CHARGER_STATUS_META[status];
  return (
    <span
      className={`inline-flex items-center gap-2 font-medium whitespace-nowrap ${
        compact ? 'text-xs' : 'text-[13px]'
      }`}
    >
      <span className={`inline-flex items-center gap-1.5 ${meta.textClass}`}>
        {meta.icon}
        <span>{meta.label}</span>
      </span>
      {isFlagged && (
        <span className="inline-flex items-center gap-1 text-amber-800">
          <span aria-hidden="true" className="text-slate-300">
            ·
          </span>
          <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
          <span>Flagged</span>
        </span>
      )}
    </span>
  );
};

export const ReservationStatusIndicator: React.FC<{
  status: ReservationStatus;
}> = ({ status }) => {
  switch (status) {
    case ReservationStatus.RESERVED:
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 whitespace-nowrap">
          <Clock className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
          <span>Reserved</span>
        </span>
      );
    case ReservationStatus.ACTIVE:
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-navy-800 whitespace-nowrap">
          <Zap className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
          <span>Active</span>
        </span>
      );
    case ReservationStatus.COMPLETED:
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 whitespace-nowrap">
          <CheckCircle2 className="w-3.5 h-3.5 text-slate-500 shrink-0" />
          <span>Completed</span>
        </span>
      );
    case ReservationStatus.CANCELLED:
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-red-700 whitespace-nowrap">
          <Ban className="w-3.5 h-3.5 text-red-600 shrink-0" />
          <span>Cancelled</span>
        </span>
      );
    case ReservationStatus.NO_SHOW:
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-800 whitespace-nowrap">
          <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
          <span>No-show</span>
        </span>
      );
  }
};
