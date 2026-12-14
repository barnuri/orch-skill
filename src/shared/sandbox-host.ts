/** The orch that runs inside the agent-sandbox cluster, shown as a built-in host. Bun-free: the web imports it too. */
export const SANDBOX_HOST_ID = "agent-sandbox";
export const SANDBOX_HOST_NAME = "Agent Sandbox";
export const SANDBOX_HOST_PORT = 6743;
export const SANDBOX_HOST_URL = `http://127.0.0.1:${SANDBOX_HOST_PORT}`;
export const SANDBOX_HOST_LABEL = "inside the sandbox cluster";
/** A remote host's own sandbox host is listed as `<remote id>--agent-sandbox`. */
export const SANDBOX_HOST_SUFFIX = `--${SANDBOX_HOST_ID}`;
export const SANDBOX_UPDATE_REASON = "It updates with the sandbox image (helm upgrade), not by deploy.";
export const SANDBOX_UNREACHABLE_FIX =
  `The sandbox orch did not answer on 127.0.0.1:${SANDBOX_HOST_PORT}. Restart the sandbox autostart (macOS: launchctl kickstart -k gui/$(id -u)/com.barnuri.agent-sandbox), then check that the minikube cluster is running.`;

export function isSandboxHostId(id: string): boolean {
  return id === SANDBOX_HOST_ID || id.endsWith(SANDBOX_HOST_SUFFIX);
}
