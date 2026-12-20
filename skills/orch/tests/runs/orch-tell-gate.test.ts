// The delivery gate for watchdog and orch tells to a coordinator on the shared opencode service: held while the
// session runs, waits on a question or has queued prompts; then one digest prompt for all of them, without the
// stale and superseded goal nudges. Asks and the user's tells keep the direct route.
import { test, expect } from "bun:test";
import { join } from "node:path";
import { existsSync, readFileSync, readdirSync, writeFileSync, rmSync } from "node:fs";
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
    import { appendFileSync, readFileSync, existsSync } from "node:fs";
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
      if (existsSync(${JSON.stringify(gate + ".fail")})) return new Response("boom", { status: 500 });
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
    failPosts: (on: boolean) => (on ? writeFileSync(gate + ".fail", "1") : existsSync(gate + ".fail") && rmSync(gate + ".fail")),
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

// Settled notices: coalesce, recheck at delivery, keep what is still actionable.
async function settledSetup(reqs: Array<Record<string, unknown>> | null, nodes: Record<string, string> = {}) {
  const s = await setup();
  for (const [id, st] of Object.entries(nodes)) {
    s.o("node", "add", s.run, id, "work " + id);
    if (st !== "pending") s.o("node", "update", s.run, id, st);
  }
  if (reqs) writeJson(join(s.home, "runs", s.run, "requirements.json"), { requirements: reqs });
  return s;
}
const NF = (ids: string, next = "Next: handle each open requirement.") => `not finished: requirements open: ${ids}. ${next}`;
const tell = (o: any, run: string, text: string, from = "watchdog") => o("node", "tell", run, "coordinator", text, "--from", from);
const byId = (home: string, run: string) => Object.fromEntries(inboxOrch(home, run).map((m) => [m.id, m]));

test("identical watchdog notices coalesce; closed requirement dropped; other senders and text kept verbatim", async () => {
  const { svc, home, o, run } = await settledSetup([{ id: "R1", status: "open", nodes: [] }, { id: "R2", status: "done", nodes: [] }]);
  try {
    svc.setGate({ inbox: [{ id: "p1" }] });
    for (let i = 0; i < 3; i++) tell(o, run, NF("R1 (open)"));
    tell(o, run, NF("R2 (open)"));
    tell(o, run, NF("R1 (open)"), "orch");
    tell(o, run, NF("R1 (open)"), "orch");
    svc.setGate({});
    o("run-util", "sweep", run);
    const posts = svc.posts();
    expect(posts.length).toBe(1);
    expect(posts[0]!.body.text).toBe(`3 orch updates:\nm3 watchdog: ${NF("R1 (open)")}\nm5 orch: ${NF("R1 (open)")}\nm6 orch: ${NF("R1 (open)")}`);
    const by = byId(home, run);
    expect(by.m1.drop_reason).toBe("superseded by m3");
    expect(by.m4.drop_reason).toMatch(/^stale/);
  } finally { svc.stop(); }
});

test("partial resume renders only actionable ids with current statuses; waiting and blocked-user nodes do not own", async () => {
  const { svc, home, o, run } = await settledSetup(
    [{ id: "R1", status: "open", nodes: ["a"] }, { id: "R2", status: "open", nodes: [] }, { id: "R3", status: "partial", nodes: ["w"] }, { id: "R4", status: "done", nodes: [] }],
    { a: "running", w: "waiting" },
  );
  try {
    svc.setGate({ inbox: [{ id: "p1" }] });
    tell(o, run, NF("R1 (open), R2 (open), R3 (open), R4 (open)"));
    tell(o, run, "all nodes settled: run verify and finish");
    svc.setGate({});
    o("run-util", "sweep", run);
    expect(svc.posts()[0]!.body.text).toBe(`1 orch updates:\nm1 watchdog: ${NF("R2 (open), R3 (partial)")}`);
    expect(byId(home, run).m2).toMatchObject({ status: "dropped", drop_reason: "stale: work resumed" });
  } finally { svc.stop(); }
});

