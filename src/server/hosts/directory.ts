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
import { builtinSandboxOrigin } from "./target-policy";

const DISCOVERY_TTL_MS = 20_000;
const LOCAL_PROBE_TTL_MS = 30_000;
const LOCAL_PROBE_TIMEOUT_MS = 2_000;
const BUILT_AT = new Date().toISOString();

/** Asks a registered host whether it has its own built-in Agent Sandbox host that answers. Null: no. */
export type RemoteSandboxProbe = (host: HostRegistration, token: string) => Promise<boolean>;

/** Asks the in-cluster orch of this PC whether it answers. */
export type LocalSandboxProbe = () => Promise<boolean>;

export async function probeLocalSandbox(): Promise<boolean> {
  try {
    const response = await fetch(`${builtinSandboxOrigin()}/api/health`, { signal: AbortSignal.timeout(LOCAL_PROBE_TIMEOUT_MS) });
    return response.ok;
  } catch {
    return false;
  }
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
  private readonly found = new Map<string, { readonly present: boolean; readonly until: number }>();
  private localProbe: { readonly present: boolean; readonly until: number } | null = null;

  constructor(
    private readonly registry: HostRegistry,
    private readonly access: SandboxVisibility | undefined,
    private readonly probeRemote: RemoteSandboxProbe,
    private readonly now: () => number = Date.now,
    private readonly probeLocal: LocalSandboxProbe = probeLocalSandbox,
  ) {}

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
    const remote = await Promise.all(registered.map(async (host) => (owner && (await this.hasSandbox(host)) ? this.derived(host) : null)));
    if (localAnswers) entries.push(this.local());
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

  private async localSandboxAnswers(fresh: boolean): Promise<boolean> {
    if (!(await this.isOwner())) return false;
    if (!fresh && this.localProbe !== null && this.localProbe.until > this.now()) return this.localProbe.present;
    let present = false;
    try {
      present = await this.probeLocal();
    } catch {
      present = false;
    }
    this.localProbe = { present, until: this.now() + LOCAL_PROBE_TTL_MS };
    return present;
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

  private async hasSandbox(parent: HostRegistration): Promise<boolean> {
    if (isSandboxHostId(parent.id)) return false;
    const cached = this.found.get(parent.id);
    if (cached !== undefined && cached.until > this.now()) return cached.present;
    let present = false;
    try {
      present = await this.probeRemote(parent, this.registry.token(parent.id));
    } catch {
      present = false;
    }
    this.found.set(parent.id, { present, until: this.now() + DISCOVERY_TTL_MS });
    return present;
  }
}
