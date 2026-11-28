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
  skills: [{ name: "dev-guidelines", loads: 3 }, { name: "code-gen", loads: 1 }],
  repos: [{
    name: "/work/acme/api",
    path: "/work/acme/api",
    defaultBranch: "main",
    usage: { usd: 4, tokens: 1000, models: [{ name: "model-a", usd: 3, tokens: 700 }, { name: "model-b", usd: 1, tokens: 300 }] },
    commits: [{ sha: "abcdef123", subject: "Add overview", at: "2026-11-28T11:00:00Z" }],
    pullRequests: [{ url: "https://github.com/acme/api/pull/4", number: 4, title: "Add overview", state: "open", ci: "passed", deploy: "pending" }],
  }],
  stalled: [{ label: "validation", reason: "CI not reported", since: "2026-11-28T11:00:00Z" }],
  waiting: [{ label: "release", reason: "CI gate" }],
  timeline: [{ kind: "commit", at: "2026-11-28T11:00:00Z", title: "Commit created" }],
  questions: [{ question: "Deploy?", answer: "After CI." }],
};

describe("session overview builder", () => {
  test("aggregates usage and preserves required section order", () => {
    const model = buildSessionOverview(facts);
    expect(model.totals).toMatchObject({ repos: 1, commits: 1, pullRequests: 1 });
    expect(model.totals.usage).toMatchObject({ usd: 4, tokens: 1000 });
    expect(model.totals.usage.models[0]).toMatchObject({ name: "model-a", costShare: 0.75 });
    const html = renderToHtml(model);
    const sections = ["Session totals", "Repositories", "Skill loads", "Stalled and waiting", "Timeline", "Questions and answers"]
      .map((text) => html.indexOf(text));
    expect(sections).toEqual([...sections].sort((left, right) => left - right));
  });

  test("renders untrusted text safely", () => {
    const model = buildSessionOverview({ ...facts, title: '<script>alert("x")</script>' });
    expect(renderToHtml(model)).not.toContain("<script>");
    expect(renderToHtml(model)).toContain("&lt;script&gt;");
  });

  test("never renders node data from unknown input fields", () => {
    const withNodes = { ...facts, nodes: [{ id: "secret-node", label: "private" }] } as OverviewFactsInput & { nodes: unknown[] };
    const html = renderToHtml(buildSessionOverview(withNodes));
    expect(html).not.toContain("secret-node");
    expect(html).not.toContain("private");
  });

  test("rejects unsupported schema versions", () => {
    expect(() => buildSessionOverview({ ...facts, schemaVersion: 2 } as unknown as OverviewFactsInput)).toThrow("Unsupported overview schema version");
  });
});
