import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { setupItemById, type SetupItem } from "../../shared/setup-items";

/**
 * Starts the agent-sandbox credential agent (`src/credentials/cli.ts`) on this host and reads its run files.
 * The agent opens a visible browser on this host, signs in with the owner's stored GitHub or Gmail account,
 * and hands a found key to this service, which publishes it through the card's normal save path.
 * Nothing here returns or logs a key: a run JSON holds no value and the handoff file is deleted after publish.
 */
export const CredentialRunSchema = z.object({
  id: z.string(),
  provider: z.string(),
  status: z.enum(["running", "needs-you", "done", "failed"]),
  step: z.string(),
  need: z.object({ kind: z.string(), prompt: z.string(), input: z.boolean() }).nullable(),
  saved: z.string().nullable(),
  error: z.string().nullable(),
  started_at: z.string(),
  updated_at: z.string(),
});
export type CredentialRun = z.infer<typeof CredentialRunSchema>;

/** Card ids the agent has a recipe for (agent-sandbox `src/credentials/recipes.ts`). */
export const AGENT_PROVIDERS = ["openrouter", "zai", "nvidia", "artificial-analysis", "jules", "kiro", "devin", "cursor", "copilot", "cline"] as const;

export interface Spawner {
  /** Starts a detached child. Resolves with the exit code when it ends. */
  spawn(argv: readonly string[], env: Record<string, string>, cwd: string): { exited: Promise<number> };
  /** Runs a short command and returns stdout. */
  output(argv: readonly string[], env: Record<string, string>, cwd: string): Promise<string>;
}

export const bunSpawner: Spawner = {
  spawn(argv, env, cwd) {
    const p = Bun.spawn([...argv], { cwd, env: { ...process.env, ...env }, stdin: "ignore", stdout: "ignore", stderr: "ignore" });
    return { exited: p.exited };
  },
  async output(argv, env, cwd) {
    const p = Bun.spawn([...argv], { cwd, env: { ...process.env, ...env }, stdin: "ignore", stdout: "pipe", stderr: "ignore" });
    const timer = setTimeout(() => p.kill(), 15_000);
    const out = await new Response(p.stdout).text();
    await p.exited;
    clearTimeout(timer);
    return out;
  },
};

export interface CredentialAgentOptions {
  /** agent-sandbox checkout (the installer dir). */
  readonly repoDir: () => string;
  readonly home: string;
  /** Publishes a found key through the card's save path (free keys, ranking, Jules). */
  readonly publish: (item: SetupItem, key: string) => Promise<void>;
  /** Records a finished login for a login card. */
  readonly recordLogin: (id: string, ok: boolean) => void;
  readonly spawner?: Spawner;
  readonly stateDir?: string;
  readonly now?: () => number;
}

export class UnknownProviderError extends Error {}
export class RunBusyError extends Error {}
export class NotWaitingError extends Error {}
export class NoCheckoutError extends Error {}

const AUTO_FILE = "cred-agent-auto.json";
const AUTO_EVERY_MS = 30 * 60_000;

export class CredentialAgentService {
  private readonly spawner: Spawner;
  private readonly stateDir: string;
  private readonly active = new Map<string, string>();
  private lastAuto = 0;

  constructor(private readonly o: CredentialAgentOptions) {
    this.spawner = o.spawner ?? bunSpawner;
    this.stateDir = o.stateDir ?? process.env["AGENT_SANDBOX_CRED_STATE"]?.trim() ?? join(homedir(), ".agent-sandbox", "credentials");
  }

  private now(): number { return (this.o.now ?? Date.now)(); }
  private handoffDir(): string { return join(this.stateDir, "handoff"); }

  private cli(): { argv: string[]; cwd: string } {
    const dir = this.o.repoDir();
    const cli = join(dir, "src", "credentials", "cli.ts");
    if (!existsSync(cli)) throw new NoCheckoutError(`The agent-sandbox checkout ${dir} has no src/credentials/cli.ts. Pull master there.`);
    return { argv: [process.execPath, cli], cwd: dir };
  }

  private env(): Record<string, string> {
    return { AGENT_SANDBOX_CRED_STATE: this.stateDir, AGENT_SANDBOX_CRED_HANDOFF: this.handoffDir() };
  }

  /** Starts one run. `url` and `code` come from a device login Job (copilot, kiro, cursor). */
  start(id: string, device: { url?: string; code?: string } = {}): CredentialRun {
    const item = setupItemById(id);
    if (item === undefined || !(AGENT_PROVIDERS as readonly string[]).includes(id)) throw new UnknownProviderError(`no credential recipe for ${id}`);
    const current = this.active.get(id);
    if (current !== undefined) { const r = this.get(current); if (r !== null && (r.status === "running" || r.status === "needs-you")) throw new RunBusyError(`a run for ${id} is already active`); }
    const { argv, cwd } = this.cli();
    const runId = `${id}-${this.now().toString(36)}`;
    const args = [...argv, "get-key", id, "--run", runId];
    if (device.url !== undefined && /^https:\/\/[^\s]+$/.test(device.url)) args.push("--url", device.url);
    if (device.code !== undefined && /^[A-Z0-9-]{4,12}$/.test(device.code)) args.push("--code", device.code);
    const at = new Date(this.now()).toISOString();
    const run: CredentialRun = { id: runId, provider: id, status: "running", step: "starting the browser", need: null, saved: null, error: null, started_at: at, updated_at: at };
    mkdirSync(join(this.stateDir, "runs"), { recursive: true });
    writeFileSync(join(this.stateDir, "runs", `${runId}.json`), JSON.stringify(run, null, 2), { mode: 0o600 });
    this.active.set(id, runId);
    const child = this.spawner.spawn(args, this.env(), cwd);
    void child.exited.then(() => this.finish(item, runId)).catch(() => undefined);
    return run;
  }

