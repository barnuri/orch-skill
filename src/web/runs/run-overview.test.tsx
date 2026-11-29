import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { installDom } from "../test/dom";
import type { RunOverview } from "../../shared/types/run-overview";
import { OVERVIEW_OPEN_KEY, OverviewSections, RunOverview as RunOverviewPanel, overviewPageHref } from "./RunOverview";

const uninstall = installDom();
const { cleanup, fireEvent, render, screen } = await import("@testing-library/react");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");

afterEach(() => cleanup());
afterAll(uninstall);

const overview: RunOverview = {
  run_id: "R1",
  title: "Ship overview",
  description: null,
  status: "done",
  started: null,
  finished: null,
  generated_at: "2026-11-23T11:00:01Z",
  build: { sha: "abcdef123456", deployedAt: "2026-11-23T10:00:00Z" },
  node_count: 2,
  repos: [],
  commits: [],
  direct_commits: [],
  pull_requests: [],
  pull_requests_unavailable: [],
  models: [],
  skills: [],
  nodes: [
    {
      id: "secret-node",
      label: "Node A",
      status: "done",
      profile: "hub",
      model: "hidden-model",
      repo: "/r/orch",
      skills: ["secret-skill"],
    },
  ],
  handoffs: [{ id: "secret-node", status: "done", state: "yes", bytes: 7, file: "/x/a/handoff.md" }],
  session_facts: {
    schemaVersion: 1,
    id: "R1",
    title: "Ship overview",
    description: "Repository delivery and reported usage.",
    status: "done",
    generatedAt: "2026-11-23T11:00:01Z",
    build: { sha: "abcdef123456", deployedAt: "2026-11-23T10:00:00Z" },
    usage: { usd: 12.5, tokens: 3200, models: [{ name: "claude-x", usd: 12.5, tokens: 3200 }] },
    repos: [
      {
        name: "github.com/acme/orch",
        remote: "github.com/acme/orch",
        url: "https://github.com/acme/orch",
        path: "/Users/me/sandbox/worktrees/orch-fix",
        defaultBranch: "master",
        usage: { usd: 12.5, tokens: 3200 },
        commits: [{ sha: "abc1234", subject: "add overview" }],
        directCommits: [{ sha: "def5678", subject: "direct overview", url: "https://github.com/acme/orch/commit/def5678" }],
        pullRequests: [{ url: "https://github.com/acme/orch/pull/7", number: 7, title: "Shared overview", state: "open" }],
      },
    ],
    skills: [{ name: "code-gen", loads: 2 }],
    waiting: [{ label: "Release", reason: "Needs review" }],
    timeline: [{ kind: "commit", at: "2026-11-23T11:00:00Z", title: "Committed changes" }],
    questions: [{ question: "Ship it?", answer: "Yes" }],
  },
};

