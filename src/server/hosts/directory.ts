import { TRACE_HEADER, traceId, hop } from "../http/sandbox-trace";
import { HostNotFoundError, type HostRegistry } from "../../../skills/orch/core/state/hosts.ts";
import {
  SANDBOX_HOST_ID,
  SANDBOX_HOST_LABEL,
  SANDBOX_HOST_NAME,
  SANDBOX_HOST_SUFFIX,
  isSandboxHostId,
} from "../../shared/sandbox-host";
import type { HostRegistration } from "../../shared/types/hosts";
import type { SandboxVisibility } from "../sandbox/sandbox-access";
import { MemoryLastSeen, type SandboxLastSeen } from "./sandbox-last-seen";
import { builtinSandboxOrigin } from "./target-policy";

interface Sample { readonly present: boolean; readonly at: number }

const DISCOVERY_TTL_MS = 20_000;
const LOCAL_PROBE_TTL_MS = 30_000;
const LOCAL_PROBE_TIMEOUT_MS = 2_000;
/** A host that answered once stays listed this long after it stops (a helm update restarts the in-cluster orch). */
export const SANDBOX_GRACE_MS = 30 * 60_000;
const BUILT_AT = new Date().toISOString();

/** Asks a registered host whether it has its own built-in Agent Sandbox host that answers. Null: no. */
export type RemoteSandboxProbe = (host: HostRegistration, token: string) => Promise<boolean>;

/** Asks the in-cluster orch of this PC whether it answers. */
export type LocalSandboxProbe = () => Promise<boolean>;

export async function probeLocalSandbox(): Promise<boolean> {
  const finish = hop("loopback-health");
  try {
    const response = await fetch(`${builtinSandboxOrigin()}/api/health`, { headers: { [TRACE_HEADER]: traceId() }, redirect: "error", signal: AbortSignal.timeout(LOCAL_PROBE_TIMEOUT_MS) });
    const ok = response.ok && (await response.json().catch(() => null) as { ok?: boolean } | null)?.ok === true;
    finish(response.status, !response.ok ? "http" : ok ? "ok" : "invalid");
    return ok;
  } catch (err) {
    finish(null, err instanceof Error && err.name === "TimeoutError" ? "timeout" : "error");
    return false;
  }
}

/** Is the sandbox stack updater of this PC running? */
export type LocalUpdatingProbe = () => Promise<boolean>;

/** Is the sandbox stack updater of a registered host running? */
export type RemoteUpdatingProbe = (host: HostRegistration, token: string) => Promise<boolean>;

export interface HostDirectoryOptions {
  readonly lastSeen?: SandboxLastSeen;
  readonly localUpdating?: LocalUpdatingProbe;
  readonly remoteUpdating?: RemoteUpdatingProbe;
  readonly graceMs?: number;
}

/** Where one host id leads: the registration used for the target policy, its token, and a path prefix on that host. */
export interface HostRoute {
  readonly id: string;
  readonly host: HostRegistration;
  /** Bearer token to send, or null when the host needs none. */
  readonly token: string | null;
  /** Prepended to the request path: the second hop of a remote host's own sandbox. */
  readonly pathPrefix: string;
  /** The path of the health check on this route. */
  readonly healthPath: string;
}

/** Registered hosts, plus the built-in Agent Sandbox hosts the server adds itself. */
export class HostDirectory {
  private readonly found = new Map<string, Sample>();
  private readonly lastSeen: SandboxLastSeen;
  private localProbe: Sample | null = null;

  constructor(
    private readonly registry: HostRegistry,
    private readonly access: SandboxVisibility | undefined,
    private readonly probeRemote: RemoteSandboxProbe,
    private readonly now: () => number = Date.now,
    private readonly probeLocal: LocalSandboxProbe = probeLocalSandbox,
    private readonly options: HostDirectoryOptions = {},
  ) {
    this.lastSeen = options.lastSeen ?? new MemoryLastSeen();
  }

  /**
   * "This PC - Agent Sandbox" comes first (the switcher draws "This PC" above it), then each registered host followed
   * by its own "<host> - Agent Sandbox". Built-in ones only for the owner, and only while the sandbox orch answers.
   * The local answer is cached for 30 s, `fresh` (the switcher opening) probes again.
   */
  async list(fresh = false): Promise<HostRegistration[]> {
    const registered = this.registry.list();
    const entries: HostRegistration[] = [];
    // Local probe, owner check and every remote probe run together, so the slowest one sets the time, not their sum.
    const [localAnswers, owner] = await Promise.all([this.localSandboxAnswers(fresh), this.isOwner()]);
    const remote = await Promise.all(registered.map(async (host) => (owner ? this.remoteEntry(host) : null)));
    const localEntry = owner ? await this.sticky(SANDBOX_HOST_ID, localAnswers, () => this.localUpdating(), this.local()) : null;
    if (localEntry !== null) entries.push(localEntry);
    registered.forEach((host, index) => {
      entries.push(host);
      const sandbox = remote[index];
      if (sandbox !== null && sandbox !== undefined) entries.push(sandbox);
    });
    return entries;
  }