test("a waiting or blocked-user node alone keeps the settled notice", async () => {
  const { svc, home, o, run } = await settledSetup([{ id: "R1", status: "open", nodes: ["w"] }], { w: "blocked-user" });
  try {
    svc.setGate({ inbox: [{ id: "p1" }] });
    tell(o, run, NF("R1 (open)"));
    tell(o, run, "all nodes settled: run verify and finish");
    svc.setGate({});
    o("run-util", "sweep", run);
    expect(svc.posts()[0]!.body.text).toBe(`2 orch updates:\nm1 watchdog: ${NF("R1 (open)")}\nm2 watchdog: all nodes settled: run verify and finish`);
  } finally { svc.stop(); }
});

test("missing or unreadable requirements ledger fails open", async () => {
  for (const bad of [null, "{not json"]) {
    const { svc, home, o, run } = await settledSetup(null, { a: "running" });
    try {
      if (bad !== null) writeFileSync(join(home, "runs", run, "requirements.json"), bad);
      svc.setGate({ inbox: [{ id: "p1" }] });
      tell(o, run, NF("R1 (open)"));
      tell(o, run, "all nodes settled: go");
      svc.setGate({});
      o("run-util", "sweep", run);
      expect(svc.posts()[0]!.body.text).toBe(`2 orch updates:\nm1 watchdog: ${NF("R1 (open)")}\nm2 watchdog: all nodes settled: go`);
    } finally { svc.stop(); }
  }
});

test("mixed updates (m114/m116/m117 shape): stale notice dropped, real tells and unrelated text kept", async () => {
  const { svc, home, o, run } = await settledSetup([{ id: "R1", status: "open", nodes: ["a"] }, { id: "R2", status: "open", nodes: [] }], { a: "running" });
  try {
    svc.setGate({ inbox: [{ id: "p1" }] });
    tell(o, run, NF("R1 (open)"));
    tell(o, run, "node b finished: see handoff", "orch");
    tell(o, run, NF("R1 (open), R2 (open)", "Next: do it. Extra detail."));
    tell(o, run, NF("R1 (open), R2 (open)", "Next: do it. Extra detail."));
    tell(o, run, "version update: 2.5", "orch");
    svc.setGate({});
    o("run-util", "sweep", run);
    expect(svc.posts()[0]!.body.text).toBe(`3 orch updates:\nm2 orch: node b finished: see handoff\nm4 watchdog: ${NF("R2 (open)", "Next: do it. Extra detail.")}\nm5 orch: version update: 2.5`);
    const by = byId(home, run);
    expect(by.m1.status).toBe("dropped");
    expect(by.m3.drop_reason).toBe("superseded by m4");
  } finally { svc.stop(); }
});

test("a failed send leaves notices pending; the retry sends them once", async () => {
  const { svc, home, o, run } = await settledSetup([{ id: "R1", status: "open", nodes: [] }]);
  try {
    svc.setGate({ inbox: [{ id: "p1" }] });
    tell(o, run, NF("R1 (open)"));
    svc.setGate({});
    svc.failPosts(true);
    o("run-util", "sweep", run);
    expect(byId(home, run).m1.status).toBe("pending");
    expect(svc.posts().length).toBe(0);
    svc.failPosts(false);
    o("run-util", "sweep", run);
    expect(svc.posts().length).toBe(1);
    expect(byId(home, run).m1).toMatchObject({ status: "delivered", via: "digest" });
  } finally { svc.stop(); }
});

