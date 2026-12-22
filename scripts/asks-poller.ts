#!/usr/bin/env bun
// Unattended consumer of selfdetect asks. Run from an orch schedule (--command) or cron, e.g.:
//   dispatch.ts schedule add --name asks-poller --cron "*/5 * * * *" --command "bun <repo>/scripts/asks-poller.ts"
// Watcher: schedule `asks-poller.ts --check` separately; it alerts the orchestrator when heartbeat.json is older than ASKS_HEARTBEAT_MAX_S (900).
// Env: ASKS_HEARTBEAT (path), SELFDETECT_DISPATCHER_URL (also poll <url>/asks, host-services findings), ASKS_URL, ASKS_RUN (run id; default newest running run), ASKS_STATE, ASKS_PER_TICK (5), ASKS_DISPATCH.
import { join } from "node:path";
import { DEFAULT_URL, heartbeatAlert, writeHeartbeat, pollOnce, withHostServices, type Ask } from "./lib/asks-poller.ts";
import { orchHome, resolveRun } from "./lib/orch-run.ts";

const dispatch = process.env["ASKS_DISPATCH"] ?? join(import.meta.dir, "..", "skills", "orch", "scripts", "dispatch.ts");
const heartbeatPath = process.env["ASKS_HEARTBEAT"] ?? join(orchHome(), "asks-poller", "heartbeat.json");

async function check(): Promise<number> {
  const alert = heartbeatAlert(heartbeatPath, Number(process.env["ASKS_HEARTBEAT_MAX_S"] ?? 900) * 1000);
  if (!alert) { console.log(JSON.stringify({ alive: true })); return 0; }
  const run = process.env["ASKS_RUN"] ?? resolveRun(undefined);
  const p = Bun.spawn([process.execPath, dispatch, "msg", "send", run, "--to", "orch", "--from", "orch", alert], { stdout: "pipe", stderr: "pipe" });
  await p.exited;
  console.error(alert);
  return 2;
}

async function main(): Promise<number> {
  if (process.argv.includes("--check")) return check();
  const res = await pollOnce({
    url: process.env["ASKS_URL"] ?? DEFAULT_URL,
    statePath: process.env["ASKS_STATE"] ?? join(orchHome(), "asks-poller", "seen.json"),
    perTick: Number(process.env["ASKS_PER_TICK"] ?? 5),
    keep: 500,
    fetchAsks: async (u) => {
      const get = async (url: string): Promise<Ask[]> => {
        const r = await fetch(url, { signal: AbortSignal.timeout(15_000) });
        if (!r.ok) throw new Error(`asks fetch ${r.status}`);
        return ((await r.json()) as { asks?: Ask[] }).asks ?? [];
      };
      const hostUrl = process.env["SELFDETECT_DISPATCHER_URL"];
      return hostUrl ? withHostServices(await get(u), await get(hostUrl.replace(/\/+$/, "") + "/asks")) : get(u);
    },
    send: async (text) => {
      const run = process.env["ASKS_RUN"] ?? resolveRun(undefined);
      const p = Bun.spawn([process.execPath, dispatch, "msg", "send", run, "--to", "orch", "--from", "orch", text], { stdout: "pipe", stderr: "pipe" });
      if ((await p.exited) !== 0) throw new Error(`msg send failed: ${await new Response(p.stderr).text()}`);
    },
  });
  writeHeartbeat(heartbeatPath);
  console.log(JSON.stringify(res));
  return 0;
}
main().then((c) => process.exit(c), (e) => { console.error(String(e)); process.exit(1); });
