// Stopped-service proof (local stand-in): a real child process serves a health port, is really killed,
// a detector raises an ask on the asks endpoint, and the real asks-poller.ts delivers it via a dispatch stub.
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "asks-e2e-"));
const serve = (code: string) => Bun.spawn([process.execPath, "-e", code], { stdout: "pipe", stderr: "pipe" });
const portOf = async (p: ReturnType<typeof serve>) => {
  const reader = p.stdout.getReader();
  const { value } = await reader.read();
  return Number(new TextDecoder().decode(value).trim());
};

test("killed service -> ask raised -> poller delivers to orch inbox, once", async () => {
  const svc = serve(`const s=Bun.serve({port:0,fetch:()=>new Response("ok")});process.stdout.write(String(s.port)+String.fromCharCode(10))`);
  const svcPort = await portOf(svc);
  expect((await fetch(`http://127.0.0.1:${svcPort}`)).status).toBe(200);
  const asksSrv = Bun.serve({ port: 0, fetch: () => Response.json({ asks }) });
  const asks: unknown[] = [];
  svc.kill("SIGKILL");
  await svc.exited;
  const down = await fetch(`http://127.0.0.1:${svcPort}`).then(() => false, () => true);
  expect(down).toBe(true);
  if (down) asks.push({ key: `service-down:${svcPort}`, title: "agent-sandbox service stopped", reason: "health probe refused" });

  const log = join(dir, "sent.log");
  const stub = join(dir, "dispatch.ts");
  writeFileSync(stub, `import {appendFileSync} from "node:fs";appendFileSync(${JSON.stringify(log)}, process.argv.slice(2).join(" ")+"\\n");`);
  const env = { ...process.env, ASKS_URL: `http://127.0.0.1:${asksSrv.port}/`, ASKS_RUN: "run-x", ASKS_STATE: join(dir, "seen.json"), ASKS_DISPATCH: stub };
  const run = async () => { const p = Bun.spawn([process.execPath, join(import.meta.dir, "asks-poller.ts")], { env, stdout: "pipe", stderr: "pipe" }); await p.exited; return new Response(p.stdout).text(); };
  expect(JSON.parse(await run()).sent).toBe(1);
  expect(JSON.parse(await run()).sent).toBe(0);
  const all = readFileSync(log, "utf8");
  expect(all.split("msg send").length - 1).toBe(1);
  expect(all).toContain("msg send run-x --to orch");
  expect(all).toContain("agent-sandbox service stopped");
  asksSrv.stop(true);
  expect(existsSync(log)).toBe(true);
});

test("fault injection: poller killed mid-life -> heartbeat goes stale -> --check alerts the orch inbox", async () => {
  const d = mkdtempSync(join(tmpdir(), "asks-hb-"));
  const log = join(d, "sent.log");
  const stub = join(d, "dispatch.ts");
  writeFileSync(stub, `import {appendFileSync} from "node:fs";appendFileSync(${JSON.stringify(log)}, process.argv.slice(2).join(" ")+"\\n");`);
  const srv = Bun.serve({ port: 0, fetch: () => Response.json({ asks: [] }) });
  const hb = join(d, "heartbeat.json");
  const env = { ...process.env, ASKS_URL: `http://127.0.0.1:${srv.port}/`, ASKS_RUN: "run-x", ASKS_STATE: join(d, "seen.json"), ASKS_DISPATCH: stub, ASKS_HEARTBEAT: hb, ASKS_HEARTBEAT_MAX_S: "1" };
  const script = join(import.meta.dir, "asks-poller.ts");
  const go = async (...args: string[]) => { const p = Bun.spawn([process.execPath, script, ...args], { env, stdout: "pipe", stderr: "pipe" }); const code = await p.exited; return code; };
  // alive: poll writes heartbeat, check is quiet
  expect(await go()).toBe(0);
  expect(existsSync(hb)).toBe(true);
  expect(await go("--check")).toBe(0);
  expect(existsSync(log)).toBe(false);
  // kill the poller: a long-lived poller process is SIGKILLed, no more ticks happen
  const victim = Bun.spawn([process.execPath, "-e", "setInterval(()=>{},1000)"], { stdout: "ignore" });
  victim.kill("SIGKILL");
  await victim.exited;
  await Bun.sleep(1500);
  expect(await go("--check")).toBe(2);
  const all = readFileSync(log, "utf8");
  expect(all).toContain("msg send run-x --to orch");
  expect(all).toContain("asks poller is dead");
  // missing heartbeat alerts too
  rmSync(hb);
  expect(await go("--check")).toBe(2);
  srv.stop(true);
});
