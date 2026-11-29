#!/usr/bin/env bun
// check-tell-standalone.ts - G22 live check: a message to the orchestrator reaches a real `opencode --standalone` TUI
// (private server) through its hc terminal, and a blocked TUI keeps the message pending until a sweep types it.
// Uses a temp orch home and a throwaway hc terminal; never touches ~/.harness-orch. Exit 1 on any FAIL.
import { Database } from "bun:sqlite";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

const DT = resolve(import.meta.dir, "../../skills/orch/scripts/dispatch.ts");
const home = mkdtempSync(join(process.env.TMPDIR || tmpdir(), "g22-home-"));
const cwd = mkdtempSync(join(process.env.TMPDIR || tmpdir(), "g22-cwd-"));
const sid = `ses_g22live${Date.now()}AAAAAAAAAA`;
const oc = Bun.which("opencode") ?? join(homedir(), ".opencode/bin/opencode");
const db = process.env.ORCH_OPENCODE_DB || join(homedir(), ".local/share/opencode/opencode.db");
let fail = false;
const ok = (m: string): void => console.log(`PASS ${m}`);
const bad = (m: string): void => { console.log(`FAIL ${m}`); fail = true; };

function sh(argv: string[], env: Record<string, string | undefined> = {}): string {
  const e: Record<string, string | undefined> = { ...process.env, HARNESS_ORCH_HOME: home, ORCH_RUN_ID: undefined, ORCH_NODE_ID: undefined, HERDR_PANE_ID: undefined, HERDR_SOCKET_PATH: undefined, HC_TERMINAL_ID: undefined, ...env };
  const r = Bun.spawnSync(argv, { env: e as Record<string, string>, stdout: "pipe", stderr: "pipe" });
  return r.stdout.toString() + r.stderr.toString();
}
const hc = (cmd: string, ...a: string[]): any => { try { return JSON.parse(sh(["hc", cmd, "--json", ...a])); } catch { return {}; } };
const msgs = (run: string): any[] => {
  const d = join(home, "runs", run, "inbox", "orch");
  return readdirSync(d).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(readFileSync(join(d, f), "utf8")));
};
const userTexts = (): string[] => {
  const h = new Database(db, { readonly: true });
  try { return (h.query("select data from session_message where session_id = ? and type = 'user' order by seq").all(sid) as any[]).map((r) => String(JSON.parse(r.data).text ?? "")); } finally { h.close(); }
};

const t = hc("run", "--bg", "--no-parent", "--cwd", cwd, oc, "--standalone", "-s", sid).address as string | undefined;
if (!t) { console.log("FAIL could not start a standalone opencode TUI in an hc terminal"); process.exit(1); }
try {
  // `hc wait` returns at once on a fresh terminal: wait for the TUI process, then for its screen to draw.
  for (let i = 0; i < 30 && !(hc("get", t).foreground?.argv ?? []).includes(sid); i++) await Bun.sleep(500);
  for (let i = 0; i < 30 && !/\S/.test(sh(["hc", "read", t])); i++) await Bun.sleep(500);
  await Bun.sleep(5000);
  const run = sh(["bun", DT, "run", "start", "g22-live"], { OPENCODE_SESSION_ID: sid }).trim().split("\n").pop()!;
  sh(["bun", DT, "orchestrator", "register", run], { OPENCODE_SESSION_ID: sid }); // session only: no terminal recorded

  const a = sh(["bun", DT, "node", "tell", run, "coordinator", "G22 live: reply G22-ACK", "--from", "user"]);
  const m1 = msgs(run).find((m) => m.id === "m1");
  if (/delivered/.test(a) && m1?.via === "hc-terminal") ok(`m1 delivered via hc-terminal ${t}`); else bad(`m1: ${a.trim()} via=${m1?.via}`);
  hc("wait", t, "--timeout", "90");
  if (userTexts().some((x) => x.includes("#m1 from user"))) ok("m1 is a user turn in the TUI session"); else bad("m1 not in the TUI session");

  sh(["hc", "send", t, "Use the question tool to ask me: 'Pick A or B' (options A, B). Do nothing else."]);
  for (let i = 0; i < 30 && hc("get", t).status?.state !== "blocked"; i++) await Bun.sleep(1000);
  if (hc("get", t).status?.state !== "blocked") bad("TUI did not block on a question");
  const b = sh(["bun", DT, "node", "tell", run, "coordinator", "G22 blocked: reply G22-ACK2", "--from", "user"]);
  const m2 = msgs(run).find((m) => m.id === "m2");
  if (/pending/.test(b) && m2?.status === "pending" && /blocked/.test(m2?.last_error ?? "")) ok("m2 pending while the TUI is blocked"); else bad(`m2 while blocked: ${b.trim()} ${JSON.stringify(m2)}`);

  sh(["hc", "keys", t, "enter"]);
  hc("wait", t, "--timeout", "60");
  const s = sh(["bun", DT, "run-util", "sweep", run]);
  const m2b = msgs(run).find((m) => m.id === "m2");
  if (/m2 delivered/.test(s) && m2b?.via === "hc-terminal") ok("sweep delivered m2 after unblock"); else bad(`sweep: ${s.trim()}`);
  hc("wait", t, "--timeout", "90");
  if (userTexts().some((x) => x.includes("#m2 from user"))) ok("m2 is a user turn in the TUI session"); else bad("m2 not in the TUI session");
} finally {
  sh(["hc", "kill", t]);
  sh(["hc", "rm", t]);
}
process.exit(fail ? 1 : 0);
