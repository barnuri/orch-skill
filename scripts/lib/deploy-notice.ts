// After a deploy: tell every running run what changed in orch, so its orchestrator session and nodes can re-read
// the orch skill. Writes updates/<sha>.md in the deploy dir and posts one message per running run.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type NoticeInput = { sha: string; prev: string | null; subjects: string[]; skillChanged: boolean };

/** The one-line message sent to each running run. */
export function noticeText(n: NoticeInput): string {
  const head = n.subjects.slice(0, 5).join("; ") || "no commit subjects";
  const more = n.subjects.length > 5 ? ` (+${n.subjects.length - 5} more)` : "";
  const action = n.skillChanged ? " The orch skill or an adapter changed: re-read skills/orch/SKILL.md." : "";
  return `orch updated ${n.prev ? n.prev.slice(0, 7) : "?"} -> ${n.sha.slice(0, 7)}: ${head}${more}.${action}`.slice(0, 900);
}

/** Ids of runs whose state.json says running. */
export function runningRuns(home: string): string[] {
  const dir = join(home, "runs");
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const id of readdirSync(dir)) {
    try {
      const st = JSON.parse(readFileSync(join(dir, id, "state.json"), "utf8")) as { status?: string };
      if (st.status === "running") out.push(id);
    } catch {
      /* not a run folder */
    }
  }
  return out;
}

function git(repo: string, ...args: string[]): string {
  const r = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : "";
}

/** Best effort: a failed notice never fails the deploy. */
export function announceDeploy(home: string, repo: string, dispatch: string, sha: string, prev: string | null, deployDir: string): string {
  const subjects = prev ? git(repo, "log", "--format=%s", `${prev}..${sha}`).split("\n").filter(Boolean) : [];
  const files = prev ? git(repo, "diff", "--name-only", prev, sha).split("\n") : [];
  const skillChanged = files.some((f) => f.startsWith("skills/orch/"));
  const text = noticeText({ sha, prev, subjects, skillChanged });
  try {
    mkdirSync(join(deployDir, "updates"), { recursive: true });
    writeFileSync(join(deployDir, "updates", `${sha.slice(0, 12)}.md`), `${text}\n\n${subjects.map((s) => `- ${s}`).join("\n")}\n`);
  } catch {
    /* ignore */
  }
  for (const run of runningRuns(home)) {
    spawnSync(process.execPath, [dispatch, "msg", "send", run, "--to", "orch", "--from", "orch", text], { stdio: "ignore", timeout: 30_000, env: { ...process.env, HARNESS_ORCH_HOME: home } });
  }
  return text;
}
