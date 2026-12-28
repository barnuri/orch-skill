import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { join } from "node:path";
import { WatchdogService } from "../../../../src/server/watchdog/watchdog-service";
import * as service from "../../core/adapters/opencode-service.ts";
import * as terminals from "../../core/adapters/session-terminal.ts";
import { coordDeliver, inboxFiles, inboxNew, readMsg, tellOrchestrator } from "../../core/commands/inbox.ts";
import { goalAcks } from "../../core/commands/watchdog-ack.ts";
import { autoCleanup, orch, seedHome, writeJson } from "../helpers";

autoCleanup();
const originalHome = process.env.HARNESS_ORCH_HOME;
const run = "digest";
const zero = "zero-running-stall";

afterEach(() => {
  mock.restore();
  if (originalHome === undefined) { delete process.env.HARNESS_ORCH_HOME; }
  else { process.env.HARNESS_ORCH_HOME = originalHome; }
});

function setup() {
  const home = seedHome();
  process.env.HARNESS_ORCH_HOME = home;
  const cli = orch(home, { OPENCODE_SESSION_ID: "ses_offline" });
  const command = (...args: string[]): void => {
    const result = cli(...args);
    expect(result.rc, result.all).toBe(0);
  };
  command("run", "start", run, "--id", run);
  command("use", run);
  command("run", "set", run, "auto_dispatch", "false");
  command("run", "set", run, "idle_autopilot", "false");
  spyOn(terminals, "findSessionTerminal").mockResolvedValue({ terminal: null, why: "offline" });
  spyOn(service, "sessionGate").mockResolvedValue({ busy: false, question: false, queued: false });
  const posts: string[] = [];
  spyOn(service, "nudgeViaService").mockImplementation(async (_, body) => {
    posts.push((body as { text: string }).text);
    return { ok: true, detail: "queued" };
  });
  const queue = (text: string, from = "watchdog") => inboxNew(home, run, "orch", from, "tell", text);
  const stalls = (entries: Record<string, string>) => writeJson(join(home, "watchdog", run, "goal-loop.json"), {
    stalls: Object.fromEntries(Object.entries(entries).map(([kind, signature]) => [kind, { signature }])),
  });
  return { home, command, posts, queue, stalls };
}

test("a matching ACK delivers one unchanged zero-running digest over eight hours with a watchdog restart", async () => {
  const { home, command, posts } = setup();
  command("node", "add", run, "h", "held");
  command("node", "update", run, "h", "--hold", "manual");
  const start = Date.now();
  let minute = 0;
  const attempts: number[] = [];
  const starts: string[][] = [];
  const make = () => new WatchdogService(home, {
    now: () => new Date(start + minute * 60_000),
    sessionAlive: () => true, sessionIdle: () => false, watchAlive: () => true,
    health: () => null,
    engineStart: async (args) => { starts.push(args); return 0; },
    run: async (args) => {
      if (args[1] === "advance") { starts.push(args); }
      const [, action, id, to, text, , from] = args;
      if (action === "tell" && id === run && to === "coordinator" && text?.startsWith(`${zero}:`) && from === "watchdog") {
        attempts.push(minute);
        await tellOrchestrator(home, run, from, text);
      }
      return 0;
    },
  });
  let dog = make();
  for (; minute < 480; minute++) {
    if (minute === 240) { dog = make(); }
    dog.engine.evaluate(run);
    await Promise.all([...dog.inflight, ...dog.engine.inflight]);
    if (minute === 0) {
      command("watchdog", "ack", run, zero);
      expect((await goalAcks(home, run))[zero]).toBe("|h:waiting");
    }
  }
  expect(attempts).toEqual([2]);
  expect(starts).toEqual([]);
  expect(posts).toHaveLength(1);
  const messages = await inboxFiles(home, run, "orch");
  expect(messages).toHaveLength(1);
  for (const [i, path] of messages.entries()) {
    const message = await readMsg(path);
    expect(message).toMatchObject({ status: "delivered", via: "digest" });
    expect(posts[i]).toBe(`1 orch updates:\n${message.id} watchdog: ${message.text}`);
  }
}, 30_000);

