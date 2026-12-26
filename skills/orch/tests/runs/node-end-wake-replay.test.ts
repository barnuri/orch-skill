// Wake replay: no flood of reviewed history on first deploy, new attempts still delivered, crash-safe dedupe,
// pending delivery after an unreachable coordinator, all against a fake coordinator (opencode service) that records real bridge prompts.
import { test, expect, onTestFinished } from "bun:test";
import { join } from "node:path";
import { readFileSync, readdirSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { orch, seedHome, tempDir, autoCleanup } from "../helpers";
import { wakeNodeEnds } from "../../core/commands/node-end-wake.ts";
autoCleanup();

const msgs = (home: string, R: string) => {
  const d = join(home, "runs", R, "inbox", "orch");
  return existsSync(d) ? readdirSync(d).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(readFileSync(join(d, f), "utf8"))) : [];
};
const serviceScript = (reqLog: string, port: number) => `
  import { appendFileSync } from "node:fs";
  Bun.serve({ port: ${port}, hostname: "127.0.0.1", fetch(req) {
    const u = new URL(req.url);
    if (u.pathname === "/api/info") return Response.json({ version: "2.4.1" });
    return req.text().then((b) => { appendFileSync(${JSON.stringify(reqLog)}, u.pathname + " " + b + "\\n"); return Response.json({ ok: true }); });
  } });
  process.stdout.write("up");
`;

test("reviewed history skipped, new attempt delivered, crash dedupe, pending delivered after coordinator returns", async () => {
  const home = seedHome();
  const dir = tempDir("orch-wr-");
  const reqLog = join(dir, "requests");
  const svc = join(dir, "service.json");
  const port = 40000 + Math.floor(Math.random() * 20000);
  writeFileSync(svc, JSON.stringify({ id: "x", version: "2.4.1", url: `http://127.0.0.1:${port}`, pid: 1, password: "pw" }));
  const env = { OPENCODE_SESSION_ID: "ses_wake1", ORCH_OPENCODE_SERVICE_JSON: svc, ORCH_HEALTH_MONITOR: "0" };
  const o = orch(home, env);
  const R = o("run", "start", "wake replay").out.trim();
  o("use", R);
  orch(home, env)("orchestrator", "register", R);
  for (const n of ["old1", "old2", "fresh"]) { o("node", "add", R, n, n); o("node", "update", R, n, "running", "--owner", "coordinator"); o("node", "update", R, n, "done"); }
  o("node", "reviewed", R, "old1", "--reason", "read");
  o("node", "reviewed", R, "old2", "--reason", "read");
  for (const [key, value] of Object.entries({ HARNESS_ORCH_HOME: home, ...env })) {
    const previous = process.env[key];
    onTestFinished(() => {
      if (previous === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = previous;
      }
    });
    process.env[key] = value;
  }

  // 1. First pass, coordinator unreachable: only the unreviewed node is queued; nothing is swallowed.
  const sent1 = await wakeNodeEnds(home, R);
  expect(sent1.length).toBe(1);
  expect(sent1[0]).toMatch(/^fresh#/);
  expect(msgs(home, R).length).toBe(1);
  expect(msgs(home, R)[0].status).toBe("pending");

  // 2. Crash between tellOrchestrator and ledger write: ledger lost, inbox has it. No duplicate.
  rmSync(join(home, "runs", R, "node-end.ledger.json"));
  expect((await wakeNodeEnds(home, R)).length).toBe(0);
  expect(msgs(home, R).length).toBe(1);

  // 3. Coordinator comes back; no node ends. A later pass (bounded wait) delivers the pending message.
  const p = Bun.spawn([process.execPath, "-e", serviceScript(reqLog, port)], { stdout: "pipe" });
  try {
    await p.stdout.getReader().read();
    let ok = false;
    for (let i = 0; i < 20 && !ok; i++) { await wakeNodeEnds(home, R); ok = msgs(home, R)[0].status === "delivered"; if (!ok) await Bun.sleep(500); }
    expect(ok).toBe(true);
    const req = readFileSync(reqLog, "utf8");
    expect(req).toMatch(/\/prompt/);
    expect(req).toMatch(/node-end fresh#/);
    expect(req).not.toMatch(/old1|old2/);

    // 4. A new attempt of a reviewed node is delivered.
    o("node", "update", R, "old1", "waiting", "--force");
    o("node", "update", R, "old1", "running", "--owner", "coordinator");
    o("node", "update", R, "old1", "error");
    const sent4 = await wakeNodeEnds(home, R);
    expect(sent4.some((k) => k.startsWith("old1#") && k.endsWith(":error"))).toBe(true);
  } finally { p.kill(); }
}, 60000);
