// `dispatch.ts remind "<when>" "<text>"`: parses the phrase to a fixed trigger, prints the resolved time, and
// creates a reminder through `schedule add --kind reminder` (the one writer of the schedule record).
import { parseWhen } from "../../../../src/shared/remind-parse.ts";
import { DEFAULT_TZ } from "../../../../src/shared/reminder.ts";
import { scheduleCommands } from "./schedules.ts";

export const REMIND_USAGE =
  'dispatch.ts remind "<when>" "<text>" [--chat ID] [--prompt] [--profile P] [--run-in chat|new] [--auto-run] [--channel C]... [--tz ZONE] [--if-age FILE:PATH DUR | --if-cmd CMD [--if-cwd DIR] [--if-timeout DUR]] [--json]';

const out = (s: string) => process.stdout.write(s);
const err = (s: string) => process.stderr.write(s);

export async function remind(args: string[]): Promise<number> {
  const pos: string[] = [];
  const pass: string[] = [];
  let asJson = false;
  let prompt = false;
  let tz = DEFAULT_TZ;
  for (let i = 0; i < args.length; i++) {
    const k = args[i]!;
    if (k === "--json") asJson = true;
    else if (k === "--prompt") prompt = true;
    else if (k === "--auto-run") pass.push(k);
    else if (["--chat", "--profile", "--run-in", "--channel", "--model"].includes(k) && i + 1 < args.length) pass.push(k, args[++i]!);
    else if (k === "--if-age" && i + 2 < args.length) pass.push(k, args[++i]!, args[++i]!);
    else if (["--if-cmd", "--if-cwd", "--if-timeout"].includes(k) && i + 1 < args.length) pass.push(k, args[++i]!);
    else if (k === "--tz" && i + 1 < args.length) tz = args[++i]!;
    else if (k.startsWith("--")) { err(`remind: unknown argument: ${k}\nusage: ${REMIND_USAGE}\n`); return 2; }
    else pos.push(k);
  }
  if (pos.length !== 2 || !pos[0] || !pos[1]) { err(`usage: ${REMIND_USAGE}\n`); return 2; }
  const parsed = parseWhen(pos[0], tz);
  if (!parsed.ok) { err(`remind: ${parsed.error}\n`); return 2; }
  const t = parsed.trigger;
  const trig = t.type === "at" ? ["--at", String(t.at)] : t.type === "every" ? ["--every", `${t.every_secs}s`] : ["--cron", t.cron];
  const body = prompt ? ["--prompt", pos[1]] : ["--message", pos[1]];
  const name = pos[1].slice(0, 60);
  const chunks: string[] = [];
  const realWrite = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((s: string) => { chunks.push(String(s)); return true; }) as typeof process.stdout.write;
  let rc: number;
  try {
    rc = await (scheduleCommands as Record<string, (a: string[]) => Promise<number> | number>)["schedule add"]!(["--kind", "reminder", "--name", name, ...trig, ...body, "--tz", tz, ...pass]);
  } finally {
    process.stdout.write = realWrite;
  }
  if (rc !== 0) return rc;
  const id = chunks.join("").trim();
  const when =
    t.type === "at" ? new Date(t.at * 1000).toLocaleString("sv-SE", { timeZone: tz }) + ` ${tz}`
    : t.type === "every" ? `every ${t.every_secs} s, first at ${new Date(t.anchor * 1000).toLocaleString("sv-SE", { timeZone: tz })} ${tz}`
    : `cron ${t.cron} (${tz})`;
  if (asJson) out(JSON.stringify({ id, trigger: t, tz, when }) + "\n");
  else out(`${id}\nreminder set: ${when}\n`);
  return 0;
}
