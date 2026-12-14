import type { SandboxLlmHub } from "../../shared/dto/sandbox-llm-hub";

export const LLM_HUB_PORT_VARIABLE = "ORCH_SANDBOX_HUB_PORT";
const DEFAULT_PORT = 6742;
const TIMEOUT_MS = 3_000;
const LAUNCHD_LABEL = "com.barnuri.agent-sandbox";
const SYSTEMD_UNIT = "agent-sandbox.service";

export interface LlmHubProbeOptions {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly platform?: NodeJS.Platform;
  readonly uid?: () => number;
  readonly fetch?: typeof fetch;
}

/** The command that restarts the agent-sandbox autostart, which owns the 127.0.0.1:6742 forward. */
export function restartCommand(platform: NodeJS.Platform, uid: number): string {
  if (platform === "darwin") return `launchctl kickstart -k gui/${uid}/${LAUNCHD_LABEL}`;
  if (platform === "linux") return `systemctl --user restart ${SYSTEMD_UNIT}`;
  return "bun scripts/windows/service.ts restart (in the agent-sandbox checkout)";
}

/** Asks the loopback forward of the in-cluster llm-hub whether its UI and model list answer. Never throws. */
export class LlmHubProbe {
  private readonly env: Readonly<Record<string, string | undefined>>;
  private readonly platform: NodeJS.Platform;
  private readonly uid: () => number;
  private readonly request: typeof fetch;

  constructor(options: LlmHubProbeOptions = {}) {
    this.env = options.env ?? process.env;
    this.platform = options.platform ?? process.platform;
    this.uid = options.uid ?? (() => process.getuid?.() ?? 0);
    this.request = options.fetch ?? fetch;
  }

  url(): string {
    const port = Number(this.env[LLM_HUB_PORT_VARIABLE]);
    return `http://127.0.0.1:${Number.isInteger(port) && port > 0 ? port : DEFAULT_PORT}`;
  }

  async probe(): Promise<SandboxLlmHub> {
    const url = this.url();
    let page: Response;
    try {
      page = await this.request(`${url}/`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (error: unknown) {
      return this.down(url, isRefused(error));
    }
    if (page.status >= 500) return this.down(url, false);
    const type = page.headers.get("content-type") ?? "";
    if (page.status !== 200 || !type.includes("text/html")) {
      return { state: "ui_disabled", url, models: null, message: "The llm-hub answers but serves no web UI. Set LLM_HUB_HEADLESS=false on the hub.", fix: "" };
    }
    return { state: "ready", url, models: await this.models(url), message: "", fix: "" };
  }

  private down(url: string, refused: boolean): SandboxLlmHub {
    const fix = restartCommand(this.platform, this.uid());
    return refused
      ? { state: "forward_down", url, models: null, message: `Nothing listens on ${url}. The port-forward to the hub is not running.`, fix }
      : { state: "cluster_down", url, models: null, message: `${url} is forwarded but the hub in the cluster does not answer. The cluster or the hub pod is down.`, fix };
  }

  private async models(url: string): Promise<number | null> {
    try {
      const res = await this.request(`${url}/v1/models`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!res.ok) return null;
      const body = (await res.json()) as { data?: unknown };
      return Array.isArray(body.data) ? body.data.length : null;
    } catch {
      return null;
    }
  }
}

function isRefused(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code ?? "";
  return code === "ConnectionRefused" || code === "ECONNREFUSED";
}
