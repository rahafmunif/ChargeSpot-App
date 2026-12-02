import React from 'react';
import { Info } from 'lucide-react';

interface SimulationNoticeProps {
  message: string;
}

export const SimulationNotice: React.FC<SimulationNoticeProps> = ({ message }) => {
  return (
    <div className="flex items-start gap-2.5 px-3.5 py-2.5 bg-slate-100/90 border border-slate-200 rounded-lg text-xs text-slate-600">
      <Info className="w-4 h-4 text-slate-500 shrink-0 mt-0.5" />
      <span className="leading-relaxed">{message}</span>
    </div>
  );
};
