import { afterAll, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { DISPATCH, editJson, readJson, runCmdAsync, seedHome } from "../helpers";

const hub = Bun.serve({
  port: 0,
  fetch: () => Response.json({ data: [{ id: "hub/smart-auto-balance" }, { id: "copilot/claude-sonnet-5-5" }] }),
});
afterAll(() => hub.stop(true));

test("model sync-hub tags opencode hub models the hub does not list, and untags them when listed again", async () => {
  const home = seedHome();
  writeFileSync(join(home, "env"), `LLM_HUB_URL=http://127.0.0.1:${hub.port}\nLLM_HUB_KEY=k\n`);
  editJson(join(home, "profiles.json"), (p) => {
    p.models["hub-claude-sonnet-5-5"] = { slug: "hub/claude-sonnet-5-5", harnesses: ["opencode"], tags: ["hub", "pinned"] };
    p.models["hub-copilot-claude-sonnet-5-5"] = { slug: "hub/copilot/claude-sonnet-5-5", harnesses: ["opencode"], tags: ["hub", "hub-unserved"] };
  });
  const r = await runCmdAsync(["bun", DISPATCH, "model", "sync-hub"], { home });
  expect(r.rc).toBe(0);
  expect(r.out).toMatch(/[1-9]\d* catalog models not served/);
  const models = readJson(join(home, "profiles.json")).models;
  expect(models["hub-claude-sonnet-5-5"].tags).toEqual(["hub", "pinned", "hub-unserved"]);
  expect(models["hub-copilot-claude-sonnet-5-5"].tags).toEqual(["hub"]);
  expect(models["hub-smart-auto-balance"]?.tags ?? []).not.toContain("hub-unserved");
});