describe("OverviewSections", () => {
  test("keeps the embedded overview title below 32px", () => {
    const css = readFileSync(join(import.meta.dir, "runs.css"), "utf8");
    const rule = css.match(/\.session-overview-header h1\s*\{([^}]+)\}/)?.[1] ?? "";
    const max = rule.match(/clamp\([^,]+,\s*[^,]+,\s*(\d+)px\)/)?.[1];
    expect(Number(max)).toBeLessThan(32);
  });

  test("stacks eyebrow, title and description in a non-<header> block so the global sticky header rule cannot overlap it", () => {
    const html = renderToStaticMarkup(<OverviewSections overview={overview} />);
    expect(html).toContain('<div class="session-overview-header">');
    expect(html).not.toMatch(/<header class="session-overview-header"/);
    const css = readFileSync(join(import.meta.dir, "runs.css"), "utf8");
    const rule = css.match(/\.session-overview-header\s*\{([^}]+)\}/)?.[1] ?? "";
    expect(rule).toContain("flex-direction: column");
    expect(rule).toContain("height: auto");
    expect(rule).toContain("position: static");
    const order = ["session-topline", "<h1>", "session-lede", "session-summary-headline"].map((needle) => html.indexOf(needle));
    expect(order.every((at, index) => at > 0 && (index === 0 || at > (order[index - 1] ?? 0)))).toBe(true);
  });

  test("renders the shared session sections without node details", () => {
    const html = renderToStaticMarkup(<OverviewSections overview={overview} />);
    for (const heading of ["Repos", "Skills", "Stalled", "Model usage", "Timeline", "Q&amp;A"]) {
      expect(html).toContain(`>${heading}</h2>`);
    }
    expect(html).toContain("Attention");
    expect(html).toContain("session-jump-nav");
    for (const anchor of ["repos", "skills", "stalled", "timeline", "questions"]) {
      expect(html).toContain(`href="#${anchor}"`);
      expect(html).toContain(`id="${anchor}"`);
    }
    expect(html).toContain('<h2><a href="https://github.com/acme/orch"');
    expect(html).toContain('class="session-repo-path" title="/Users/me/sandbox/worktrees/orch-fix"');
    expect(html).toContain("Open <span>(1)</span>");
    expect(html).toContain("Merged <span>(0)</span>");
    expect(html).toContain("Closed <span>(0)</span>");
    expect(html).toContain("Direct commits <span>(1)</span>");
    expect(html).toContain('<div class="session-direct-commit"><span class="session-pull-repo">');
    expect(html).not.toContain('<div class="session-commit"><span class="session-pull-repo">');
    expect(html).toContain('class="session-pull-repo"><a href="https://github.com/acme/orch"');
    expect(html).toContain("abc1234");
    expect(html).toContain('href="https://github.com/acme/orch/pull/7"');
    expect(html).toContain("#7 Shared overview");
    expect(html).toContain("claude-x");
    expect(html).toContain("code-gen");
    expect(html).toContain("1 distinct skills · 2 total uses");
    expect(html).toContain("orch abcdef1 · deployed 2026-11-23 10:00:00 UTC · generated 2026-11-23 11:00:01 UTC");
    expect(html).toContain("Needs review");
    expect(html).toContain("Ship it?");
    expect(html).not.toContain("secret-node");
    expect(html).not.toContain("hidden-model");
    expect(html).not.toContain("secret-skill");
    expect(html).not.toContain("Handoffs");
  });

  test("overviewPageHref points at the server page and encodes the run id", () => {
    expect(overviewPageHref("20260101-000000-abcd")).toBe("/api/runs/20260101-000000-abcd/overview.html");
    expect(overviewPageHref("a b")).toBe("/api/runs/a%20b/overview.html");
  });

  test("opened panel exposes the HTML page in a new isolated tab", () => {
    const store = new Map<string, string>([[OVERVIEW_OPEN_KEY, "1"]]);
    const global = globalThis as { localStorage?: unknown };
    const previous = global.localStorage;
    global.localStorage = { getItem: (key: string) => store.get(key) ?? null, setItem: () => {} };
    try {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const html = renderToStaticMarkup(
        <QueryClientProvider client={client}>
          <RunOverviewPanel runId="R1" />
        </QueryClientProvider>,
      );
      expect(html).toContain('target="_blank"');
      expect(html).toContain('rel="noopener"');
      expect(client.getQueryCache().getAll().length).toBe(1);
      client.setQueryData(["run-overview:R1"], overview);
      const populated = renderToStaticMarkup(
        <QueryClientProvider client={client}>
          <RunOverviewPanel runId="R1" />
        </QueryClientProvider>,
      );
      expect(populated).toContain('target="_blank"');
      expect(populated).toContain('rel="noopener"');
    } finally {
      global.localStorage = previous;
    }
  });

  test("the panel is collapsed by default and fetches nothing until opened", () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const html = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <RunOverviewPanel runId="R1" />
      </QueryClientProvider>,
    );
    expect(OVERVIEW_OPEN_KEY).toBe("orch.run.overview.open");
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('data-expanded="false"');
    expect(html).not.toContain("session-overview");
    expect(html).toContain("overview-page");
    expect(html).toContain('href="/api/runs/R1/overview.html"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener"');
    expect(
      client
        .getQueryCache()
        .getAll()
        .every((query) => query.state.fetchStatus === "idle" && query.state.data === undefined),
    ).toBe(true);
  });

  test("clicking the open link does not expand the collapsed panel", () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <RunOverviewPanel runId="R1" />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByRole("link", { name: "open ↗" }));

    expect(screen.getByRole("button", { name: /Overview/ }).getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByRole("region", { name: "Overview" }).getAttribute("data-expanded")).toBe("false");
  });

  test("renders explicit empty states", () => {
    const html = renderToStaticMarkup(
      <OverviewSections
        overview={{ ...overview, session_facts: { schemaVersion: 1, id: "R1", title: "Empty", status: "done" } }}
      />,
    );
    expect(html).toContain("No repositories were recorded.");
    expect(html).toContain("No model usage was reported.");
    expect(html).toContain("No questions were recorded.");
  });
});
