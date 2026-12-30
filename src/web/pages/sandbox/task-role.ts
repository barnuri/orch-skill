/** The Any profile role control line of a new Sandbox task. The server validates the value; the body is the only carrier. */
export const TASK_ROLES = ["any-profile", "any-profile-cheapest", "any-profile-efficient"] as const;
export type TaskRole = (typeof TASK_ROLES)[number];
export const DEFAULT_TASK_ROLE: TaskRole = "any-profile";

export const TASK_ROLE_LABELS: Readonly<Record<TaskRole, string>> = {
  "any-profile": "Any profile (best eligible)",
  "any-profile-cheapest": "Any profile · Cheapest",
  "any-profile-efficient": "Any profile · Efficient",
};

export function isTaskRole(value: string): value is TaskRole {
  return (TASK_ROLES as readonly string[]).includes(value);
}

/** The control line, then a blank line, then the user text. Never adds a model pin. */
export function withRoleLine(body: string, role: TaskRole): string {
  if (!isTaskRole(role)) throw new Error(`Unknown task role: ${role}`);
  const line = `sandbox-profile-role: ${role}`;
  return body === "" ? line : `${line}\n\n${body}`;
}

export const ROLE_LINE_MAX = withRoleLine("", "any-profile-efficient").length + 2;

type NoteStep = { readonly kind: string; readonly source?: string | null; readonly model?: string | null; readonly reason?: string | null };
type NoteView = { readonly state: string; readonly reason?: string | null; readonly sources?: readonly NoteStep[] | null };

const NEXT_ACTION: Readonly<Record<string, string>> = {
  queued: "wait for a worker",
  running: "worker is running",
  "waiting-quota": "wait for quota",
  failed: "retry the task",
  rejected: "change the task and create it again",
};

const oneLine = (value: string): string => value.replace(/\s+/g, " ").trim().slice(0, 160);

/**
 * Selected route and next action from the task view (state, sources, reason) only. Never reads event text or logs.
 * A switch or quota wait after the last selection means that choice is stale, so the route is dropped.
 */
export function selectionNote(view: NoteView): string | null {
  const steps = view.sources ?? [];
  const last = steps.at(-1);
  const route = last?.kind === "selected" && last.source ? `${oneLine(last.source)}${last.model ? ` (${oneLine(last.model)})` : ""}` : null;
  const next = Object.hasOwn(NEXT_ACTION, view.state) ? NEXT_ACTION[view.state] : undefined;
  if (route === null && last?.kind !== "waiting-quota" && last?.kind !== "switch") return null;
  const parts: string[] = [];
  if (route !== null) parts.push(`Selected route ${route}`);
  else parts.push(last?.kind === "switch" ? "Switching source" : "Waiting for quota");
  const why = view.reason ?? (route === null ? last?.reason : null);
  if (why) parts.push(`Reason: ${oneLine(why)}`);
  if (next !== undefined) parts.push(`Next action: ${next}`);
  return parts.join(". ");
}
