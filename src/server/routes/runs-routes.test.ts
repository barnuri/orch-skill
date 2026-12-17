import { readNodeField } from "../../../skills/orch/core/state/node-files";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import type { NodeStatus } from "../../shared/types/node-status";
import type { RunState } from "../../shared/types/run-state";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import type { ChatEnvelope } from "../../shared/types/chat-envelope";
import { orchPaths } from "../files/paths";
import { SessionChatReader } from "../runs/session-chat-reader";
import { TempHome } from "../test-support/temp-home";
import { startTestServer } from "../test-support/test-server";
import type { ServerContext } from "../types/server-context";
import { dispatchFailureStatus, readJobChatHandler } from "./runs-routes";
import type { TestServerHandle } from "../types/test-server-handle";

const RUN_ID: string = "20260903-120000-abcd";
const ETAG_PATTERN = /^"[0-9a-f]{64}"$/;

const servers: TestServerHandle[] = [];

const HARNESS_BINARIES: readonly string[] = ["claude", "copilot", "cursor-agent", "opencode", "pi"];
const realPath: string | undefined = process.env.PATH;

// Retry routes dispatch real jobs; stub every harness CLI so no test ever starts one.
beforeAll(() => {
  const stubDir = mkdtempSync(join(tmpdir(), "orch-harness-stubs-"));
  for (const name of HARNESS_BINARIES) {
    const stub = join(stubDir, name);
    writeFileSync(stub, "#!/bin/sh\necho stub\n");
    chmodSync(stub, 0o755);
  }
  process.env.PATH = `${stubDir}:${realPath ?? ""}`;
});

afterAll(() => {
  process.env.PATH = realPath;
});

function server(): TestServerHandle {
  const srv = startTestServer();
  servers.push(srv);
  return srv;
}

function node(id: string, status: NodeStatus): RunState["nodes"][number] {
  return {
    id,
    label: id,
    status,
    profile: "claude-default",
    adapter: "claude",
    job_id: null,
    started: "2026-09-03T12:00:00Z",
    finished: status === "done" ? "2026-09-03T12:01:00Z" : null,
    error: null,
    log_tail: [],
  };
}

function runState(overrides: Partial<RunState> = {}): RunState {
  return {
    run_id: RUN_ID,
    title: "three node run",
    harness_session: "sess-1",
    started: "2026-09-03T12:00:00Z",
    finished: null,
    status: "running",
    nodes: [node("a", "done"), node("b", "running"), node("c", "waiting")],
    edges: [
      ["a", "b"],
      ["a", "c"],
    ],
    ...overrides,
  };
}

function seed(srv: TestServerHandle, id: string, state: RunState | string): void {
  srv.home.write(
    `runs/${id}/state.json`,
    typeof state === "string" ? state : JSON.stringify(state),
  );
}

afterAll(() => {
  for (const srv of servers.splice(0)) {
    srv.stop();
  }
});

describe.concurrent("GET /api/runs", () => {
  test("a fresh home lists nothing", async () => {
    const srv = server();
    const res = await srv.api("/api/runs");
    expect(res.status).toBe(200);
    expect((await res.json()).runs).toEqual([]);
    expect(res.headers.get("etag")).toMatch(ETAG_PATTERN);
  });

  test("reports cache mode and ?cache=skip returns bypass metadata", async () => {
    const srv = server();
    seed(srv, RUN_ID, runState());
    const cached = await (await srv.api("/api/runs")).json();
    expect(cached.cache.mode).toBe("cache");
    expect(["hit", "miss"]).toContain(cached.cache.source);
    const bypass = await (await srv.api("/api/runs?cache=skip")).json();
    expect(bypass.cache).toMatchObject({ mode: "bypass", source: "fresh", age_ms: 0 });
  });

  test("a seeded run is summarized with per-status counts", async () => {
    const srv = server();
    seed(srv, RUN_ID, runState());
    const body = await (await srv.api("/api/runs")).json();
    expect(body.runs).toHaveLength(1);
    expect(body.runs[0].run_id).toBe(RUN_ID);
    expect(body.runs[0].counts).toMatchObject({
      waiting: 1,
      running: 1,
      done: 1,
      error: 0,
      skipped: 0,
    });
  });

  test("runs come back newest first", async () => {
    const srv = server();
    seed(srv, "20260901-090000-old", runState({ run_id: "20260901-090000-old", started: "2026-09-01T09:00:00Z" }));
    seed(srv, "20260903-120000-new", runState({ run_id: "20260903-120000-new", started: "2026-09-03T12:00:00Z" }));
    const body = await (await srv.api("/api/runs")).json();
    expect(body.runs.map((r: { run_id: string }) => r.run_id)).toEqual([
      "20260903-120000-new",
      "20260901-090000-old",
    ]);
  });

  // The ETag covers the payload only, never `generated_at` — otherwise the 2 s poll would
  // download the whole list every tick.
  test("an unchanged runs tree answers 304", async () => {
    const srv = server();
    seed(srv, RUN_ID, runState());
    const etag = (await srv.api("/api/runs")).headers.get("etag") ?? "";
    const res = await srv.api("/api/runs", { headers: { "If-None-Match": etag } });
    expect(res.status).toBe(304);
    expect(res.headers.get("etag")).toBe(etag);
  });

  test("writing another run changes the ETag", async () => {
    const srv = server();
    seed(srv, RUN_ID, runState());
    const first = (await srv.api("/api/runs")).headers.get("etag");
    seed(srv, "20260903-130000-efgh", runState({ run_id: "20260903-130000-efgh" }));
    expect((await srv.api("/api/runs")).headers.get("etag")).not.toBe(first);
  });

  test("a corrupt state.json is skipped, not fatal", async () => {
    const srv = server();
    seed(srv, RUN_ID, runState());
    seed(srv, "20260903-140000-bad", "{ not json");
    const body = await (await srv.api("/api/runs")).json();
    expect(body.runs.map((r: { run_id: string }) => r.run_id)).toEqual([RUN_ID]);
  });
});

