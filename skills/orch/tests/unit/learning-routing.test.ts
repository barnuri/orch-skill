import { expect, test } from "bun:test";
import { join } from "node:path";
import { autoCleanup, editJson, readJson, seedHome, cli } from "../helpers/index.ts";
import { profilePick } from "../../core/adapters/routing.ts";

autoCleanup();

test("learned profile pick samples only free profiles", () => {
  const catalog = {
    settings: { disabled_harnesses: [] },
    profiles: {
      paid: { harness: "claude", cost: "subscription", enabled: true },
      freeA: { harness: "opencode", cost: "free", enabled: true },
      freeB: { harness: "cline", cost: "free", enabled: true },
    },
  };
  const memory = [
    { profile: "freeA", task_kind: "fix", outcome: "failure" },
    { profile: "freeB", task_kind: "fix", outcome: "success" },
  ];
  const values = [0.2, 0.2, 0.2, 0.8, 0.1, 0.9, 0.1, 0.9];
  let index = 0;
  const pick = profilePick(catalog, memory, "medium", "fix", true, true, () => values[index++ % values.length]!);
  expect(pick?.name === "freeA" || pick?.name === "freeB").toBe(true);
  expect(pick?.name).not.toBe("paid");
  expect(pick?.reason).toContain("learned=thompson");
});

test("reverted outcomes do not affect learned profile selection", () => {
  const catalog = {
    settings: { disabled_harnesses: [] },
    profiles: {
      freeA: { harness: "opencode", cost: "free", enabled: true },
      freeB: { harness: "cline", cost: "free", enabled: true },
    },
  };
  const memory = [
    { profile: "freeA", task_kind: "fix", outcome: "success", reverted_at: "2026-12-10T00:00:00Z" },
    { profile: "freeB", task_kind: "fix", outcome: "success" },
  ];
  const values = [0.2, 0.4, 0.6, 0.8, 0.1, 0.9, 0.3, 0.7];
  let withRevertedIndex = 0;
  let activeOnlyIndex = 0;
  const withReverted = profilePick(
    catalog,
    memory,
    "medium",
    "fix",
    true,
    true,
    () => values[withRevertedIndex++ % values.length]!,
  );
  const activeOnly = profilePick(
    catalog,
    [memory[1]!],
    "medium",
    "fix",
    true,
    true,
    () => values[activeOnlyIndex++ % values.length]!,
  );
  expect(withReverted?.name).toBe(activeOnly?.name);
  const heuristic = profilePick(catalog, memory, "medium", "fix", true, false);
  expect(heuristic?.name).toBe("freeB");
});

test("memory add stores external source and evidence", () => {
  const home = seedHome();
  const result = cli(
    home,
    "memory",
    "add",
    "--profile",
    "claude-default",
    "--outcome",
    "success",
    "--kind",
    "fix",
    "--source",
    "github",
    "--evidence",
    '{"pr":42}',
  );
  expect(result.rc).toBe(0);
  const row = readJson(join(home, "memory.json"))[0];
  expect(row).toMatchObject({ profile: "claude-default", outcome: "success", source: "github", evidence: { pr: 42 } });
});

test("learned profile command rejects a catalog without free profiles", () => {
  const home = seedHome();
  editJson(join(home, "profiles.json"), (doc) => {
    for (const profile of Object.values<any>(doc.profiles)) profile.cost = "subscription";
  });
  const result = cli(home, "profile", "pick", "fix it", "--learn");
  expect(result.rc).toBe(2);
  expect(result.err).toContain("no free profile available");
});
