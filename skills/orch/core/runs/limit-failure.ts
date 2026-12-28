// Quota and budget failures of a node: rotate to another profile, wait while all are limited, come back after.
import { epochOf } from "../state/clock.ts";

/** A provider quota, rate or spent-budget answer. Auth and unknown models are not limits. */
export const LIMIT_TEXT =
  /exceeded your (?:monthly|current) quota|rate[ _-]?limit|(?:HTTP|status|code|error)\W{0,3}(?:429|402)\b|\b429\b\W{0,3}too many|\b402\b\W{0,3}payment|too many requests|quota (?:exceeded|exhausted)|insufficient_quota|\(quota\b|usage limit|hit your (?:\w+ )?limit|\bbudget_exceeded\b|budget or credits are spent|insufficient (?:credits|balance|funds)|requires more credits|credit balance is too low|payment required|out of credits/i;
/** The task's own checks failed: their output may quote a limit, yet no provider refused. */
const OWN_FAULT = /verification failed|\btests? failed\b|\(fail\)|^\s*[1-9]\d* fail\b/im;

export const DEFAULT_LIMIT_COOLDOWN_SECS = 30 * 60;
/** Limit failures do not use up settings.max_attempts; this bounds a text that is misread for ever. */
export const MAX_LIMIT_ATTEMPTS = 50;

export const failureText = (n: Record<string, any>): string => [n.error ?? "", ...(n.log_tail ?? [])].join("\n");

export function limitFailure(n: Record<string, any>): boolean {
  const text = failureText(n);
  return LIMIT_TEXT.test(text) && !OWN_FAULT.test(text);
}

function cooldownSecs(text: string): number {
  const hint = /(?:retry|try again|resets?)(?:[ -]after)?(?: in)?[: ]+(\d+)\s*(s|sec|seconds?|m|min|minutes?|h|hours?)\b/i.exec(text);
  if (!hint) return DEFAULT_LIMIT_COOLDOWN_SECS;
  const unit = hint[2]![0]!.toLowerCase();
  return Number(hint[1]) * (unit === "h" ? 3600 : unit === "m" ? 60 : 1);
}

/** Epoch second until which each quota group of this run is limited. Expired groups are left out. */
export function limitedUntil(nodes: Record<string, any>[], groupOf: (profile: string) => string, nowSec: number): Map<string, number> {
  const out = new Map<string, number>();
  for (const node of nodes) {
    for (const a of [...(node.attempts ?? []), ...(node.status === "error" ? [node] : [])]) {
      const profile = String(a.profile ?? "");
      const finished = epochOf(String(a.finished ?? ""));
      if (!profile || finished === null || !limitFailure(a)) continue;
      const until = finished + cooldownSecs(failureText(a));
      const group = groupOf(profile);
      if (until > nowSec && until > (out.get(group) ?? 0)) out.set(group, until);
    }
  }
  return out;
}
