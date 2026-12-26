import { expect, test } from "bun:test";
import { join } from "node:path";
import { WatchdogService } from "../../../../src/server/watchdog/watchdog-service";
import { hasStalePendingTells } from "../../../../src/server/watchdog/goal-loop";
import { inboxNew, readMsg } from "../../core/commands/inbox.ts";
import { autoCleanup, cleanEnv, orch, readText, seedHome, waitUntil } from "../helpers";

autoCleanup();
const run = "digest";
const wake = "zero-running-stall: idle";
const escalation = "zero-running-stall: ESCALATION (wake 13, hourly, no cutoff): idle";

// Exit inside the real retry handler, without releasing the digest lock or running finally blocks.
const worker = `
  import { spyOn } from "bun:test";
  import { appendFileSync } from "node:fs";
  import { join } from "node:path";
  import * as service from "../../core/adapters/opencode-service.ts";
  import * as terminals from "../../core/adapters/session-terminal.ts";
  import * as store from "../../core/state/store.ts";
  import * as locks from "../../core/state/lock.ts";
  import { cmdRunMessages, coordDeliver } from "../../core/commands/inbox.ts";
  const { HARNESS_ORCH_HOME: home, MODE: mode } = process.env;
  spyOn(terminals, "findSessionTerminal").mockResolvedValue({ terminal: null, why: "offline" });
  spyOn(service, "sessionGate").mockImplementation(async () => {
    if (mode === "before") { process.exit(71); }
    if (process.env.GATE === "null") { return null; }
    return { busy: false, question: false, queued: false };
  });
  spyOn(service, "nudgeViaService").mockImplementation(async (_, { text }) => {
    if (mode === "attempt") { process.exit(72); }
    if (mode === "reject") { return { ok: false, detail: "http 429 retry later" }; }
    if (mode === "unavailable") { return null; }
    appendFileSync(join(home, "accepted"), JSON.stringify(text) + "\\n");
    if (mode === "accepted") { process.exit(73); }
    if (mode === "timeout") { return { ok: false, detail: "The operation timed out" }; }
    return { ok: true, detail: "queued" };
  });
  const path = join(home, "runs", "digest", "inbox", "orch", "1.json");
  if (mode === "committed") {
    const write = store.writeJsonAtomic;
    spyOn(store, "writeJsonAtomic").mockImplementation(async (file, value) => {
      await write(file, value);
      if (file === path && value.status === "delivered") { process.exit(74); }
    });
  }
  if (mode === "contended") {
    const acquire = locks.acquireLock;
    spyOn(locks, "acquireLock").mockImplementation(async (dir, name, ...args) => {
      if (name !== "coord-digest-digest") { return acquire(dir, name, ...args); }
      await Bun.write(join(home, "waiting"), "yes");
      while (!(await Bun.file(join(home, "resume")).exists())) { await Bun.sleep(10); }
      return null;
    });
  }
  if (mode === "parallel") {
    await Promise.all(Array.from({ length: 3 }, () => coordDeliver(home, "digest", path)));
  } else {
    process.exit(await cmdRunMessages(["digest", "retry"]));
  }
`;

function setup() {
  const home = seedHome();
  const cli = orch(home, { OPENCODE_SESSION_ID: "ses_offline" });
  for (const args of [
    ["run", "start", run, "--id", run], ["use", run],
    ["run", "set", run, "auto_dispatch", "false"], ["run", "set", run, "idle_autopilot", "false"],
    ["node", "add", run, "h", "held"], ["node", "update", run, "h", "--hold", "manual"],
  ]) {
    const result = cli(...args);
    expect(result.rc, result.all).toBe(0);
  }
  const queue = (text: string, from = "watchdog") => inboxNew(home, run, "orch", from, "tell", text);
  const accepted = (): string[] => readText(join(home, "accepted")).split("\n").filter(Boolean).map(line => JSON.parse(line));
  const retry = async (mode = "normal", expected = 0, gate: "open" | "null" = "open"): Promise<void> => {
    const child = Bun.spawn([process.execPath, "--no-install", "-e", worker], {
      cwd: import.meta.dir, stdout: "pipe", stderr: "pipe", timeout: 10_000,
      env: cleanEnv({ HARNESS_ORCH_HOME: home, MODE: mode, GATE: gate, PATH: home }),
    });
    const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect(code, out + err).toBe(expected);
  };
  const race = () => Promise.all([retry(), retry(), retry()]);
  return { home, queue, accepted, retry, race };
}

