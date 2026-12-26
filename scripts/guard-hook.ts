#!/usr/bin/env bun
/**
 * PreToolUse guard for shell tools (Claude Code Bash, opencode bash).
 * Reads the hook JSON on stdin ({tool_input:{command}} or {args:{command}}), exits 2 with a reason
 * when a trash/rm/mv/rmdir/unlink/shred argument expands to the real ~/.harness-orch or an ancestor, or an `rm -r` reaches inside one run or job.
 * Expansion uses the hook's own env, so `trash $HARNESS_ORCH_HOME` is caught when the var is the real home.
 * Override: ORCH_CONFIRM_REAL_HOME_WIPE=1 (same switch as the util.ts guard).
 */
import { relative, resolve } from "node:path";
import { REAL_ORCH_HOME, WIPE_CONFIRM_ENV, wouldRemoveRealHome } from "./lib/util.ts";

const DESTRUCTIVE = new Set(["trash", "rm", "mv", "rmdir", "unlink", "shred", "trash-put", "gio"]);

function expand(word: string, env: Record<string, string | undefined>, home: string): string {
  let w = word.replace(/^["']|["']$/g, "");
  if (w === "~" || w.startsWith("~/")) w = home + w.slice(1);
  return w
    .replace(/\$\{([A-Za-z_]\w*)\}|\$([A-Za-z_]\w*)/g, (_m, a, b) => env[a ?? b] ?? "")
    .replace(/\/+/g, "/");
}

/** True for a direct child of the state dir (runs, jobs, profiles.json ...): wiping it loses state. Deeper paths are not matched here. */
function isTopLevelChild(target: string, realHome: string): boolean {
  const t = resolve(target).replace(/\/+$/, "");
  const r = resolve(realHome).replace(/\/+$/, "");
  return t.startsWith(r + "/") && !t.slice(r.length + 1).includes("/");
}

const RECURSIVE_FLAG = /^(-[A-Za-z]*[rR][A-Za-z]*|--recursive)$/;

/** True for anything inside one run or job (runs/<id>/<sub> and deeper). `runs/<id>` itself stays allowed for pruning. */
function isInsideRunOrJob(target: string, realHome: string): boolean {
  const [dir, ...rest] = relative(resolve(realHome), resolve(target)).split(/[\\/]/);
  return (dir === "runs" || dir === "jobs") && rest.length >= 2;
}

/** Returns the offending argument, or null when the command is safe. */
export function findWipe(command: string, env: Record<string, string | undefined> = process.env, realHome: string = REAL_ORCH_HOME): string | null {
  if (env[WIPE_CONFIRM_ENV] === "1") return null;
  const home = env.HOME ?? realHome.replace(/\/\.harness-orch$/, "");
  for (const seg of command.split(/&&|\|\||[;|\n]/)) {
    const words = seg.trim().match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
    let i = 0;
    while (i < words.length && (/^\w+=/.test(words[i]) || ["sudo", "command", "env", "builtin"].includes(words[i]))) i++;
    const cmd = (words[i] ?? "").replace(/^.*\//, "");
    if (!DESTRUCTIVE.has(cmd)) continue;
    const args = words.slice(i + 1).filter((a) => !a.startsWith("-") || a === "-");
    const recursive = cmd === "rm" && words.slice(i + 1).some((a) => RECURSIVE_FLAG.test(a));
    const targets = cmd === "mv" ? args.slice(0, -1) : args;
    for (const a of targets) {
      const e = expand(a, env, home);
      if (!e) continue;
      if (wouldRemoveRealHome(e, realHome) || isTopLevelChild(e, realHome)) return a;
      if (recursive && isInsideRunOrJob(e, realHome)) return a;
      if (e.includes("*") || e.includes("?")) {
        const rx = new RegExp("^" + e.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]") + "/?$");
        if (rx.test(realHome)) return a;
      }
    }
  }
  return null;
}

if (import.meta.main) {
  let command = "";
  try {
    const j = JSON.parse(await Bun.stdin.text());
    command = j?.tool_input?.command ?? j?.args?.command ?? j?.command ?? "";
  } catch {}
  const hit = typeof command === "string" ? findWipe(command) : null;
  if (hit) {
    console.error(`blocked: "${hit}" expands to the real orch state dir ${REAL_ORCH_HOME}. Use a mktemp dir in the same command, or set ${WIPE_CONFIRM_ENV}=1 if the user asked for this.`);
    process.exit(2);
  }
}
