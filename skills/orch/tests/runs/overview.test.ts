import { test, expect } from "bun:test";
import { orch, seedHome, autoCleanup } from "../helpers";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { skillsInLog, githubSlug, normalizeRemote, pullsForCommit, pullsForBranch } from "../../core/commands/overview.ts";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { fakeBin } from "../helpers";
autoCleanup();

test("remote URLs normalize across ssh and https forms", () => {
  expect(normalizeRemote("git@github.com:acme/orch.git\n")).toBe("github.com/acme/orch");
  expect(normalizeRemote("https://github.com/acme/orch")).toBe("github.com/acme/orch");
  expect(normalizeRemote("ssh://git@gitlab.com/acme/orch.git")).toBe("gitlab.com/acme/orch");
  expect(normalizeRemote("")).toBe("");
});

test("githubSlug reads owner/repo from ssh and https GitHub remotes only", () => {
  expect(githubSlug("git@github.com:acme/orch.git\n")).toBe("acme/orch");
  expect(githubSlug("https://github.com/acme/orch")).toBe("acme/orch");
  expect(githubSlug("https://gitlab.com/acme/orch.git")).toBe("");
  expect(githubSlug("")).toBe("");
});

test("pullsForCommit returns the PR URLs gh reports, and null when gh fails", async () => {
  const repo = mkdtempSync(join(tmpdir(), "ov-repo-"));
  const oldPath = process.env.PATH;
  try {
    process.env.PATH = `${fakeBin({ gh: "echo https://github.com/acme/orch/pull/7" })}:${oldPath}`;
    expect(await pullsForCommit(repo, "acme/orch", "abc1234")).toEqual([{ url: "https://github.com/acme/orch/pull/7" }]);
    process.env.PATH = `${fakeBin({ gh: "exit 1" })}:${oldPath}`;
    expect(await pullsForCommit(repo, "acme/orch", "abc1234")).toBeNull();
  } finally {
    process.env.PATH = oldPath;
  }
});

test("pullsForBranch asks gh for pull requests in all states", async () => {
  const repo = mkdtempSync(join(tmpdir(), "ov-branch-all-"));
  const argsFile = join(repo, "args.txt");
  const oldPath = process.env.PATH;
  try {
    process.env.PATH = `${fakeBin({ gh: `printf '%s\\n' "$@" > '${argsFile}'; echo '[{"number":2,"title":"Merged","url":"https://github.com/acme/orch/pull/2","state":"MERGED","headRefName":"feature"}]'` })}:${oldPath}`;
    expect(await pullsForBranch(repo, "feature")).toEqual([{ number: 2, title: "Merged", url: "https://github.com/acme/orch/pull/2", state: "MERGED", branch: "feature", createdAt: null, updatedAt: null }]);
    expect(readFileSync(argsFile, "utf8")).toContain("all");
    expect(readFileSync(argsFile, "utf8")).toContain("createdAt");
  } finally {
    process.env.PATH = oldPath;
  }
});

test("run overview excludes node evidence from the shared HTML", () => {
  const home = seedHome();
  const o = orch(home, {});
  const R = o("run", "start", "handoff run").out.trim();
  o("node", "add", R, "a", "Node A");
  o("node", "add", R, "b", "Node B");
  mkdirSync(join(home, "runs", R, "out", "a"), { recursive: true });
  writeFileSync(join(home, "runs", R, "out", "a", "handoff.md"), "# done\n");
  expect(o("run", "overview", R).rc).toBe(0);
  const html = readFileSync(join(home, "runs", R, "overview.html"), "utf8");
  expect(html).toContain('id="repos">Repos</h2>');
  expect(html).not.toContain("Node A");
  expect(html).not.toContain("Node B");
  expect(html).not.toContain("Handoff evidence");
});

test("skillsInLog finds skill names read from SKILL.md paths", () => {
  const log = "→ Read /x/skills/code-gen/SKILL.md [offset=1]\n→ Read /y/skills/dev-guidelines/SKILL.md\n→ Read /x/skills/code-gen/SKILL.md";
  expect(skillsInLog(log)).toEqual(["code-gen", "dev-guidelines"]);
});

test("run start --description stores it and run overview renders it", () => {
  const home = seedHome();
  const o = orch(home, {});
  const R = o("run", "start", "described run", "--description", "Ships the watchdog").out.trim();
  const st = JSON.parse(readFileSync(join(home, "runs", R, "state.json"), "utf8"));
  expect(st.description).toBe("Ships the watchdog");
  expect(o("run", "overview", R).rc).toBe(0);
  const html = readFileSync(join(home, "runs", R, "overview.html"), "utf8");
  expect(html).toContain("Ships the watchdog");
  expect(html).toContain('id="model-usage">Model usage</h2>');
});

test("run describe sets the description after start", () => {
  const home = seedHome();
  const o = orch(home, {});
  const R = o("run", "start", "later").out.trim();
  expect(o("run", "describe", R, "Added later").rc).toBe(0);
  const st = JSON.parse(readFileSync(join(home, "runs", R, "state.json"), "utf8"));
  expect(st.description).toBe("Added later");
});