// Watchdog ack exactness: the full producer action, synthetic ids only.
const ACT = "Next: handle each open requirement: start a node for it or close it with req status.";
async function ackSetup(reqs: Array<Record<string, unknown>>, stallSig = "R1,R2", ack = true) {
  const s = await settledSetup(reqs);
  writeJson(join(s.home, "watchdog", s.run, "goal-loop.json"), { stalls: { "requirements-waiting": { signature: stallSig, since: 1, lastNudged: 1, count: 1 } } });
  if (ack) expect(s.o("watchdog", "ack", s.run, "requirements-waiting").out).toMatch(/acked/);
  return s;
}
const two = [{ id: "R1", status: "open", nodes: [] }, { id: "R2", status: "open", nodes: [] }];
const sweepOnce = (s: any, text: string) => { s.svc.setGate({ inbox: [{ id: "p1" }] }); tell(s.o, s.run, text); s.svc.setGate({}); s.o("run-util", "sweep", s.run); };

test("ack: the unchanged acknowledged snapshot is dropped; a repeated identical message too", async () => {
  const s = await ackSetup(two);
  try {
    sweepOnce(s, NF("R1 (open), R2 (open)", ACT));
    sweepOnce(s, NF("R1 (open), R2 (open)", ACT));
    expect(s.svc.posts().length).toBe(0);
    expect(byId(s.home, s.run).m1.drop_reason).toBe("unchanged acknowledged blocker snapshot");
  } finally { s.svc.stop(); }
});

test("ack: a status change, a different action or a changed ledger is delivered", async () => {
  const s = await ackSetup(two);
  try {
    s.o("req", "status", s.run, "R1", "in_progress");
    sweepOnce(s, NF("R1 (in_progress), R2 (open)", ACT));
    expect(s.svc.posts().length).toBe(1);
    sweepOnce(s, NF("R1 (in_progress), R2 (open)", "Next: do it."));
    expect(s.svc.posts().length).toBe(2);
  } finally { s.svc.stop(); }
});

test("ack: a same-second reopen is delivered (durable identity)", async () => {
  const s = await ackSetup(two);
  try {
    s.o("req", "status", s.run, "R1", "waived", "--reason", "synthetic");
    s.o("req", "status", s.run, "R1", "open");
    sweepOnce(s, NF("R1 (open), R2 (open)", ACT));
    expect(s.svc.posts().length).toBe(1);
  } finally { s.svc.stop(); }
});

test("ack: a stale stall that differs from the ledger (disjoint ids) is delivered, and no snapshot is stored", async () => {
  const s = await ackSetup(two, "R7,R8");
  try {
    const ack = JSON.parse(readFileSync(join(s.home, "watchdog", s.run, "goal-ack.json"), "utf8"));
    expect(ack["requirements-waiting"].snapshot).toBeUndefined();
    sweepOnce(s, NF("R1 (open), R2 (open)", ACT));
    expect(s.svc.posts().length).toBe(1);
  } finally { s.svc.stop(); }
});

test("ack: an unreadable ledger or a legacy ack (no snapshot) delivers", async () => {
  const s = await ackSetup(two);
  try {
    writeFileSync(join(s.home, "runs", s.run, "requirements.json"), "{not json");
    sweepOnce(s, NF("R1 (open), R2 (open)", ACT));
    expect(s.svc.posts().length).toBe(1);
  } finally { s.svc.stop(); }
  const l = await ackSetup(two);
  try {
    writeJson(join(l.home, "watchdog", l.run, "goal-ack.json"), { "requirements-waiting": { signature: "R1,R2", at: "2026-12-10T00:00:00Z" } });
    sweepOnce(l, NF("R1 (open), R2 (open)", ACT));
    expect(l.svc.posts().length).toBe(1);
  } finally { l.svc.stop(); }
});

test("ack: a failed delivery keeps the notice pending, then delivers", async () => {
  const s = await ackSetup(two);
  try {
    s.o("req", "status", s.run, "R2", "in_progress");
    s.svc.failPosts(true);
    sweepOnce(s, NF("R1 (open), R2 (in_progress)", ACT));
    expect(byId(s.home, s.run).m1.status).toBe("pending");
    s.svc.failPosts(false);
    s.o("run-util", "sweep", s.run);
    expect(byId(s.home, s.run).m1.status).toBe("delivered");
  } finally { s.svc.stop(); }
});