  /** Throws HostNotFoundError for an id that does not exist, or a built-in host this viewer must not see. */
  async route(id: string): Promise<HostRoute> {
    if (id === SANDBOX_HOST_ID) {
      if (!(await this.isOwner())) throw new HostNotFoundError(`host ${id} not found`);
      return { id, host: this.local(), token: null, pathPrefix: "", healthPath: "/api/health" };
    }
    if (id.endsWith(SANDBOX_HOST_SUFFIX)) {
      const parentId = id.slice(0, -SANDBOX_HOST_SUFFIX.length);
      if (!(await this.isOwner())) throw new HostNotFoundError(`host ${id} not found`);
      const parent = this.registry.get(parentId);
      const prefix = `/api/remote/${SANDBOX_HOST_ID}`;
      return { id, host: parent, token: this.registry.token(parentId), pathPrefix: prefix, healthPath: `${prefix}/api/health` };
    }
    return { id, host: this.registry.get(id), token: this.registry.token(id), pathPrefix: "", healthPath: "/api/health" };
  }

  private async remoteEntry(host: HostRegistration): Promise<HostRegistration | null> {
    if (isSandboxHostId(host.id)) return null;
    const derived = this.derived(host);
    return this.sticky(derived.id, await this.hasSandbox(host), () => this.remoteUpdating(host), derived);
  }

  /**
   * The entry of a sandbox host. It answers: `up`, and the time is remembered. It does not: a host seen within the grace stays as
   * `not_answering`, and while the stack updater runs it stays as `updating` for as long as the update runs. Never seen: no entry.
   */
  private async sticky(id: string, sample: Sample, updating: () => Promise<boolean>, entry: HostRegistration): Promise<HostRegistration | null> {
    const now = this.now();
    if (sample.present) {
      const seen = this.lastSeen.get(id);
      if (seen === null || seen < sample.at) this.lastSeen.set(id, sample.at);
      return { ...entry, sandbox_state: "up", last_seen_at: new Date(sample.at).toISOString() };
    }
    const seen = this.lastSeen.get(id);
    if (seen === null) return null;
    const isUpdating = await updating();
    if (!isUpdating && now - seen > (this.options.graceMs ?? SANDBOX_GRACE_MS)) return null;
    return { ...entry, sandbox_state: isUpdating ? "updating" : "not_answering", last_seen_at: new Date(seen).toISOString() };
  }

  private async localUpdating(): Promise<boolean> {
    try {
      return (await this.options.localUpdating?.()) === true;
    } catch {
      return false;
    }
  }

  private async remoteUpdating(host: HostRegistration): Promise<boolean> {
    try {
      return (await this.options.remoteUpdating?.(host, this.registry.token(host.id))) === true;
    } catch {
      return false;
    }
  }

  private async localSandboxAnswers(fresh: boolean): Promise<Sample> {
    if (!(await this.isOwner())) return { present: false, at: this.now() };
    if (!fresh && this.localProbe && this.now() - this.localProbe.at < LOCAL_PROBE_TTL_MS) {
      return this.cached(SANDBOX_HOST_ID, this.localProbe);
    }
    let present = false;
    try {
      present = await this.probeLocal();
    } catch {
      present = false;
    }
    this.localProbe = { present, at: this.now() };
    return this.localProbe;
  }

  private isOwner(): Promise<boolean> {
    return this.access === undefined ? Promise.resolve(false) : this.access.owner();
  }

  private local(): HostRegistration {
    return {
      id: SANDBOX_HOST_ID,
      name: `This PC - ${SANDBOX_HOST_NAME}`,
      url: builtinSandboxOrigin(),
      token_file: "",
      added_at: BUILT_AT,
      allow_lan: false,
      builtin: true,
      label: SANDBOX_HOST_LABEL,
    };
  }

  private derived(parent: HostRegistration): HostRegistration {
    return {
      id: `${parent.id}${SANDBOX_HOST_SUFFIX}`,
      name: `${parent.name} - ${SANDBOX_HOST_NAME}`,
      url: parent.url,
      token_file: "",
      added_at: parent.added_at,
      allow_lan: false,
      builtin: true,
      label: `${SANDBOX_HOST_LABEL} on ${parent.name}`,
      via: parent.id,
    };
  }

  private cached(id: string, sample: Sample): Sample {
    hop("discovery-cache", id)(null, sample.present ? "positive" : "negative", this.now() - sample.at);
    return sample;
  }

  private async hasSandbox(parent: HostRegistration): Promise<Sample> {
    const cached = this.found.get(parent.id);
    if (cached !== undefined && this.now() - cached.at < DISCOVERY_TTL_MS) return this.cached(parent.id, cached);
    let present = false;
    try {
      present = await this.probeRemote(parent, this.registry.token(parent.id));
    } catch {
      present = false;
    }
    const sample = { present, at: this.now() };
    this.found.set(parent.id, sample);
    return sample;
  }
}
