import type { StackPlan, UpdateStatus } from "../../../shared/dto/sandbox-update";
import type { BuildCommit, BuildInfo } from "../../../shared/types/build-info";
import { isSandboxHostId, SANDBOX_HOST_LABEL, SANDBOX_UPDATE_REASON } from "../../../shared/sandbox-host";
import type { ApiResult } from "../../api/result";

export type HostState = "current" | "behind" | "failed" | "no-deploy" | "unreachable" | "no-access";

export interface HostStatus {
  state: HostState;
  label: string;
  /** What the user must know when the state is not a plain build state (unreachable, no access). */
  message: string | null;
}

const FORBIDDEN = new Set([401, 403]);

/** The state of one host from its `GET /api/build` result. A failed deploy outranks "behind", which outranks "current". */
export function hostStatus(result: ApiResult<BuildInfo>, hostId?: string): HostStatus {
  if (result.kind === "ok" && hostId !== undefined && isSandboxHostId(hostId)) {
    return { state: "current", label: "Updates with the sandbox image", message: null };
  }
  if (result.kind === "ok") return buildStatus(result.body);
  if (result.kind === "error" && FORBIDDEN.has(result.status)) {
    return { state: "no-access", label: "No permission", message: result.body?.error ?? "This host refused the dashboard's token. Check the host registration." };
  }
  if (result.kind === "error") {
    return { state: "unreachable", label: "Unreachable", message: result.body?.error ?? `The host answered HTTP ${result.status}.` };
  }
  if (result.kind === "invalid") {
    return { state: "unreachable", label: "Unreachable", message: "The host answered, but not with a build state this dashboard understands. Its orch server may be too old." };
  }
  return { state: "unreachable", label: "Unreachable", message: "The host did not answer. Check that its orch server is running and reachable." };
}

function buildStatus(build: BuildInfo): HostStatus {
  const deploy = build.deploy;
  if (deploy === null) return { state: "no-deploy", label: "No deploy yet", message: null };
  if (deploy.failed !== null) return { state: "failed", label: "Deploy failed", message: deploy.failed };
  if ((deploy.behind ?? 0) > 0) return { state: "behind", label: "Behind", message: null };
  return { state: "current", label: "Up to date", message: null };
}

/** The running server started on other code than the one last deployed: a restart picks up the deployed code. */
export function restartNeeded(build: BuildInfo): boolean {
  const deployed = build.deploy?.sha ?? null;
  return deployed !== null && build.boot_head !== null && build.boot_head !== deployed;
}

/** The rail dot: any host that is behind master or whose last deploy failed. Unreachable hosts do not count. */
export function needsAttention(states: readonly HostState[]): boolean {
  return states.some((s) => s === "behind" || s === "failed");
}

export function busyWarning(build: BuildInfo): string | null {
  const { chats_streaming: chats, runs_running: runs } = build.busy;
  if (chats === 0 && runs === 0) return null;
  const parts: string[] = [];
  if (chats > 0) parts.push(`${chats} ${chats === 1 ? "chat is" : "chats are"} streaming a reply. An update restarts the server and cuts them.`);
  if (runs > 0) parts.push(`${runs} run ${runs === 1 ? "node is" : "nodes are"} running. Agents run outside the server, so they keep going.`);
  return parts.join(" ");
}

export function commitUrl(repoUrl: string | null, sha: string): string | null {
  return repoUrl === null ? null : `${repoUrl}/commit/${sha}`;
}

/** Commits shown behind master: the deployed sha's missing list, newest first. */
export function behindCommits(build: BuildInfo): BuildCommit[] {
  return build.deploy?.missing ?? [];
}

const DEPLOY_COMMAND = "bun scripts/deploy.ts";

/** The command that lets git read the host's checkout, when the host's git refused it for its owner; else null. Works for older hosts that print only the refusal. */
export function gitRefusalFix(error: string | null): string | null {
  if (error === null || !/dubious ownership/i.test(error)) return null;
  const path = /repository at '([^']+)'/.exec(error)?.[1];
  return path === undefined ? "git config --global --add safe.directory '*'" : `git config --global --add safe.directory "${path.replaceAll("\\", "/")}"`;
}

/** The host has no deploy checkout and its server can create one (the first deploy, from its running checkout). */
export function canSetUp(build: BuildInfo): boolean {
  return build.deploy === null && build.update.setup === true && build.update.available;
}

/** The button text: the one-time setup, or the normal update. */
export function updateLabel(build: BuildInfo | null, normal: string): string {
  return build !== null && canSetUp(build) ? "Set up updates" : normal;
}

