import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { StatusSourceRegistry } from "../health/status-sources";
import { startTestServer } from "../test-support/test-server";

const TOKEN = "dispatcher-secret-token";
const VARIABLE = "AGENT_SANDBOX_STATUS_TOKEN";
const original = process.env[VARIABLE];

interface Call { method: string; path: string; authorization: string | null; body: unknown }
const calls: Call[] = [];
const SESSION = { id: "s-1", title: "Look", repos: ["barnuri/demo"], created: "2026-12-13T10:00:00Z", last_activity: "2026-12-13T10:01:00Z", running: false, waiting: false };
const sse = 'event: row\ndata: {"row":{"id":"m-1"}}\n\nevent: delta\ndata: {"id":"m-1","text":"hi"}\n\nevent: done\ndata: {}\n\n';

let fake: ReturnType<typeof Bun.serve>;
let srv: ReturnType<typeof startTestServer>;

beforeAll(() => {
  fake = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      const text = req.method === "GET" ? "" : await req.text();
      calls.push({ method: req.method, path: `${url.pathname}${url.search}`, authorization: req.headers.get("authorization"), body: text === "" ? null : JSON.parse(text) });
      const p = url.pathname;
      if (p === "/chat/sessions" && req.method === "GET") return Response.json({ sessions: [SESSION] });
      if (p === "/chat/sessions" && req.method === "POST") return Response.json(SESSION, { status: 201 });
      if (p === "/chat/sessions/s-1" && req.method === "GET") return Response.json({ session: SESSION, messages: [] });
      if (p === "/chat/sessions/s-1" && req.method === "PATCH") return Response.json({ ...SESSION, repos: ["a/b", "c/d"] });
      if (p === "/chat/sessions/s-1/task") return Response.json({ group_id: "g-1", children: [] }, { status: 201 });
      if (p.endsWith("/messages") || p.includes("/questions/")) return new Response(sse, { headers: { "Content-Type": "text/event-stream" } });
      return Response.json({ error: "not found" }, { status: 404 });
    },
  });
  srv = startTestServer({ sandboxAccess: { visible: async () => true, owner: async () => true } });
  process.env[VARIABLE] = TOKEN;
  new StatusSourceRegistry(srv.home.path).create({
    id: "agent-dispatcher", name: "agent-sandbox", url: `http://127.0.0.1:${fake.port}/status`, headers_from_env: { Authorization: VARIABLE },
  });
});

afterAll(() => {
  srv.stop();
  void fake.stop(true);
  if (original === undefined) delete process.env[VARIABLE];
  else process.env[VARIABLE] = original;
});

const send = (method: string, path: string, body?: unknown): Promise<Response> =>
  srv.api(path, { method, headers: { "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const last = (): Call => calls[calls.length - 1] as Call;

describe("/api/sandbox/chat/sessions", () => {
  test("lists sessions with the server-side token", async () => {
    const res = await send("GET", "/api/sandbox/chat/sessions");
    const text = await res.text();
    expect(res.status).toBe(200);
    expect(JSON.parse(text).sessions[0].id).toBe("s-1");
    expect(text).not.toContain(TOKEN);
    expect(last()).toMatchObject({ method: "GET", path: "/chat/sessions", authorization: `Bearer ${TOKEN}` });
  });

  test("creates a session and validates repos", async () => {
    expect((await send("POST", "/api/sandbox/chat/sessions", { repos: ["barnuri/demo"], title: "Look" })).status).toBe(201);
    expect(last().body).toEqual({ repos: ["barnuri/demo"], title: "Look" });
    expect((await send("POST", "/api/sandbox/chat/sessions", { repos: [] })).status).toBe(400);
    expect((await send("POST", "/api/sandbox/chat/sessions", { repos: ["not a repo"] })).status).toBe(400);
    expect((await send("POST", "/api/sandbox/chat/sessions", { repos: Array.from({ length: 7 }, (_, i) => `a/r${i}`) })).status).toBe(400);
    expect((await send("POST", "/api/sandbox/chat/sessions", { repos: ["a/b"], extra: 1 })).status).toBe(400);
  });

  test("reads one session and rejects a bad id", async () => {
    const res = await send("GET", "/api/sandbox/chat/sessions/s-1");
    expect((await res.json()).messages).toEqual([]);
    expect(last().path).toBe("/chat/sessions/s-1");
    expect((await send("GET", "/api/sandbox/chat/sessions/..%2Fadmin")).status).toBe(400);
  });

  test("patches the repo set as PATCH", async () => {
    const res = await send("PATCH", "/api/sandbox/chat/sessions/s-1", { repos: ["a/b", "c/d"] });
    expect(res.status).toBe(200);
    expect(last()).toMatchObject({ method: "PATCH", path: "/chat/sessions/s-1", body: { repos: ["a/b", "c/d"] } });
    expect((await send("PATCH", "/api/sandbox/chat/sessions/s-1", { repos: [] })).status).toBe(400);
  });

  test("messages and question answers stream through untouched", async () => {
    const res = await send("POST", "/api/sandbox/chat/sessions/s-1/messages", { text: "hello" });
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    expect(await res.text()).toContain('event: delta\ndata: {"id":"m-1","text":"hi"}');
    expect(last()).toMatchObject({ method: "POST", path: "/chat/sessions/s-1/messages", body: { text: "hello" } });
    expect((await send("POST", "/api/sandbox/chat/sessions/s-1/messages", { text: " " })).status).toBe(400);

    const answered = await send("POST", "/api/sandbox/chat/sessions/s-1/questions/call_1", { answers: [["Yes"]] });
    expect(await answered.text()).toContain("event: done");
    expect(last()).toMatchObject({ path: "/chat/sessions/s-1/questions/call_1", body: { answers: [["Yes"]] } });
    await send("POST", "/api/sandbox/chat/sessions/s-1/questions/call_1", { answers: null });
    expect(last().body).toEqual({ answers: null });
    expect((await send("POST", "/api/sandbox/chat/sessions/s-1/questions/call_1", {})).status).toBe(400);
  });

  test("create task forwards and returns the group shape", async () => {
    const res = await send("POST", "/api/sandbox/chat/sessions/s-1/task", { title: "From chat" });
    expect(res.status).toBe(201);
    expect((await res.json()).group_id).toBe("g-1");
    expect(last()).toMatchObject({ path: "/chat/sessions/s-1/task", body: { title: "From chat" } });
  });

  test("requires the orch token", async () => {
    expect((await srv.api("/api/sandbox/chat/sessions", {}, false)).status).toBe(401);
  });
});
