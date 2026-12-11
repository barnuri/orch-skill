import { afterAll, afterEach, describe, expect, mock, test } from "bun:test";
import type { ReactElement } from "react";
import { installDom } from "../test/dom";
import type { Lesson } from "../../../skills/orch/core/lessons";
import type { ApiResult } from "../api/result";

const uninstall = installDom();
const { fireEvent, render, screen, waitFor, cleanup } = await import("@testing-library/react");
const { QueryClient, QueryClientProvider } = await import("@tanstack/react-query");
const { ToastProvider } = await import("../components/Toast");
const { ConfirmProvider } = await import("../components/ConfirmDialog");
const { api } = await import("../api/client");
const { queryClient, dropEtags } = await import("../api/queries");
const { NAV_LINKS, parseRoute, SECTION_HREF } = await import("../router/route");
const { improvementsFromOverview } = await import("./LearningPage");

const originalGetLessons = api.getLessons;
const originalGetLearningArchive = api.getLearningArchive;
const originalChangeLesson = api.changeLesson;
const originalGetDocument = api.getDocument;
const originalGetRuns = api.getRuns;
const originalRevertLearningOutcome = api.revertLearningOutcome;

afterEach(() => {
  cleanup();
  queryClient.clear();
  dropEtags();
  api.getLessons = originalGetLessons;
  api.getLearningArchive = originalGetLearningArchive;
  api.changeLesson = originalChangeLesson;
  api.getDocument = originalGetDocument;
  api.getRuns = originalGetRuns;
  api.revertLearningOutcome = originalRevertLearningOutcome;
});
afterAll(uninstall);

function wrap(element: ReactElement): ReturnType<typeof render> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ConfirmProvider>
        <ToastProvider>{element}</ToastProvider>
      </ConfirmProvider>
    </QueryClientProvider>,
  );
}

describe("Learning page", () => {
  test("registers its route and navigation", () => {
    expect(parseRoute("#/learning")).toEqual({ kind: "learning" });
    expect(SECTION_HREF.learning).toBe("#/learning");
    expect(NAV_LINKS).toContainEqual({ href: "#/learning", label: "Learning" });
  });

  test("parses improvement scores and ignores unrelated PRs", () => {
    const improvements = improvementsFromOverview("run-1", {
      run_id: "run-1",
      pull_requests: [
        {
          repo: "barnuri/a",
          url: "https://example.test/1",
          title: "sandbox/improve: baseline: 60%, eval: 82%",
          branch: "sandbox/improve/weekly",
        },
        { repo: "barnuri/a", url: "https://example.test/2", title: "Regular feature", branch: "sandbox/feature" },
      ],
    } as never);
    expect(improvements).toHaveLength(1);
    expect(improvements[0]).toMatchObject({ score: 82, baseline: 60 });
  });

  test("shows archived branches with score evidence", async () => {
    api.getLessons = mock(async (): Promise<ApiResult<Lesson[]>> => ({ kind: "ok", body: [], etag: null }));
    api.getLearningArchive = mock(async (): ReturnType<typeof originalGetLearningArchive> => ({
      kind: "ok",
      body: [
        {
          branch: "improve/2026-12-10/cache",
          slug: "cache",
          reason: "No measured gain.",
          baselineScore: 0.8,
          candidateScore: 0.7,
          createdAt: "2026-12-10T00:00:00.000Z",
          pullRequestUrl: null,
        },
      ],
      etag: null,
    }));
    api.getDocument = mock(async (): ReturnType<typeof originalGetDocument> => ({
      kind: "ok",
      body: { document: [], issues: [], limits: { max_body_bytes: 1 }, enums: [] },
      etag: "1",
    }));
    api.getRuns = mock(async (): ReturnType<typeof originalGetRuns> => ({
      kind: "ok",
      body: { generated_at: "2026-12-10T12:00:00.000Z", runs: [] },
      etag: null,
    }));
    const { LearningPage } = await import("./LearningPage");
    wrap(<LearningPage />);
    expect(await screen.findByText("improve/2026-12-10/cache")).toBeTruthy();
    expect(screen.getByText("No measured gain.")).toBeTruthy();
  });

  test("reverts a routing outcome only after confirmation", async () => {
    api.getLessons = mock(async (): Promise<ApiResult<Lesson[]>> => ({ kind: "ok", body: [], etag: null }));
    api.getLearningArchive = mock(async (): ReturnType<typeof originalGetLearningArchive> => ({
      kind: "ok",
      body: [],
      etag: null,
    }));
    api.getDocument = mock(async (): ReturnType<typeof originalGetDocument> => ({
      kind: "ok",
      body: {
        document: [
          {
            ts: "2026-12-10T12:00:00.000Z",
            id: "memory-1",
            profile: "opencode-free",
            task_kind: "bugfix",
            outcome: "success",
            source: "agent-sandbox",
            evidence: { taskId: "task-1" },
          },
        ],
        issues: [],
        limits: { max_body_bytes: 1000 },
        enums: [],
      },
      etag: "1",
    }));
    api.getRuns = mock(async (): ReturnType<typeof originalGetRuns> => ({
      kind: "ok",
      body: { generated_at: "2026-12-10T12:00:00.000Z", runs: [] },
      etag: null,
    }));
    const reverted = mock(async (): ReturnType<typeof originalRevertLearningOutcome> => ({
      kind: "ok",
      body: { ok: true },
      etag: null,
    }));
    api.revertLearningOutcome = reverted;
    const { LearningPage } = await import("./LearningPage");
    wrap(<LearningPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Revert outcome" }));
    expect(reverted).not.toHaveBeenCalled();
    fireEvent.click((await screen.findAllByRole("button", { name: "Revert outcome" })).at(-1) as HTMLElement);
    await waitFor(() => expect(reverted).toHaveBeenCalledWith("memory-1"));
  });

  test("loads lessons and reverts one with an explicit action", async () => {
    const lesson: Lesson = {
      id: "lesson-1",
      repo: "barnuri/orch-skill",
      text: "Run the focused test first.",
      status: "applied",
      evidence: [{ type: "run", id: "r1", detail: "Focused test caught the regression." }],
      created_at: "2026-12-10T12:00:00.000Z",
      applied_at: "2026-12-10T12:00:00.000Z",
      reverted_at: null,
    };
    api.getLessons = mock(async (): Promise<ApiResult<Lesson[]>> => ({ kind: "ok", body: [lesson], etag: null }));
    api.getLearningArchive = mock(async (): ReturnType<typeof originalGetLearningArchive> => ({
      kind: "ok",
      body: [],
      etag: null,
    }));
    const changed = mock(async (): Promise<ApiResult<{ ok: boolean }>> => ({
      kind: "ok",
      body: { ok: true },
      etag: null,
    }));
    api.changeLesson = changed;
    api.getDocument = mock(async (): ReturnType<typeof originalGetDocument> => ({
      kind: "ok",
      body: { document: [], issues: [], limits: { max_body_bytes: 1 }, enums: [] },
      etag: "1",
    }));
    api.getRuns = mock(async (): ReturnType<typeof originalGetRuns> => ({
      kind: "ok",
      body: { generated_at: "2026-12-10T12:00:00.000Z", runs: [] },
      etag: null,
    }));
    const { LearningPage } = await import("./LearningPage");
    wrap(<LearningPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Revert lesson" }));
    await waitFor(() => expect(changed).toHaveBeenCalledWith("lesson-1", "revert"));
  });
});
