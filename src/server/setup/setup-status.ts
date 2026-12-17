import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SETUP_ITEMS, type SetupItem, type SetupItemState, type SetupItemStatus } from "../../shared/setup-items";
import { resolveSecretsDir, SecretsDirectory } from "../sandbox/free-keys/secrets-directory";
import { forwardToDispatcher } from "../sandbox/proxy";

/** Login results the server records when a login Job ends: `<home>/setup-logins.json`, `{ <id>: { ok, at } }`. Never a token. */
export const LOGINS_FILE = "setup-logins.json";
const PC_FRESH_MS = 15 * 60_000;

export interface SetupProbe {
  /** Exit code and output of a short command, or null when it cannot run. */
  run(argv: readonly string[]): Promise<{ code: number; out: string } | null>;
  now(): number;
}

export const bunProbe: SetupProbe = {
  async run(argv) {
    try {
      const p = Bun.spawn([...argv], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
      const timer = setTimeout(() => p.kill(), 8_000);
      const [out] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
      const code = await p.exited;
      clearTimeout(timer);
      return { code, out };
    } catch {
      return null;
    }
  },
  now: () => Date.now(),
};

function readJson(file: string): Record<string, unknown> {
  try {
    return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Records whether a login (or the Jules key) is in place. Only a boolean and a time are written. */
export function recordLogin(home: string, id: string, ok: boolean, at: number = Date.now()): void {
  const file = join(home, LOGINS_FILE);
  const data = readJson(file);
  data[id] = { ok, at: new Date(at).toISOString() };
  mkdirSync(home, { recursive: true });
  writeFileSync(`${file}.tmp`, JSON.stringify(data, null, 2), { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}

async function stateOf(item: SetupItem, home: string, secrets: SecretsDirectory, probe: SetupProbe, volume: Record<string, boolean> | null): Promise<{ status: SetupItemStatus; detail: string }> {
  if (item.kind === "key" && item.secretFile !== undefined) {
    const value = secrets.read(item.secretFile);
    return value !== null && value !== "" ? { status: "ok", detail: "Key saved on this host." } : { status: "missing", detail: "No key saved on this host." };
  }
  if (item.kind === "login" && item.harness !== undefined && volume?.[item.harness] === true) {
    return { status: "ok", detail: "Signed in: the sandbox harness-logins volume holds this login." };
  }
  if (item.kind === "key" || item.kind === "login") {
    const entry = readJson(join(home, LOGINS_FILE))[item.id] as { ok?: unknown; at?: unknown } | undefined;
    if (entry === undefined) return { status: "missing", detail: item.kind === "key" ? "No key saved from this dashboard yet." : "Not signed in from this dashboard yet." };
    return entry.ok === true ? { status: "ok", detail: `Signed in (checked ${String(entry.at ?? "")}).` } : { status: "missing", detail: `Not signed in (checked ${String(entry.at ?? "")}).` };
  }
  if (item.id === "minikube") {
    const res = await probe.run(["minikube", "status", "--format", "{{.Host}} {{.Kubelet}} {{.APIServer}}"]);
    if (res === null) return { status: "unknown", detail: "minikube is not installed on this host." };
    const running = /^Running Running Running/.test(res.out.trim());
    return running ? { status: "ok", detail: "minikube host, kubelet and API server run." } : { status: "missing", detail: `minikube is not running (${res.out.trim().slice(0, 80) || `exit ${res.code}`}).` };
  }
  if (item.id === "pc-sandbox") {
    const seen = readJson(join(home, "hosts-sandbox-last-seen.json"));
    const last = Math.max(0, ...Object.entries(seen).filter(([k, v]) => k.startsWith("windows-pc") && typeof v === "number").map(([, v]) => v as number));
    if (last === 0) return { status: "unknown", detail: "The PC sandbox was never seen from this host." };
    return probe.now() - last < PC_FRESH_MS ? { status: "ok", detail: "The PC sandbox answered in the last 15 minutes." } : { status: "missing", detail: `The PC sandbox last answered ${new Date(last).toISOString()}.` };
  }
  return { status: "unknown", detail: "No check for this item." };
}

/** The status of every setup item. Never reads out a value: a key counts only by presence. */
export async function readSetupStates(home: string, probe: SetupProbe = bunProbe, secretsDir: string = resolveSecretsDir(), volumeLogins: () => Promise<Record<string, boolean> | null> = () => dispatcherLogins(home)): Promise<SetupItemState[]> {
  const secrets = new SecretsDirectory(secretsDir);
  const at = new Date(probe.now()).toISOString();
  const volume = await volumeLogins().catch(() => null);
  return Promise.all(SETUP_ITEMS.map(async (item) => ({ id: item.id, ...(await stateOf(item, home, secrets, probe, volume)), checked_at: at })));
}

/**
 * Asks the dispatcher which logins the harness-logins volume holds (`GET /waiting/login-status`, booleans only).
 * Null when the dispatcher does not answer within 3 s: the caller then falls back to the ledger.
 */
export async function dispatcherLogins(home: string, fetcher?: typeof fetch): Promise<Record<string, boolean> | null> {
  try {
    const res = await forwardToDispatcher({ home, method: "GET", path: "/waiting/login-status", signal: AbortSignal.timeout(3_000), ...(fetcher === undefined ? {} : { fetcher }) });
    if (!res.ok) return null;
    const body = (await res.json()) as { logins?: Record<string, unknown> };
    if (body.logins === undefined || typeof body.logins !== "object") return null;
    return Object.fromEntries(Object.entries(body.logins).map(([k, v]) => [k, v === true]));
  } catch {
    return null;
  }
}
