#!/usr/bin/env bun
// Unattended consumer of selfdetect asks. Run from an orch schedule (--command) or cron, e.g.:
//   dispatch.ts schedule add --name asks-poller --cron "*/5 * * * *" --command "bun <repo>/scripts/asks-poller.ts"
// Env: ASKS_URL, ASKS_RUN (run id; default newest running run), ASKS_STATE, ASKS_PER_TICK (5), ASKS_DISPATCH.
import { join } from "node:path";
import { DEFAULT_URL, pollOnce, type Ask } from "./lib/asks-poller.ts";
import { orchHome, resolveRun } from "./lib/orch-run.ts";

const dispatch = process.env["ASKS_DISPATCH"] ?? join(import.meta.dir, "..", "skills", "orch", "scripts", "dispatch.ts");
async function main(): Promise<number> {
  const res = await pollOnce({
    url: process.env["ASKS_URL"] ?? DEFAULT_URL,
    statePath: process.env["ASKS_STATE"] ?? join(orchHome(), "asks-poller", "seen.json"),
    perTick: Number(process.env["ASKS_PER_TICK"] ?? 5),
    keep: 500,
    fetchAsks: async (u) => {
      const r = await fetch(u, { signal: AbortSignal.timeout(15_000) });
      if (!r.ok) throw new Error(`asks fetch ${r.status}`);
      return ((await r.json()) as { asks?: Ask[] }).asks ?? [];
    },
    send: async (text) => {
      const run = process.env["ASKS_RUN"] ?? resolveRun(undefined);
      const p = Bun.spawn([process.execPath, dispatch, "msg", "send", run, "--to", "orch", "--from", "orch", text], { stdout: "pipe", stderr: "pipe" });
      if ((await p.exited) !== 0) throw new Error(`msg send failed: ${await new Response(p.stderr).text()}`);
    },
  });
  console.log(JSON.stringify(res));
  return 0;
}
main().then((c) => process.exit(c), (e) => { console.error(String(e)); process.exit(1); });