test("queued zero-running wakes still coalesce and expire, and other ACKs still suppress delivery", async () => {
  const { home, command, posts, queue, stalls } = setup();
  command("node", "add", run, "h", "held");
  command("node", "update", run, "h", "--hold", "manual");
  stalls({ [zero]: "|h:waiting", "watch-missing": "run-watch" });
  command("watchdog", "ack", run, zero);
  command("watchdog", "ack", run, "watch-missing");
  const older = await queue(`${zero}: first`);
  const other = await queue("watch-missing: expired");
  const latest = await queue(`${zero}: second`);
  expect(await coordDeliver(home, run, older)).toBe("dropped");
  expect((await readMsg(older)).drop_reason).toBe(`superseded by ${(await readMsg(latest)).id}`);
  expect((await readMsg(other)).drop_reason).toContain("acked");
  expect(posts).toHaveLength(1);
  expect(posts[0]).toContain(`${zero}: second`);
  stalls({});
  const stale = await queue(`${zero}: expired`);
  expect(await coordDeliver(home, run, stale)).toBe("dropped");
  expect((await readMsg(stale)).drop_reason).toContain("no open");
  expect(posts).toHaveLength(1);
});

test("a queued wake expires when work resumes before the next watchdog tick", async () => {
  const { home, command, posts, queue, stalls } = setup();
  command("node", "add", run, "h", "waiting");
  stalls({ [zero]: "|h:waiting" });
  command("watchdog", "ack", run, zero);
  const pending = await queue(`${zero}: idle`);
  command("node", "update", run, "h", "running");
  expect(await coordDeliver(home, run, pending)).toBe("dropped");
  expect((await readMsg(pending)).drop_reason).toBe("stale: work resumed");
  expect(posts).toEqual([]);
});

const needsPrompt = (ids: string) => `ready-needs-prompt: LOUD: ready nodes have NO stored prompt, so the scheduler can never start them: ${ids}. Store one: dispatch.ts node dispatch ${run} <node> "<prompt>" or recreate with node add --prompt.`;

test("a stale goal file cannot revive prompt requests after a prompt, hold or status change", async () => {
  const { home, command, posts, queue, stalls } = setup();
  const ids = "file,inline,started,held,still.missing";
  for (const id of ids.split(",")) {
    command("node", "add", run, id, id, "--parallel", ...(id === "inline" ? ["--prompt", "go"] : []));
  }
  stalls({ "ready-needs-prompt": ids });
  const pending = await queue(needsPrompt(ids));
  await Bun.write(join(home, "runs", run, "prompts", "file.md"), "go");
  command("node", "update", run, "started", "running");
  command("node", "update", run, "held", "--hold", "manual");
  expect(await coordDeliver(home, run, pending)).toBe("delivered");
  expect(posts).toEqual([`1 orch updates:\nm1 watchdog: ${needsPrompt("still.missing")}`]);
  await Bun.write(join(home, "runs", run, "prompts", "still.missing.md"), "go");
  const resolved = await queue(needsPrompt(ids));
  expect(await coordDeliver(home, run, resolved)).toBe("dropped");
  expect((await readMsg(resolved)).drop_reason).toContain("no listed node");
  expect(posts).toHaveLength(1);
});

test("the digest drops resolved watchdog errors but preserves current errors and unrelated tells", async () => {
  const { home, command, posts, queue } = setup();
  const cleanup = (id: string) => `Node ${id} is in error (bad) and no job runs for it. Read its log and handoff, then retry or replace it.`;
  const source = "Node fixed.1 failed with a CLI or source error. The watchdog did not retry it. Fix the source, then retry the node. Error: bad";
  for (const id of ["fixed.1", "broken"]) {
    command("node", "add", run, id, id, "--parallel");
    command("node", "update", run, id, "running");
    command("node", "update", run, id, "error", "--error", "bad");
  }
  const pending = await queue(cleanup("fixed.1"));
  const cliError = await queue(source);
  await queue(cleanup("broken"));
  await queue(source, "orch");
  command("node", "update", run, "fixed.1", "running", "--force", "--reason", "retry");
  expect(await coordDeliver(home, run, pending)).toBe("dropped");
  expect((await readMsg(cliError)).drop_reason).toContain("fixed.1");
  expect(posts).toEqual([`2 orch updates:\nm3 watchdog: ${cleanup("broken")}\nm4 orch: ${source}`]);
});

