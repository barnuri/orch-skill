// The delivery gate for watchdog and orch tells to a coordinator on the shared opencode service: held while the
// session runs, waits on a question or has queued prompts; then one digest prompt for all of them, without the
// stale and superseded goal nudges. Asks and the user's tells keep the direct route.
import { test, expect } from "bun:test";
import { join } from "node:path";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { orch, seedHome, tempDir, writeJson, runState, autoCleanup } from "../helpers";
autoCleanup();

const PW = "pw";
const SID = "ses_gatemain1";
const BASIC = "Basic " + Buffer.from(`opencode:${PW}`).toString("base64");
const IDLE = { active: {}, form: [], inbox: [] };

// A fake service whose gate reads come from <dir>/gate.json on every request; POSTs are logged one per line.
async function fakeService() {
  const dir = tempDir("orch-gate-svc-");
  const log = join(dir, "requests");
  const gate = join(dir, "gate.json");
  writeFileSync(gate, JSON.stringify(IDLE));
  const script = join(dir, "svc.ts");
  writeFileSync(script, `
    import { appendFileSync, readFileSync } from "node:fs";
    const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch(req) {
      const u = new URL(req.url);
      if (req.headers.get("authorization") !== ${JSON.stringify(BASIC)}) return new Response("no", { status: 401 });
      if (req.method === "GET") {
        const g = JSON.parse(readFileSync(${JSON.stringify(gate)}, "utf8"));
        if (u.pathname === "/api/info") return Response.json({ version: "2.4.1" });
        if (u.pathname === "/api/session/active") return Response.json({ data: g.active });
        if (u.pathname.endsWith("/form")) return Response.json({ data: g.form });
        if (u.pathname.endsWith("/inbox")) return Response.json({ data: g.inbox });
        return new Response("not found", { status: 404 });
      }
      return req.text().then((b) => { appendFileSync(${JSON.stringify(log)}, JSON.stringify({ path: u.pathname, body: JSON.parse(b) }) + "\\n"); return Response.json({ ok: true }); });
    } });
    process.stdout.write(String(s.port));
  `);
  const p = Bun.spawn([process.execPath, script], { stdout: "pipe" });
  const port = Number(new TextDecoder().decode((await p.stdout.getReader().read()).value).trim());
  const file = join(dir, "service.json");
  writeFileSync(file, JSON.stringify({ url: `http://127.0.0.1:${port}`, version: "2.4.1", pid: p.pid, password: PW }));
  return {
    file,
    setGate: (g: Partial<typeof IDLE> & { active?: Record<string, unknown> }) => writeFileSync(gate, JSON.stringify({ ...IDLE, ...g })),
    posts: (): Array<{ path: string; body: { text: string; delivery: string } }> =>
      existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [],
    stop: () => p.kill(),
  };
}

function inboxOrch(home: string, run: string): any[] {
  const dir = join(home, "runs", run, "inbox", "orch");
  return readdirSync(dir).filter((f) => f.endsWith(".json")).sort((a, b) => parseInt(a, 10) - parseInt(b, 10)).map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")));
}

async function setup() {
  const svc = await fakeService();
  const home = seedHome();
  const o = orch(home, { ORCH_OPENCODE_SERVICE_JSON: svc.file, OPENCODE_SESSION_ID: SID });
  const run = o("run", "start", "tell-gate").out.trim();
  o("use", run);
  return { svc, home, o, run };
}

test("a watchdog or orch tell is held while the session is busy, asks a question or has queued prompts", async () => {
  const { svc, home, o, run } = await setup();
  try {
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ active: { [SID]: { type: "running" } } }, "held: coordinator is busy"],
      [{ form: [{ id: "q1" }] }, "held: coordinator has an open question"],
      [{ inbox: [{ id: "p1" }] }, "held: coordinator has queued prompts"],
    ];
    for (const [i, [gate, why]] of cases.entries()) {
      svc.setGate(gate);
      const from = i === 0 ? "watchdog" : "orch";
      const r = o("node", "tell", run, "coordinator", `note ${i}`, "--from", from);
      expect(r.out).toMatch(/coordinator held/);
      expect(inboxOrch(home, run).find((m) => m.text === `note ${i}`)).toMatchObject({ status: "pending", last_error: why, tries: 0, delivered_at: null });
    }
    expect(svc.posts()).toEqual([]);
    expect(runState(home, run).coordinator?.unreachable ?? null).toBeNull();
  } finally { svc.stop(); }
});

