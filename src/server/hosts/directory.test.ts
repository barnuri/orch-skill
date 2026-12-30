import { describe, expect, test } from "bun:test";

import type { HostRegistry } from "../../../skills/orch/core/state/hosts.ts";
import { HostDirectory, SANDBOX_GRACE_MS } from "./directory";
import { MemoryLastSeen } from "./sandbox-last-seen";

const OWNER = { visible: async () => false, owner: async () => true };
const registry = { list: () => [], get: () => { throw new Error("none"); }, token: () => "" } as unknown as HostRegistry;

function make(answers: { value: boolean }, clock: { now: number }, calls: { count: number }, access = OWNER) {
  const probe = async (): Promise<boolean> => {
    calls.count += 1;
    return answers.value;
  };
  return new HostDirectory(registry, access, async () => false, () => clock.now, probe);
}

describe("HostDirectory local sandbox entry", () => {
  test("is listed only while the sandbox orch answers", async () => {
    const answers = { value: true };
    const clock = { now: 0 };
    const directory = make(answers, clock, { count: 0 });
    expect((await directory.list()).map((host) => host.id)).toEqual(["agent-sandbox"]);
    answers.value = false;
    clock.now = SANDBOX_GRACE_MS + 31_000;
    expect(await directory.list()).toEqual([]);
  });

  test("caches the probe for 30 s and `fresh` probes again", async () => {
    const answers = { value: true };
    const clock = { now: 0 };
    const calls = { count: 0 };
    const directory = make(answers, clock, calls);
    await directory.list();
    answers.value = false;
    clock.now = 29_000;
    expect((await directory.list()).length).toBe(1);
    expect(calls.count).toBe(1);
    expect((await directory.list(true))[0]?.sandbox_state).toBe("not_answering");
    expect(calls.count).toBe(2);
  });

  test("a non-owner never triggers the probe", async () => {
    const calls = { count: 0 };
    const directory = make({ value: true }, { now: 0 }, calls, { visible: async () => false, owner: async () => false });
    expect(await directory.list()).toEqual([]);
    expect(calls.count).toBe(0);
  });

  test("a throwing probe reads as absent", async () => {
    const directory = new HostDirectory(registry, OWNER, async () => false, () => 0, async () => { throw new Error("boom"); });
    expect(await directory.list()).toEqual([]);
  });
});

describe("HostDirectory sticky sandbox entry", () => {
  function sticky(clock: { now: number }, answers: { value: boolean }, updating: { value: boolean }, seen = new MemoryLastSeen()) {
    const probe = async (): Promise<boolean> => answers.value;
    return new HostDirectory(registry, OWNER, async () => false, () => clock.now, probe, { lastSeen: seen, localUpdating: async () => updating.value });
  }

  test("an answering host is up with its last-seen time", async () => {
    const directory = sticky({ now: 1_000_000 }, { value: true }, { value: false });
    const [entry] = await directory.list();
    expect(entry?.sandbox_state).toBe("up");
    expect(entry?.last_seen_at).toBe(new Date(1_000_000).toISOString());
  });

  test("stays listed as not_answering inside the grace", async () => {
    const clock = { now: 0 };
    const answers = { value: true };
    const directory = sticky(clock, answers, { value: false });
    await directory.list();
    answers.value = false;
    clock.now = 31_000;
    const [entry] = await directory.list();
    expect(entry?.id).toBe("agent-sandbox");
    expect(entry?.sandbox_state).toBe("not_answering");
    expect(entry?.last_seen_at).toBe(new Date(0).toISOString());
  });

  test("shows updating while the stack updater runs", async () => {
    const clock = { now: 0 };
    const answers = { value: true };
    const updating = { value: false };
    const directory = sticky(clock, answers, updating);
    await directory.list();
    answers.value = false;
    updating.value = true;
    clock.now = 31_000;
    expect((await directory.list())[0]?.sandbox_state).toBe("updating");
  });

  test("an update keeps the entry beyond the grace", async () => {
    const clock = { now: 0 };
    const answers = { value: true };
    const updating = { value: true };
    const directory = sticky(clock, answers, updating);
    await directory.list();
    answers.value = false;
    clock.now = SANDBOX_GRACE_MS + 60_000;
    expect((await directory.list())[0]?.sandbox_state).toBe("updating");
  });

  test("disappears after the grace when no update runs", async () => {
    const clock = { now: 0 };
    const answers = { value: true };
    const directory = sticky(clock, answers, { value: false });
    await directory.list();
    answers.value = false;
    clock.now = SANDBOX_GRACE_MS + 31_000;
    expect(await directory.list()).toEqual([]);
  });

  test("a host never seen is not listed even while the updater runs", async () => {
    const directory = sticky({ now: 5 }, { value: false }, { value: true });
    expect(await directory.list()).toEqual([]);
  });

  test("the last-seen time survives a new directory", async () => {
    const seen = new MemoryLastSeen();
    const first = sticky({ now: 0 }, { value: true }, { value: false }, seen);
    await first.list();
    const second = sticky({ now: 40_000 }, { value: false }, { value: false }, seen);
    expect((await second.list())[0]?.sandbox_state).toBe("not_answering");
  });

  test("a remote sandbox host stays listed while its parent is updating", async () => {
    const parent = { id: "pc", name: "PC", url: "https://pc", token_file: "", added_at: "2026-12-10T10:00:00Z", allow_lan: false };
    const reg = { list: () => [parent], get: () => parent, token: () => "t" } as unknown as HostRegistry;
    const clock = { now: 0 };
    const answers = { value: true };
    const updating = { value: false };
    const directory = new HostDirectory(reg, OWNER, async () => answers.value, () => clock.now, async () => false, {
      lastSeen: new MemoryLastSeen(),
      remoteUpdating: async () => updating.value,
    });
    expect((await directory.list()).map((h) => h.id)).toEqual(["pc", "pc--agent-sandbox"]);
    answers.value = false;
    updating.value = true;
    clock.now = 25_000;
    const items = await directory.list();
    expect(items.map((h) => `${h.id}:${h.sandbox_state ?? ""}`)).toEqual(["pc:", "pc--agent-sandbox:updating"]);
  });
});

test("local and remote cache hits never advance a successful probe timestamp", async () => {
  const parent = { id: "pc", name: "PC", url: "https://pc", token_file: "", added_at: "", allow_lan: false };
  const reg = { list: () => [parent], token: () => "t" } as unknown as HostRegistry;
  let now = 100;
  const dir = new HostDirectory(reg, OWNER, async () => { now += 200; return true; }, () => now, async () => true);
  const expected = [new Date(100).toISOString(), undefined, new Date(300).toISOString()];
  expect((await dir.list()).map(h => h.last_seen_at)).toEqual(expected);
  now = 19000;
  expect((await dir.list()).map(h => h.last_seen_at)).toEqual(expected);
});
