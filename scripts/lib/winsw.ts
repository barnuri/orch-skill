// Windows service backend for scripts/service.ts: a WinSW wrapper (https://github.com/winsw/winsw)
// that runs `bun dispatch.ts serve`. Pure builders are exported so tests need no Windows.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export const WINSW_VERSION = "2.12.0";
export const WINSW_URL = `https://github.com/winsw/winsw/releases/download/v${WINSW_VERSION}/WinSW-x64.exe`;
export const WINSW_SHA256 = "05b82d46ad331cc16bdc00de5c6332c1ef818df8ceefcd49c726553209b3a0da";

export interface WinswOptions {
  id: string;
  bun: string;
  dispatch: string;
  workingDirectory: string;
  logDirectory: string;
  env: Record<string, string>;
  description?: string;
  /** Arguments after the script path (default "serve"). */
  scriptArgs?: string;
  account?: { domain: string; user: string; password?: string };
}

export const xmlEscape = (value: string): string =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

export function buildServiceXml(o: WinswOptions): string {
  const e = xmlEscape;
  const env = Object.entries(o.env).map(([k, v]) => `  <env name="${e(k)}" value="${e(v)}"/>`);
  const account = o.account
    ? [
        "  <serviceaccount>",
        `    <domain>${e(o.account.domain)}</domain>`,
        `    <user>${e(o.account.user)}</user>`,
        ...(o.account.password === undefined ? [] : [`    <password>${e(o.account.password)}</password>`]),
        "    <allowservicelogon>true</allowservicelogon>",
        "  </serviceaccount>",
      ]
    : [];
  return (
    [
      "<service>",
      `  <id>${e(o.id)}</id>`,
      `  <name>${e(o.id)}</name>`,
      `  <description>${e(o.description ?? "orch dashboard server (bun dispatch.ts serve)")}</description>`,
      `  <executable>${e(o.bun)}</executable>`,
      `  <arguments>"${e(o.dispatch)}" ${e(o.scriptArgs ?? "serve")}</arguments>`,
      `  <workingdirectory>${e(o.workingDirectory)}</workingdirectory>`,
      "  <startmode>Automatic</startmode>",
      '  <onfailure action="restart" delay="10 sec"/>',
      '  <onfailure action="restart" delay="10 sec"/>',
      '  <onfailure action="restart" delay="60 sec"/>',
      "  <resetfailure>1 hour</resetfailure>",
      "  <stoptimeout>30 sec</stoptimeout>",
      `  <logpath>${e(o.logDirectory)}</logpath>`,
      '  <log mode="roll-by-size">',
      "    <sizeThreshold>10240</sizeThreshold>",
      "    <keepFiles>8</keepFiles>",
      "  </log>",
      ...env,
      ...account,
      "</service>",
    ].join("\n") + "\n"
  );
}

export function buildServiceEnv(source: NodeJS.ProcessEnv, orchHome: string, bun: string): Record<string, string> {
  const home = source["USERPROFILE"] ?? os.homedir();
  const pathValue = [path.dirname(bun), ...(source["PATH"] ?? source["Path"] ?? "").split(path.delimiter)]
    .filter((entry, i, all) => entry.length > 0 && all.indexOf(entry) === i && !entry.includes("fnm_multishells"))
    .join(path.delimiter);
  const env: Record<string, string> = {
    HARNESS_ORCH_HOME: orchHome,
    ORCH_BUN: bun,
    USERPROFILE: home,
    HOME: source["HOME"] ?? home,
    PATH: pathValue,
    // Profiles such as opencode-hub name ${LLM_HUB_URL}; a service has no login shell to export it. 8888 is llm-hub's default port.
    // Login Jobs mount this PVC; the agent-sandbox chart names it agent-sandbox-harness-logins, not the bare default.
    ORCH_HARNESS_LOGINS_CLAIM: source["ORCH_HARNESS_LOGINS_CLAIM"] || "agent-sandbox-harness-logins",
    LLM_HUB_URL: source["LLM_HUB_URL"] || "http://127.0.0.1:8888",
  };
  const workerImage = source["ORCH_WORKER_IMAGE"] || workerImageFromCluster();
  if (workerImage) env["ORCH_WORKER_IMAGE"] = workerImage;
  for (const key of ["APPDATA", "LOCALAPPDATA"]) if (source[key]) env[key] = source[key] as string;
  return env;
}