describe.concurrent("GET /api/runs/:id", () => {
  test("it reports cache metadata and bypasses with ?cache=skip", async () => {
    const srv = server();
    seed(srv, RUN_ID, runState());
    const res = await srv.api(`/api/runs/${RUN_ID}`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.run.nodes).toHaveLength(3);
    expect(body.run.edges).toEqual([
      ["a", "b"],
      ["a", "c"],
    ]);
    expect(["hit", "miss"]).toContain(body.cache.source);
    const bypass = await (await srv.api(`/api/runs/${RUN_ID}?cache=skip`)).json();
    expect(bypass.cache).toMatchObject({ mode: "bypass", source: "fresh", age_ms: 0 });
  });

  // A running node's timing is derived from the clock, so its body (and ETag) changes every second.
  test("an unchanged run answers 304", async () => {
    const srv = server();
    seed(srv, RUN_ID, runState({ nodes: [node("a", "done"), node("b", "done"), node("c", "waiting")] }));
    const etag = (await srv.api(`/api/runs/${RUN_ID}`)).headers.get("etag") ?? "";
    const res = await srv.api(`/api/runs/${RUN_ID}`, { headers: { "If-None-Match": etag } });
    expect(res.status).toBe(304);
  });

  test("an unknown id is 404", async () => {
    const srv = server();
    expect((await srv.api("/api/runs/20260903-999999-zzzz")).status).toBe(404);
  });

  // The id alphabet forbids separators and leading dots, so no path can escape runs/.
  const rejected: readonly string[] = ["%2e%2e", "2026%2Fx", ".hidden"];
  for (const id of rejected) {
    test(`${id} is rejected as 404`, async () => {
      const srv = server();
      expect((await srv.api(`/api/runs/${id}`)).status).toBe(404);
    });
  }

  test("a corrupt state.json is a 500 that names the file, not its contents", async () => {
    const srv = server();
    seed(srv, RUN_ID, "{ not json");
    const res = await srv.api(`/api/runs/${RUN_ID}`);
    expect(res.status).toBe(500);
    expect((await res.json()).error).toContain("state.json");
  });
});

const FAKE_DISPATCH: string = resolve(import.meta.dir, "../test-support/fake-dispatch.ts");

function failedRun(): RunState {
  return runState({
    finished: "2026-09-03T12:02:00Z",
    status: "error",
    nodes: [
      { ...node("a", "error"), adapter: "claude-native", prompt: "a" },
      { ...node("b", "error"), adapter: "claude-native", prompt: "b" },
    ],
    edges: [],
  });
}

