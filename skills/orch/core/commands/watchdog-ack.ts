// Watchdog goal stalls (`<home>/watchdog/<run>/goal-loop.json`) and their acks (`goal-ack.json`, written by `watchdog ack`).
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { orchHome } from "../state/home.ts";
import { writeJsonAtomic } from "../state/store.ts";
import { nowIso } from "../state/clock.ts";

export const WATCHDOG_ACK_USAGE = "dispatch.ts watchdog ack <run-id> <kind>   (kind: a goal stall, e.g. watch-missing; its nudges stop until the stall changes)";

/** The goal stall kinds the watchdog nudges the coordinator about; a nudge text starts with "<kind>:". */
const GOAL_KINDS: readonly string[] = ["ready-undispatched", "running-idle", "requirements-unowned", "requirements-waiting", "watch-missing", "ask-unanswered", "run-finishable", "run-idle-with-open-work"];

interface GoalAck { signature: string; at: string }

function runDir(home: string, run: string): string {
  return join(home, "watchdog", run);
}

/** The JSON object in the file; null when the file is missing, unreadable or not an object. */
async function readObject(file: string): Promise<Record<string, unknown> | null> {
  try {
    const v: unknown = JSON.parse(await readFile(file, "utf8"));
    return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The `signature` string of each entry of `{ <kind>: { signature } }`, by kind; entries without one are skipped. */
function signaturesByKind(obj: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [kind, entry] of Object.entries(obj)) {
    const sig = typeof entry === "object" && entry !== null ? (entry as { signature?: unknown }).signature : undefined;
    if (typeof sig === "string") {
      out[kind] = sig;
    }
  }
  return out;
}

/** The signature of each open goal stall of the run, by kind; null when the watchdog wrote no readable goal-loop.json. */
export async function goalStallSignatures(home: string, run: string): Promise<Record<string, string> | null> {
  const stalls = (await readObject(join(runDir(home, run), "goal-loop.json")))?.stalls;
  if (typeof stalls !== "object" || stalls === null) {
    return null;
  }
  return signaturesByKind(stalls as Record<string, unknown>);
}

/** The acked signature of each goal kind of the run. */
export async function goalAcks(home: string, run: string): Promise<Record<string, string>> {
  return signaturesByKind((await readObject(join(runDir(home, run), "goal-ack.json"))) ?? {});
}

/** The goal kind a watchdog nudge text is about ("<kind>: ..."), or null. */
export function goalKindOf(text: string): string | null {
  const kind = /^([a-z-]+):/.exec(text)?.[1];
  return kind !== undefined && GOAL_KINDS.includes(kind) ? kind : null;
}

export async function watchdogAck(args: string[]): Promise<number> {
  const [run = "", kind = "", extra] = args;
  if (!run || !kind || extra !== undefined) {
    process.stderr.write(`usage: ${WATCHDOG_ACK_USAGE}\n`);
    return 2;
  }
  const home = orchHome();
  const sig = (await goalStallSignatures(home, run))?.[kind];
  if (sig === undefined) {
    process.stderr.write(`watchdog ack: run ${run} has no open ${kind} stall\n`);
    return 1;
  }
  const dir = runDir(home, run);
  await mkdir(dir, { recursive: true });
  const file = join(dir, "goal-ack.json");
  const acks = (await readObject(file)) ?? {};
  const entry: GoalAck = { signature: sig, at: nowIso() };
  await writeJsonAtomic(file, { ...acks, [kind]: entry });
  process.stdout.write(`acked ${kind} ${sig}\n`);
  return 0;
}
