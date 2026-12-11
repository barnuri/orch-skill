import { useDashboardHealth, useStatusSources } from "../../api/queries";
import type { HealthState } from "../../../shared/types/health";
import type { SandboxCheckState } from "./sandbox-data";

/** The id the agent controller registers with `POST /api/health/sources`. */
export const CONTROLLER_SOURCE_ID = "agent-controller";

/**
 * Cluster checks the controller reports. The controller puts `metrics[key]` on its status source as
 * "ok", "degraded" or "error". A missing key means the controller has not reported that check yet.
 */
export const CLUSTER_CHECKS = [
  { key: "minikube", name: "Minikube API" },
  { key: "runtime_class_gvisor", name: "gVisor RuntimeClass" },
  { key: "network_policy", name: "NetworkPolicy" },
  { key: "persistent_volumes", name: "Persistent volumes" },
] as const;

export interface ControllerStatus {
  readonly state: "loading" | "error" | "empty" | "ready";
  readonly message: string;
  readonly health: HealthState | null;
  readonly checkedAt: string | null;
  readonly metrics: Readonly<Record<string, unknown>>;
  readonly refetch: () => void;
}

/** Reads the controller status source. `empty` means no controller is registered. */
export function useControllerStatus(): ControllerStatus {
  const sources = useStatusSources();
  const health = useDashboardHealth();
  const refetch = (): void => {
    void sources.refetch();
    void health.refetch();
  };
  const base = { refetch, health: null, checkedAt: null, metrics: {} } as const;
  if (sources.isPending) {
    return { ...base, state: "loading", message: "Reading registered status sources" };
  }
  if (sources.isError) {
    return { ...base, state: "error", message: sources.error.message };
  }
  const registered = sources.data.items.some((item) => item.id === CONTROLLER_SOURCE_ID);
  if (!registered) {
    return {
      ...base,
      state: "empty",
      message: `Register a status source with id "${CONTROLLER_SOURCE_ID}" to report cluster state.`,
    };
  }
  if (health.isPending) {
    return { ...base, state: "loading", message: "Reading controller status" };
  }
  if (health.isError) {
    return { ...base, state: "error", message: health.error.message };
  }
  const probe = health.data.sources.find((item) => item.id === CONTROLLER_SOURCE_ID);
  if (probe === undefined) {
    return { ...base, state: "ready", health: "unknown", message: "Controller registered, no probe result yet" };
  }
  return {
    state: "ready",
    message: probe.message,
    health: probe.status,
    checkedAt: probe.checked_at,
    metrics: probe.metrics ?? {},
    refetch,
  };
}

/** One row for the sandbox overview and the review checklist: the cluster state from the controller. */
export function clusterRowState(status: ControllerStatus): { state: SandboxCheckState; detail: string } {
  if (status.state === "loading") {
    return { state: "pending", detail: "Reading controller status" };
  }
  if (status.state === "error") {
    return { state: "attention", detail: `Controller status unavailable: ${status.message}` };
  }
  if (status.state === "empty") {
    return { state: "attention", detail: "No controller registered yet" };
  }
  if (status.health === "ok") {
    return { state: "done", detail: "Controller reports ok" };
  }
  if (status.health === "error") {
    return { state: "blocked", detail: `Controller reports error: ${status.message}` };
  }
  return {
    state: "attention",
    detail: status.health === "degraded" ? `Controller degraded: ${status.message}` : "No probe result yet",
  };
}

export function controllerMetrics(
  status: ControllerStatus,
): readonly { readonly label: string; readonly value: string }[] {
  const queue = recordMetric(status.metrics.queue);
  const updater = recordMetric(status.metrics.updater);
  const services = recordMetric(status.metrics.services);
  const pullRequests = Array.isArray(status.metrics.pull_requests) ? status.metrics.pull_requests.length : 0;
  const alerts = Array.isArray(status.metrics.alerts) ? status.metrics.alerts.length : 0;
  return [
    {
      label: "Queue",
      value:
        queue === null
          ? "not reported"
          : Object.entries(queue)
              .map(([key, value]) => `${key} ${String(value)}`)
              .join(" · "),
    },
    { label: "Workers", value: String(status.metrics.workers ?? "not reported") },
    { label: "Pull requests", value: String(pullRequests) },
    { label: "Image", value: typeof status.metrics.image === "string" ? status.metrics.image : "not reported" },
    { label: "Updater", value: updater === null ? "not reported" : String(updater.state ?? "unknown") },
    { label: "Alerts", value: String(alerts) },
    {
      label: "PAT",
      value:
        status.metrics.pat_valid === true ? "valid" : status.metrics.pat_valid === false ? "invalid" : "not reported",
    },
    {
      label: "Services",
      value:
        services === null
          ? "not reported"
          : Object.entries(services)
              .map(([key, value]) => `${key}: ${String(value)}`)
              .join(" · "),
    },
  ];
}

function recordMetric(value: unknown): Readonly<Record<string, unknown>> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : null;
}

/** Maps one controller metric value onto the check state. A missing value is `pending`. */
export function checkState(value: unknown): SandboxCheckState {
  if (value === "ok") {
    return "done";
  }
  if (value === "degraded") {
    return "attention";
  }
  if (value === "error") {
    return "blocked";
  }
  return "pending";
}