for (const [mode, code, count] of [["attempt", 72, 0], ["accepted", 73, 1], ["timeout", 0, 1]] as const) {
  test(`${mode}: an uncertain wake never replays or blocks the next escalation`, async () => {
    const { queue, accepted, retry, race } = setup();
    const first = await queue(wake);
    await retry(mode, code);
    expect(await readMsg(first)).toMatchObject({ status: "uncertain", delivered_at: null, via: null });
    expect((await readMsg(first)).attempted_at).toBeString();
    await race();
    expect(accepted()).toHaveLength(count);
    const next = await queue(escalation);
    await race();
    await retry();
    expect(accepted()).toHaveLength(count + 1);
    expect(accepted().at(-1)).toBe(`1 orch updates:\nm2 watchdog: ${escalation}`);
    expect((await readMsg(first)).status).toBe("uncertain");
    expect(await readMsg(next)).toMatchObject({ status: "delivered", via: "digest" });
  }, 20_000);
}

for (const mode of ["before", "reject", "unavailable"]) {
  test(`${mode}: a pending wake survives restart and concurrent retries`, async () => {
    const { queue, accepted, retry, race } = setup();
    const path = await queue(wake);
    await retry(mode, mode === "before" ? 71 : 0);
    expect(await readMsg(path)).toMatchObject({ status: "pending", delivered_at: null });
    expect(accepted()).toEqual([]);
    await race();
    await retry();
    expect(accepted()).toEqual([`1 orch updates:\nm1 watchdog: ${wake}`]);
    expect((await readMsg(path)).status).toBe("delivered");
  }, 20_000);
}

test("an uncertain twelfth wake does not change the next hourly escalation after restart", async () => {
  const { home, queue, accepted, retry, race } = setup();
  const start = Date.now();
  const prompts: string[] = [];
  const tick = async (minute: number): Promise<void> => {
    const dog = new WatchdogService(home, {
      now: () => new Date(start + minute * 60_000),
      health: () => null, sessionAlive: () => true, sessionIdle: () => false, watchAlive: () => true,
      engineStart: async () => 0,
      run: async ([, action, , to, text, , from]) => {
        if (action === "tell" && to === "coordinator" && from === "watchdog" && text?.startsWith("zero-running-stall:")) {
          prompts.push(text);
        }
        return 0;
      },
    });
    dog.engine.evaluate(run);
    await Promise.all([...dog.inflight, ...dog.engine.inflight]);
  };
  for (const minute of [0, 2, 7, 22, 52, 112, 172, 232, 292, 352, 412, 472, 532]) {
    await tick(minute);
  }
  expect(prompts).toHaveLength(12);
  await queue(prompts[11] ?? "");
  await retry("accepted", 73);
  const dir = join(home, "runs", run, "inbox", "orch");
  expect(hasStalePendingTells(dir, start + 591 * 60_000, 60_000)).toBe(false);
  await tick(591);
  expect(prompts).toHaveLength(12);
  await tick(592);
  expect(prompts).toHaveLength(13);
  expect(prompts[12]).toStartWith("zero-running-stall: ESCALATION (wake 13, hourly, no cutoff):");
  await queue(prompts[12] ?? "");
  await race();
  expect(accepted()).toEqual(prompts.slice(11).map((text, index) => `1 orch updates:\nm${index + 1} watchdog: ${text}`));
}, 20_000);

test("a timed-out contender cannot reset an uncertain receipt to pending", async () => {
  const { home, queue, accepted, retry } = setup();
  const path = await queue(wake);
  const contender = retry("contended");
  try {
    expect(await waitUntil(() => readText(join(home, "waiting")) === "yes", 5)).toBe(true);
    await retry("accepted", 73);
  } finally {
    await Bun.write(join(home, "resume"), "yes");
    await contender;
  }
  expect((await readMsg(path)).status).toBe("uncertain");
  await retry();
  expect(accepted()).toHaveLength(1);
}, 20_000);

test("a crash after receipt commit keeps delivery final", async () => {
  const { queue, accepted, retry, race } = setup();
  const path = await queue(wake);
  await retry("committed", 74);
  await race();
  expect(await readMsg(path)).toMatchObject({ status: "delivered", via: "digest", last_error: null });
  expect(accepted()).toHaveLength(1);
});

test("parallel callers in one process submit one wake", async () => {
  const { queue, accepted, retry } = setup();
  const path = await queue(wake);
  await retry("parallel");
  expect(accepted()).toHaveLength(1);
  expect((await readMsg(path)).status).toBe("delivered");
});