/** The exact command to run on the host by hand when the dashboard cannot start the update, else null. */
export function manualCommand(build: BuildInfo): string | null {
  if (canSetUp(build) || build.deploy !== null) return null;
  return build.update.command ?? DEPLOY_COMMAND;
}

export function confirmBody(hostName: string, build: BuildInfo | null): string {
  const busy = build === null ? null : busyWarning(build);
  if (build !== null && canSetUp(build)) {
    const setup = `${hostName} has no deploy checkout yet. Set up updates runs \`${DEPLOY_COMMAND}\` once on it: it adds a deploy checkout beside its orch home, checks the GitHub checks of origin/master, deploys it and restarts the server.`;
    return busy === null ? setup : `${setup} ${busy}`;
  }
  const base = `${hostName} fetches origin/master, checks the GitHub checks of the newest commit, and deploys it. The page reloads when the new build is live.`;
  return busy === null ? base : `${base} ${busy}`;
}

const CHECKS_FAILED = "GitHub checks failed: ";

/** The failing checks (for example `CI=failure`) when the last deploy failed only on the GitHub gate, else null. */
export function failingChecks(failed: string | null | undefined): string | null {
  if (failed == null || !failed.startsWith(CHECKS_FAILED)) return null;
  const detail = failed.slice(CHECKS_FAILED.length).trim();
  return detail === "" ? null : detail;
}

/** The confirm text when the owner skips the GitHub checks: names the failing check and the risk. */
export function skipChecksConfirmBody(hostName: string, failing: string): string {
  return `The GitHub checks failed: ${failing}. ${hostName} will deploy this commit anyway. It still runs the local typecheck and tests, but a defect that only the failing check finds will go live, and the history records "checks skipped by the owner".`;
}

/** Why Update is off for an Agent Sandbox host (it updates with the sandbox image, not by deploy), or null for every other host. */
export function sandboxUpdateBlock(hostId: string): string | null {
  return isSandboxHostId(hostId) ? `This host runs ${SANDBOX_HOST_LABEL}. ${SANDBOX_UPDATE_REASON}` : null;
}

/** Why the sandbox Update button is off, or null when it can start. `status` is the host's update status, `unsupported` is true when the remote answered 404. */
export function sandboxPressBlock(status: UpdateStatus | null, unsupported: boolean, hostName: string): string | null {
  if (unsupported) return `The orch server on ${hostName} is older than this feature. Update the orch of its host first with Update orch below, then reload this page.`;
  if (status === null) return "Waiting for the host.";
  if (status.state === "running") return "An update is already running.";
  if (status.plan === null) return status.planError ?? "The update plan could not be read.";
  if (status.plan.imagesVerified === false) return "Mutable or unverified images block the update.";
  if (status.plan.healthy === false) return "The current stack is unhealthy. Repair it before updating.";
  if (status.plan.toBuild.length === 0 && (status.plan.drift?.length ?? 0) === 0) return "Every image, chart and value already matches master.";
  return null;
}

/** The confirm text: what is rebuilt and the running tasks it will cut. */
export function sandboxConfirmBody(plan: StackPlan): string {
  const names = plan.rows.filter((r) => plan.toBuild.includes(r.id)).map((r) => r.label).join(", ");
  const base = `This rebuilds ${names} from origin/master with verified immutable sha tags, reconciles the merged chart and values, loads local builds into minikube when a registry image is unavailable, and waits for rollout health. A failed rollout is rolled back.`;
  if (plan.runningTasks.length === 0) return base;
  return `${base} ${plan.runningTasks.length} ${plan.runningTasks.length === 1 ? "task is" : "tasks are"} running and will be cut: ${plan.runningTasks.map((t) => t.name).join(", ")}.`;
}

/** The table cells of an Agent Sandbox row: version summary, commits behind, state text, from the stack update status. */
export function sandboxRowSummary(status: UpdateStatus | null): { version: string; behind: string; state: string } {
  if (status === null) return { version: "—", behind: "—", state: "Checking…" };
  if (status.state === "running") return { version: "—", behind: "—", state: "Updating…" };
  const rows = status.plan?.rows ?? [];
  if (rows.length === 0) return { version: "—", behind: "—", state: status.planError === null ? "Updates with the sandbox image" : "Cannot read the images" };
  const behindRows = rows.filter((row) => row.state !== "current");
  const missing = rows.reduce((sum, row) => sum + row.missingTotal, 0);
  const state = behindRows.length === 0 ? "All images current" : `${behindRows.length} of ${rows.length} images behind: ${behindRows.map((row) => row.id).join(", ")}`;
  return { version: `${rows.length} images`, behind: String(missing), state };
}