describe.concurrent("POST retry routes (fake dispatch)", () => {
  const previous = process.env["ORCH_DISPATCH"];
  beforeAll(() => {
    process.env["ORCH_DISPATCH"] = FAKE_DISPATCH;
  });
  afterAll(() => {
    if (previous === undefined) {
      delete process.env["ORCH_DISPATCH"];
    } else {
      process.env["ORCH_DISPATCH"] = previous;
    }
  });

  test("node retry answers 200 with the dispatch output", async () => {
    const srv = server();
    seed(srv, RUN_ID, failedRun());
    const res = await srv.api(`/api/runs/${RUN_ID}/nodes/a/retry`, { method: "POST" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, output: "retried a" });
  });

  test("run retry answers 200", async () => {
    const srv = server();
    seed(srv, RUN_ID, failedRun());
    const res = await srv.api(`/api/runs/${RUN_ID}/retry`, { method: "POST" });
    expect(res.status).toBe(200);
    expect((await res.json()).ok).toBe(true);
  });

  test("wrong node state returns a validation error", async () => {
    const srv = server();
    seed(srv, RUN_ID, runState({ nodes: [{ ...node("a", "done"), adapter: "claude-native", prompt: "a" }] }));
    const res = await srv.api(`/api/runs/${RUN_ID}/nodes/a/retry`, { method: "POST" });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain("not error or skipped");
  });

  test("an unknown run is a 500 from dispatch, a bad method is 405, no token is 401", async () => {
    const srv = server();
    expect((await srv.api(`/api/runs/${RUN_ID}/retry`, { method: "POST" })).status).toBe(500);
    expect((await srv.api(`/api/runs/${RUN_ID}/retry`, { method: "GET" })).status).toBe(405);
    expect((await srv.api(`/api/runs/${RUN_ID}/retry`, { method: "POST" }, false)).status).toBe(401);
  });
});

describe("POST retry routes (real dispatch.ts smoke)", () => {
  test("node retry goes through dispatch and reopens the run", async () => {
    const srv = server();
    seed(
      srv,
      RUN_ID,
      runState({
        finished: "2026-09-03T12:02:00Z",
        status: "error",
        nodes: [
          {
            ...node("a", "error"),
            profile: null,
            adapter: "claude-native",
            job_id: "old-job",
            finished: "2026-09-03T12:01:00Z",
            error: "exit=1",
            log_tail: ["boom"],
            prompt: "try again",
          },
        ],
        edges: [],
      }),
    );
    // A retry runs in the node's last repo (never the service cwd): the old job recorded it, as real jobs do.
    srv.home.write("jobs/old-job/repo", `${process.cwd()}\n`);
    const res = await srv.api(`/api/runs/${RUN_ID}/nodes/a/retry`, { method: "POST" });
    expect(res.status).toBe(200);
    const state = JSON.parse(srv.home.read(`runs/${RUN_ID}/state.json`)) as RunState;
    expect(state.status).toBe("running");
    expect(state.finished).toBeNull();
    const retried = state.nodes.find((item) => item.id === "a");
    expect(retried?.status).toBe("running");
    // Attempts live in runs/<id>/nodes/<node>/ since the state split.
    const attempts = readNodeField(srv.home.path, RUN_ID, "a", "attempts") as Array<{ job_id?: string }>;
    expect(attempts[0]?.job_id).toBe("old-job");
  }, 600_000);
});

describe.concurrent("POST stop route", () => {
  test("run stop is resumable: it marks the run and its running nodes stopped and leaves the rest", async () => {
    const srv = server();
    seed(
      srv,
      RUN_ID,
      runState({
        nodes: [
          { ...node("a", "running"), job_id: "gone-job" },
          node("b", "waiting"),
          node("c", "done"),
        ],
        edges: [],
      }),
    );
    const res = await srv.api(`/api/runs/${RUN_ID}/stop`, { method: "POST" });
    expect(res.status).toBe(200);
    const state = JSON.parse(srv.home.read(`runs/${RUN_ID}/state.json`)) as RunState;
    expect(state.status).not.toBe("cancelled");
    expect(state.stopped).toBe(true);
    expect(state.nodes.map((item): string => item.status)).toEqual(["stopped", "waiting", "done"]);
  });

  test("an unknown run is a validation error", async () => {
    const srv = server();
    const res = await srv.api("/api/runs/20260903-120000-ffff/stop", { method: "POST" });
    expect(res.status).toBe(400);
  });
});

