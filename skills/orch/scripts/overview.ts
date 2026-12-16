#!/usr/bin/env bun
import { readFile, writeFile } from "node:fs/promises";
import { matchSetupItem, setupItemHash } from "../../../src/shared/setup-items.ts";
import { join } from "node:path";
import { buildSessionOverview, renderToHtml } from "../../../src/shared/overview/index.ts";
import { nodeUsage } from "../../../src/shared/run-usage.ts";
import type { RunState } from "../../../src/shared/types/run-state.ts";
import type { RunNode } from "../../../src/shared/types/run-node.ts";
import type { OverviewFactsInput, OverviewRepoInput } from "../../../src/shared/overview/types.ts";

const usage = "usage: bun skills/orch/scripts/overview.ts [--input facts.json] [--run RUN_ID] [--output overview.html]";

function option(name: string): string | null {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] ?? null : null;
}

function tokenTotal(node: RunNode): number | null {
  return nodeUsage(node).tokens;
}

function modelUsage(node: RunNode): { name: string; usd: number | null; tokens: number | null }[] {
  if (node.cost?.models?.length) {
    return node.cost.models.map((model) => ({
      name: model.model,
      usd: model.usd,
      tokens: model.input_tokens + model.output_tokens + model.cache_read_tokens + model.cache_creation_tokens,
    }));
  }
  const name = node.actual_model ?? node.main_model ?? node.model_id ?? node.model;
  if (!name) {
    return [];
  }
  const read = nodeUsage(node);
  return [{ name, usd: read.usd, tokens: read.tokens }];
}

async function command(args: string[], cwd: string): Promise<string[]> {
  const process = Bun.spawn(args, { cwd, stdout: "pipe", stderr: "ignore" });
  const stdout = await new Response(process.stdout).text();
  return (await process.exited) === 0 ? stdout.split("\n").filter(Boolean) : [];
}

async function skillNames(home: string, node: RunNode): Promise<string[]> {
  if (!node.job_id) {
    return [];
  }
  const text = await readFile(join(home, "jobs", node.job_id, "log.plain"), "utf8").catch(() => "");
  const names = new Set<string>();
  for (const match of text.matchAll(/skills\/([A-Za-z0-9._-]+)\/SKILL\.md/g)) {
    if (match[1]) {
      names.add(match[1]);
    }
  }
  return [...names];
}

async function collectRepo(run: RunState, node: RunNode, repos: Map<string, OverviewRepoInput>, usageNodes: RunNode[]): Promise<void> {
  const repo = node.repo;
  if (!repo) {
    return;
  }
  const row = repos.get(repo) ?? { name: repo, path: repo, usage: { usd: 0, tokens: 0, models: [] }, commits: [], pullRequests: [] };
  row.usage = row.usage ?? {};
  row.usage.models = row.usage.models ?? [];
  const read = nodeUsage(node);
  row.usage.usd = (row.usage.usd ?? 0) + (read.usd ?? 0);
  row.usage.tokens = (row.usage.tokens ?? 0) + (tokenTotal(node) ?? 0);
  row.usage.models.push(...modelUsage(node));
  if (usageNodes.every((item) => item !== node)) {
    usageNodes.push(node);
  }
  if (!row.defaultBranch) {
    row.defaultBranch = (await command(["git", "symbolic-ref", "--short", "refs/remotes/origin/HEAD"], repo))[0]?.replace(/^origin\//, "") ?? "main";
  }
  const start = (await command(["git", "merge-base", "HEAD", "@{u}"], repo))[0] ?? "";
  if (start) {
    const lines = await command(["git", "log", "--format=%H%x09%s%x09%cI", `${start}..HEAD`], repo);
    row.commits = lines.map((line) => {
      const [sha = "", subject = "", at = ""] = line.split("\t");
      return { sha, subject, at };
    });
  }
  repos.set(repo, row);
  void run;
}

async function collectRun(home: string, runId: string): Promise<OverviewFactsInput> {
  const stateFile = join(home, "runs", runId, "state.json");
  const run = JSON.parse(await readFile(stateFile, "utf8")) as RunState;
  const repos = new Map<string, OverviewRepoInput>();
  const usageNodes: RunNode[] = [];
  await Promise.all(run.nodes.map((node) => collectRepo(run, node, repos, usageNodes)));
  const skillLoads = new Map<string, number>();
  const loaded = await Promise.all(run.nodes.map((node) => skillNames(home, node)));
  for (const names of loaded) {
    for (const name of names) {
      skillLoads.set(name, (skillLoads.get(name) ?? 0) + 1);
    }
  }
  const inboxDir = join(home, "runs", runId, "inbox", "orch");
  const inboxFiles = await Array.fromAsync(new Bun.Glob("*.json").scan(inboxDir)).catch(() => [] as string[]);
  const questions = await Promise.all(inboxFiles.map(async (file) => {
    const message = JSON.parse(await readFile(join(inboxDir, file), "utf8")) as Record<string, unknown>;
    return message.kind === "ask" ? {
      question: String(message.text ?? ""),
      answer: typeof message.answer === "string" ? message.answer : null,
      askedAt: typeof message.at === "string" ? message.at : null,
      answeredAt: typeof message.answered_at === "string" ? message.answered_at : null,
    } : null;
  }));
  const timeline = await readFile(join(home, "runs", runId, "events.jsonl"), "utf8")
    .then((text) => text.split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((event) => typeof event.at === "string")
      .map((event) => ({ kind: String(event.kind ?? "activity"), at: String(event.at), title: String(event.summary ?? event.kind ?? "Activity"), detail: String(event.text ?? "") || null })))
    .catch(() => []);
  return {
    schemaVersion: 1,
    id: run.run_id,
    title: run.title,
    description: null,
    status: run.status,
    startedAt: run.started,
    finishedAt: run.finished,
    usage: {
      usd: usageNodes.reduce((total, node) => total + (nodeUsage(node).usd ?? 0), 0),
      tokens: usageNodes.reduce((total, node) => total + (tokenTotal(node) ?? 0), 0),
      models: usageNodes.flatMap(modelUsage),
    },
    repos: [...repos.values()],
    skills: [...skillLoads].map(([name, loads]) => ({ name, loads })),
    stalled: run.nodes.filter((node) => node.stalled).map((node) => ({ label: "Session work", reason: node.stalled_reason ?? "No activity reported.", since: node.owner_idle_since ?? node.last_activity ?? null })),
    waiting: run.nodes.filter((node) => node.status === "waiting" || node.needs_user || node.hold).map((node) => ({ label: "Session work", reason: node.needs_user && matchSetupItem(node.needs_user) ? `waiting-setup: open the Setup card ${matchSetupItem(node.needs_user)!.name} (${setupItemHash(matchSetupItem(node.needs_user)!.id)})` : node.needs_user ?? node.hold ?? "Dependency not ready." })),
    timeline,
    questions: questions.filter((item): item is NonNullable<typeof item> => item !== null),
  };
}

async function main(): Promise<number> {
  const input = option("--input");
  const runId = option("--run");
  const output = option("--output") ?? "session-overview.html";
  if ((!input && !runId) || (input && runId)) {
    console.error(usage);
    return 2;
  }
  const facts = input
    ? JSON.parse(await readFile(input, "utf8")) as OverviewFactsInput
    : await collectRun(process.env.HARNESS_ORCH_HOME ?? join(process.env.HOME ?? "", ".harness-orch"), String(runId));
  await writeFile(output, renderToHtml(buildSessionOverview(facts)));
  console.log(output);
  return 0;
}

if (import.meta.main) {
  process.exitCode = await main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    return 1;
  });
}
