// Messaging and the coordinator bridge. Port of lib/runs/inbox.sh (same files, same output).
// Every message is one file runs/<run>/inbox/<node>/<seq>.json; the seq is allocated under the
// per-run lock `run-<id>`. Delivery: herdr pane of the node's job, else pending (node inbox / retry).
// Asks and urgent tells go to inbox/orch and are typed into the coordinator pane (user herdr socket).
import { appendFile, mkdir, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { orchHome, paths } from "../state/home.ts";
import { loadRun, writeJsonAtomic, appendEvents, type RunState } from "../state/store.ts";
import { acquireLock } from "../state/lock.ts";
import { nowIso } from "../state/clock.ts";
import { herdrCli, herdrEnabled } from "../adapters/herdr.ts";
import { nudgeViaService, sessionGate, type SessionGate } from "../adapters/opencode-service.ts";
import { goalAckEntries, goalKindOf, goalStallSignatures } from "./watchdog-ack.ts";
import { activeWaits } from "../runs/watchdog-wait.ts";
import { nodeStateOf, settledFor, type ProjectionNodeInput } from "../runs/projection.ts";
import { findNode } from "../runs/node.ts";
import { runComplaintCmd } from "./complaint.ts";
import { formatTitle } from "../emoji.ts";
import { findSessionTerminal, hasTerminal, terminalFromEnv, type TerminalRef } from "../adapters/session-terminal.ts";
import { mutateRun } from "./node.ts";

export const NODE_TELL_USAGE = 'dispatch.ts node tell <run-id> <node-id> "<text>" [--from NAME]';
export const NODE_ASK_USAGE = 'dispatch.ts node ask <run-id> <node-id> "<question>" [--wait] [--timeout SECS]';
export const NODE_INBOX_USAGE = "dispatch.ts node inbox <run-id> <node-id> [--json] [--peek] [--unread] [--ack <id>] [--via NAME]";
const INBOX_ASK_WAIT_SECS = 1800;
const LOCK_TRIES = 600; // run_lock: 600 x 50 ms
const LOCK_SLEEP_MS = 50;

type Msg = Record<string, any>;

const out = (s: string) => process.stdout.write(s);
const err = (s: string) => process.stderr.write(s);

function inboxDir(home: string, run: string, node: string): string {
  return join(paths.runs(home), run, "inbox", node);
}

// Message files of a node in seq order (numeric sort of the basename, as `sort -n`).
export async function inboxFiles(home: string, run: string, node: string): Promise<string[]> {
  const dir = inboxDir(home, run, node);
  const names = await readdir(dir).catch(() => [] as string[]);
  return names
    .filter((n) => n.endsWith(".json"))
    .sort((a, b) => parseInt(a, 10) - parseInt(b, 10))
    .map((n) => join(dir, n));
}

export async function readMsg(file: string): Promise<Msg> {
  return (await Bun.file(file).json()) as Msg;
}

export async function appendRunEvent(
  home: string,
  run: string,
  kind: string,
  node: string,
  from: string,
  to: string,
  note: string,
): Promise<void> {
  const e = {
    at: nowIso(),
    kind,
    node: node || null,
    from: from || null,
    to: to || null,
    note: note || null,
    by: process.env.ORCH_EVENT_BY || "cli",
  };
  await appendEvents(home, run, [e]);
}

// Stores a pending message and returns its path. The seq is allocated under the run lock.
// `idem` (optional) makes the enqueue idempotent: a durable receipt under inbox/.idem/<key>.json holds the allocated seq until
// `inboxReceiptDone` closes it, so a retry after a failed caller-side mark returns the same queue file instead of a second one.
export async function inboxNew(home: string, run: string, to: string, from: string, kind: string, text: string, idem?: string): Promise<string> {
  const dir = inboxDir(home, run, to);
  await mkdir(dir, { recursive: true });
  const seqFile = join(paths.runs(home), run, "inbox", ".seq");
  const lock = await acquireLock(home, `run-${run}`, LOCK_TRIES, LOCK_SLEEP_MS);
  if (!lock) throw new LockBusy(run);
  try {
    const receipt = idem ? join(paths.runs(home), run, "inbox", ".idem", `${idem}.json`) : "";
    const prior = receipt ? await Bun.file(receipt).json().catch(() => null) : null;
    if (prior && prior.state === "pending" && typeof prior.seq === "number") {
      const old = join(dir, `${prior.seq}.json`);
      if (existsSync(old)) return old;
    }
    const cur = parseInt((await Bun.file(seqFile).text().catch(() => "0")).trim(), 10) || 0;
    const seq = cur + 1;
    await Bun.write(seqFile, `${seq}\n`);
    const path = join(dir, `${seq}.json`);
    if (receipt) {
      await mkdir(join(receipt, ".."), { recursive: true });
      await writeJsonAtomic(receipt, { state: "pending", seq });
    }
    const msg: Msg = {
      id: `m${seq}`,
      seq,
      from,
      to,
      kind,
      at: nowIso(),
      text,
      delivered_at: null,
      via: null,
      tries: 0,
      status: "pending",
      last_error: null,
    };
    await writeJsonAtomic(path, msg);
    return path;
  } finally {
    await lock.release();
  }
}

/** Close the receipt of an accepted idempotent enqueue: the next enqueue with the same key is a new message. */
export async function inboxReceiptDone(home: string, run: string, idem: string): Promise<void> {
  const receipt = join(paths.runs(home), run, "inbox", ".idem", `${idem}.json`);
  if (existsSync(receipt)) await writeJsonAtomic(receipt, { state: "done" });
}

export class LockBusy extends Error {
  constructor(readonly run: string) {
    super("locked");
  }
}

export async function markDelivered(path: string, via: string): Promise<void> {
  const m = await readMsg(path);
  m.status = "delivered";
  m.delivered_at = nowIso();
  m.via = via;
  m.last_error = null;
  await writeJsonAtomic(path, m);
}

// Shared parse of <run> <node> "<text>" [--from NAME].
function takeArgs(args: string[]): { run: string; node: string; text: string; from: string } | null {
  let run = "";
  let node = "";
  let text = "";
  let from = "";
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    if (a === "--from") from = args[++i] ?? "";
    else if (!run) run = a;
    else if (!node) node = a;
    else text = text ? `${text} ${a}` : a;
  }
  return run && node && text ? { run, node, text, from } : null;
}

// Returns the run state, or prints the bash message and returns null (exit 2).
async function requireRun(home: string, run: string): Promise<any | null> {
  const st = await loadRun(home, run);
  if (!st) {
    err(`run ${run}: unknown run\n`);
    return null;
  }
  return st;
}

function requireNode(st: any, node: string): boolean {
  if (st.nodes.some((n: any) => n.id === node)) return true;
  err(`node ${node}: not in this run\n`);
  return false;
}


const sleepMs = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const lockMsg = (run: string) => err(`run ${run}: state is locked by another writer\n`);

async function patchMsg(path: string, fn: (m: Msg) => void): Promise<Msg> {
  const m = await readMsg(path);
  fn(m);
  await writeJsonAtomic(path, m);
  return m;
}

// The herdr pane of the node's running job; "" when none.
async function nodePane(home: string, run: string, node: string): Promise<string> {
  const st = await loadRun(home, run);
  const n = st ? findNode(st, node) : undefined;
  if (!n || n.status !== "running" || !n.job_id) return "";
  const t = await Bun.file(join(paths.jobs(home), String(n.job_id), "herdr_pane")).text().catch(() => "");
  return t.split("\n")[0]!.trim();
}

const HC_AGENTS = new Set(["claude", "codex", "opencode", "pi", "cursor-agent", "agent"]);
const HEADLESS_ARG = new Set(["-p", "--print", "run", "exec", "--headless", "--standalone-headless"]);

// An hc terminal is push-capable only when it is live and its foreground process is a known interactive agent TUI.
// A shell, pager, log viewer, headless CLI (-p, run, exec) or a terminal we cannot read is not.
export async function hcInteractive(addr: string, id: { run: string; node: string; job: string }): Promise<{ ok: boolean; why: string }> {
  const g = await hcCli(["get", "--json", addr]);
  const j = g.ok ? jparse(g.stdout) : null;
  if (!j) return { ok: false, why: `hc terminal ${addr} not readable (unverified)` };
  if (j.state && j.state !== "live") return { ok: false, why: `hc terminal ${addr} is ${j.state} (stale)` };
  const lb = j.labels && typeof j.labels === "object" ? j.labels : {};
  if (lb.run !== id.run || lb.node !== id.node || lb.job !== id.job) return { ok: false, why: `hc terminal ${addr} is not job ${id.job} of ${id.run}/${id.node} (labels missing or mismatch, unverified)` };
  const argv: unknown = j.foreground?.argv;
  if (!Array.isArray(argv) || !argv.length) return { ok: false, why: `hc terminal ${addr} has no foreground process info (unverified)` };
  const name = String(argv[0]).split("/").pop() ?? "";
  if (!HC_AGENTS.has(name)) return { ok: false, why: `hc terminal ${addr} runs ${name}, not an interactive agent` };
  if (argv.slice(1).some((a) => HEADLESS_ARG.has(String(a)))) return { ok: false, why: `hc terminal ${addr} runs a headless ${name}` };
  return { ok: true, why: "" };
}

type Channel = { kind: "herdr" | "hc"; addr: string } | { kind: "none"; why: string };