describe.concurrent("run finish by hand", () => {
  const post = (srv: TestServerHandle, path: string, body: unknown): Promise<Response> =>
    srv.api(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const read = (srv: TestServerHandle): RunState => JSON.parse(srv.home.read(`runs/${RUN_ID}/state.json`)) as RunState;
  const settled = (): RunState =>
    runState({ nodes: [node("a", "done"), { ...node("done-gate", "waiting") }], edges: [["a", "done-gate"]] });

  test("verify lists the failures", async () => {
    const srv = server();
    seed(srv, RUN_ID, settled());
    const body = await (await srv.api(`/api/runs/${RUN_ID}/verify`)).json();
    expect(body.ok).toBe(false);
    expect(body.failures.length).toBeGreaterThan(0);
    expect(body.failures[0]).toMatchObject({ msg: expect.any(String), hint: expect.any(String) });
  });

  test("verify passes for a run with nothing open", async () => {
    const srv = server();
    seed(srv, RUN_ID, runState({ nodes: [], edges: [] }));
    expect(await (await srv.api(`/api/runs/${RUN_ID}/verify`)).json()).toEqual({ ok: true, failures: [] });
  });

  test("finish needs no reason, no verify, and skips the closure gate", async () => {
    const srv = server();
    seed(srv, RUN_ID, settled());
    const res = await post(srv, `/api/runs/${RUN_ID}/finish`, {});
    expect(res.status).toBe(200);
    const state = read(srv);
    expect(state.status).toBe("done");
    expect(state.force_finish_reason).toBe("marked done by hand");
  });

  test("finish stores the message", async () => {
    const srv = server();
    seed(srv, RUN_ID, settled());
    expect((await post(srv, `/api/runs/${RUN_ID}/finish`, { reason: "checked by hand" })).status).toBe(200);
    expect(read(srv).force_finish_reason).toBe("checked by hand");
  });

  // Regression: run 20261124-150659-6541 (six waiting nodes behind a skipped done-gate) got a 500 on every
  // Mark done, because the closure gate refused (exit 1) and the route mapped any exit 1 to 500.
  test("finish closes a run with open waiting work", async () => {
    const srv = server();
    seed(srv, RUN_ID, runState({
      nodes: [node("a", "done"), node("open-pr", "waiting"), node("verify-dev", "waiting"), node("done-gate", "skipped")],
      edges: [["a", "open-pr"], ["open-pr", "verify-dev"], ["verify-dev", "done-gate"]],
    }));
    const res = await post(srv, `/api/runs/${RUN_ID}/finish`, { reason: "abandoned" });
    expect(res.status).toBe(200);
    expect(read(srv).status).toBe("done");
  });

  test("a CLI refusal is 409, a usage error 400, anything else 500", () => {
    const refused = "run finish refused: node a5-open-pr is waiting";
    expect(dispatchFailureStatus({ code: 1, out: "", err: refused })).toBe(409);
    expect(dispatchFailureStatus({ code: 1, out: refused, err: "" })).toBe(409);
    expect(dispatchFailureStatus({ code: 2, out: "", err: "run x: unknown run" })).toBe(400);
    expect(dispatchFailureStatus({ code: 1, out: "", err: "boom" })).toBe(500);
  });

  test("node done takes an optional reason", async () => {
    const srv = server();
    seed(srv, RUN_ID, runState({ nodes: [node("a", "waiting")], edges: [] }));
    expect((await post(srv, `/api/runs/${RUN_ID}/nodes/a/done`, {})).status).toBe(200);
    expect((await post(srv, `/api/runs/${RUN_ID}/nodes/a/done`, { reason: "did it myself" })).status).toBe(200);
    expect(read(srv).nodes[0]?.status).toBe("done");
  });

  test("node reviewed marks it reviewed and keeps the verdict", async () => {
    const srv = server();
    seed(srv, RUN_ID, runState({ nodes: [{ ...node("a", "done"), result: { verdict: "partial", summary: "half", follow_up: "more", at: "x" } }], edges: [] }));
    expect((await post(srv, `/api/runs/${RUN_ID}/nodes/a/reviewed`, { reason: "read the diff" })).status).toBe(200);
    const done = read(srv).nodes[0] as { reviewed?: boolean; reviewed_reason?: string; result?: { verdict: string } };
    expect(done).toMatchObject({ reviewed: true, reviewed_reason: "read the diff", result: { verdict: "partial" } });
  });
});

// --- GET /api/jobs/:id/chat ---------------------------------------------------
// Driven through the handler rather than the test server: the route is wired with the default
// reader, which would read the developer's own ~/.claude.

const CHAT_JOB_ID: string = "20260915-120001-pid-1-1-1";
const CHAT_SESSION: string = "503edded-727a-4e03-86df-3b7ba63f7d8f";

const chatHomes: TempHome[] = [];
const claudeHomes: string[] = [];

function orchHomeWithSession(session: string | null): TempHome {
  const home = TempHome.create();
  chatHomes.push(home);
  if (session !== null) {
    home.write(`jobs/${CHAT_JOB_ID}/session`, `${session}\n`);
  } else {
    home.write(`jobs/${CHAT_JOB_ID}/log`, "output only\n");
  }
  return home;
}

function claudeHomeWithTurns(): string {
  const home = mkdtempSync(join(tmpdir(), "orch-claude-route-"));
  claudeHomes.push(home);
  const project = join(home, "projects", "-Users-someone-repo");
  mkdirSync(project, { recursive: true });
  const lines = [
    JSON.stringify({ uuid: "u1", type: "user", message: { role: "user", content: "go" } }),
    JSON.stringify({
      uuid: "a1",
      type: "assistant",
      message: { role: "assistant", content: [{ type: "text", text: "went" }] },
    }),
  ];
  writeFileSync(join(project, `${CHAT_SESSION}.jsonl`), `${lines.join("\n")}\n`);
  return home;
}

function chatContext(home: TempHome): ServerContext {
  return {
    paths: orchPaths(home.path),
    bindHost: "127.0.0.1",
    hostname: "test",
    tokenDigest: new Uint8Array(),
    requireToken: false,
    requireRemoteToken: false,
    harnesses: ["claude"],
    outcomes: ["success"],
  };
}

function chatRequest(): Request {
  return new Request("http://test.invalid/api/jobs/x/chat");
}

afterAll(() => {
  for (const home of chatHomes.splice(0)) {
    home.dispose();
  }
  const dirs = claudeHomes.splice(0);
  const trashBin = Bun.which("trash");
  if (trashBin !== null && dirs.length > 0) {
    Bun.spawnSync([trashBin, ...dirs], { stdout: "ignore", stderr: "ignore" });
  }
});

describe("readJobChatHandler", () => {
  test("returns the session's turns for a job that recorded one", async () => {
    const handler = readJobChatHandler(
      chatContext(orchHomeWithSession(CHAT_SESSION)),
      new SessionChatReader(claudeHomeWithTurns()),
    );
    const res = await handler(chatRequest(), { id: CHAT_JOB_ID });
    expect(res.status).toBe(200);
    const body = (await res.json()) as ChatEnvelope;
    expect(body.job_id).toBe(CHAT_JOB_ID);
    expect(body.session).toBe(CHAT_SESSION);
    expect(body.turns.map((turn) => turn.text)).toEqual(["go", "went"]);
    expect(body.truncated).toBe(false);
    expect(res.headers.get("ETag")).toMatch(ETAG_PATTERN);
  });

  test("304s when the client already has the turns", async () => {
    const handler = readJobChatHandler(
      chatContext(orchHomeWithSession(CHAT_SESSION)),
      new SessionChatReader(claudeHomeWithTurns()),
    );
    const first = await handler(chatRequest(), { id: CHAT_JOB_ID });
    const etag = first.headers.get("ETag") ?? "";
    const req = new Request("http://test.invalid/api/jobs/x/chat", {
      headers: { "If-None-Match": etag },
    });
    expect((await handler(req, { id: CHAT_JOB_ID })).status).toBe(304);
  });

  test("404s for a job orch assigned no session — every adapter but claude", async () => {
    const handler = readJobChatHandler(
      chatContext(orchHomeWithSession(null)),
      new SessionChatReader(claudeHomeWithTurns()),
    );
    expect((await handler(chatRequest(), { id: CHAT_JOB_ID })).status).toBe(404);
  });

  test("404s when the session has no transcript on disk", async () => {
    const handler = readJobChatHandler(
      chatContext(orchHomeWithSession("11111111-2222-3333-4444-555555555555")),
      new SessionChatReader(claudeHomeWithTurns()),
    );
    expect((await handler(chatRequest(), { id: CHAT_JOB_ID })).status).toBe(404);
  });

  test("404s for an unknown job id", async () => {
    const handler = readJobChatHandler(
      chatContext(orchHomeWithSession(CHAT_SESSION)),
      new SessionChatReader(claudeHomeWithTurns()),
    );
    expect((await handler(chatRequest(), { id: "20260101-000000-pid-9-9-9" })).status).toBe(404);
  });
});

import { slimRun } from "./runs-routes";
test("slimRun drops log tails and keeps only the newest selection event", () => {
  const run = slimRun({ nodes: [{ id: "a", log_tail: ["x"], selection_history: [{ seq: 1 }, { seq: 3 }, { seq: 2 }], attempts: [{ log_tail: ["y"], error: null }] }, { id: "b", log_tail: [] }] });
  const a = run.nodes[0] as Record<string, unknown>;
  expect(a.log_tail).toEqual([]);
  expect(a.selection_history).toEqual([{ seq: 3 }]);
  expect(a.attempts).toEqual([{ log_tail: [], error: null }]);
  expect((run.nodes[1] as Record<string, unknown>).selection_history).toBeUndefined();
});
