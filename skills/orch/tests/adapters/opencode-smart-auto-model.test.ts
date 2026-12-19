import { test, expect } from "bun:test";
import { join } from "node:path";
import { orch, seedHome, fakeBin, autoCleanup, readJson, editJson } from "../helpers";
autoCleanup();

// 2026-12-13: 225 nodes died because opencode got the bare catalog key "hub-free-auto".
test("opencode-smart-auto passes <provider>/<model> to opencode, never a bare catalog key", () => {
  const home = seedHome();
  const doc = readJson(join(home, "profiles.json"));
  const prof = doc.profiles["opencode-smart-auto"];
  expect(prof?.harness).toBe("opencode");
  editJson(join(home, "profiles.json"), (p: any) => {
    p.models["hub-free-auto"] ??= { slug: "free/auto", harnesses: ["opencode"], description: "x" };
    p.profiles["opencode-smart-auto"].model = "hub-free-auto";
    delete p.profiles["opencode-smart-auto"].env?.OPENCODE_CONFIG_CONTENT;
  });
  const sh = fakeBin({ opencode: `printf "%s\\n" "$@"` });
  const o = orch(home, { PATH: `${sh}:${process.env.PATH}`, LLM_HUB_URL: "http://127.0.0.1:9", LLM_HUB_V1_URL: "http://127.0.0.1:9/v1" });
  const r = o("run", "--profile", "opencode-smart-auto", "do it"); const argv = r.out.split("\n").filter(Boolean);
  const i = argv.findIndex((a) => a === "-m" || a === "--model");
  expect(i).toBeGreaterThanOrEqual(0);
  const model = argv[i + 1]!;
  expect(model).not.toBe("hub-free-auto");
  expect(model).toBe("llm-hub/free/auto");
}, 60000);
