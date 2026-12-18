import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";

import { durationSecs, jsonPathValues, toEpochSecs } from "../../shared/reminder-condition";
import type { ReminderCondition } from "../../shared/types/schedule";

export interface CheckOutcome {
  result: "fired" | "skipped" | "error";
  detail: string;
}

export const DEFAULT_CMD_TIMEOUT_SECS = 30;

function checkAge(c: Extract<ReminderCondition, { type: "age" }>, nowMs: number): CheckOutcome {
  const limit = durationSecs(c.older_than);
  if (limit === null) return { result: "error", detail: `bad duration: ${c.older_than}` };
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(c.file, "utf8"));
  } catch (e) {
    return { result: "fired", detail: `note: cannot read ${c.file} (${(e as Error).message.slice(0, 80)}); fired` };
  }
  const dates = jsonPathValues(data, c.path).map(toEpochSecs).filter((x): x is number => x !== null);
  if (dates.length === 0) return { result: "fired", detail: `note: no date at ${c.path}; fired` };
  const newest = Math.max(...dates);
  const age = Math.floor(nowMs / 1000) - newest;
  const iso = new Date(newest * 1000).toISOString();
  return age >= limit
    ? { result: "fired", detail: `newest ${iso} is ${age}s old, >= ${c.older_than}` }
    : { result: "skipped", detail: `newest ${iso} is ${age}s old, < ${c.older_than}` };
}

function checkCommand(c: Extract<ReminderCondition, { type: "command" }>): Promise<CheckOutcome> {
  const secs = (c.timeout ? durationSecs(c.timeout) : null) ?? DEFAULT_CMD_TIMEOUT_SECS;
  return new Promise((resolve) => {
    let settled = false;
    const finish = (o: CheckOutcome): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(o);
    };
    const child = spawn("/bin/sh", ["-c", c.cmd], { cwd: c.cwd || undefined, stdio: "ignore", detached: true });
    const timer = setTimeout(() => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
      finish({ result: "error", detail: `timeout after ${secs}s` });
    }, secs * 1000);
    child.on("error", (e) => finish({ result: "error", detail: `spawn failed: ${e.message.slice(0, 200)}` }));
    child.on("close", (code, sig) =>
      finish(code === 0 ? { result: "fired", detail: "exit 0" } : code !== null ? { result: "skipped", detail: `exit ${code}` } : { result: "error", detail: `killed by ${sig}` }),
    );
  });
}

/** Evaluates a reminder condition. Pure of the model: a file read or a shell command. */
export async function evaluateCondition(c: ReminderCondition, nowMs: number): Promise<CheckOutcome> {
  try {
    return c.type === "age" ? checkAge(c, nowMs) : await checkCommand(c);
  } catch (e) {
    return { result: "error", detail: String((e as Error).message).slice(0, 200) };
  }
}
