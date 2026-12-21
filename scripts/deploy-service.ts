#!/usr/bin/env bun
// Windows only: the 10-minute deploy as a WinSW service ("orch-deploy") instead of a scheduled task.
//
//   deploy-service.ts install [--elevate] [--system] [--minutes N]   create/refresh the service (runs as you, asks for your password
//                                                          through SERVICE_PASSWORD or the terminal), grant it start/stop on the orch service
//   deploy-service.ts uninstall [--elevate]               remove the service and the grant
//   deploy-service.ts status                              service state, last cycle (exit 1 when it failed or none ran)
//   deploy-service.ts once                                run one cycle now, as this account; exit code is the cycle's
//   deploy-service.ts retire-task [--elevate]             delete the old scheduled task; refused until a cycle verified the service
//   deploy-service.ts run                                 the service entry: loop forever (WinSW runs this)
//
// The service account needs no admin rights: restarting the orch service takes only the ACE this script adds to its DACL.
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { existsSync, readFileSync } from "node:fs";
import { deployDir, readCurrent } from "../src/server/build/deploy-status.ts";
import {
  DEFAULT_INTERVAL_MINUTES,
  DEPLOY_SERVICE_ID,
  LEGACY_TASKS,
  grantRestart,
  hasRestartRight,
  parseWhoamiSid,
  readStatus,
  revokeRestart,
  runCycle,
  runLoop,
  verifiedRecently,
  writeStatus,
} from "./lib/deploy-service.ts";
import type { CycleStatus } from "./lib/deploy-service.ts";
import { sleep } from "./lib/util.ts";
import * as win from "./lib/winsw.ts";

const HOME = process.env["HARNESS_ORCH_HOME"] || join(homedir(), ".harness-orch");
const DIR = deployDir(HOME);
const ORCH_ID = process.env["ORCH_SERVICE_ID"] || "orch";
const SCRIPTS = import.meta.dir;
const args = process.argv.slice(2);
const cmd = args[0] ?? "";
const minutes = Number(args[args.indexOf("--minutes") + 1]) > 0 && args.includes("--minutes") ? Number(args[args.indexOf("--minutes") + 1]) : DEFAULT_INTERVAL_MINUTES;
const out = (s: string): void => void process.stdout.write(`${s}\n`);
const err = (s: string): void => void process.stderr.write(`${s}\n`);
const sc = (...a: string[]) => win.run("sc.exe", a);

function readPort(): number {
  try {
    return Number((JSON.parse(readFileSync(join(HOME, "serve.json"), "utf8")) as { port?: number }).port) || 6724;
  } catch {
    return 6724;
  }
}

async function bootHead(): Promise<string | null> {
  const url = process.env["ORCH_DEPLOY_HEALTH_URL"] || `http://127.0.0.1:${readPort()}/api/build`;
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    return r.ok ? (((await r.json()) as { head?: string | null }).head ?? null) : null;
  } catch {
    return null;
  }
}

const cycle = (): Promise<CycleStatus> =>
  runCycle({
    deploy: () => {
      const r = Bun.spawnSync([process.execPath, join(SCRIPTS, "deploy.ts"), "--skip-checks"], { cwd: dirname(SCRIPTS), stdout: "pipe", stderr: "pipe", stdin: "ignore", timeout: 25 * 60_000 });
      return { code: r.exitCode ?? 1, out: `${r.stdout}${r.stderr}` };
    },
    recorded: () => readCurrent(HOME)?.sha ?? null,
    bootHead,
    now: () => new Date(),
  });

function elevated(): number | null {
  if (win.isElevated()) return null;
  if (args.includes("--elevate")) return win.relaunchElevated(import.meta.path, args);
  err("deploy-service: administrator rights are needed. Run from an elevated shell, or add --elevate for a UAC prompt");
  return 1;
}

function currentSid(): string {
  const sid = parseWhoamiSid(win.run("whoami.exe", ["/user", "/fo", "csv", "/nh"]).stdout ?? "");
  if (!sid) throw new Error("cannot read the current user SID");
  return sid;
}

const sddlOf = (id: string): string => (sc("sdshow", id).stdout ?? "").trim().split("\n").find((l) => l.startsWith("D:")) ?? "";

function setGrant(sid: string, on: boolean): number {
  const before = sddlOf(ORCH_ID);
  if (before === "") return (err(`deploy-service: cannot read the security descriptor of ${ORCH_ID}: ${sc("sdshow", ORCH_ID).stdout}`), 1);
  const after = on ? grantRestart(before, sid) : revokeRestart(before, sid);
  if (after === before) return 0;
  const r = sc("sdset", ORCH_ID, after);
  return r.status === 0 ? 0 : (err(`deploy-service: sc sdset failed: ${r.stdout}${r.stderr}`), 1);
}

