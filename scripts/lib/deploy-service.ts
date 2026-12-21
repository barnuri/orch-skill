// The Windows deploy service: a WinSW service that runs `scripts/deploy.ts` every 10 minutes as the owner's own
// account (not SYSTEM, so the user-writable repo never runs with SYSTEM rights). The one privilege it needs is a
// start/stop/query ACE on the orch service, added to that service's DACL. Pure builders here; the CLI is scripts/deploy-service.ts.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export const DEPLOY_SERVICE_ID = "orch-deploy";
export const LEGACY_TASKS = ["mk-orch-deploy", "orch-deploy"];
export const DEFAULT_INTERVAL_MINUTES = 10;
/** SERVICE_START, SERVICE_STOP, SERVICE_QUERY_STATUS, READ_CONTROL: restart and read, nothing else. */
export const RESTART_RIGHTS = "RPWPLCRC";

export interface CycleStatus {
  at: string;
  ok: boolean;
  exit: number;
  reason: string;
  sha: string | null;
  head: string | null;
}

/** The ACE the deploy account gets on the orch service. */
export const restartAce = (sid: string): string => `(A;;${RESTART_RIGHTS};;;${sid})`;

/** Adds the ACE at the front of the DACL; unchanged when it is already there. Throws on a string with no DACL. */
export function grantRestart(sddl: string, sid: string): string {
  const ace = restartAce(sid);
  if (sddl.includes(ace)) return sddl;
  const m = /^D:(?:P|AI|AR|NO_ACCESS_CONTROL)*/.exec(sddl.trim());
  if (!m) throw new Error(`no DACL in security descriptor: ${sddl}`);
  const text = sddl.trim();
  return `${m[0]}${ace}${text.slice(m[0].length)}`;
}

export const revokeRestart = (sddl: string, sid: string): string => sddl.replace(restartAce(sid), "");

export const hasRestartRight = (sddl: string, sid: string): boolean => sddl.includes(restartAce(sid));

/** The SID of `whoami /user /fo csv /nh` output (`"PC\\bar","S-1-5-..."`), or null. */
export const parseWhoamiSid = (csv: string): string | null => /"(S-1-[\d-]+)"/.exec(csv)?.[1] ?? null;

export interface CycleDeps {
  /** Runs one `deploy.ts` pass; returns its exit code and output tail. */
  deploy: () => { code: number; out: string };
  /** The sha deploy.ts recorded in current.json, or null. */
  recorded: () => string | null;
  /** The head the running server reports at /api/build, or null when it does not answer. */
  bootHead: () => Promise<string | null>;
  now: () => Date;
}

/**
 * One deploy cycle. A zero exit is not trusted alone: the head the server booted with must equal the recorded sha.
 * "waiting" outcomes (deploy exits 0 without recording a new sha) still pass as long as boot head equals the recorded sha.
 */
export async function runCycle(d: CycleDeps): Promise<CycleStatus> {
  const r = d.deploy();
  const sha = d.recorded();
  const head = await d.bootHead();
  const at = d.now().toISOString();
  const tail = r.out.trim().split("\n").slice(-3).join(" | ");
  if (r.code !== 0) return { at, ok: false, exit: r.code, reason: `deploy exit ${r.code}: ${tail}`, sha, head };
  if (sha === null || head === null || head !== sha) {
    return { at, ok: false, exit: 1, reason: `deploy exit 0 but boot head ${head ?? "unreachable"} != recorded ${sha ?? "none"}`, sha, head };
  }
  return { at, ok: true, exit: 0, reason: tail, sha, head };
}

export const statusFile = (deployDirectory: string): string => path.join(deployDirectory, "deploy-service.json");

export function writeStatus(deployDirectory: string, s: CycleStatus): void {
  mkdirSync(deployDirectory, { recursive: true });
  writeFileSync(statusFile(deployDirectory), JSON.stringify(s, null, 2) + "\n");
}

export function readStatus(deployDirectory: string): CycleStatus | null {
  const file = statusFile(deployDirectory);
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as CycleStatus;
  } catch {
    return null;
  }
}

/** A cycle that succeeded within two intervals proves the service deploys and restarts for real. */
export function verifiedRecently(s: CycleStatus | null, now: Date, minutes = DEFAULT_INTERVAL_MINUTES): boolean {
  return s !== null && s.ok && now.getTime() - Date.parse(s.at) <= 2 * minutes * 60_000;
}

/** Runs cycles forever, `minutes` apart (measured from the cycle start). `stop` ends the loop between cycles. */
export async function runLoop(cycle: () => Promise<CycleStatus>, onStatus: (s: CycleStatus) => void, minutes: number, sleep: (ms: number) => Promise<void>, stop: () => boolean): Promise<void> {
  while (!stop()) {
    const started = Date.now();
    onStatus(await cycle());
    await sleep(Math.max(1000, minutes * 60_000 - (Date.now() - started)));
  }
}