/** WORKER_IMAGE of the agent-sandbox dispatcher Deployment (best effort: "" without kubectl or cluster). */
export function workerImageFromCluster(): string {
  try {
    const r = spawnSync("kubectl", ["get", "deploy", "-A", "-o", "json"], { encoding: "utf8", timeout: 15000 });
    if (r.status !== 0) return "";
    return workerImageOf(JSON.parse(r.stdout));
  } catch {
    return "";
  }
}

export function workerImageOf(list: { items?: { metadata?: { name?: string }; spec?: { template?: { spec?: { containers?: { name?: string; env?: { name?: string; value?: string }[] }[] } } } }[] }): string {
  for (const d of list.items ?? [])
    if (d.metadata?.name === "agent-sandbox-dispatcher")
      for (const c of d.spec?.template?.spec?.containers ?? [])
        if (c.name === "dispatcher") return c.env?.find((e) => e.name === "WORKER_IMAGE")?.value ?? "";
  return "";
}

/** True when the installed unit XML already holds every env entry the new unit would have. */
export function unitEnvCurrent(id: string, env: Record<string, string>): boolean {
  const xmlPath = path.join(serviceDirectory(id), `${id}.xml`);
  if (!existsSync(xmlPath)) return false;
  const xml = readFileSync(xmlPath, "utf8");
  return Object.entries(env).every(([k, v]) => xml.includes(`<env name="${xmlEscape(k)}" value="${xmlEscape(v)}"/>`));
}

/**
 * Restarts a service with sc.exe, which needs only the stop, start and query rights on it (see deploy-service.ts),
 * not an elevated token. Resolves when the service is RUNNING again; code 1 with the reason otherwise.
 */
export function restartService(id: string, timeoutMs = 60_000): { code: number; out: string } {
  const state = (): string => /STATE\s*:\s*\d+\s+(\w+)/.exec(run("sc.exe", ["query", id]).stdout ?? "")?.[1] ?? "UNKNOWN";
  const wait = (want: string): boolean => {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      if (state() === want) return true;
      Bun.sleepSync(500);
    }
    return false;
  };
  if (state() !== "STOPPED") {
    const stop = run("sc.exe", ["stop", id]);
    if (stop.status !== 0 && state() !== "STOPPED") return { code: 1, out: `sc stop ${id}: ${`${stop.stdout}${stop.stderr}`.trim()}` };
    if (!wait("STOPPED")) return { code: 1, out: `${id} did not stop within ${timeoutMs} ms` };
  }
  const start = run("sc.exe", ["start", id]);
  if (start.status !== 0) return { code: 1, out: `sc start ${id}: ${`${start.stdout}${start.stderr}`.trim()}` };
  return wait("RUNNING") ? { code: 0, out: `${id} restarted` } : { code: 1, out: `${id} did not reach RUNNING within ${timeoutMs} ms` };
}

export const serviceDirectory = (id: string, programData = process.env["ProgramData"] ?? "C:\\ProgramData"): string =>
  path.join(programData, id);

export const run = (file: string, args: string[]) => spawnSync(file, args, { encoding: "utf8" });

export const isElevated = (): boolean => run("net.exe", ["session"]).status === 0;

/** Starts this same script again through a UAC prompt and waits for it. */
export function relaunchElevated(scriptPath: string, argv: string[]): number {
  const list = [scriptPath, ...argv.filter((a) => a !== "--elevate")].map((a) => `'${a.replaceAll("'", "''")}'`).join(",");
  const r = run("powershell.exe", [
    "-NoProfile",
    "-Command",
    `Start-Process -FilePath '${process.execPath.replaceAll("'", "''")}' -ArgumentList ${list} -Verb RunAs -Wait`,
  ]);
  return r.status ?? 1;
}