// The push channel of the node's running job: herdr pane, or a verified interactive hc terminal.
export async function nodeChannel(home: string, run: string, node: string): Promise<Channel> {
  const st = await loadRun(home, run);
  const n = st ? findNode(st, node) : undefined;
  if (!n || n.status !== "running" || !n.job_id) return { kind: "none", why: "node is not running" };
  const rd = async (f: string) => (await Bun.file(join(paths.jobs(home), String(n.job_id), f)).text().catch(() => "")).split("\n")[0]!.trim();
  const pane = await rd("herdr_pane");
  if (pane) return { kind: "herdr", addr: pane };
  const hc = await rd("hc_term");
  if (hc) {
    const v = await hcInteractive(hc, { run, node, job: String(n.job_id) });
    return v.ok ? { kind: "hc", addr: hc } : { kind: "none", why: v.why };
  }
  return { kind: "none", why: "node has no push channel (polls only)" };
}

// True when the pane's input line still holds this message: typed, but not submitted as a turn.
async function typedUnsubmitted(home: string, pane: string, id: string): Promise<boolean> {
  const r = await herdrCli(home, ["pane", "read", pane, "--source", "visible", "--lines", "15"]);
  if (!r.ok) return false;
  const last = r.stdout.split("\n").filter((l) => /\S/.test(l)).pop() ?? "";
  return last.includes(`[orch message ${id} `);
}

// One push attempt. Returns delivered | pending | failed.
export async function inboxDeliver(home: string, run: string, node: string, path: string): Promise<string> {
  const m = await readMsg(path);
  if (m.status !== "pending") return m.status;
  const ch = await nodeChannel(home, run, node);
  if (ch.kind === "none") {
    await patchMsg(path, (x) => { x.last_error = `not pushed: ${ch.why}`; });
    return "pending";
  }
  const text0 = `[orch message ${m.id} from ${m.from}] ${m.text}`;
  if (ch.kind === "hc") {
    const r = await hcCli(["send", ch.addr, text0]);
    if (!r.ok) {
      await patchMsg(path, (x) => { x.last_error = (r.stderr + r.stdout).trim() || "hc send failed"; });
      return "pending";
    }
    // Typed into the terminal is not read by the agent: status "sent" until the node acks (node inbox --ack).
    await patchMsg(path, (x) => { x.status = "sent"; x.sent_at = nowIso(); x.via = "hc"; x.acked = false; x.last_error = null; });
    return "sent";
  }
  const pane = ch.addr;
  if (!(await herdrEnabled(home))) return "pending";
  const text = `[orch message ${m.id} from ${m.from}] ${m.text}`;
  const alreadyTyped = await typedUnsubmitted(home, pane, m.id);
  const a = alreadyTyped ? { ok: true, stdout: "", stderr: "" } : await herdrCli(home, ["pane", "send-text", pane, text]);
  const b = a.ok ? await herdrCli(home, ["pane", "send-keys", pane, "Enter"]) : a;
  if (a.ok && b.ok) {
    if (!(await typedUnsubmitted(home, pane, m.id))) {
      await markDelivered(path, "herdr");
      return "delivered";
    }
    const retry = await herdrCli(home, ["pane", "send-keys", pane, "Enter"]);
    if (retry.ok && !(await typedUnsubmitted(home, pane, m.id))) {
      await markDelivered(path, "herdr");
      return "delivered";
    }
    await patchMsg(path, (x) => { x.last_error = "queued: the agent did not take the text as a turn; it stays in the pane input"; });
    return "pending";
  }
  const tries = (m.tries ?? 0) + 1;
  const e = (b.stderr + b.stdout).trim() || "herdr send failed";
  if (tries >= INBOX_MAX_TRIES) {
    await patchMsg(path, (x) => { x.tries = tries; x.status = "failed"; x.last_error = e; });
    await appendRunEvent(home, run, "message", node, "", "failed", `${m.id} failed after ${tries} tries`);
    return "failed";
  }
  await patchMsg(path, (x) => { x.tries = tries; x.last_error = e; });
  return "pending";
}
const INBOX_MAX_TRIES = 3;

// Store, try to push, print "<id> <node> <result>".
export async function inboxSend(home: string, run: string, node: string, from: string, kind: string, text: string): Promise<string> {
  const path = await inboxNew(home, run, node, from, kind, text);
  const result = await inboxDeliver(home, run, node, path);
  await appendRunEvent(home, run, "message", node, from, result, text);
  out(`${(await readMsg(path)).id} ${node} ${result}\n`);
  return result;
}

// A message to the orchestrator: store it in inbox/orch and deliver it (service, terminal, TUI terminal, else pending).
export async function tellOrchestrator(home: string, run: string, from: string, text: string): Promise<string> {
  const path = await inboxNew(home, run, "orch", from, "tell", text);
  const result = await coordDeliver(home, run, path);
  await appendRunEvent(home, run, "message", "", from, result, text);
  return `${(await readMsg(path)).id} coordinator ${result}`;
}

export async function cmdNodeTell(args: string[]): Promise<number> {
  const a = takeArgs(args);
  if (!a) return (err(`usage: ${NODE_TELL_USAGE}\n`), 2);
  const home = orchHome();
  const st = await requireRun(home, a.run);
  if (!st) return 2;
  try {
    if (a.node === "coordinator") {
      const from = a.from || "orch";
      const path = await inboxNew(home, a.run, "orch", from, "tell", a.text);
      const result = await coordDeliver(home, a.run, path);
      if (from === "user") await appendFile(join(home, "runs", a.run, "messages.jsonl"), JSON.stringify({ ts: nowIso(), from, to: "orch", text: a.text }) + "\n");
      await appendRunEvent(home, a.run, "message", "", from, result, a.text);
      if (from === "user") await runComplaintCmd([a.run, a.text]);
      out(`${(await readMsg(path)).id} coordinator ${result}\n`);
      return 0;
    }
    if (!requireNode(st, a.node)) return 2;
    const result = await inboxSend(home, a.run, a.node, a.from || "orch", "tell", a.text);
    if (result === "pending") {
      const ch = await nodeChannel(home, a.run, a.node);
      err(`warning: not pushed to ${a.node}: ${ch.kind === "none" ? ch.why : "push failed"}. The message stays pending until the node runs "node inbox"/"node ping"; it is not acknowledged.\n`);
    } else if (result === "sent") err(`note: typed into ${a.node}'s terminal, not acknowledged yet.\n`);
    if (a.from === "user") {
      await runComplaintCmd([a.run, a.text]);
      const note = await inboxNew(home, a.run, "orch", "user", "tell", `user -> ${a.node} (${result}): ${a.text}`);
      await coordDeliver(home, a.run, note);
    }
    return 0;
  } catch (e) {
    if (e instanceof LockBusy) return (lockMsg(a.run), 75);
    throw e;
  }
}

const norm = (t: string) => t.toLowerCase().replace(/\s+/g, " ").replace(/^ | $/g, "").slice(0, 200);

export async function cmdNodeAsk(args: string[]): Promise<number> {
  let wait = false;
  let timeout = String(INBOX_ASK_WAIT_SECS);
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    if (a === "--wait") wait = true;
    else if (a === "--timeout") timeout = args[++i] ?? "";
    else rest.push(a);
  }
  if (!/^[0-9]+$/.test(timeout)) return (err(`usage: ${NODE_ASK_USAGE}\n`), 2);
  const a = takeArgs(rest);
  if (!a) return (err(`usage: ${NODE_ASK_USAGE}\n`), 2);
  const home = orchHome();
  const st = await requireRun(home, a.run);
  if (!st) return 2;
  if (!requireNode(st, a.node)) return 2;
  const unread: string[] = [];
  for (const f of await inboxFiles(home, a.run, a.node)) {
    const m = await readMsg(f);
    if (m.kind === "answer" && m.status === "pending") unread.push(`- ${m.id}: ${m.text}`);
  }
  if (unread.length) {
    err(`Unread answers from the coordinator:\n${unread.join("\n")}\nread your answers first (dispatch.ts node inbox ${a.run} ${a.node})\n`);
    return 3;
  }
  const want = norm(a.text);
  for (const f of await inboxFiles(home, a.run, "orch")) {
    const m = await readMsg(f);
    if (m.kind !== "ask" || m.from !== a.node || norm(String(m.text)) !== want) continue;
    out(`${m.id} duplicate of an open question; not stored again\n`);
    if (m.answer) out(`answer: ${m.answer}\n`);
    return 0;
  }
  let path: string;
  try {
    path = await inboxNew(home, a.run, "orch", a.node, "ask", a.text);
  } catch (e) {
    if (e instanceof LockBusy) return (lockMsg(a.run), 75);
    throw e;
  }
  const m = await patchMsg(path, (x) => { x.answer = null; x.answered_at = null; x.waiting = wait; });
  const id: string = m.id;
  await appendRunEvent(home, a.run, "ask", a.node, "", "", `${id}: ${a.text}`);
  await coordDeliver(home, a.run, path);
  if (!wait) return (out(`${id} asked\n`), 0);
  const secs = Math.min(parseInt(timeout, 10), 90);
  const deadline = Date.now() + secs * 1000;
  const pollMs = (parseFloat(process.env.ORCH_ASK_POLL_SECS || "2") || 2) * 1000;
  for (;;) {
    const cur = await readMsg(path).catch(() => ({}) as Msg);
    if (cur.answer) {
      await ackAnswer(home, a.run, a.node, id);
      out(`${cur.answer}\n`);
      return 0;
    }
    if (Date.now() >= deadline) {
      await patchMsg(path, (x) => { x.waiting = false; x.answered_late_expected = true; });
      err(`node ask: no answer to ${id} after ${secs}s; continue with your best choice, a late answer is delivered as a message\n`);
      return 4;
    }
    if (cur.delivered_at == null) await coordSweep(home, a.run).catch(() => []);
    await sleepMs(pollMs);
  }
}

