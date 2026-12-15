import { COPILOT_STATUS_PREFIX } from "../../shared/copilot/copilot-status";

/** The login volume directory the worker mounts read-only at `/home/agent/.config/copilot`. */
export const COPILOT_LOGIN_HARNESS = "copilot";
export const COPILOT_LOGIN_DIR = "/home/agent/.config/copilot";
export type CopilotLoginAction = "login" | "status" | "logout";

/**
 * Reads the token file in the volume and prints one non-secret line: who is signed in and the plan.
 * The token is only sent as a Bearer header to api.github.com. Field names of /copilot_internal/user
 * are not documented: plan and reset date are best effort, and a missing plan counts as paid.
 */
const STATUS_SCRIPT = String.raw`
import { readFileSync } from "node:fs";
const out = (value) => console.log("${COPILOT_STATUS_PREFIX}" + JSON.stringify(value));
const tokens = [];
const walk = (node) => {
  if (typeof node === "string") { if (/^(gh[opus]_|github_pat_)/.test(node)) tokens.push(node); }
  else if (node && typeof node === "object") { for (const child of Object.values(node)) walk(child); }
};
try { walk(JSON.parse(readFileSync(process.env.COPILOT_HOME + "/config.json", "utf8"))); } catch { out({ signedIn: false }); process.exit(0); }
if (tokens.length === 0) { out({ signedIn: false }); process.exit(0); }
const get = async (url) => {
  const response = await fetch(url, { headers: { authorization: "Bearer " + tokens[0], accept: "application/json", "user-agent": "orch-login" } });
  if (!response.ok) throw new Error("HTTP " + response.status + " " + new URL(url).pathname);
  return response.json();
};
try {
  const user = await get("https://api.github.com/user");
  let plan; let resetDate;
  try {
    const copilot = await get("https://api.github.com/copilot_internal/user");
    plan = copilot.copilot_plan ?? copilot.access_type_sku;
    resetDate = copilot.quota_reset_date;
  } catch {}
  out({ signedIn: true, login: user.login, ...(plan ? { plan: String(plan) } : {}), ...(resetDate ? { resetDate: String(resetDate) } : {}) });
} catch (error) {
  out({ signedIn: true, error: String(error instanceof Error ? error.message : error).slice(0, 80) });
}
`;

/** The shell command of the Job for each action. Sign out deletes the token file in the volume only (GitHub keeps the grant). */
export function copilotLoginCommand(action: CopilotLoginAction): string {
  const home = `export COPILOT_HOME=${COPILOT_LOGIN_DIR}`;
  const status = `echo ${Buffer.from(STATUS_SCRIPT).toString("base64")} | base64 -d > /tmp/copilot-status.mjs && node /tmp/copilot-status.mjs`;
  if (action === "logout") {
    return `${home}; rm -f "$COPILOT_HOME/config.json"; echo '${COPILOT_STATUS_PREFIX}{"signedIn":false}'`;
  }
  if (action === "status") {
    return `${home}; ${status}`;
  }
  return `${home}; copilot login --device-code; rc=$?; chmod 600 "$COPILOT_HOME/config.json" 2>/dev/null; ${status}; exit $rc`;
}
