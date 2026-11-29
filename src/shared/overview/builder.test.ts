import { describe, expect, test } from "bun:test";
import { buildSessionOverview } from "./builder";
import { renderToHtml } from "./render";
import type { OverviewFactsInput } from "./types";

const facts: OverviewFactsInput = {
  schemaVersion: 1,
  id: "session-1",
  title: "Ship overview",
  status: "running",
  startedAt: "2026-11-28T10:00:00Z",
  skills: [
    { name: "dev-guidelines", loads: 3 },
    { name: "code-gen", loads: 1 },
  ],
  repos: [
    {
      name: "/work/acme/api",
      path: "/work/acme/api",
      defaultBranch: "main",
      usage: {
        usd: 4,
        tokens: 1000,
        models: [
          { name: "model-a", usd: 3, tokens: 700 },
          { name: "model-b", usd: 1, tokens: 300 },
        ],
      },
      commits: [{ sha: "abcdef123", subject: "Add overview", at: "2026-11-28T11:00:00Z" }],
      directCommits: [{ sha: "12345678", subject: "Direct overview", url: "https://github.com/acme/api/commit/12345678" }],
      pullRequests: [
        {
          url: "https://github.com/acme/api/pull/4",
          number: 4,
          title: "Add overview",
          state: "open",
          ci: "passed",
          deploy: "pending",
        },
      ],
    },
  ],
  stalled: [{ label: "validation", reason: "CI not reported", since: "2026-11-28T11:00:00Z" }],
  waiting: [{ label: "release", reason: "CI gate" }],
  timeline: [{ kind: "commit", at: "2026-11-28T11:00:00Z", title: "Commit created" }],
  questions: [{ question: "Deploy?", answer: "After CI." }],
};

