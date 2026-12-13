import { afterAll, beforeAll, describe, expect, test, setDefaultTimeout } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { commitsBehind, deployDir, lastFailure, readCurrent, readDeployInfo } from "./deploy-status";
import { deployWatchTick } from "./deploy-watch";
import { dispatchPath } from "../dispatch-path";

setDefaultTimeout(120_000);
const DEPLOY = resolve(import.meta.dir, "../../../scripts/deploy.ts");
const dirs: string[] = [];
const tmp = (p: string): string => {
  const d = mkdtempSync(join(tmpdir(), p));
  dirs.push(d);
  return d;
};
const git = (cwd: string, ...a: string[]): string => {
  const r = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...a], { cwd });
  if (r.exitCode !== 0) throw new Error(r.stderr.toString());
  return r.stdout.toString().trim();
};

let repo: string;
let home: string;
let served = "";
let server: ReturnType<typeof Bun.serve>;
let fakeSvc: string;

function commit(file: string, msg: string): string {
  writeFileSync(join(repo, file), msg);
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", msg);
  return git(repo, "rev-parse", "HEAD");
}

beforeAll(() => {
  repo = tmp("deploy-repo-");
  home = tmp("deploy-home-");
  git(repo, "init", "-q", "-b", "master");
  server = Bun.serve({ port: 0, fetch: () => Response.json({ head: served }) });
  const state = tmp("deploy-svc-");
  fakeSvc = join(state, "service.ts");
  // The fake service "starts" the server at the sha of the root it is given, unless that root holds BADHEALTH.
  writeFileSync(
    fakeSvc,
    `import { existsSync, readFileSync, writeFileSync } from "node:fs";
if (process.argv[2] === "root") {
  console.log(process.env.FAKE_ROOT_REPORT || readFileSync("${state}/roots", "utf8").trim().split("\\n").pop());
  process.exit(0);
}
const root = process.argv[process.argv.indexOf("--root") + 1];
const sha = Bun.spawnSync(["git", "-C", root, "rev-parse", "HEAD"]).stdout.toString().trim();
writeFileSync("${state}/served", existsSync(root + "/BADHEALTH") ? "bad" : sha);
writeFileSync("${state}/roots", root + "\\n", { flag: "a" });
`,
  );
  // Health answers whatever the fake service last wrote.
  server.stop(true);
  server = Bun.serve({ port: 0, fetch: () => Response.json({ head: existsSync(join(state, "served")) ? readFileSync(join(state, "served"), "utf8") : "" }) });
});

afterAll(() => {
  server.stop(true);
  Bun.spawnSync(["trash", ...dirs]);
});

