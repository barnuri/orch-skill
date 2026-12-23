// Disposable fixture for requirement-ledger delivery tests: a temp git repo with one uncommitted implementer file,
// a job dir that points at it, and the implementer node bound to that job. Nothing outside temp dirs is touched.
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { editJson, readJson } from "./index";
import { reqQueuePath } from "../../core/delivery/req-delivery";

export function makeEligibleRepo(): string {
  const repo = mkdtempSync(join(tmpdir(), "orch-ledger-repo-"));
  const g = (...a: string[]) => { const r = Bun.spawnSync(["git", "-C", repo, ...a], { env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" } }); if (r.exitCode !== 0) throw new Error(r.stderr.toString()); };
  g("init", "-q"); g("config", "user.email", "t@t"); g("config", "user.name", "t");
  writeFileSync(join(repo, "README.md"), "# fixture\n");
  g("add", "README.md"); g("commit", "-q", "-m", "init");
  writeFileSync(join(repo, "feature.ts"), "export const fast = true;\n"); // uncommitted implementer file
  return repo;
}

/** Binds node `node` of `run` to a job whose repo is `repo`, and records a test command as evidence. */
export function bindImplementerRepo(home: string, run: string, node: string, repo: string): void {
  const job = `job-${node}`;
  mkdirSync(join(home, "jobs", job), { recursive: true });
  writeFileSync(join(home, "jobs", job, "repo"), repo + "\n");
  writeFileSync(join(home, "runs", run, "out", node, "handoff.md"), "# done\nchanged feature.ts\n");
  editJson(join(home, "runs", run, "state.json"), (s) => { const n = s.nodes.find((x: any) => x.id === node); n.job_id = job; n.started_at = "2020-01-01T00:00:00Z"; });
}

export const reqQueueEntries = (home: string): any[] => {
  try { return Object.values(readJson(reqQueuePath(home)).entries ?? {}); } catch { return []; }
};