describe("session overview builder", () => {
  test("normalizes repository labels and links, with a plain fallback for local paths", () => {
    const model = buildSessionOverview({
      ...facts,
      repos: [
        { name: "github.com/acme/api", remote: "github.com/acme/api", url: "https://github.com/acme/api", path: "/work/api" },
        { name: "/work/local-only", path: "/work/local-only" },
      ],
    });
    expect(model.repos.map((repo) => [repo.displayName, repo.url])).toEqual([
      ["acme/api", "https://github.com/acme/api"],
      ["local-only", null],
    ]);
    const html = renderToHtml(model);
    expect(html).toContain('<a href="https://github.com/acme/api" target="_blank" rel="noopener"');
    expect(html).toContain('<h2><a href="https://github.com/acme/api"');
    expect(html).toContain('<p class="repo-path" title="/work/api">/work/api</p>');
    expect(html).toContain("local-only</h2>");
  });

  test("aggregates usage and preserves required section order", () => {
    const model = buildSessionOverview(facts);
    expect(model.totals).toMatchObject({ repos: 1, commits: 1, directCommits: 1, pullRequests: 1 });
    expect(model.summary.directCommits[0]).toMatchObject({ displayRepo: "acme/api", sha: "12345678" });
    expect(model.totals.usage).toMatchObject({ usd: 4, tokens: 1000 });
    expect(model.totals.usage.models[0]).toMatchObject({ name: "model-a", costShare: 0.75 });
    const html = renderToHtml(model);
    expect(html).toContain("Direct commits <span>(1)</span>");
    expect(html).toContain('<div class="direct-commit">');
    expect(html).not.toContain('<div class="commit"><a href="https://github.com/acme/api"');
    expect(html).toContain("12345678</code> Direct overview");
    const sections = [
      "overview-headline",
      'id="repos"',
      'id="skills"',
      'id="stalled"',
      'id="timeline"',
      'id="questions"',
    ].map((text) => html.indexOf(text));
    expect(sections).toEqual([...sections].sort((left, right) => left - right));
  });

  test("builds the deterministic headline and prioritizes attention", () => {
    const model = buildSessionOverview({
      ...facts,
      status: "done",
      repos: [
        {
          name: "acme/api",
          commits: [{ sha: "abc", subject: "Ship" }],
          pullRequests: [
            { url: "https://github.com/acme/api/pull/1", number: 1, title: "Merged", state: "merged", ci: "passed" },
            { url: "https://github.com/acme/api/pull/2", number: 2, title: "Broken", state: "open", ci: "failed" },
            { url: "https://github.com/acme/api/pull/3", number: 3, title: "Review me", state: "open", ci: "passed" },
          ],
        },
      ],
      questions: [{ question: "Deploy now?" }],
      stalled: [{ label: "Deploy", reason: "No approval" }],
    });
    expect(model.summary.headline).toBe("Done: 1 PR merged, 2 open, 1 failing, 1 question open");
    expect(model.summary.attention.map((item) => item.kind)).toEqual(["failing", "review", "question"]);
    expect(model.summary.attention.map((item) => item.label)).toEqual(["#2 Broken", "#3 Review me", "Deploy now?"]);
    expect(model.summary.attention.map((item) => item.href)).toEqual([
      "https://github.com/acme/api/pull/2",
      "https://github.com/acme/api/pull/3",
      "#question-1",
    ]);
    const noTitle = buildSessionOverview({ ...facts, repos: [{ name: "/work/keystone-a5", pullRequests: [{ url: "https://github.com/acme/api/pull/9", number: 9, branch: "feature-a", state: "open" }] }] });
    expect(noTitle.summary.attention[0]?.label).toBe("#9");
  });

  test("lists all pull requests in the summary with open, merged, then closed states", () => {
    const model = buildSessionOverview({
      ...facts,
      repos: [
        {
          name: "acme/api",
          pullRequests: [
            { url: "https://github.com/acme/api/pull/3", number: 3, title: "Closed", state: "closed" },
            { url: "https://github.com/acme/api/pull/2", number: 2, title: "Merged", state: "merged" },
            { url: "https://github.com/acme/api/pull/1", number: 1, title: "Open", state: "open" },
          ],
        },
      ],
    });
    expect(model.summary.pullRequests.map((pull) => [pull.number, pull.state, pull.displayRepo])).toEqual([
      [1, "open", "acme/api"],
      [2, "merged", "acme/api"],
      [3, "closed", "acme/api"],
    ]);
    const html = renderToHtml(model);
    expect(html).toContain("Open <span>(1)</span>");
    expect(html).toContain("Merged <span>(1)</span>");
    expect(html).toContain("Closed <span>(1)</span>");
    expect(html.indexOf("Open <span>(1)</span>")).toBeLessThan(html.indexOf("Merged <span>(1)</span>"));
    expect(html).toContain("acme/api</a> - <a href=");
    expect(html.indexOf("#1 Open")).toBeLessThan(html.indexOf("#2 Merged"));
    expect(html.indexOf("#2 Merged")).toBeLessThan(html.indexOf("#3 Closed"));
  });

  test("groups skill loads by name and sums their counts", () => {
    const model = buildSessionOverview({
      ...facts,
      skills: [
        { name: "orch", loads: 1 },
        { name: "ponytail", loads: 1 },
        { name: "orch", loads: 1 },
        { name: "session-overview", loads: 3 },
      ],
    });
    expect(model.skills).toEqual([
      { name: "session-overview", loads: 3 },
      { name: "orch", loads: 2 },
      { name: "ponytail", loads: 1 },
    ]);
    expect(renderToHtml(model)).toContain("3 distinct skills · 6 total uses");
  });

  test("keeps every jump anchor and linked attention target valid", () => {
    const model = buildSessionOverview(facts);
    const html = renderToHtml(model);
    for (const section of model.summary.sections) {
      expect(html).toContain(`href="${section.href}"`);
      expect(html).toContain(`id="${section.id}"`);
    }
    for (const item of model.summary.attention.filter((item) => item.href.startsWith("#"))) {
      expect(html).toContain(`id="${item.href.slice(1)}"`);
    }
    expect(html.match(/class="back-top" href="#top"/g)?.length).toBe(6);
  });

  test("renders untrusted text safely", () => {
    const model = buildSessionOverview({ ...facts, title: '<script>alert("x")</script>' });
    expect(renderToHtml(model)).not.toContain("<script>");
    expect(renderToHtml(model)).toContain("&lt;script&gt;");
  });

  test("never renders node data from unknown input fields", () => {
    const withNodes = { ...facts, nodes: [{ id: "secret-node", label: "private" }] } as OverviewFactsInput & {
      nodes: unknown[];
    };
    const html = renderToHtml(buildSessionOverview(withNodes));
    expect(html).not.toContain("secret-node");
    expect(html).not.toContain("private");
  });

  test("rejects unsupported schema versions", () => {
    expect(() => buildSessionOverview({ ...facts, schemaVersion: 2 } as unknown as OverviewFactsInput)).toThrow(
      "Unsupported overview schema version",
    );
  });
});
