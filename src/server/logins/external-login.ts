import { COPILOT_STATUS_PREFIX } from "../../shared/copilot/copilot-status";
import type { CopilotLoginAction } from "./copilot-login";

export type ExternalLoginAction = CopilotLoginAction;

interface ExternalLogin {
  readonly dir: string;
  readonly bin: string;
  readonly login: string;
  readonly status: string;
  readonly logout: string;
}

/**
 * Opt-in external worker agents. The login volume directory is mounted at `/home/agent/.config/<id>`
 * and the CLI is pointed at it with XDG_CONFIG_HOME. Commands follow each vendor's docs (read
 * 2026-12-15): Kiro device flow, Devin manual token flow, Cursor `cursor-agent login`. Whether each CLI
 * keeps its token under XDG_CONFIG_HOME is unverified until the owner signs in once.
 */
export const EXTERNAL_LOGINS: Readonly<Record<string, ExternalLogin>> = {
  kiro: { dir: "/home/agent/.config/kiro", bin: "kiro-cli", login: "kiro-cli login", status: "kiro-cli whoami", logout: "kiro-cli logout" },
  devin: { dir: "/home/agent/.config/devin", bin: "devin", login: "devin auth login --force-manual-token-flow", status: "devin auth status", logout: "devin auth logout" },
  cursor: { dir: "/home/agent/.config/cursor", bin: "cursor-agent", login: "cursor-agent login", status: "cursor-agent status", logout: "cursor-agent logout" },
};

/** The status line: only characters of a name or plan survive, so a token-like blob can never be echoed whole. */
const STATUS_LINE = (cmd: string): string =>
  `out=$(${cmd} 2>&1); rc=$?; if [ $rc -eq 0 ]; then who=$(printf '%s' "$out" | tr -cd 'A-Za-z0-9@._ :-' | cut -c1-60); echo "${COPILOT_STATUS_PREFIX}{\\"signedIn\\":true,\\"login\\":\\"$who\\"}"; else echo '${COPILOT_STATUS_PREFIX}{"signedIn":false}'; fi`;

export function externalLoginCommand(harness: string, action: ExternalLoginAction): string {
  const def = EXTERNAL_LOGINS[harness];
  if (def === undefined) throw new Error(`no external login for ${harness}`);
  const env = `export XDG_CONFIG_HOME=/home/agent/.config HOME=/tmp/${harness}-home; mkdir -p "$HOME"`;
  if (action === "status") return `${env}; ${STATUS_LINE(def.status)}`;
  if (action === "logout") return `${env}; ${def.logout} >/dev/null 2>&1; rm -rf ${def.dir}/* 2>/dev/null; echo '${COPILOT_STATUS_PREFIX}{"signedIn":false}'`;
  return `${env}; ${def.login}; rc=$?; chmod -R go-rwx ${def.dir} 2>/dev/null; ${STATUS_LINE(def.status)}; exit $rc`;
}
