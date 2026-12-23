import { expect, test } from "bun:test";
import { buildCandidates } from "./route-discovery";

const hub = {
  hub: "ready",
  order: [],
  rows: new Map([
    [
      "groq",
      {
        enabled: true,
        keys: [{ last4: "a", state: "ready", coolingSeconds: null }],
        models_verified: [
          { model: "llama-3.3-70b", state: "works" },
          { model: "qwen3-32b", state: "works" },
        ],
      },
    ],
    ["kilo", { enabled: true, keys: [], models_verified: [{ model: "k1", state: "works" }] }],
  ]),
} as never;
const budget = { sources: [], natives: { rows: [] } } as never;
const env = {};

test("only dispatcher-eligible combos stay available, others get a reason", () => {
  const eligible = [{ harness: "freehand", route: "hub", provider: "groq", model: "groq/qwen3-32b" }];
  const c = buildCandidates({ budget, hub, env, eligible });
  const by = (m: string) => c.find((x) => x.model === m)!;
  expect(by("groq/qwen3-32b").unavailableReason).toBeNull();
  expect(by("groq/llama-3.3-70b").unavailableReason).toContain("not eligible");
  expect(by("kilo/k1").unavailableReason).not.toBeNull();
});

test("a second eligible groq model becomes available; eligibility never loosens a gate", () => {
  const eligible = ["qwen3-32b", "llama-3.3-70b"].map((m) => ({
    harness: "freehand",
    route: "hub",
    provider: "groq",
    model: `groq/${m}`,
  }));
  const c = buildCandidates({
    budget,
    hub,
    env,
    eligible: [...eligible, { harness: "freehand", route: "hub", provider: "kilo", model: "kilo/k1" }],
  });
  expect(c.filter((x) => x.provider === "groq" && x.unavailableReason === null).length).toBe(2);
  expect(buildCandidates({ budget, hub, env, eligible: null }).every((x) => x.unavailableReason !== null)).toBe(true);
});