test("an ask and a user tell bypass the gate while the session is busy", async () => {
  const { svc, home, o, run } = await setup();
  try {
    o("node", "add", run, "a", "work a");
    svc.setGate({ active: { [SID]: { type: "running" } } });
    expect(o("node", "tell", run, "coordinator", "from the user", "--from", "user").out).toMatch(/coordinator delivered/);
    expect(o("node", "ask", run, "a", "Which DB?").out).toMatch(/asked/);
    const msgs = inboxOrch(home, run);
    expect(msgs.find((m) => m.text === "from the user")).toMatchObject({ status: "delivered", via: "opencode-service" });
    expect(msgs.find((m) => m.kind === "ask")).toMatchObject({ status: "delivered", via: "opencode-service" });
    expect(svc.posts().length).toBe(2);
  } finally { svc.stop(); }
});

test("the sweep sends the held tells as one digest prompt once the gate opens", async () => {
  const { svc, home, o, run } = await setup();
  try {
    svc.setGate({ active: { [SID]: { type: "running" } } });
    for (const t of ["one", "two", "three"]) expect(o("node", "tell", run, "coordinator", t).out).toMatch(/held/);
    const busy = o("run-util", "sweep", run);
    expect(busy.out).toMatch(/m1 held/);
    expect(busy.out).toMatch(/m3 held/);
    expect(svc.posts()).toEqual([]);
    svc.setGate({});
    const swept = o("run-util", "sweep", run);
    expect(swept.out).toMatch(/m1 delivered/);
    const posts = svc.posts();
    expect(posts.length).toBe(1);
    expect(posts[0]!.path).toBe(`/api/session/${SID}/prompt`);
    expect(posts[0]!.body.delivery).toBe("queue");
    expect(posts[0]!.body.text).toBe("3 orch updates:\nm1 orch: one\nm2 orch: two\nm3 orch: three");
    for (const m of inboxOrch(home, run)) expect(m).toMatchObject({ status: "delivered", via: "digest" });
  } finally { svc.stop(); }
});

test("stale, acked and superseded goal nudges are dropped before the digest", async () => {
  const { svc, home, o, run } = await setup();
  try {
    writeJson(join(home, "watchdog", run, "goal-loop.json"), {
      stalls: {
        "watch-missing": { signature: "run-watch", since: 1, lastNudged: 1, count: 2 },
        "ready-undispatched": { signature: "a,b", since: 1, lastNudged: 1, count: 1 },
      },
    });
    writeJson(join(home, "watchdog", run, "goal-ack.json"), { "ready-undispatched": { signature: "a,b", at: "2026-12-10T00:00:00Z" } });
    svc.setGate({ inbox: [{ id: "p1" }] });
    o("node", "tell", run, "coordinator", "watch-missing: first", "--from", "watchdog");
    o("node", "tell", run, "coordinator", "ready-undispatched: a,b", "--from", "watchdog");
    o("node", "tell", run, "coordinator", "running-idle: x", "--from", "watchdog");
    o("node", "tell", run, "coordinator", "watch-missing: second", "--from", "watchdog");
    o("node", "tell", run, "coordinator", "plain note", "--from", "orch");
    svc.setGate({});
    o("run-util", "sweep", run);
    const posts = svc.posts();
    expect(posts.length).toBe(1);
    expect(posts[0]!.body.text).toBe("2 orch updates:\nm4 watchdog: watch-missing: second\nm5 orch: plain note");
    const byId = Object.fromEntries(inboxOrch(home, run).map((m) => [m.id, m]));
    expect(byId.m1).toMatchObject({ status: "dropped", drop_reason: "superseded by m4", delivered_at: null });
    expect(byId.m2).toMatchObject({ status: "dropped", drop_reason: "stale: ready-undispatched a,b acked" });
    expect(byId.m3).toMatchObject({ status: "dropped", drop_reason: "stale: no open running-idle stall" });
    expect(byId.m4).toMatchObject({ status: "delivered", via: "digest" });
    expect(byId.m5).toMatchObject({ status: "delivered", via: "digest" });
  } finally { svc.stop(); }
});

test("a service without the gate reads keeps today's direct route", async () => {
  const { svc, home, o, run } = await setup();
  try {
    svc.setGate({ active: null as unknown as Record<string, unknown> });
    expect(o("node", "tell", run, "coordinator", "direct", "--from", "watchdog").out).toMatch(/coordinator delivered/);
    expect(inboxOrch(home, run)[0]).toMatchObject({ status: "delivered", via: "opencode-service" });
  } finally { svc.stop(); }
});