async function ackAnswer(home: string, run: string, node: string, askId: string): Promise<void> {
  for (const f of await inboxFiles(home, run, node)) {
    const m = await readMsg(f);
    if (m.status === "pending" && (m.reply_to ?? "") === askId) await markDelivered(f, "ask-wait");
  }
}

export async function cmdNodeAnswer(args: string[]): Promise<number> {
  const USAGE = 'dispatch.ts node answer <run-id> <node-id> "<answer>" [--ask <id>]';
  let ask = "";
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--ask") ask = args[++i] ?? "";
    else rest.push(args[i] ?? "");
  }
  const a = takeArgs(rest);
  if (!a) return (err(`usage: ${USAGE}\n`), 2);
  const home = orchHome();
  if (!(await requireRun(home, a.run))) return 2;
  const st = await loadRun(home, a.run);
  if (!requireNode(st, a.node)) return 2;
  let path = "";
  for (const f of await inboxFiles(home, a.run, "orch")) {
    const m = await readMsg(f);
    if (ask ? m.id === ask : m.kind === "ask" && m.from === a.node && m.answer == null) { path = f; break; }
  }
  if (!path) return (err(`node answer: no open ask from ${a.node}${ask ? ` with id ${ask}` : ""}\n`), 2);
  const m = await readMsg(path);
  if (m.from !== a.node) return (err(`node answer: ${ask} was not asked by ${a.node}\n`), 2);
  if (m.answer) return (err(`node answer: ${m.id} is already answered\n`), 2);
  ask = m.id;
  const late = m.answered_late_expected === true ? "(late, your ask had timed out) " : "";
  const from = a.from || "orch";
  try {
    const nodePath = await inboxNew(home, a.run, a.node, from, "answer", `Answer to ${ask}: ${late}${a.text}`);
    await patchMsg(nodePath, (x) => { x.reply_to = ask; });
    const at = nowIso();
    await patchMsg(path, (x) => {
      x.answer = a.text; x.answered_at = at; x.status = "delivered"; x.delivered_at = x.delivered_at ?? at; x.via = x.via ?? "answer";
    });
    const waiting = (await readMsg(path)).waiting === true;
    const res = waiting ? "pending" : await inboxDeliver(home, a.run, a.node, nodePath);
    await appendRunEvent(home, a.run, "message", a.node, from, res, `answer ${ask}: ${a.text}`);
    out(`${ask} answered ${a.node} ${res}\n`);
    return 0;
  } catch (e) {
    if (e instanceof LockBusy) return (lockMsg(a.run), 75);
    throw e;
  }
}

export async function cmdNodeInbox(args: string[]): Promise<number> {
  let runId = "";
  let node = "";
  let json = false;
  let peek = false;
  let ack = "";
  let via = "inbox";
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    if (a === "--json") json = true;
    else if (a === "--peek") peek = true;
    else if (a === "--unread") continue;
    else if (a === "--ack") ack = args[++i] ?? "";
    else if (a === "--via") via = args[++i] || "inbox";
    else if (!runId) runId = a;
    else if (!node) node = a;
    else return (err(`usage: ${NODE_INBOX_USAGE}\n`), 2);
  }
  if (!runId || !node) return (err(`usage: ${NODE_INBOX_USAGE}\n`), 2);
  const home = orchHome();
  if (!(await requireRun(home, runId))) return 2;
  const files = await inboxFiles(home, runId, node);
  if (ack) {
    for (const f of files) {
      const m = await readMsg(f);
      if (m.id !== ack) continue;
      if (m.status !== "delivered") await markDelivered(f, via);
      out(`acked ${ack}\n`);
      return 0;
    }
    err(`node inbox: no message ${ack}\n`);
    return 2;
  }
  const pending: Msg[] = [];
  for (const f of files) {
    const m = await readMsg(f);
    if (m.status !== "pending" && m.status !== "sent") continue;
    pending.push(m);
    if (!peek) await markDelivered(f, via);
  }
  if (json) return (out(JSON.stringify(pending) + "\n"), 0);
  for (const m of pending) out(`[${m.id} from ${m.from}] ${m.text}\n`);
  return 0;
}

async function inboxAll(home: string, run: string): Promise<Msg[]> {
  const root = join(paths.runs(home), run, "inbox");
  const all: Msg[] = [];
  for (const d of await readdir(root).catch(() => [] as string[])) {
    for (const f of await inboxFiles(home, run, d)) all.push(await readMsg(f).catch(() => ({}) as Msg));
  }
  return all.filter((m) => m.seq !== undefined).sort((x, y) => x.seq - y.seq);
}

async function inboxRetryRun(home: string, run: string): Promise<void> {
  const root = join(paths.runs(home), run, "inbox");
  if (!(await stat(root).catch(() => null))) return void out("retried 0\n");
  const sw = await coordSweep(home, run);
  for (const l of sw.slice(0, -1)) out(l + "\n");
  let n = 0;
  for (const node of (await readdir(root)).sort()) {
    if (node === "orch" || node.startsWith(".")) continue;
    const ch = await nodeChannel(home, run, node);
    for (const f of await inboxFiles(home, run, node)) {
      const m = await readMsg(f);
      if (m.status !== "pending") continue;
      if (ch.kind === "none") { out(`${m.id} ${node} pending (${ch.why}; kept for node inbox)\n`); continue; }
      const r = await inboxDeliver(home, run, node, f);
      n++;
      out(`${m.id} ${node} ${r}\n`);
    }
  }
  out(`retried ${n}\n`);
}

export async function cmdRunMessages(args: string[]): Promise<number> {
  const USAGE = "dispatch.ts run messages <run-id> [--json] | run messages <run-id> retry";
  const run = args[0] ?? "";
  if (!run) return (err(`usage: ${USAGE}\n`), 2);
  const home = orchHome();
  if (!(await requireRun(home, run))) return 2;
  switch (args[1] ?? "") {
    case "retry": await inboxRetryRun(home, run); return 0;
    case "--json": out(JSON.stringify(await inboxAll(home, run)) + "\n"); return 0;
    case "":
      for (const m of await inboxAll(home, run)) out(`${m.id} ${m.from}->${m.to} [${m.kind}] ${m.status}${m.via ? ` via ${m.via}` : ""}: ${m.text}\n`);
      return 0;
    default: return (err(`usage: ${USAGE}\n`), 2);
  }
}

async function inboxBroadcast(home: string, run: string, from: string, kind: string, text: string): Promise<void> {
  const st = await loadRun(home, run);
  let n = 0;
  for (const node of st!.nodes.filter((x) => x.status === "running")) {
    await inboxSend(home, run, node.id, from, kind, text);
    n++;
  }
  out(`broadcast ${n}\n`);
}

export async function cmdRunBroadcast(args: string[]): Promise<number> {
  let run = "";
  let text = "";
  let from = "orch";
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--from") from = args[++i] || "orch";
    else if (!run) run = args[i]!;
    else text = text ? `${text} ${args[i]}` : args[i]!;
  }
  if (!run || !text) return (err('usage: dispatch.ts run broadcast <run-id> "<text>" [--from NAME]\n'), 2);
  const home = orchHome();
  if (!(await requireRun(home, run))) return 2;
  try {
    await inboxBroadcast(home, run, from, "broadcast", text);
  } catch (e) {
    if (e instanceof LockBusy) return (lockMsg(run), 75);
    throw e;
  }
  return 0;
}

export async function cmdRunRule(args: string[]): Promise<number> {
  const USAGE = 'dispatch.ts run rule add <run-id> "<text>" | run rule list <run-id> [--json]';
  const [verb = "", run = ""] = args;
  const home = orchHome();
  if (verb === "add") {
    const text = args.slice(2).join(" ");
    if (!run || !text) return (err(`usage: ${USAGE}\n`), 2);
    if (!(await requireRun(home, run))) return 2;
    let id = "";
    const rc = await mutateRun(home, run, (r, ctx) => {
      r.rules = r.rules ?? [];
      id = `r${r.rules.length + 1}`;
      r.rules.push({ id, text, at: ctx.now });
      ctx.events.push({ at: ctx.now, kind: "rule", node: null, from: null, to: null, note: text, by: ctx.by });
    });
    if (rc !== 0) return rc;
    out(`rule ${id} added\n`);
    try {
      await inboxBroadcast(home, run, "orch", "rule", `New run rule: ${text}`);
    } catch (e) {
      if (e instanceof LockBusy) return (lockMsg(run), 75);
      throw e;
    }
    return 0;
  }
  if (verb === "list") {
    if (!run) return (err(`usage: ${USAGE}\n`), 2);
    const st = await requireRun(home, run);
    if (!st) return 2;
    const rules = (st.rules ?? []) as any[];
    if (args[2] === "--json") out(JSON.stringify(rules) + "\n");
    else for (const r of rules) out(`${r.id} ${r.text}\n`);
    return 0;
  }
  return (err(`usage: ${USAGE}\n`), 2);
}

// ---- Coordinator bridge ---------------------------------------------------------------------------
// run.coordinator = {pane_id, socket_path, workspace_id, session_id, repo, harness, at, unreachable, ...}.

type CliOut = { ok: boolean; stdout: string; stderr: string };

