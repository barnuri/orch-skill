import type { ReactNode } from "react";
import "./QuotaCard.css";

interface QuotaCardProps {
  label: string;
  used: number;
  total: number;
  unit: string;
  resetLabel: ReactNode;
  ariaLabel?: string;
}

function safePercent(used: number, total: number): number {
  if (!Number.isFinite(used) || !Number.isFinite(total) || total <= 0) {
    return 0;
  }
  return Math.min(100, Math.max(0, (used / total) * 100));
}

export function QuotaCard({ label, used, total, unit, resetLabel, ariaLabel = `${label} quota` }: QuotaCardProps) {
  const percent = safePercent(used, total);
  return (
    <section className="quota-card" aria-label={ariaLabel}>
      <div className="quota-card-head"><span>{label}</span><span className="quota-card-reset">{resetLabel}</span></div>
      <strong className="quota-card-value">{Math.round(percent)}%</strong>
      <div className="quota-card-meter" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(percent)}><span style={{ width: `${percent}%` }} /></div>
      <div className="quota-card-counts"><span>{used.toLocaleString()} / {total.toLocaleString()} {unit}</span></div>
    </section>
  );
}