async function deploy(env: Record<string, string> = {}, ...args: string[]): Promise<{ code: number; err: string; out: string }> {
  const p = Bun.spawn([process.execPath, DEPLOY, ...args], {
    env: {
      ...process.env,
      HARNESS_ORCH_HOME: home,
      ORCH_DEPLOY_REPO: repo,
      ORCH_SERVICE_SH: fakeSvc,
      ORCH_DEPLOY_HEALTH_URL: `http://127.0.0.1:${server.port}/api/build`,
      ORCH_DEPLOY_HEALTH_TIMEOUT_MS: "4000",
      ORCH_DEPLOY_TYPECHECK_CMD: "true",
      ORCH_DEPLOY_TEST_CMD: "test ! -f FAILTEST",
      ...env,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  return { code: await p.exited, err, out };
}

describe("deploy.ts", () => {
  let good = "";
  test("deploys master and records current.json", async () => {
    good = commit("a.txt", "one");
    const r = await deploy();
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(readCurrent(home)?.sha).toBe(good);
    expect(readCurrent(home)?.tests).toBe("passed");
    expect(readFileSync(join(deployDir(home), "history.jsonl"), "utf8")).toContain('"ok":true');
    expect(git(join(deployDir(home), "orch-skill"), "rev-parse", "HEAD")).toBe(good);
  });

  test("a test failure keeps the previous sha", async () => {
    commit("FAILTEST", "bad tests");
    const r = await deploy();
    expect(r.code).toBe(1);
    expect(r.err).toContain("tests failed");
    expect(readCurrent(home)?.sha).toBe(good);
    expect(git(join(deployDir(home), "orch-skill"), "rev-parse", "HEAD")).toBe(good);
    expect(lastFailure(home)).toContain("tests failed");
    expect(await commitsBehind(repo, good)).toBe(1);
    expect((await readDeployInfo(home, repo))?.failed).toContain("tests failed");
  });

  test("a health failure rolls back", async () => {
    git(repo, "rm", "-q", "FAILTEST");
    git(repo, "commit", "-q", "-m", "fix tests");
    commit("BADHEALTH", "bad health");
    const r = await deploy();
    expect(r.code).toBe(1);
    expect(r.err).toContain("rolled back to");
    expect(readCurrent(home)?.sha).toBe(good);
    expect(readFileSync(join(deployDir(home), "history.jsonl"), "utf8").trim().split("\n").pop()).toContain('"ok":false');
  }, 120_000);

  test("--skip-checks bypasses a failed GitHub gate, still runs the local tests, and records the skip", async () => {
    git(repo, "rm", "-q", "BADHEALTH");
    git(repo, "commit", "-q", "-m", "drop bad health");
    commit("FAILTEST", "bad tests again");
    const gate = { ORCH_DEPLOY_CHECKS_CMD: 'echo "failure CI=failure" #' };
    const refused = await deploy(gate);
    expect(refused.code).toBe(1);
    expect(refused.err).toContain("GitHub checks failed: failure CI=failure");
    const stillTested = await deploy(gate, "--skip-checks");
    expect(stillTested.code).toBe(1);
    expect(stillTested.err).toContain("tests failed");
    git(repo, "rm", "-q", "FAILTEST");
    git(repo, "commit", "-q", "-m", "fix tests again");
    const skipped = await deploy(gate, "--skip-checks");
    expect(skipped.err).toBe("");
    expect(skipped.code).toBe(0);
    expect(skipped.out).toContain("checks skipped by the owner");
    expect(readCurrent(home)?.sha).toBe(git(repo, "rev-parse", "HEAD"));
    expect(readCurrent(home)?.tests).toContain("checks skipped by the owner");
    const last = JSON.parse(readFileSync(join(deployDir(home), "history.jsonl"), "utf8").trim().split("\n").pop() ?? "{}");
    expect(last).toMatchObject({ ok: true, skipped_checks: "checks skipped by the owner" });
    expect(last.skipped_detail).toContain("CI=failure");
    good = git(repo, "rev-parse", "HEAD");
  }, 120_000);

  test("a live lock blocks a second deploy", async () => {
    const lock = join(deployDir(home), "lock.d");
    mkdirSync(lock, { recursive: true });
    writeFileSync(join(lock, "pid"), String(process.pid));
    const r = await deploy();
    expect(r.code).toBe(1);
    expect(r.err).toContain("another deploy is running");
    writeFileSync(join(lock, "pid"), "999999");
    const again = await deploy({}, "--dry-run");
    expect(again.code).toBe(0);
    Bun.spawnSync(["trash", lock]);
  });

  test("--dry-run prints the plan and changes nothing", async () => {
    const before = readCurrent(home)?.sha;
    const r = await deploy({}, "--dry-run");
    expect(r.out).toContain("service.ts restart --root");
    expect(readCurrent(home)?.sha).toBe(before);
  });

  test("watch starts a deploy only when master is past current.json", async () => {
    let n = 0;
    // master is the sha whose deploy just failed: not retried.
    expect(await deployWatchTick(home, () => void n++, repo)).toBe(false);
    commit("c.txt", "newer");
    expect(await deployWatchTick(home, () => void n++, repo)).toBe(true);
    expect(n).toBe(1);
    const empty = tmp("deploy-empty-");
    expect(await deployWatchTick(empty, () => void n++, repo)).toBe(false);
  });

  test("the GitHub checks gate: pending waits, failure refuses, success deploys without local tests", async () => {
    if (existsSync(join(repo, "BADHEALTH"))) git(repo, "rm", "-q", "BADHEALTH");
    commit("FAILTEST", "local tests would fail");
    const before = readCurrent(home)?.sha;
    const checks = (word: string) => ({ ORCH_DEPLOY_CHECKS_CMD: `echo ${word}; true` });
    const wait = await deploy(checks("pending"));
    expect(wait.code).toBe(0);
    expect(wait.out).toContain("waiting for GitHub checks");
    expect(readCurrent(home)?.sha).toBe(before);
    expect(git(join(deployDir(home), "orch-skill"), "rev-parse", "HEAD")).toBe(before!);
    const red = await deploy(checks("failure"));
    expect(red.code).toBe(1);
    expect(red.err).toContain("GitHub checks failed");
    expect(readCurrent(home)?.sha).toBe(before);
    const green = await deploy(checks("success"));
    expect(green.err).toBe("");
    expect(green.code).toBe(0);
    expect(readCurrent(home)?.sha).toBe(git(repo, "rev-parse", "HEAD"));
    expect(readCurrent(home)?.tests).toBe("github checks green");
  });

  describe("per-host checks gate", () => {
    const runsFile = () => join(tmp("deploy-runs-"), "runs.json");
    const gateEnv = (file: string, hostOsName: string, extra: Record<string, string> = {}) => ({ ORCH_DEPLOY_CHECKS_CMD: `cat ${file} #`, ORCH_DEPLOY_HOST_OS: hostOsName, ...extra });
    const lastHistory = () => JSON.parse(readFileSync(join(deployDir(home), "history.jsonl"), "utf8").trim().split("\n").pop() ?? "{}");
    const runs = (...r: [string, string, string][]) => JSON.stringify(r.map(([name, status, conclusion], i) => ({ name, status, conclusion, id: String(i + 1) })));

    test("a Mac deploy ignores a failed Windows job and records what it waited for and ignored", async () => {
      commit("m.txt", "mac gate");
      const f = runsFile();
      writeFileSync(f, runs(["check", "completed", "success"], ["windows", "completed", "failure"], ["docker-smoke", "completed", "success"]));
      const r = await deploy(gateEnv(f, "macos"));
      expect(r.err).toBe("");
      expect(r.code).toBe(0);
      expect(readCurrent(home)?.tests).toBe("github checks green");
      expect(lastHistory().checks).toMatchObject({ host: "macos", waited: ["check", "docker-smoke"], failed: [] });
      expect(lastHistory().checks.ignored).toEqual([{ name: "windows", reason: "windows check, this host is macos" }]);
    });

    test("a Windows deploy refuses on the Windows job and records the failure", async () => {
      commit("w.txt", "win gate");
      const f = runsFile();
      writeFileSync(f, runs(["check", "completed", "success"], ["windows", "completed", "failure"]));
      const r = await deploy(gateEnv(f, "windows"));
      expect(r.code).toBe(1);
      expect(r.err).toContain("GitHub checks failed");
      expect(r.err).toContain("failed windows=failure");
      expect(lastHistory().checks).toMatchObject({ host: "windows", failed: ["windows=failure"] });
    });

    test("serve.json deploy.check_os_map moves an odd name to its OS", async () => {
      writeFileSync(join(home, "serve.json"), JSON.stringify({ deploy: { check_os_map: { "box-7": "windows" } } }));
      const f = runsFile();
      writeFileSync(f, runs(["check", "completed", "success"], ["box-7", "completed", "failure"]));
      const r = await deploy(gateEnv(f, "macos"));
      expect(r.err).toBe("");
      expect(r.code).toBe(0);
      expect(lastHistory().checks.ignored[0].name).toBe("box-7");
      Bun.spawnSync(["trash", join(home, "serve.json")]);
    });

    test("pending checks are named once in history, then the wait times out with a reason", async () => {
      commit("p.txt", "pending gate");
      const f = runsFile();
      writeFileSync(f, runs(["check", "in_progress", ""], ["windows", "queued", ""]));
      const env = gateEnv(f, "macos");
      const first = await deploy(env);
      expect(first.code).toBe(0);
      expect(first.out).toContain("waiting for GitHub checks");
      expect(lastHistory()).toMatchObject({ state: "waiting", ok: false, waiting: "waiting for check" });
      const lines = () => readFileSync(join(deployDir(home), "history.jsonl"), "utf8").trim().split("\n").length;
      const n = lines();
      await deploy(env);
      expect(lines()).toBe(n);
      const late = await deploy({ ...env, ORCH_DEPLOY_PENDING_TIMEOUT_MS: "1" });
      expect(late.code).toBe(1);
      expect(late.err).toContain("gave up waiting for GitHub checks after 0 minutes: still waiting for check");
      const quiet = await deploy({ ...env, ORCH_DEPLOY_PENDING_TIMEOUT_MS: "1" });
      expect(quiet.code).toBe(0);
      expect(lines()).toBe(n + 1);
    });

    test("a known flake in an OS-neutral job is rerun once, then fails", async () => {
      commit("fl.txt", "flake gate");
      const f = runsFile();
      const reruns = join(tmp("deploy-rerun-"), "reruns");
      writeFileSync(f, runs(["check", "completed", "failure"]));
      const env = gateEnv(f, "macos", { ORCH_DEPLOY_LOG_CMD: "echo 'unit/usage-report TIMEOUT 180s' #", ORCH_DEPLOY_RERUN_CMD: `echo >> ${reruns} #`.replace(" #", "") });
      const first = await deploy(env);
      expect(first.code).toBe(0);
      expect(first.out).toContain("retrying known flake check");
      expect(readFileSync(reruns, "utf8").trim().split("\n").length).toBe(1);
      expect(lastHistory().checks.retried).toEqual(["check"]);
      const second = await deploy(env);
      expect(second.code).toBe(1);
      expect(second.err).toContain("failed check=failure");
      expect(readFileSync(reruns, "utf8").trim().split("\n").length).toBe(1);
    });

    test("a service that runs from another checkout fails with that message", async () => {
      if (existsSync(join(repo, "FAILTEST"))) git(repo, "rm", "-q", "FAILTEST");
      commit("sr.txt", "service root");
      const r = await deploy({ FAKE_ROOT_REPORT: "/dev/clone" });
      expect(r.code).toBe(1);
      expect(r.err).toContain(`service runs from /dev/clone, expected ${join(deployDir(home), "orch-skill")}`);
      expect(r.err).not.toContain("did not report");
    });
  });
});

describe("dispatch path", () => {
  test("resolves inside the root the server runs from", () => {
    delete process.env["ORCH_DISPATCH"];
    expect(dispatchPath()).toBe(resolve(import.meta.dir, "../../../skills/orch/scripts/dispatch.ts"));
  });
});