async function install(): Promise<number> {
  const stop = elevated();
  if (stop !== null) return stop;
  if (!win.isInstalled(ORCH_ID)) return (err(`deploy-service: the ${ORCH_ID} service is not installed; run service.ts install first`), 1);
  const bun = process.execPath;
  const base = {
    id: DEPLOY_SERVICE_ID,
    bun,
    dispatch: join(SCRIPTS, "deploy-service.ts"),
    scriptArgs: `run --minutes ${minutes}`,
    description: `orch deploy: scripts/deploy.ts every ${minutes} min, restarts ${ORCH_ID} through a start/stop-only grant`,
    workingDirectory: dirname(SCRIPTS),
    env: win.buildServiceEnv(process.env, HOME, bun),
  };
  const system = args.includes("--system");
  if (!system) {
    const grant = setGrant(currentSid(), true);
    if (grant) return grant;
  }
  const account = system ? {} : { account: { domain: process.env["USERDOMAIN"] ?? "", user: process.env["USERNAME"] ?? "" } };
  const wanted = win.buildServiceXml({ ...base, logDirectory: join(win.serviceDirectory(DEPLOY_SERVICE_ID), "logs"), ...account });
  const xmlPath = join(win.serviceDirectory(DEPLOY_SERVICE_ID), `${DEPLOY_SERVICE_ID}.xml`);
  if (existsSync(xmlPath) && readFileSync(xmlPath, "utf8") === wanted && /Active|Started/.test(win.serviceStatus(DEPLOY_SERVICE_ID))) {
    out(`${DEPLOY_SERVICE_ID}: already installed and running; grant on ${ORCH_ID} verified`);
    return 0;
  }
  const r = await win.installService(base, system);
  if (r.out) (r.code ? err : out)(r.out);
  if (r.code) return 1;
  out(`${DEPLOY_SERVICE_ID}: installed (every ${minutes} min, runs as ${system ? "LocalSystem, like " + ORCH_ID : "you, may only start/stop " + ORCH_ID})`);
  return 0;
}

function uninstall(): number {
  const stop = elevated();
  if (stop !== null) return stop;
  const r = win.uninstallService(DEPLOY_SERVICE_ID);
  out(r.out);
  const grant = setGrant(currentSid(), false);
  return r.code || grant;
}

function status(): number {
  const state = win.serviceStatus(DEPLOY_SERVICE_ID);
  const s = readStatus(DIR);
  const xml = join(win.serviceDirectory(DEPLOY_SERVICE_ID), `${DEPLOY_SERVICE_ID}.xml`);
  const asSystem = existsSync(xml) && !readFileSync(xml, "utf8").includes("<serviceaccount>");
  const granted = asSystem || hasRestartRight(sddlOf(ORCH_ID), currentSid());
  out(`service ${DEPLOY_SERVICE_ID}: ${state}`);
  out(asSystem ? `runs as LocalSystem: no grant needed` : `restart grant on ${ORCH_ID}: ${granted ? "yes" : "no"}`);
  out(s ? `last cycle ${s.at}: ${s.ok ? "ok" : "FAILED"} (${s.reason}) sha=${s.sha ?? "-"} boot head=${s.head ?? "-"}` : "last cycle: none yet");
  const legacy = LEGACY_TASKS.filter((n) => win.run("schtasks.exe", ["/query", "/tn", n]).status === 0);
  out(`old scheduled task: ${legacy.length ? legacy.join(", ") : "none"}`);
  return win.isInstalled(DEPLOY_SERVICE_ID) && granted && s?.ok === true ? 0 : 1;
}

function retireTask(): number {
  const stop = elevated();
  if (stop !== null) return stop;
  if (!verifiedRecently(readStatus(DIR), new Date(), minutes)) return (err("deploy-service: refused, no successful verified cycle in the last 2 intervals; run `status` or `once` first"), 1);
  if (!/Active|Started/.test(win.serviceStatus(DEPLOY_SERVICE_ID))) return (err(`deploy-service: refused, ${DEPLOY_SERVICE_ID} is not running`), 1);
  let code = 0;
  for (const n of LEGACY_TASKS.filter((t) => win.run("schtasks.exe", ["/query", "/tn", t]).status === 0)) {
    const r = win.run("schtasks.exe", ["/delete", "/f", "/tn", n]);
    out(`${n}: ${r.status === 0 ? "deleted" : `delete failed ${r.stderr}`}`);
    if (r.status !== 0) code = 1;
  }
  return code;
}

if (process.platform !== "win32") (err("deploy-service: Windows only; macOS and Linux deploy through the server's own watchdog"), process.exit(2));

let stopping = false;
process.on("SIGTERM", () => (stopping = true));
const handlers: Record<string, () => Promise<number> | number> = {
  install,
  uninstall,
  status,
  "retire-task": retireTask,
  once: async () => {
    const s = await cycle();
    writeStatus(DIR, s);
    out(`${s.ok ? "ok" : "FAILED"}: ${s.reason}`);
    return s.exit;
  },
  run: async () => {
    await runLoop(cycle, (s) => {
      writeStatus(DIR, s);
      (s.ok ? out : err)(`${s.at} ${s.ok ? "ok" : "FAILED"}: ${s.reason}`);
    }, minutes, sleep, () => stopping);
    return 0;
  },
};
const handler = handlers[cmd];
if (!handler) (err(`usage: deploy-service.ts ${Object.keys(handlers).join("|")} [--elevate] [--minutes N]`), process.exit(2));
process.exit(await handler());