test("only the ordinary tell retries after a mixed crash and a wake lookalike stays retryable", async () => {
  const { queue, accepted, retry } = setup();
  const periodic = await queue(wake);
  const important = await queue("important", "orch");
  await retry("accepted", 73);
  expect(await readMsg(periodic)).toMatchObject({ status: "uncertain", delivered_at: null, via: null });
  expect((await readMsg(periodic)).attempted_at).toBeString();
  expect((await readMsg(important)).status).toBe("pending");
  await retry();
  const ordinary = await queue(wake, "orch");
  await retry("accepted", 73);
  expect((await readMsg(ordinary)).status).toBe("pending");
  await retry();
  const combined = `2 orch updates:\nm1 watchdog: ${wake}\nm2 orch: important`;
  const single = `1 orch updates:\nm3 orch: ${wake}`;
  expect(accepted()).toEqual([combined, "1 orch updates:\nm2 orch: important", single, single]);
  expect((await readMsg(periodic)).status).toBe("uncertain");
  for (const path of [important, ordinary]) {
    expect(await readMsg(path)).toMatchObject({ status: "delivered", via: "digest" });
  }
}, 20_000);

test("an ordinary tell can trigger a mixed digest and retry independently after a crash", async () => {
  const { queue, accepted, retry, race } = setup();
  const ordinary = await queue("important", "orch");
  const periodic = await queue(wake);
  await retry("accepted", 73);
  expect((await readMsg(ordinary)).status).toBe("pending");
  expect((await readMsg(periodic)).status).toBe("uncertain");
  await retry("accepted", 73);
  expect((await readMsg(ordinary)).status).toBe("pending");
  await race();
  expect((await readMsg(ordinary)).status).toBe("delivered");
  const next = await queue(escalation);
  await race();
  expect(accepted()).toEqual([
    `2 orch updates:\nm1 orch: important\nm2 watchdog: ${wake}`,
    "1 orch updates:\nm1 orch: important", "1 orch updates:\nm1 orch: important",
    `1 orch updates:\nm3 watchdog: ${escalation}`,
  ]);
  expect((await readMsg(periodic)).status).toBe("uncertain");
  expect((await readMsg(next)).status).toBe("delivered");
}, 20_000);

for (const mode of ["accepted", "timeout"] as const) {
  test(`null gate, ${mode}: a raw wake cannot replay on either route`, async () => {
    const { queue, accepted, retry, race } = setup();
    const periodic = await queue(wake);
    const ordinary = await queue("important", "orch");
    await retry(mode, mode === "accepted" ? 73 : 0, "null");
    expect(await readMsg(periodic)).toMatchObject({ status: "uncertain", delivered_at: null, via: null });
    expect((await readMsg(periodic)).attempted_at).toBeString();
    expect((await readMsg(ordinary)).status).toBe("pending");
    await retry("normal", 0, "null");
    await race();
    expect(await readMsg(ordinary)).toMatchObject({ status: "delivered", via: "opencode-service" });
    const next = await queue(escalation);
    await race();
    // A timeout lets the sweep reach the ordinary tell. Its own timeout must not consume it.
    expect(accepted()).toHaveLength(mode === "timeout" ? 4 : 3);
    if (mode === "timeout") { expect(accepted()[1]).toBe(accepted()[2]); }
    expect(accepted()[0]).toEndWith(`watchdog: m1: ${wake}`);
    expect(accepted().at(-2)).toEndWith("orch: m2: important");
    expect(accepted().at(-1)).toBe(`1 orch updates:\nm3 watchdog: ${escalation}`);
    expect((await readMsg(periodic)).status).toBe("uncertain");
    expect((await readMsg(next)).status).toBe("delivered");
  }, 20_000);
}

for (const gate of ["open", "null"] as const) {
  test(`${gate} gate: rejection leaves both the wake and the ordinary tell retryable`, async () => {
    const { queue, accepted, retry, race } = setup();
    const periodic = await queue(wake);
    const ordinary = await queue("important", "orch");
    await retry("reject", 0, gate);
    expect(accepted()).toEqual([]);
    expect((await readMsg(periodic)).attempted_at).toBeString();
    expect((await readMsg(periodic)).last_error).toContain("http 429");
    for (const path of [periodic, ordinary]) {
      expect(await readMsg(path)).toMatchObject({ status: "pending", delivered_at: null });
    }
    await race();
    await retry();
    expect(accepted()).toEqual([`2 orch updates:\nm1 watchdog: ${wake}\nm2 orch: important`]);
    for (const path of [periodic, ordinary]) {
      expect(await readMsg(path)).toMatchObject({ status: "delivered", via: "digest", last_error: null });
    }
  }, 20_000);
}

test("null gate: no POST leaves the wake pending for a single raw delivery", async () => {
  const { queue, accepted, retry } = setup();
  const periodic = await queue(wake);
  await retry("unavailable", 0, "null");
  expect(await readMsg(periodic)).toMatchObject({ status: "pending", delivered_at: null });
  expect(accepted()).toEqual([]);
  await retry("parallel", 0, "null");
  await retry();
  expect(accepted()).toHaveLength(1);
  expect(accepted()[0]).toEndWith(`watchdog: m1: ${wake}`);
  expect(await readMsg(periodic)).toMatchObject({ status: "delivered", via: "opencode-service", last_error: null });
}, 20_000);