  /** Publishes a handed-off key and records the card. Deletes the handoff file in every case. */
  async finish(item: SetupItem, runId: string): Promise<void> {
    const run = this.get(runId);
    const file = join(this.handoffDir(), `${item.id}.key`);
    try {
      if (run?.status === "done") {
        if (existsSync(file)) await this.o.publish(item, readFileSync(file, "utf8").trim());
        if (item.kind === "login" || item.save === "jules-key") this.o.recordLogin(item.id, true);
      } else if (run !== null && run.status === "running") {
        this.write({ ...run, status: "failed", error: "the agent stopped before it finished" });
      }
    } catch (err) {
      if (run !== null) this.write({ ...run, status: "failed", error: `could not save the key: ${err instanceof Error ? err.message.slice(0, 120) : "error"}` });
    } finally {
      rmSync(file, { force: true });
    }
  }

  private write(run: CredentialRun): void {
    writeFileSync(join(this.stateDir, "runs", `${run.id}.json`), JSON.stringify({ ...run, updated_at: new Date(this.now()).toISOString() }, null, 2), { mode: 0o600 });
  }

  get(runId: string): CredentialRun | null {
    if (!/^[a-z0-9-]+$/.test(runId)) return null;
    const file = join(this.stateDir, "runs", `${runId}.json`);
    try { return existsSync(file) ? CredentialRunSchema.parse(JSON.parse(readFileSync(file, "utf8"))) : null; } catch { return null; }
  }

  /** The newest run per provider. */
  latest(): CredentialRun[] {
    const dir = join(this.stateDir, "runs");
    if (!existsSync(dir)) return [];
    const runs = readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => this.get(f.slice(0, -5))).filter((r): r is CredentialRun => r !== null);
    const by = new Map<string, CredentialRun>();
    for (const r of runs.sort((a, b) => a.started_at.localeCompare(b.started_at))) by.set(r.provider, r);
    return [...by.values()];
  }

  /** The owner's answer (OTP, device code), or "" for "I finished by hand". Never stored past one read. */
  answer(runId: string, value: string): void {
    const run = this.get(runId);
    if (run === null || run.status !== "needs-you") throw new NotWaitingError("the run is not waiting for you");
    if (value.length > 200) throw new NotWaitingError("answer too long");
    writeFileSync(join(this.stateDir, "runs", `${runId}.answer`), value, { mode: 0o600 });
  }

  /** Login accounts stored in the vault (ids only). */
  async accounts(): Promise<string[]> {
    try {
      const { argv, cwd } = this.cli();
      const out = await this.spawner.output([...argv, "vault", "list"], this.env(), cwd);
      const parsed = z.array(z.object({ id: z.string() })).safeParse(JSON.parse(out));
      return parsed.success ? parsed.data.map((a) => a.id) : [];
    } catch {
      return [];
    }
  }

  autoEnabled(): boolean {
    try { return (JSON.parse(readFileSync(join(this.o.home, AUTO_FILE), "utf8")) as { enabled?: unknown }).enabled === true; } catch { return false; }
  }

  setAuto(enabled: boolean): void {
    mkdirSync(this.o.home, { recursive: true });
    writeFileSync(join(this.o.home, AUTO_FILE), JSON.stringify({ enabled }));
  }

  /**
   * Starts a run for every missing key card whose login account is stored. `login` names the account each
   * recipe uses (github or google). Skips cards with an active run. Returns the started runs.
   */
  async auto(missing: readonly string[], login: Readonly<Record<string, string>>, force = false): Promise<CredentialRun[]> {
    if (!force && this.now() - this.lastAuto < AUTO_EVERY_MS) return [];
    this.lastAuto = this.now();
    const stored = new Set(await this.accounts());
    const started: CredentialRun[] = [];
    for (const id of missing) {
      const item = setupItemById(id);
      const account = login[id];
      if (item?.kind !== "key" || account === undefined || !stored.has(account)) continue;
      const last = this.latest().find((r) => r.provider === id);
      if (!force && last?.status === "failed" && this.now() - Date.parse(last.updated_at) < 6 * 3600_000) continue;
      try { started.push(this.start(id)); } catch { /* busy or no checkout: the card shows the reason on the next read */ }
    }
    return started;
  }
}

/** The login account each recipe uses. Same as agent-sandbox recipes.ts. */
export const RECIPE_LOGIN: Readonly<Record<string, string>> = {
  openrouter: "github", zai: "google", nvidia: "google", "artificial-analysis": "google", jules: "google",
  kiro: "github", devin: "github", cursor: "github", copilot: "github", cline: "github",
};
