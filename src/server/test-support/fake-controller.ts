export interface FakeControllerCall {
  readonly method: string;
  readonly path: string;
  readonly authorization: string | null;
  readonly body: unknown;
}

const TASK = {
  id: "t-1", repo: "barnuri/demo", issue: 7, issue_url: "https://github.com/barnuri/demo/issues/7",
  state: "running", pr_url: null, attempts: 1, started: "2026-12-12T10:00:00Z", updated: "2026-12-12T10:01:00Z",
  model: "free/private", policy: "no-train",
};

/** A stand-in for the agent-sandbox controller API (src/ui-api), for tests only. */
export function startFakeController(token: string): { readonly url: string; readonly calls: FakeControllerCall[]; stop(): void } {
  const calls: FakeControllerCall[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      const text = req.method === "POST" ? await req.text() : "";
      calls.push({
        method: req.method,
        path: `${url.pathname}${url.search}`,
        authorization: req.headers.get("authorization"),
        body: text === "" ? null : JSON.parse(text),
      });
      if (req.headers.get("authorization") !== `Bearer ${token}`) {
        return Response.json({ error: "unauthorized" }, { status: 401 });
      }
      if (url.pathname === "/tasks" && req.method === "GET") return Response.json([TASK]);
      if (url.pathname === "/tasks" && req.method === "POST") return Response.json({ id: "t-2", issue_url: "https://github.com/barnuri/demo/issues/8" }, { status: 201 });
      if (url.pathname === "/tasks/t-1") return Response.json(TASK);
      if (url.pathname === "/tasks/t-1/events") {
        const encoder = new TextEncoder();
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(encoder.encode('event: state\ndata: {"state":"running"}\n\n'));
              controller.enqueue(encoder.encode('event: log\ndata: {"line":"cloning"}\n\n'));
              controller.close();
            },
          }),
          { headers: { "Content-Type": "text/event-stream" } },
        );
      }
      if (url.pathname === "/chat") {
        return new Response("The repo has one package.", { headers: { "Content-Type": "text/plain", "X-Chat-Id": "c-1" } });
      }
      if (req.method === "POST") return Response.json({ ok: true }, { status: 202 });
      return Response.json({ error: "not found" }, { status: 404 });
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, calls, stop: () => { void server.stop(true); } };
}
