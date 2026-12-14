import { describe, expect, test } from "bun:test";

import type { HostRegistry } from "../../../skills/orch/core/state/hosts.ts";
import { HostDirectory } from "./directory";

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
    clock.now = 31_000;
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
    expect(await directory.list(true)).toEqual([]);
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