// The user's herdr through its own socket, never the orch instance.
async function coordCli(sock: string, args: string[]): Promise<CliOut> {
  try {
    const p = Bun.spawn(["herdr", ...args], { env: { ...process.env, HERDR_SOCKET_PATH: sock }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    const t = setTimeout(() => p.kill("SIGKILL"), (parseFloat(process.env.ORCH_HERDR_CALL_TIMEOUT || "8") || 8) * 1000);
    const [stdout, stderr] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
    const code = await p.exited;
    clearTimeout(t);
    return { ok: code === 0, stdout, stderr };
  } catch (e) {
    return { ok: false, stdout: "", stderr: String(e) };
  }
}

// ---- hc transport: coordinator = hc terminal (pane_id = address, socket_path = "hc") ----
const HC_SOCK = "hc";
const HC_LABEL = "orch.coordinator";
const isHc = (c: any): boolean => c?.transport === "hc" || c?.socket_path === HC_SOCK;

async function hcCli(args: string[]): Promise<CliOut> {
  try {
    const p = Bun.spawn(["hc", ...args], { env: { ...process.env }, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    const t = setTimeout(() => p.kill("SIGKILL"), (parseFloat(process.env.ORCH_HERDR_CALL_TIMEOUT || "8") || 8) * 1000);
    const [stdout, stderr] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
    const code = await p.exited;
    clearTimeout(t);
    return { ok: code === 0, stdout, stderr };
  } catch (e) {
    return { ok: false, stdout: "", stderr: String(e) };
  }
}

// Live hc terminals, optionally only those with orch.coordinator=<sid>.
async function hcList(sid?: string): Promise<any[]> {
  const r = await hcCli(["ls", "--json", ...(sid ? ["--label", `${HC_LABEL}=${sid}`] : [])]);
  return r.ok ? (jparse(r.stdout)?.terminals ?? []).filter((t: any) => t.state === undefined || t.state === "live") : [];
}

async function coordSend(c: any, line: string): Promise<CliOut> {
  if (isHc(c)) return hcCli(["send", c.pane_id, line]); // hc send pastes the text and presses Enter
  const a = await coordCli(c.socket_path, ["pane", "send-text", c.pane_id, line]);
  return a.ok ? coordCli(c.socket_path, ["pane", "send-keys", c.pane_id, "Enter"]) : a;
}

function walk(v: any, fn: (o: any) => void): void {
  if (v && typeof v === "object") {
    if (!Array.isArray(v)) fn(v);
    for (const k of Object.values(v)) walk(k, fn);
  }
}

function jparse(t: string): any {
  try { return JSON.parse(t); } catch { return null; }
}

// A coordinator session is alive when its announce activity file was written in the last COORD_ALIVE_SECS, or when a
// pane on the coordinator socket still hosts it. Only a dead coordinator session may be replaced automatically.
const COORD_ALIVE_SECS = 120;
export async function coordSessionAlive(home: string, sid: string, sock: string): Promise<boolean> {
  if (!sid) return false;
  const fresh = await stat(join(home, "activity", `${sid}.json`)).then((st) => Date.now() - st.mtimeMs < COORD_ALIVE_SECS * 1000, () => false);
  if (fresh) return true;
  if (sock === HC_SOCK) return (await hcList(sid)).length > 0;
  const r = await coordCli(sock, ["pane", "list"]);
  return r.ok && coordSessionIds(r.stdout).includes(sid);
}

function coordSessionIds(json: string): string[] {
  const ids: string[] = [];
  walk(jparse(json), (o) => { const v = o.agent_session?.value; if (v) ids.push(String(v)); });
  return ids;
}

export function coordSessionOf(json: string): string {
  let sid = "";
  walk(jparse(json), (o) => { const v = o.agent_session?.value; if (!sid && v) sid = String(v); });
  return sid;
}

// Session id env vars of every harness the agent-env hook knows (hooks/agent-env.sh), in priority order.
// AGENT_SESSION is the generic name the hook exports; the rest are the harnesses' own names.
const SESSION_ENV_VARS = [
  "AGENT_SESSION",
  "AGENT_SESSION_ID",
  "CLAUDE_CODE_SESSION_ID",
  "OPENCODE_SESSION_ID",
  "PI_SESSION_ID",
  "CURSOR_CONVERSATION_ID",
  "CODEX_THREAD_ID",
  "CODEX_SESSION_ID",
  "CODEX_CONVERSATION_ID",
  "COPILOT_AGENT_SESSION_ID",
  "GEMINI_SESSION_ID",
  "GROK_SESSION_ID",
  "DSH_SESSION_ID",
  "DEEPSEEK_SESSION_ID",
  "AIDER_SESSION",
  "AMP_CURRENT_THREAD_ID",
  "AMP_SESSION_ID",
  "GOOSE_SESSION_ID",
] as const;

// The coordinator's session id: ORCH_COORD_SESSION, else the pane's agent session, else the session the
// coordinator shell runs in. Herdr reports no agent session for some panes (opencode), so without the env
// fallback the run is saved with an empty session id. Pi keeps its id in a session file: its basename.
export function coordinatorSessionId(paneSession: string, env: NodeJS.ProcessEnv): string {
  if (env.ORCH_COORD_SESSION) return env.ORCH_COORD_SESSION;
  if (paneSession) return paneSession;
  for (const name of SESSION_ENV_VARS) {
    const value = env[name];
    if (value) return value;
  }
  const piFile = env.PI_SESSION_FILE;
  if (piFile) return piFile.split("/").pop()!.replace(/\.jsonl$/, "");
  return "";
}

function coordinatorHarness(): string {
  if (process.env.CLAUDE_CODE_ENTRYPOINT) return "claude";
  if (process.env.OPENCODE || process.env.OPENCODE_CONFIG) return "opencode";
  return "unknown";
}

async function coordOf(home: string, run: string): Promise<any | null> {
  return (await loadRun(home, run))?.coordinator ?? null;
}

// herdr is the first choice when its pane env is present; otherwise the hc terminal of the caller (HC_TERMINAL_ID).
const herdrEnvPresent = (): boolean => !!process.env.HERDR_PANE_ID && !!process.env.HERDR_SOCKET_PATH;

export async function coordinatorRecord(home: string, run: string): Promise<number> {
  const hc = !herdrEnvPresent() && !!process.env.HC_TERMINAL_ID;
  const pane = hc ? process.env.HC_TERMINAL_ID! : process.env.HERDR_PANE_ID ?? "";
  const sock = hc ? HC_SOCK : process.env.HERDR_SOCKET_PATH ?? "";
  const ws = process.env.HERDR_WORKSPACE_ID ?? "";
  if (!pane || !sock) {
    err("run set coordinator: run in the coordinator terminal (HERDR_PANE_ID and HERDR_SOCKET_PATH, or HC_TERMINAL_ID, must be set)\n");
    return 2;
  }
  let sid: string;
  if (hc) {
    sid = process.env.ORCH_COORD_SESSION || process.env.OPENCODE_SESSION_ID || process.env.CLAUDE_SESSION_ID || `hc-${pane}`;
    await hcCli(["label", pane, `${HC_LABEL}=${sid}`]);
  } else {
    sid = coordinatorSessionId(coordSessionOf((await coordCli(sock, ["pane", "get", pane])).stdout), process.env);
  }
  const rc = await mutateRun(home, run, (r, ctx) => {
    r.coordinator = { transport: hc ? "hc" : "herdr", pane_id: pane, socket_path: sock, workspace_id: ws, session_id: sid, repo: realpathSync(process.cwd()), harness: coordinatorHarness(), at: ctx.now, unreachable: null, candidates: null, backlog_pending: true, started_by: coordinatorStarter(), terminal: terminalFromEnv(process.env) };
    ctx.events.push({ at: ctx.now, kind: "note", node: null, from: null, to: null, note: `coordinator set: pane ${pane}`, by: ctx.by });
  });
  if (rc !== 0) return rc;
  await coordFlushBacklog(home, run).catch(() => undefined);
  out(`coordinator: ${run} ${pane}\n`);
  return 0;
}

// Records the coordinator when the calling env has one; silent otherwise.
export async function coordinatorAutoRecord(home: string, run: string): Promise<void> {
  const state0 = await loadRun(home, run);
  if (!state0) return;
  if (!herdrEnvPresent() && !process.env.HC_TERMINAL_ID) {
    // No terminal, only a harness session: record it so watchdog messages have an orchestrator and queue in the inbox instead of going to "none".
    const sid = process.env.OPENCODE_SESSION_ID || process.env.CLAUDE_CODE_SESSION_ID || "";
    const have = state0.coordinator;
    if (sid && !have?.session_id && !process.env.ORCH_NODE_ID) {
      await mutateRun(home, run, (r, ctx) => {
        r.harness_session = sid;
        r.coordinator = { transport: "session", pane_id: "", socket_path: "", workspace_id: "", session_id: sid, at: ctx.now, unreachable: null, candidates: null, backlog_pending: false, started_by: coordinatorStarter() };
        ctx.events.push({ at: ctx.now, kind: "note", node: null, from: null, to: null, note: `coordinator set: session ${sid} (no terminal)`, by: ctx.by });
      });
    }
    return;
  }
  const state = state0;
  const c = state.coordinator;
  if (c?.session_id && (await coordSessionAlive(home, c.session_id, c.socket_path ?? (herdrEnvPresent() ? process.env.HERDR_SOCKET_PATH! : HC_SOCK)))) return;
  const w = process.stdout.write;
  process.stdout.write = (() => true) as any;
  try { await coordinatorRecord(home, run); } finally { process.stdout.write = w; }
}

async function coordTouch(home: string, run: string): Promise<void> {
  const c = await coordOf(home, run);
  if (!c) return;
  if (isHc(c)) {
    if (!(await hcCli(["get", "--json", c.pane_id])).ok) return;
    await mutateRun(home, run, (st, ctx) => { if (st.coordinator) st.coordinator.at = ctx.now; });
    return;
  }
  const r = await coordCli(c.socket_path, ["pane", "get", c.pane_id]);
  if (!r.ok) return;
  const sid = coordSessionOf(r.stdout);
  // The pane's session replaces the recorded one only when the recorded session is dead (or it is the same session).
  const replace = sid !== "" && (sid === c.session_id || !(await coordSessionAlive(home, c.session_id, c.socket_path)));
  await mutateRun(home, run, (st, ctx) => {
    if (!st.coordinator) return;
    st.coordinator.at = ctx.now;
    if (replace) st.coordinator.session_id = sid;
  });
}

async function coordCandidates(home: string, c: any): Promise<any[]> {
  const rows: any[] = [];
  if (isHc(c) || herdrEnvPresent() === false) {
    const seen = new Set<string>();
    for (const t of [...(await hcList(c.session_id || undefined)), ...(await hcList())]) {
      if (!t.address || seen.has(t.address)) continue;
      seen.add(t.address);
      rows.push({ transport: "hc", socket_path: HC_SOCK, pane_id: t.address, workspace_id: "", cwd: t.cwd ?? "", session_id: t.labels?.[HC_LABEL] ?? "", agent: t.agent ?? "" });
    }
    if (isHc(c)) return rows;
  }
  const nodePanes = new Set<string>();
  for (const j of await readdir(paths.jobs(home)).catch(() => [] as string[])) {
    const t = await Bun.file(join(paths.jobs(home), j, "herdr_pane")).text().catch(() => "");
    for (const l of t.split("\n")) if (l) nodePanes.add(l);
  }
  const def = join(process.env.HOME || homedir(), ".config/herdr/herdr.sock");
  const socks = c.socket_path === def ? [c.socket_path] : [c.socket_path, def];
  for (const sock of socks) {
    if (!(await stat(sock).catch(() => null))) continue;
    const l = await coordCli(sock, ["pane", "list"]);
    if (!l.ok) continue;
    for (const p of jparse(l.stdout)?.result?.panes ?? []) {
      if (!p.pane_id || nodePanes.has(p.pane_id)) continue;
      const g = await coordCli(sock, ["pane", "get", p.pane_id]);
      if (!g.ok) continue;
      const info = jparse(g.stdout);
      let agent = "";
      walk(info, (o) => { if (!agent && typeof o.agent === "string") agent = o.agent; });
      rows.push({ transport: "herdr", socket_path: sock, pane_id: p.pane_id, workspace_id: p.workspace_id, cwd: p.cwd, session_id: coordSessionOf(g.stdout), agent });
    }
  }
  return rows;
}

async function coordRepoint(home: string, run: string, row: any, reason: string): Promise<number> {
  let from = "none";
  const rc = await mutateRun(home, run, (st, ctx) => {
    from = st.coordinator?.pane_id ?? "none";
    const c = st.coordinator ?? {};
    st.coordinator = {
      ...c, transport: row.transport ?? "herdr", socket_path: row.socket_path, pane_id: row.pane_id, workspace_id: row.workspace_id,
      session_id: row.session_id === "" ? c.session_id : row.session_id, at: ctx.now, unreachable: null, candidates: null,
      backlog_pending: true, last_repoint: { at: ctx.now, from, to: row.pane_id, reason },
    };
  });
  if (rc !== 0) return rc;
  if (row.transport === "hc") {
    const sid = (await coordOf(home, run))?.session_id;
    if (sid) await hcCli(["label", row.pane_id, `${HC_LABEL}=${sid}`]);
  }
  await appendRunEvent(home, run, "message", "orch", "", "repointed", `coordinator repointed: ${from} -> ${row.pane_id} (${reason})`);
  return 0;
}

async function coordTryRepoint(home: string, run: string): Promise<boolean> {
  const c = await coordOf(home, run);
  if (!c) return false;
  const cands = await coordCandidates(home, c);
  const sid = c.session_id ?? "";
  const bySid = cands.filter((x) => sid !== "" && x.session_id === sid);
  const pick = bySid.length > 0 ? bySid : cands.filter((x) => x.agent === (c.harness ?? "") && x.cwd === (c.repo ?? ""));
  if (pick.length === 1) {
    await coordRepoint(home, run, pick[0], sid !== "" && pick.some((x) => x.session_id === sid) ? "same session" : "same harness and repo");
    return true;
  }
  await mutateRun(home, run, (st) => { if (st.coordinator) st.coordinator.candidates = pick; });
  return false;
}

async function coordPaneStatus(c: any): Promise<string> {
  if (isHc(c)) {
    const h = await hcCli(["get", "--json", c.pane_id]);
    if (!h.ok) return "gone";
    const j = jparse(h.stdout);
    if (!j || (j.state && j.state !== "live")) return "gone";
    return j.status === "working" ? "working" : "idle";
  }
  const r = await coordCli(c.socket_path, ["pane", "get", c.pane_id]);
  if (!r.ok) return "gone";
  return /agent_status"?[ :=]+"?working/.test(r.stdout + r.stderr) ? "working" : "idle";
}

// Quiet: the screen is readable, unchanged over ORCH_COORD_SETTLE_SECS and its last line has no typed text.
async function coordPaneQuiet(c: any): Promise<boolean> {
  if (isHc(c)) return true; // hc send itself waits for a person's unfinished draft
  const read = () => coordCli(c.socket_path, ["pane", "read", c.pane_id, "--source", "visible", "--lines", "15"]);
  const a = await read();
  if (!a.ok) return false;
  await sleepMs((parseFloat(process.env.ORCH_COORD_SETTLE_SECS ?? "2") || 0) * 1000);
  const b = await read();
  if (!b.ok || a.stdout !== b.stdout) return false;
  const last = a.stdout.split("\n").filter((l) => /\S/.test(l)).pop() ?? "";
  return !/^[\s│|]*(❯|›|>|\$|%|#)\s*[^\s│|]/.test(last);
}

async function coordPendingAsks(home: string, run: string): Promise<number> {
  let n = 0;
  for (const f of await inboxFiles(home, run, "orch")) {
    const m = await readMsg(f);
    if (m.kind === "ask" && m.delivered_at == null) n++;
  }
  return n;
}

async function coordFlushBacklog(home: string, run: string): Promise<void> {
  const st = await loadRun(home, run);
  const c = st?.coordinator;
  if (!c || c.backlog_pending !== true) return;
  const n = await coordPendingAsks(home, run);
  if (n === 0) {
    await mutateRun(home, run, (s) => { if (s.coordinator) s.coordinator.backlog_pending = false; });
    return;
  }
  if ((await coordPaneStatus(c)) !== "idle" || !(await coordPaneQuiet(c))) return;
  const b = await coordSend(c, `${n} pending node questions`);
  if (b.ok) {
    await mutateRun(home, run, (s) => { if (s.coordinator) s.coordinator.backlog_pending = false; });
    await appendRunEvent(home, run, "message", "orch", "", "delivered", `backlog notice: ${n} pending node questions`);
  }
}

async function coordSetUnreachable(home: string, run: string, reason: string): Promise<void> {
  let was = false;
  await mutateRun(home, run, (st, ctx) => {
    was = (st.coordinator?.unreachable ?? null) != null;
    st.coordinator = st.coordinator ?? {};
    st.coordinator.unreachable = { reason, at: ctx.now };
  });
  if (!was) await appendRunEvent(home, run, "message", "orch", "", "unreachable", `coordinator unreachable: ${reason}; asks stay in inbox/orch`);
}

async function coordClearUnreachable(home: string, run: string): Promise<void> {
  if ((await coordOf(home, run))?.unreachable == null) return;
  await mutateRun(home, run, (st) => { if (st.coordinator) st.coordinator.unreachable = null; });
  await appendRunEvent(home, run, "message", "orch", "", "delivered", "coordinator reachable again");
}

async function coordCountTry(path: string, e: string): Promise<string> {
  await patchMsg(path, (x) => { x.tries = (x.tries ?? 0) + 1; x.last_error = e; });
  return "pending";
}

const PRIVATE_SERVER_WHY = "session runs in a private server and no terminal is known";

function coordLines(run: string, m: Msg): { raw: string; typed: string } {
  const answer = `answer: dispatch.ts node answer ${run} ${m.from} ${m.id} "<text>"`;
  const text = String(m.text).replace(/[\r\n]/g, " ").replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return m.kind === "ask"
    ? {
        raw: `${formatTitle({ status: "question", kind: "node", name: String(m.from), message: `${m.id}: ${m.text}` })} | ${answer}`,
        typed: `${formatTitle({ status: "question", kind: "node", name: String(m.from), message: `${m.id}: ${text}` })} | ${answer}`,
      }
    : {
        raw: formatTitle({ status: "waiting", kind: "chat", name: String(m.from), message: `${m.id}: ${m.text}` }),
        typed: formatTitle({ status: "waiting", kind: "chat", name: String(m.from), message: `${m.id}: ${text}` }),
      };
}

async function markCoordDelivered(home: string, run: string, path: string, m: Msg, via: string): Promise<string> {
  await patchMsg(path, (x) => { x.status = "delivered"; x.delivered_at = nowIso(); x.via = via; x.last_error = null; });
  await coordClearUnreachable(home, run);
  await appendRunEvent(home, run, "message", m.from, "orch", "delivered", `${m.id} to coordinator (${via})`);
  return "delivered";
}

// Type the line into a known terminal (hc first, herdr second) and press Enter. null when the terminal is not live.
async function termSend(t: TerminalRef, line: string): Promise<{ ok: boolean; via: string; err: string } | null> {
  if (t.hc_terminal) {
    const g = await hcCli(["get", "--json", t.hc_terminal]);
    const j = g.ok ? jparse(g.stdout) : null;
    if (j && (!j.state || j.state === "live")) {
      const r = await hcCli(["send", t.hc_terminal, line]);
      return { ok: r.ok, via: "hc-terminal", err: (r.stderr + r.stdout).trim() };
    }
  }
  if (t.herdr_pane && t.herdr_socket && (await stat(t.herdr_socket).catch(() => null))) {
    if ((await coordCli(t.herdr_socket, ["pane", "get", t.herdr_pane])).ok) {
      const r = await coordSend({ pane_id: t.herdr_pane, socket_path: t.herdr_socket }, line);
      return { ok: r.ok, via: "herdr-terminal", err: (r.stderr + r.stdout).trim() };
    }
  }
  return null;
}

// True when the hc terminal's foreground process is an `opencode --standalone` TUI (it runs a private server).
async function terminalRunsStandalone(t: TerminalRef): Promise<boolean> {
  if (!t.hc_terminal) return false;
  const g = await hcCli(["get", "--json", t.hc_terminal]);
  const j = g.ok ? jparse(g.stdout) : null;
  const argv: unknown = j?.foreground?.argv;
  return !!j && (!j.state || j.state === "live") && Array.isArray(argv) && argv.includes("--standalone") && /(^|\/)opencode$/.test(String(argv[0] ?? ""));
}

// Steps 2b and 3: the terminal recorded at register, then the TUI process of the session. Returns the delivery or the reason.
async function coordViaTerminal(home: string, run: string, c: any, line: string): Promise<{ via: string } | { why: string }> {
  let why = PRIVATE_SERVER_WHY;
  if (hasTerminal(c.terminal)) {
    const r = await termSend(c.terminal, line);
    if (r?.ok) return { via: r.via };
    why = r ? `terminal send failed: ${r.err || "no detail"}` : "the recorded terminal is gone";
  }
  const sid = String(c.session_id ?? "");
  if (sid.startsWith("ses_")) {
    const f = await findSessionTerminal(sid);
    if (f.terminal) {
      const r = await termSend(f.terminal, line);
      if (r?.ok) {
        await mutateRun(home, run, (st) => { if (st.coordinator) st.coordinator.terminal = f.terminal; });
        return { via: r.via };
      }
      why = r ? `terminal send failed: ${r.err || "no detail"}` : "the session's terminal is gone";
    } else if (!hasTerminal(c.terminal)) why = `${PRIVATE_SERVER_WHY} (${f.why})`;
  }
  return { why };
}

// Types one line (a TUI slash command such as `/compact`) into the coordinator's terminal: the recorded pane when it is
// idle and quiet, else the recorded terminal or the session's TUI process. Returns the route or the reason it was not sent.
export async function coordTypeLine(home: string, run: string, line: string): Promise<{ via: string } | { why: string }> {
  const c = await coordOf(home, run);
  if (!c) return { why: "no coordinator" };
  const sessionOnly = c.transport === "session" || (String(c.pane_id ?? "") === "" && String(c.session_id ?? "") !== "");
  if (!sessionOnly) {
    const status = await coordPaneStatus(c);
    if (status === "working") return { why: "coordinator pane is working" };
    if (status !== "gone") {
      if (!(await coordPaneQuiet(c))) return { why: "coordinator is typing or the screen is changing" };
      const b = await coordSend(c, line);
      return b.ok ? { via: isHc(c) ? "hc-coordinator" : "herdr-coordinator" } : { why: (b.stderr + b.stdout).trim() || "send failed" };
    }
  }
  return coordViaTerminal(home, run, c, line);
}

// Tells from these senders wait for an idle coordinator on the service route and go out together as one digest prompt:
// the service runs every queued prompt as its own model turn. Asks and the user's tells keep the direct route.
const GATED_FROM: ReadonlySet<string> = new Set(["watchdog", "orch"]);
const DIGEST_LOCK_TRIES = 100;

function isGatedTell(m: Msg): boolean {
  return m.kind === "tell" && GATED_FROM.has(String(m.from));
}

// The goal kind of a watchdog nudge ("<kind>: ..."); null for any other message.
function watchdogGoalKind(m: Msg): string | null {
  return m.from === "watchdog" ? goalKindOf(String(m.text)) : null;
}

function gateHoldReason(g: SessionGate): string | null {
  if (g.question) {
    return "coordinator has an open question";
  }
  if (g.queued) {
    return "coordinator has queued prompts";
  }
  if (g.busy) {
    return "coordinator is busy";
  }
  return null;
}

async function dropMsg(path: string, reason: string): Promise<void> {
  await patchMsg(path, (x) => { x.status = "dropped"; x.dropped_at = nowIso(); x.drop_reason = reason; });
}

// Why a pending watchdog goal nudge is not worth a turn: its stall is gone or acked, or a newer nudge of the kind waits. null keeps it.
function goalDropReason(m: Msg, stalls: Record<string, string> | null, acks: Record<string, string>, newest: Map<string, Msg>): string | null {
  const kind = watchdogGoalKind(m);
  if (kind === null) {
    return null;
  }
  const sig = stalls?.[kind];
  if (stalls !== null && sig === undefined) {
    return `stale: no open ${kind} stall`;
  }
  // A zero-running ACK does not suppress a changed notice. Use an explicit wait.
  if (kind !== "zero-running-stall" && sig !== undefined && acks[kind] === sig) {
    return `stale: ${kind} ${sig} acked`;
  }
  const last = newest.get(kind);
  return last && last !== m ? `superseded by ${last.id}` : null;
}

const NEEDS_PROMPT_RE = /^(ready-needs-prompt: LOUD: ready nodes have NO stored prompt, so the scheduler can never start them: )(.*?)(\. Store one: .*)$/s;

function promptCheck(home: string, run: string, state: RunState): (id: string) => boolean {
  if (state.status !== "running" || state.paused || state.stopped || state.muted) { return () => false; }
  const nodes = state.nodes as ProjectionNodeInput[];
  const settled = settledFor(nodes, (id) => existsSync(join(paths.runOutDir(home, run, id), "handoff.md")));
  return (id) => {
    const node = nodes.find((n) => n.id === id);
    if (!node || node.status !== "waiting") { return false; }
    if (existsSync(join(paths.runs(home), run, "prompts", `${id}.md`))) { return false; }
    return nodeStateOf({ nodes, edges: state.edges }, node, { settled }).state === "needs-prompt";
  };
}

export function narrowNeedsPrompt(m: Msg, stalls: Record<string, string> | null, stillMissing?: (id: string) => boolean): { drop: string | null; text: string | null } {
  const hit = watchdogGoalKind(m) === "ready-needs-prompt" ? NEEDS_PROMPT_RE.exec(String(m.text)) : null;
  const sig = stalls?.["ready-needs-prompt"];
  if (!hit?.[2]) { return { drop: null, text: null }; }
  const live = sig === undefined ? null : new Set(sig.split(","));
  const listed = hit[2].split(",");
  const ids = listed.filter((id) => (!live || live.has(id)) && (!stillMissing || stillMissing(id)));
  if (ids.length === 0) { return { drop: "stale: no listed node still lacks a prompt", text: null }; }
  return { drop: null, text: ids.length === listed.length ? null : `${hit[1]}${ids.join(",")}${hit[3]}` };
}

const SETTLED_NOTICE = /^(not finished: requirements open: |all nodes settled:)/;
const OPEN_PREFIX = "not finished: requirements open: ";
const REQ_DONE = ["done", "superseded", "waived"];
// Only a node that is doing work owns a requirement. A waiting or blocked-user node still needs the coordinator.
const NODE_WORKING = ["running", "dispatching"];

const NODE_ERROR_NOTICE = /^Node (\S+) (?:is in error \(.*\) and no job runs for it\.|failed with a CLI or source error\. The watchdog did not retry it\.)/s;

function resolvedNotice(m: Msg, state: RunState | null, stalls: Record<string, string> | null): string | null {
  if (m.from !== "watchdog" || !state) { return null; }
  const kind = watchdogGoalKind(m);
  if (kind === "zero-running-stall" || kind === "requirements-unowned") {
    const waits = activeWaits(state.watchdog_waits);
    if (waits.run) { return "waiting: run"; }
    const ids = stalls?.[kind]?.split("|")[0]?.split(",") ?? [];
    for (const id of waits.requirements) {
      if (id && (ids.includes(id) || String(m.text).includes(`${id} (`))) { return `waiting: requirement ${id}`; }
    }
  }
  if (kind === "zero-running-stall") {
    if (state.status !== "running" || state.paused || state.stopped) { return "stale: run is not active"; }
    if (state.nodes.some((n) => NODE_WORKING.includes(n.status))) { return "stale: work resumed"; }
    const unrepresented = /[1-9]\d* open requirement\(s\) without a node|goal file work has no node/.test(String(m.text));
    if (!unrepresented && !state.nodes.some((n) => n.status === "waiting")) { return "stale: no waiting nodes"; }
  }
  const id = NODE_ERROR_NOTICE.exec(String(m.text))?.[1];
  if (!id) { return null; }
  const status = findNode(state, id)?.status;
  return status === "error" ? null : `stale: node ${id} is ${status ?? "missing"}, not error`;
}

type SettledFacts = { working: number; open: Map<string, { status: string; nodes: string[]; gen: number }> };

// Run facts for the settled-notice recheck. null when the run or its requirements file is unreadable or missing (fail open: keep the notice).
export async function settledFacts(home: string, run: string, state?: RunState | null): Promise<SettledFacts | null> {
  try {
    const st = state === undefined ? await loadRun(home, run) : state;
    if (!st || !Array.isArray(st.nodes)) {
      return null;
    }
    const file = Bun.file(join(home, "runs", run, "requirements.json"));
    if (!(await file.exists())) {
      return null;
    }
    const reqs = (await file.json())?.requirements;
    if (!Array.isArray(reqs)) {
      return null;
    }
    const working = new Set<string>(st.nodes.filter((n: any) => NODE_WORKING.includes(String(n.status ?? ""))).map((n: any) => String(n.id)));
    const open = new Map<string, { status: string; nodes: string[]; gen: number }>();
    for (const r of reqs) {
      if (r && !REQ_DONE.includes(String(r.status ?? "open"))) {
        const nodes = Array.isArray(r.nodes) ? r.nodes.map(String) : [];
        open.set(String(r.id), { status: String(r.status ?? "open"), nodes: nodes.filter((n: string) => working.has(n)), gen: Number(r.reopened) || 0 });
      }
    }
    return { working: working.size, open };
  } catch {
    return null;
  }
}

// What a pending watchdog settled notice becomes at delivery: dropped (reason), or the text to render.
// A partial resume renders only the requirement ids still actionable (no working owner), with their current statuses; text after the list is kept.
// Anything else, and any notice when the facts are unreadable, is kept as written.
function settledRender(m: Msg, facts: SettledFacts | null): { drop: string | null; text: string } {
  const text = String(m.text);
  const keep = { drop: null, text };
  if (m.from !== "watchdog" || !SETTLED_NOTICE.test(text) || facts === null) {
    return keep;
  }
  if (text.startsWith("all nodes settled:")) {
    return facts.working > 0 ? { drop: "stale: work resumed", text } : keep;
  }
  const rest = text.slice(OPEN_PREFIX.length);
  const cut = rest.indexOf(". Next:");
  const list = cut < 0 ? rest : rest.slice(0, cut);
  const tail = cut < 0 ? "" : rest.slice(cut);
  const items = list.split(", ").map((x) => /^(\S+) \(.*\)$/.exec(x));
  if (items.length === 0 || items.some((x) => x === null)) {
    return keep;
  }
  const actionable = items.map((x) => x![1]!).filter((id) => {
    const r = facts.open.get(id);
    return r !== undefined && r.nodes.length === 0;
  });
  if (actionable.length === 0) {
    return { drop: "stale: requirements closed or owned by running work", text };
  }
  return { drop: null, text: OPEN_PREFIX + actionable.map((id) => `${id} (${facts.open.get(id)!.status})`).join(", ") + tail };
}

function settledDrop(m: Msg, r: { drop: string | null; text: string }, newest: Map<string, Msg>): string | null {
  if (r.drop !== null) {
    return r.drop;
  }
  const last = newest.get(r.text);
  return last && last !== m && m.from === "watchdog" && SETTLED_NOTICE.test(String(m.text)) ? `superseded by ${last.id}` : null;
}

export const genTag = (g?: number): string => (g ? `#${g}` : "");

// Under the digest lock, reserve only the periodic wake before a possibly irreversible POST.
async function submitWake(sid: string, text: string, path: string): Promise<"accepted" | "pending" | "uncertain"> {
  await patchMsg(path, (x) => {
    x.status = "uncertain";
    x.attempted_at = nowIso();
    x.last_error = "The sender has no confirmation for this wake. Check the coordinator before retrying.";
  });
  const sent = await nudgeViaService(sid, { text, delivery: "queue" });
  if (sent?.ok) { return "accepted"; }
  // null means no POST. A transport error or server failure can follow acceptance.
  const rejection = sent?.detail.match(/^http 4\d{2}\b/)?.[0];
  if (sent && !rejection) { return "uncertain"; }
  await patchMsg(path, (x) => {
    x.status = "pending";
    x.last_error = rejection ? `The service rejected the wake (${rejection}).` : "The service was unavailable before submission.";
  });
  return "pending";
}

// Drops the stale and superseded goal nudges among the pending gated tells, then sends the rest as one prompt.
// A missing path allows the normal route to try the message.
async function coordDigest(home: string, run: string, sid: string): Promise<Map<string, string>> {
  const pending: Array<{ path: string; m: Msg }> = [];
  for (const f of await inboxFiles(home, run, "orch")) {
    const m = await readMsg(f).catch(() => null);
    if (m && m.delivered_at == null && m.status === "pending" && isGatedTell(m)) {
      pending.push({ path: f, m });
    }
  }
  const [stalls, ackRead] = await Promise.all([goalStallSignatures(home, run), goalAckEntries(home, run)]);
  const acks = ackRead.sigs;
  const ackedSnaps = ackRead.snaps;
  const newest = new Map<string, Msg>();
  for (const { m } of pending) {
    const kind = watchdogGoalKind(m);
    if (kind !== null) {
      newest.set(kind, m);
    }
  }
  const current = await loadRun(home, run).catch(() => null);
  const state = Array.isArray(current?.nodes) && current.nodes.every((n) => typeof n?.id === "string" && typeof n.status === "string") ? current : null;
  const stillMissing = state ? promptCheck(home, run, state) : () => false;
  const facts = await settledFacts(home, run, state);
  const rendered = new Map<string, { drop: string | null; text: string }>();
  const newestSettled = new Map<string, Msg>();
  for (const { path, m } of pending) {
    const r = settledRender(m, facts);
    rendered.set(path, r);
    // Coalesce identical rendered text only for known watchdog notices.
    if (r.drop === null && m.from === "watchdog" && SETTLED_NOTICE.test(String(m.text))) {
      newestSettled.set(r.text, m);
    }
  }
  const stallOf = (k: string) => stalls?.[k];
  const snapAcked = (text: string, facts: SettledFacts | null): boolean => {
    // Producer contract (watchdog-service.ts:1229): `Next: handle each open requirement: start a node for it or close it with req status.`; any other action is always delivered.
    if (!text.endsWith(". Next: handle each open requirement: start a node for it or close it with req status.")) return false;
    const items = text.startsWith(OPEN_PREFIX) ? text.slice(OPEN_PREFIX.length).split(/\. Next:/)[0]!.split(", ").map((x) => /^(\S+) \((.*)\)$/.exec(x)) : [];
    if (facts === null || stalls === null || items.length === 0 || items.some((x) => x === null)) return false;
    const cur = items.map((x) => `${x![1]}=${x![2]}${genTag(facts?.open.get(x![1]!)?.gen)}`).sort().join(",");
    const curIds = items.map((x) => x![1]!).sort().join(",");
    // Exact match of ack signature, live stall signature, ack-time snapshot ids and current actionable ids and states; anything else delivers.
    return ["requirements-unowned", "requirements-waiting"].some((k) => {
      const sn = ackedSnaps[k];
      const sig = acks[k];
      return sn !== undefined && sig !== undefined && stallOf(k) === sig && sig === curIds && sn === cur && sn.split(",").map((e) => e.split("=")[0]).sort().join(",") === sig;
    });
  };
  const result = new Map<string, string>();
  const keep: Array<{ path: string; m: Msg }> = [];
  const dropped: string[] = [];
  for (const p of pending) {
    const rp = rendered.get(p.path)!;
    const exact = rp.drop === null && p.m.from === "watchdog" && String(p.m.text).startsWith(OPEN_PREFIX) && snapAcked(rp.text, facts);
    const why = goalDropReason(p.m, stalls, acks, newest)
      ?? resolvedNotice(p.m, state, stalls)
      ?? settledDrop(p.m, rp, newestSettled)
      ?? (exact ? "unchanged acknowledged blocker snapshot" : null);
    const nar = why === null ? narrowNeedsPrompt(p.m, stalls, stillMissing) : { drop: null, text: null };
    if (why === null && nar.drop === null) {
      if (nar.text !== null) rendered.set(p.path, { drop: null, text: nar.text });
      keep.push(p);
      continue;
    }
    const reason = why ?? nar.drop!;
    await dropMsg(p.path, reason);
    result.set(p.path, "dropped");
    dropped.push(`${p.m.id} (${reason})`);
  }
  if (dropped.length > 0) {
    await appendRunEvent(home, run, "message", "", "orch", "dropped", `dropped before the digest: ${dropped.join(", ")}`);
  }
  if (keep.length === 0) {
    return result;
  }
  const text = [`${keep.length} orch updates:`, ...keep.map(({ path, m }) => `${m.id} ${m.from}: ${(rendered.get(path)?.text ?? String(m.text)).replace(/[\r\n]+/g, " ")}`)].join("\n");
  // Coalescing leaves at most one wake. Ordinary tells stay pending until confirmed.
  const wake = keep.find(({ m }) => watchdogGoalKind(m) === "zero-running-stall");
  if (wake) {
    const outcome = await submitWake(sid, text, wake.path);
    if (outcome !== "accepted") {
      result.set(wake.path, outcome);
      return result;
    }
  } else if (!(await nudgeViaService(sid, { text, delivery: "queue" }))?.ok) {
    return result;
  }
  for (const { path } of keep) {
    await patchMsg(path, (x) => { x.status = "delivered"; x.delivered_at = nowIso(); x.via = "digest"; x.last_error = null; });
    result.set(path, "delivered");
  }
  await coordClearUnreachable(home, run);
  await appendRunEvent(home, run, "message", "", "orch", "delivered", `${keep.map(({ m }) => m.id).join(",")} to coordinator (digest)`);
  return result;
}

// The file lock is reentrant for its PID. Serialize concurrent callers in this process too.
const activeDigests = new Map<string, Promise<void>>();

async function coordGated(home: string, run: string, sid: string, path: string): Promise<string | null> {
  const key = inboxDir(home, run, "orch");
  const prior = activeDigests.get(key);
  const { promise, resolve } = Promise.withResolvers<void>();
  activeDigests.set(key, promise);
  try {
    await prior;
    return await coordGatedLocked(home, run, sid, path);
  } finally {
    resolve();
    if (activeDigests.get(key) === promise) { activeDigests.delete(key); }
  }
}

async function coordGatedLocked(home: string, run: string, sid: string, path: string): Promise<string | null> {
  // One digest at a time per run: a second one would see the same pending tells and send them twice.
  const lock = await acquireLock(home, `coord-digest-${run}`, DIGEST_LOCK_TRIES, LOCK_SLEEP_MS);
  if (!lock) {
    // Only the lock holder can write the receipt, including a hold reason.
    const status = String((await readMsg(path)).status);
    return status === "pending" ? "held" : status;
  }
  try {
    const m = await readMsg(path);
    if (m.status !== "pending") { return String(m.status); }
    const g = await sessionGate(sid);
    if (!g) {
      if (watchdogGoalKind(m) !== "zero-running-stall") { return null; }
      const lines = await directLines(home, run, path, m);
      if (!lines) { return "dropped"; }
      const outcome = await submitWake(sid, lines.raw, path);
      if (outcome !== "accepted") { return outcome; }
      return await markCoordDelivered(home, run, path, m, "opencode-service");
    }
    const why = gateHoldReason(g);
    if (why !== null) {
      await patchMsg(path, (x) => { x.last_error = `held: ${why}`; });
      return "held";
    }
    return (await coordDigest(home, run, sid)).get(path) ?? null;
  } finally {
    await lock.release();
  }
}

// Direct service and terminal routes bypass the digest. Read again after route discovery,
// not when the message was queued: sessionGate and pane probes can take seconds.
async function directLines(home: string, run: string, path: string, m: Msg) {
  const kind = watchdogGoalKind(m);
  if (kind !== "ready-needs-prompt" && kind !== "requirements-unowned" && kind !== "zero-running-stall") {
    return coordLines(run, m);
  }
  const state = await loadRun(home, run).catch(() => null);
  const missing = state && Array.isArray(state.nodes) ? promptCheck(home, run, state) : () => false;
  const prompt = narrowNeedsPrompt(m, null, missing);
  const stalls = state?.watchdog_waits?.length ? await goalStallSignatures(home, run) : null;
  const reason = prompt.drop ?? resolvedNotice(m, state, stalls);
  if (reason) {
    await dropMsg(path, reason);
    return null;
  }
  return coordLines(run, prompt.text === null ? m : { ...m, text: prompt.text });
}

// One attempt to reach the coordinator: delivered | uncertain | pending | held | dropped | unreachable | none.
// Order: (1) shared opencode service, (2) the recorded pane or terminal, (3) the session's TUI process terminal, (4) pending with the reason.
export async function coordDeliver(home: string, run: string, path: string): Promise<string> {
  let c = await coordOf(home, run);
  if (!c) return "none";
  const m = await readMsg(path);
  if (m.delivered_at) return "delivered";
  if (m.status === "uncertain") { return "uncertain"; }
  const render = () => directLines(home, run, path, m);
  const sid = String(c.session_id ?? "");
  const sessionOnly = c.transport === "session" || (String(c.pane_id ?? "") === "" && sid !== "");
  let serviceWhy = "";
  // A `--standalone` TUI runs its own private server: the shared service may store a prompt for it that the TUI never runs.
  // Its terminal is the reliable route, so it goes before the service.
  if (sid.startsWith("ses_")) {
    const f = await findSessionTerminal(sid);
    if (f.terminal && f.standalone) {
      const lines = await render();
      if (!lines) { return "dropped"; }
      const r = await termSend(f.terminal, lines.typed);
      if (r?.ok) {
        await mutateRun(home, run, (st) => { if (st.coordinator) st.coordinator.terminal = f.terminal; });
        return markCoordDelivered(home, run, path, m, r.via);
      }
      const why = r ? `terminal send failed: ${r.err || "no detail"}` : "the session's terminal is gone";
      await coordSetUnreachable(home, run, why);
      return coordCountTry(path, why);
    }
  }
  // A TUI resumed inside its terminal (`opencode --standalone`, no -s) is not found by session id: use the recorded terminal
  // when its foreground process is a standalone TUI. The service only queues for it, nothing runs the queue (G22 live probe).
  if (hasTerminal(c.terminal) && (await terminalRunsStandalone(c.terminal))) {
    const lines = await render();
    if (!lines) { return "dropped"; }
    const r = await termSend(c.terminal, lines.typed);
    if (r?.ok) return markCoordDelivered(home, run, path, m, r.via);
    const why = r ? `terminal send failed: ${r.err || "no detail"}` : "the recorded terminal is gone";
    await coordSetUnreachable(home, run, why);
    return coordCountTry(path, why);
  }
  if (sid.startsWith("ses_")) {
    const gated = isGatedTell(m) ? await coordGated(home, run, sid, path) : null;
    if (gated !== null) {
      return gated;
    }
    const lines = await render();
    if (!lines) { return "dropped"; }
    const via = await nudgeViaService(sid, { text: lines.raw, delivery: "queue" });
    if (via?.ok) return markCoordDelivered(home, run, path, m, "opencode-service");
    serviceWhy = via ? `opencode service: ${via.detail}` : "opencode service not available";
  }
  if (!sessionOnly) {
    let status = await coordPaneStatus(c);
    if (status === "gone" && (await coordTryRepoint(home, run))) {
      c = await coordOf(home, run);
      status = await coordPaneStatus(c);
    }
    if (status !== "gone") {
      await coordClearUnreachable(home, run);
      if (status === "working") return coordCountTry(path, "coordinator pane is working");
      if (!(await coordPaneQuiet(c))) return coordCountTry(path, "coordinator is typing or the screen is changing");
      const lines = await render();
      if (!lines) { return "dropped"; }
      const b = await coordSend(c, lines.typed);
      if (b.ok) {
        await patchMsg(path, (x) => { x.status = "delivered"; x.delivered_at = nowIso(); x.via = isHc(c) ? "hc-coordinator" : "herdr-coordinator"; x.last_error = null; });
        await coordTouch(home, run);
        await appendRunEvent(home, run, "message", m.from, "orch", "delivered", `${m.id} to coordinator`);
        return "delivered";
      }
      const e = (b.stderr + b.stdout).trim() || "send failed";
      await patchMsg(path, (x) => { x.last_error = e; });
      await coordSetUnreachable(home, run, `send failed: ${e}`);
      return "unreachable";
    }
  }
  const lines = await render();
  if (!lines) { return "dropped"; }
  const r = await coordViaTerminal(home, run, c, lines.typed);
  if ("via" in r) return markCoordDelivered(home, run, path, m, r.via);
  const why = sessionOnly ? r.why : "pane or socket gone";
  if (sessionOnly) {
    await patchMsg(path, (x) => { x.tries = (x.tries ?? 0) + 1; x.last_error = `${r.why}${serviceWhy ? `; ${serviceWhy}` : ""}`; });
    await coordSetUnreachable(home, run, r.why);
    return "pending";
  }
  await coordSetUnreachable(home, run, why);
  return "unreachable";
}

// One pass over the undelivered messages to the coordinator, in order; stops at the first pending one.
// After a held tell, later gated tells stay held without another gate read; an open gate digests them all at once.
export async function coordSweep(home: string, run: string): Promise<string[]> {
  const lines: string[] = [];
  await coordTouch(home, run);
  if ((await coordOf(home, run))?.unreachable != null) await coordTryRepoint(home, run).catch(() => false);
  await coordFlushBacklog(home, run).catch(() => undefined);
  let n = 0;
  let held = false;
  for (const f of await inboxFiles(home, run, "orch")) {
    const m = await readMsg(f);
    if (!(m.delivered_at == null && m.status === "pending")) continue;
    if (held && isGatedTell(m)) {
      lines.push(`${m.id} held`);
      continue;
    }
    const r = await coordDeliver(home, run, f);
    n++;
    lines.push(`${m.id} ${r}`);
    if (r === "held") {
      held = true;
    }
    if (r === "pending" || r === "unreachable") break;
  }
  lines.push(`swept ${n}`);
  return lines;
}

export async function cmdRunRepoint(args: string[]): Promise<number> {
  const [run = "", sock = "", pane = ""] = args;
  if (!run || !sock || !pane) return (err("usage: dispatch.ts run repoint <run-id> <socket-path> <pane-id>   (a pane from the candidates of an unreachable coordinator)\n"), 2);
  const home = orchHome();
  if (!(await requireRun(home, run))) return 2;
  const c = await coordOf(home, run);
  if (!c) return (err(`run repoint: ${run} has no coordinator\n`), 2);
  const row = (await coordCandidates(home, c)).find((x) => x.socket_path === sock && x.pane_id === pane);
  if (!row) return (err(`run repoint: ${pane} in ${sock} is not a candidate pane\n`), 2);
  if ((await coordRepoint(home, run, row, "chosen by user")) !== 0) return 1;
  out(`repointed: ${run} ${pane}\n`);
  return 0;
}
/** Who registers the coordinator: "orch" inside a job that orch launched as the orchestrator, else "person". */
export function coordinatorStarter(env: Record<string, string | undefined> = process.env): "orch" | "person" {
  return env.ORCH_NODE_ID === "coordinator" && (env.ORCH_COORDINATOR_JOB ?? "") !== "" ? "orch" : "person";
}
