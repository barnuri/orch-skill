import { test, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { orch, seedHome, autoCleanup } from "../helpers";
import { renderOverviewHtml, type RunOverview } from "../../core/commands/overview.ts";
autoCleanup();

const base: RunOverview = {
  run_id: "R1",
  title: "Ship overview",
  description: "Run page overview",
  status: "done",
  started: "2026-11-23T10:00:00Z",
  finished: "2026-11-23T11:00:00Z",
  generated_at: "2026-11-23T11:00:01Z",
  build: { sha: "abcdef123456", deployedAt: "2026-11-23T10:00:00Z" },
  node_count: 1,
  repos: [{ repo: "/r/orch", nodes: ["a"], commits: 2 }],
  commits: [{ repo: "/r/orch", sha: "abc1234", subject: "add overview" }],
  pull_requests: [{ repo: "/r/orch", url: "https://github.com/acme/orch/pull/7", number: 7, title: "GENAI-11088: Show PR titles", state: "open", branch: "orch-attention-pr" }],
  pull_requests_unavailable: ["/r/other"],
  models: [{ name: "claude-x", nodes: 1 }],
  skills: [{ name: "code-gen", nodes: 1 }],
  nodes: [{ id: "a", label: "Node A", status: "done", profile: "hub", model: "claude-x", repo: "/r/orch", skills: ["code-gen"] }],
  handoffs: [{ id: "a", status: "done", state: "yes", bytes: 7, file: "/x/handoff.md" }],
  session_facts: {
    schemaVersion: 1,
    id: "R1",
    title: "Ship overview",
    status: "done",
    generatedAt: "2026-11-23T11:00:01Z",
    build: { sha: "abcdef123456", deployedAt: "2026-11-23T10:00:00Z" },
    repos: [{ name: "/r/orch", commits: [{ sha: "abc1234", subject: "add overview" }], pullRequests: [{ url: "https://github.com/acme/orch/pull/7", number: 7, title: "GENAI-11088: Show PR titles", state: "open", branch: "orch-attention-pr" }] }],
    skills: [{ name: "code-gen", loads: 1 }],
  },
};

test("renderOverviewHtml renders session sections without node data", () => {
  const html = renderOverviewHtml(base);
  for (const h of ["Repos", "Timeline", "Q&A"]) {
    expect(html).toContain(`>${h}</h2>`);
  }
  for (const h of ["Skills", "Stalled"]) {
    expect(html).toContain(`>${h}</h2>`);
  }
  expect(html).toContain("https://github.com/acme/orch/pull/7");
  expect(html).toContain("#7 GENAI-11088: Show PR titles");
  expect(html).toContain("abc1234");
  expect(html).toContain("orch abcdef1 · deployed 2026-11-23 10:00:00 UTC · generated 2026-11-23 11:00:01 UTC");
  expect(html).not.toContain("Node A");
  expect(html).not.toContain("Handoff evidence");
  const head = html.slice(html.indexOf("<head>"), html.indexOf("</head>"));
  expect(head).toContain('type="image/svg+xml"');
  expect(head).toContain('href="data:image/svg+xml,');
  expect(head).toContain('media="(prefers-color-scheme: light)"');
  expect(head).toContain('media="(prefers-color-scheme: dark)"');
  expect(head).not.toContain('href="data:,"');
});

test("renderOverviewHtml escapes text from the run", () => {
  const html = renderOverviewHtml({ ...base, session_facts: { ...base.session_facts, title: "<script>x</script>" } });
  expect(html).not.toContain("<script>x</script>");
  expect(html).toContain("&lt;script&gt;");
});

test("run overview --json uses deploy current and falls back to checkout HEAD", () => {
  const home = seedHome();
  const o = orch(home, {});
  const R = o("run", "start", "build footer").out.trim();
  mkdirSync(join(home, "deploy"), { recursive: true });
  const deployed = "abcdef1234567890abcdef1234567890abcdef12";
  writeFileSync(join(home, "deploy", "current.json"), JSON.stringify({ sha: deployed, ref: "master", deployed_at: "2026-11-29T01:02:03Z", tests: "passed" }));
  const deployedOverview = JSON.parse(o("run", "overview", R, "--json").out) as RunOverview;
  expect(deployedOverview.build).toEqual({ sha: deployed, deployedAt: "2026-11-29T01:02:03Z" });
  const fallbackHome = seedHome();
  const fallbackId = orch(fallbackHome, {})("run", "start", "checkout footer").out.trim();
  const checkoutOverview = JSON.parse(orch(fallbackHome, {})("run", "overview", fallbackId, "--json").out) as RunOverview;
  expect(checkoutOverview.build?.sha).toMatch(/^[0-9a-f]{40,64}$/);
  expect(checkoutOverview.build?.deployedAt).toBeNull();
});

test("run overview --json prints the overview data and writes no overview.html", () => {
  const home = seedHome();
  const o = orch(home, {});
  const R = o("run", "start", "json run", "--description", "Json check").out.trim();
  o("node", "add", R, "a", "Node A");
  mkdirSync(join(home, "runs", R, "out", "a"), { recursive: true });
  writeFileSync(join(home, "runs", R, "out", "a", "handoff.md"), "# done\n");

  const res = o("run", "overview", R, "--json");
  expect(res.rc).toBe(0);
  const data = JSON.parse(res.out) as RunOverview;
  expect(data.run_id).toBe(R);
  expect(data.title).toBe("json run");
  expect(data.description).toBe("Json check");
  expect(data.node_count).toBe(1);
  expect(data.nodes[0]).toMatchObject({ id: "a", label: "Node A" });
  expect(data.handoffs).toEqual([expect.objectContaining({ id: "a", state: "yes", bytes: 7 })]);
  expect(Array.isArray(data.pull_requests)).toBe(true);
  expect(existsSync(join(home, "runs", R, "overview.html"))).toBe(false);
});

test("run overview --json exits 1 for an unknown run", () => {
  const home = seedHome();
  expect(orch(home, {})("run", "overview", "20260101-000000-zzzz", "--json").rc).toBe(1);
});

test("run overview without --json still writes overview.html", () => {
  const home = seedHome();
  const o = orch(home, {});
  const R = o("run", "start", "html run").out.trim();
  expect(o("run", "overview", R).rc).toBe(0);
  const html = readFileSync(join(home, "runs", R, "overview.html"), "utf8");
  expect(html).toContain('id="repos">Repos</h2>');
  expect(html).not.toContain("Handoff evidence");
});
