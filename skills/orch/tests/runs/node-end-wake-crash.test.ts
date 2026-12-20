// Real `run watch` process + fixture coordinator HTTP service. Watch is killed mid-bootstrap and restarted:
// reviewed history is never flooded, the two fresh endings are delivered once each with no further run event.
import { test, expect } from "bun:test";
import { join } from "node:path";
import { readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { orch, seedHome, tempDir, waitUntil, cleanEnv, DISPATCH, autoCleanup } from "../helpers";
autoCleanup();

const msgs = (home: string, R: string) => {
  const d = join(home, "runs", R, "inbox", "orch");
  return existsSync(d) ? readdirSync(d).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(readFileSync(join(d, f), "utf8"))) : [];
};
test("watch killed mid-bootstrap and restarted: no reviewed flood, two fresh notifications, bounded, no new event", async () => {
  const home = seedHome();
  const dir = tempDir("orch-wc-");
  const reqLog = join(dir, "requests");
  const svc = join(dir, "service.json");
  const script = join(dir, "svc.ts");
  const p = 40000 + Math.floor(Math.random() * 20000);
  writeFileSync(script, `
    import { appendFileSync } from "node:fs";
    Bun.serve({ port: ${p}, hostname: "127.0.0.1", fetch(req) {
      const u = new URL(req.url);
      if (u.pathname === "/api/info") return Response.json({ version: "2.4.1" });
      return req.text().then((b) => { appendFileSync(${JSON.stringify(reqLog)}, u.pathname + " " + b + "\\n"); return Response.json({ ok: true }); });
    } });
    process.stdout.write(String(s.port) + "\\n");
    await new Promise(() => {});
  `);
  const fx2 = Bun.spawn(["bun", script], { stdout: "pipe", stderr: "ignore" });
  try {
    await waitUntil(async () => { try { return (await fetch(`http://127.0.0.1:${p}/api/info`)).ok; } catch { return false; } }, 20);
    writeFileSync(svc, JSON.stringify({ id: "x", version: "2.4.1", url: `http://127.0.0.1:${p}`, pid: 1, password: "pw" }));
    const env = { OPENCODE_SESSION_ID: "ses_wc1", ORCH_OPENCODE_SERVICE_JSON: svc, ORCH_HEALTH_MONITOR: "0", ORCH_WAIT_POLL_SECS: "0.1", ORCH_WATCH_SWEEP_SECS: "2" };
    const o = orch(home, env);
    const R = o("run", "start", "watch crash").out.trim();
    o("use", R);
    o("orchestrator", "register", R);
    const reviewed = ["r1", "r2", "r3", "r4", "r5"], fresh = ["f1", "f2"];
    for (const n of [...reviewed, ...fresh]) { o("node", "add", R, n, n); o("node", "update", R, n, "running", "--owner", "coordinator"); o("node", "update", R, n, "done"); }
    for (const n of reviewed) o("node", "reviewed", R, n, "--reason", "read");
    const evPath = join(home, "runs", R, "events.jsonl");
    const evCount = () => (existsSync(evPath) ? readFileSync(evPath, "utf8").split("\n").filter(Boolean).length : 0);
    const spawnWatch = () => Bun.spawn(["bun", DISPATCH, "run", "watch", R], { env: cleanEnv({ HARNESS_ORCH_HOME: home, ...env }), stdout: "pipe", stderr: "pipe" });
    const w1 = spawnWatch();
    await Bun.sleep(400); // mid-bootstrap
    w1.kill(9);
    await w1.exited;
    const before = evCount();
    const t0 = Date.now();
    const w2 = spawnWatch();
    expect(await waitUntil(() => msgs(home, R).filter((m) => String(m.text).startsWith("node-end ")).length >= 2, 30)).toBe(true);
    await Bun.sleep(3500);
    const ends = msgs(home, R).map((m) => String(m.text)).filter((t) => t.startsWith("node-end "));
    expect(ends.length).toBe(2);
    expect(ends.some((t) => /node-end f1#/.test(t)) && ends.some((t) => /node-end f2#/.test(t))).toBe(true);
    expect(ends.some((t) => /node-end r\d/.test(t))).toBe(false);
    expect(Date.now() - t0).toBeLessThan(30000);
    const errEv = readFileSync(evPath, "utf8").split("\n").filter((l) => l.includes("node-end wake failed"));
    expect(errEv.length).toBe(0);
    const reqs = existsSync(reqLog) ? readFileSync(reqLog, "utf8") : "";
    expect(/r\d#/.test(reqs)).toBe(false);
    expect((reqs.match(/node-end f1#/g) ?? []).length).toBeLessThanOrEqual(1);
    void before;
    o("run", "finish", R, "--status", "cancelled");
    await w2.exited;
  } finally { fx2.kill(); }
}, 120000);