export async function readPassword(): Promise<string> {
  const fromEnv = process.env["SERVICE_PASSWORD"];
  if (fromEnv) return fromEnv;
  if (!process.stdin.isTTY) throw new Error("Set SERVICE_PASSWORD or run in a terminal to enter the password, or use --system.");
  process.stderr.write(`Windows password for ${os.userInfo().username}: `);
  return await new Promise<string>((resolve) => {
    let value = "";
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on("data", function onData(chunk: Buffer) {
      for (const char of chunk.toString("utf8")) {
        if (char === "\r" || char === "\n") {
          process.stdin.setRawMode(false);
          process.stdin.pause();
          process.stdin.off("data", onData);
          process.stderr.write("\n");
          resolve(value);
          return;
        }
        if (char === "\u0003") process.exit(130);
        if (char === "\b" || char === "\u007f") value = value.slice(0, -1);
        else value += char;
      }
    });
  });
}

async function ensureWinSw(target: string): Promise<void> {
  const sha = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
  const cache = path.join(os.tmpdir(), `WinSW-${WINSW_VERSION}-x64.exe`);
  if (!existsSync(cache) || sha(readFileSync(cache)) !== WINSW_SHA256) {
    const response = await fetch(WINSW_URL);
    if (!response.ok) throw new Error(`WinSW download failed: HTTP ${response.status}`);
    const data = new Uint8Array(await response.arrayBuffer());
    if (sha(data) !== WINSW_SHA256) throw new Error("WinSW SHA-256 mismatch; refusing to use it.");
    writeFileSync(cache, data);
  }
  copyFileSync(cache, target);
}

export function winsw(exe: string, command: string): { status: number; out: string } {
  const r = run(exe, [command]);
  return { status: r.status ?? 1, out: `${r.stdout}${r.stderr}`.trim() };
}

export const exePath = (id: string): string => path.join(serviceDirectory(id), `${id}.exe`);
export const isInstalled = (id: string): boolean => existsSync(exePath(id));

export async function installService(o: Omit<WinswOptions, "logDirectory">, system: boolean): Promise<{ code: number; out: string }> {
  const dir = serviceDirectory(o.id);
  const exe = exePath(o.id);
  const xmlPath = path.join(dir, `${o.id}.xml`);
  const base = { ...o, logDirectory: path.join(dir, "logs") };
  mkdirSync(base.logDirectory, { recursive: true });
  if (existsSync(exe)) {
    winsw(exe, "stop");
    winsw(exe, "uninstall");
  }
  await ensureWinSw(exe);
  const user = os.userInfo().username;
  const domain = process.env["USERDOMAIN"] ?? os.hostname();
  const publicXml = buildServiceXml({ ...base, account: system ? undefined : { domain, user } });
  try {
    // The password goes into the XML only for the install call; the finally block rewrites the file without it.
    writeFileSync(xmlPath, system ? publicXml : buildServiceXml({ ...base, account: { domain, user, password: await readPassword() } }));
    const installed = winsw(exe, "install");
    if (installed.status !== 0) return { code: 1, out: `WinSW install failed: ${installed.out.replace(/password.*/gi, "")}` };
  } finally {
    writeFileSync(xmlPath, publicXml);
  }
  const started = winsw(exe, "start");
  return { code: started.status, out: started.out };
}

export function uninstallService(id: string): { code: number; out: string } {
  const exe = exePath(id);
  if (!existsSync(exe)) return { code: 0, out: "service: no Windows service installed" };
  winsw(exe, "stop");
  const r = winsw(exe, "uninstall");
  rmSync(exe, { force: true });
  rmSync(path.join(serviceDirectory(id), `${id}.xml`), { force: true });
  return { code: r.status, out: r.out || `service removed (logs kept in ${path.join(serviceDirectory(id), "logs")})` };
}

export const serviceStatus = (id: string): string => (isInstalled(id) ? winsw(exePath(id), "status").out : "not installed");
