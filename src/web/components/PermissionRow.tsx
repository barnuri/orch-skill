import { Segmented } from "./Segmented";
import "./PermissionRow.css";

export type PermissionLevel = "none" | "read" | "write";
export type PermissionRisk = "ok" | "wa" | "er";

interface PermissionRowProps {
  name: string;
  value: PermissionLevel;
  why: string;
  risk: PermissionRisk;
  riskLabel: string;
  maxLevel?: "none" | "read";
  onChange: (level: PermissionLevel) => void;
}

const LEVELS = [
  { value: "none", label: "No access" },
  { value: "read", label: "Read" },
  { value: "write", label: "Write" },
] as const;

export function PermissionRow({ name, value, why, risk, riskLabel, maxLevel, onChange }: PermissionRowProps) {
  const levels = maxLevel === "none"
    ? LEVELS.filter((level) => level.value === "none")
    : maxLevel === "read"
      ? LEVELS.filter((level) => level.value !== "write")
      : LEVELS;
  return (
    <div className="permission-row">
      <span className="permission-name">{name}</span>
      <Segmented label={`${name} permission`} value={value} options={levels} onChange={(next) => onChange(next as PermissionLevel)} />
      <span className={`permission-risk is-${risk}`}>{riskLabel}</span>
      <span className="permission-why">{why}</span>
    </div>
  );
}
