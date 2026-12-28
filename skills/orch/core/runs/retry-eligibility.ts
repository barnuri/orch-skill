// One rule for "may this errored node be retried by itself now", shared by `run sync` auto-retry and the watchdog wake.
import { limitFailure, MAX_LIMIT_ATTEMPTS } from "./limit-failure.ts";
import { epochOf } from "../state/clock.ts";
import { explicitFreehandResume, freehandRetryBlock, capturedFreehandSession } from "../adapters/freehand-session.ts";
import { maxParallelCapFrom, runCapFrom, settingFrom } from "../state/settings.ts";
import { BUILTIN_DEFAULTS, profileCapFromConfig } from "../../../../src/shared/profile-effective.ts";

/** The configured max_attempts: -1 or an integer >= 1, else null (invalid). */
export function maxAttemptsOf(doc: any): number | null {
  const raw = settingFrom(doc, "max_attempts", "5");
  return raw === "-1" || (/^[0-9]+$/.test(raw) && Number(raw) >= 1) ? Number(raw) : null;
}

/** Another automatic attempt is allowed by settings.max_attempts (max 1 means retries are off). */
export function attemptsAllow(max: number, node: any): boolean {
  if (max === -1) return true;
  const attempts = (node.attempts ?? []) as any[];
  const own = attempts.filter((a) => !limitFailure(a)).length;
  return max > 1 && own + 1 < max && attempts.length < MAX_LIMIT_ATTEMPTS;
}

/** Due time check: a missing next_retry_at is NOT due (it has not been scheduled yet). */
export function retryDue(node: any, nowSec: number): boolean {
  const t = epochOf(String(node.next_retry_at ?? ""));
  return t !== null && t <= nowSec;
}

/** FreeHand nodes: a non-repairable error or a missing captured session blocks an automatic retry. "" = fine. */
export async function freehandAutoBlock(home: string, node: any): Promise<string> {
  if (node.adapter !== "freehand") return "";
  const block = await freehandRetryBlock(home, node.job_id);
  if (block) return `requires manual correction (${block})`;
  if (!process.env.ORCH_RESUME_SESSION && !explicitFreehandResume(node.dispatch_args ?? []) && !(await capturedFreehandSession(home, node))) return "no captured FreeHand session";
  return "";
}

/** Free start slots: run cap and, when the node has a profile, that profile's cap (running or just-dispatched nodes count). */
export function slotsFree(doc: any, run: any, node: any): number {
  const busy = (n: any) => n.status === "running" || (n.status === "waiting" && n.job_id);
  const used = (run.nodes ?? []).filter(busy);
  let free = runCapFrom(maxParallelCapFrom(doc), run.max_parallel) - used.length;
  const profile = String(node.profile ?? "");
  if (profile) {
    const cap = profileCapFromConfig(doc, BUILTIN_DEFAULTS.max_parallel ?? 30)(profile);
    free = Math.min(free, cap - used.filter((n: any) => String(n.profile ?? "") === profile).length);
  }
  return free;
}