test("an event wait excludes one requirement until signalled and a timed wait silences the run", async () => {
  const { home, command } = setup();
  const requirements = ["R1", "R2"].map((id) => ({ id, status: "partial", text: `work on ${id}`, nodes: [] }));
  writeJson(join(home, "runs", run, "requirements.json"), { requirements });
  command("watchdog", "wait", run, "--req", "R1", "--event", "rollout");
  command("watchdog", "wait", run, "--until", "10m");
  const calls: string[] = [];
  const start = Date.now();
  const tick = async (minute: number) => {
    const dog = new WatchdogService(home, {
      now: () => new Date(start + minute * 60_000), health: () => null, watchAlive: () => true,
      sessionAlive: () => true, sessionIdle: () => false, engineStart: async () => 0,
      run: async (args) => {
        const text = args[4];
        if (text && /^(requirements-unowned|zero-running-stall):/.test(text)) { calls.push(text); }
        return 0;
      },
    });
    dog.engine.evaluate(run);
    await Promise.all([...dog.inflight, ...dog.engine.inflight]);
  };
  await tick(0);
  await tick(8);
  expect(calls).toEqual([]);
  await tick(11);
  await tick(14);
  expect(calls).toHaveLength(2);
  expect(calls.join(" ")).toContain("R2");
  expect(calls.join(" ")).not.toContain("R1");
  command("watchdog", "signal", run, "other");
  await tick(21);
  expect(calls).toHaveLength(2);
  command("watchdog", "signal", run, "rollout");
  await tick(25);
  await tick(28);
  expect(calls).toHaveLength(4);
  expect(calls.slice(2).join(" ")).toContain("R1");
  expect(calls.slice(2).join(" ")).toContain("2 open requirement");
});

test("the direct service route rechecks the node and prompt after the session probe", async () => {
  const { home, command, posts, queue } = setup();
  for (const id of ["late", "started", "missing"]) { command("node", "add", run, id, id, "--parallel"); }
  const pending = await queue(needsPrompt("late,started,missing"));
  spyOn(service, "sessionGate").mockImplementationOnce(async () => {
    command("node", "update", run, "started", "running");
    await Bun.write(join(home, "runs", run, "prompts", "late.md"), "go");
    return null;
  });
  expect(await coordDeliver(home, run, pending)).toBe("delivered");
  expect(posts[0]).toContain("start them: missing. Store one:");
  const resolved = await queue(needsPrompt("late,started"));
  spyOn(service, "sessionGate").mockResolvedValue(null);
  expect(await coordDeliver(home, run, resolved)).toBe("dropped");
  expect(posts).toHaveLength(1);
});

test("a wait also drops a zero-running notice already queued for delivery", async () => {
  const { home, command, posts, queue } = setup();
  command("node", "add", run, "h", "held");
  const pending = await queue(`${zero}: idle`);
  command("watchdog", "wait", run, "--event", "deploy");
  expect(await coordDeliver(home, run, pending)).toBe("dropped");
  expect(posts).toEqual([]);
  command("watchdog", "wait", run, "--clear");
  expect(await coordDeliver(home, run, await queue(`${zero}: idle`))).toBe("delivered");
});

test("a queued count-only stall respects a subsequent requirement wait", async () => {
  const { home, command, posts, queue, stalls } = setup();
  writeJson(join(home, "runs", run, "requirements.json"), { requirements: [{ id: "R1", status: "partial", nodes: [] }] });
  stalls({ [zero]: "R1|" });
  const pending = await queue(`${zero}: 1 open requirement(s) without a node`);
  command("watchdog", "wait", run, "--req", "R1", "--until", "30m");
  expect(await coordDeliver(home, run, pending)).toBe("dropped");
  expect(posts).toEqual([]);
});
