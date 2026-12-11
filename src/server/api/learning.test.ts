import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { startTestServer } from "../test-support/test-server";

async function json(res: Response): Promise<unknown> {
  return res.json();
}

test("learning API records outcomes and manages repository lessons", async () => {
  const srv = startTestServer();
  try {
    const outcome = await srv.api("/api/learning/outcomes", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        profile: "claude-default",
        outcome: "success",
        task_kind: "fix",
        source: "github",
        evidence: { pr: 42 },
      }),
    });
    expect(outcome.status).toBe(200);
    const memory = JSON.parse(readFileSync(srv.home.resolve("memory.json"), "utf8"));
    expect(memory[0]).toMatchObject({ source: "github", evidence: { pr: 42 } });

    const created = await srv.api("/api/learning/lessons", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        repo: "barnuri/orch-skill",
        text: "Run focused tests first.",
        evidence: [{ type: "review", id: "42", detail: "The focused test caught the bug." }],
      }),
    });
    expect(created.status).toBe(200);
    const lesson = (await json(created)) as { id: string; status: string };
    expect(lesson.status).toBe("applied");

    expect((await srv.api(`/api/learning/lessons/${lesson.id}/revert`, { method: "POST" })).status).toBe(200);
    const listed = await srv.api("/api/learning/lessons?repo=barnuri%2Forch-skill");
    expect(await listed.json()).toMatchObject([{ id: lesson.id, status: "reverted" }]);
    expect((await srv.api(`/api/learning/lessons/${lesson.id}/apply`, { method: "POST" })).status).toBe(200);
    const outcomeId = memory[0].id as string;
    expect((await srv.api(`/api/learning/outcomes/${outcomeId}/revert`, { method: "POST" })).status).toBe(200);
    const reverted = JSON.parse(readFileSync(srv.home.resolve("memory.json"), "utf8"));
    expect(reverted[0]).toMatchObject({ id: outcomeId, revert_evidence: { outcomeId } });
  } finally {
    srv.stop();
  }
}, 15_000);

test("learning API lists archived improvement branches", async () => {
  const srv = startTestServer();
  try {
    const posted = await srv.api("/api/learning/archive", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        branch: "improve/2026-12-10/cache",
        slug: "cache",
        reason: "Candidate did not beat the baseline.",
        baselineScore: 0.8,
        candidateScore: 0.7,
        createdAt: "2026-12-10T00:00:00.000Z",
        pullRequestUrl: null,
      }),
    });
    expect(posted.status).toBe(200);
    const secondPost = await srv.api("/api/learning/archive", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        branch: "improve/2026-12-10/router",
        slug: "router",
        reason: "Candidate passed.",
        baselineScore: 0.7,
        candidateScore: 0.9,
        createdAt: "2026-12-10T00:01:00.000Z",
        pullRequestUrl: "https://example.test/pr/2",
      }),
    });
    expect(secondPost.status).toBe(200);
    const result = await srv.api("/api/learning/archive");
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject([
      { branch: "improve/2026-12-10/router" },
      { branch: "improve/2026-12-10/cache" },
    ]);
  } finally {
    srv.stop();
  }
});

test("learning API validates bodies and reports unknown lessons", async () => {
  const srv = startTestServer();
  try {
    expect(
      (
        await srv.api("/api/learning/outcomes", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ profile: "", outcome: "won" }),
        })
      ).status,
    ).toBe(400);
    expect((await srv.api("/api/learning/lessons/missing/revert", { method: "POST" })).status).toBe(404);
  } finally {
    srv.stop();
  }
});
