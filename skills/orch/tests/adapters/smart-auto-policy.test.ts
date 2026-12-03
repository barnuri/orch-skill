import { expect, test } from "bun:test";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { autoCleanup, editJson, events, fakeBin, listFiles, nodeOf, orch, readText, seedHome, tempDir } from "../helpers";

autoCleanup();

test("Smart Auto policy is shared by previews and all hub adapters, and an empty pool blocks spawn", async () => {
  const postsFile = join(tempDir(), "posts");
  const hub = Bun.spawn(["bun", join(import.meta.dir, "../helpers/smart-auto-hub.ts")], {
    env: { ...process.env, HUB_POSTS: postsFile }, stdout: "pipe",
  });
  try {
    const { value } = await hub.stdout.getReader().read();
    const port = Number(new TextDecoder().decode(value).trim());
    const home = seedHome();
    const profiles = join(home, "profiles.json");
    const shims = fakeBin({
      claude: `printf '%s\n' "$ANTHROPIC_CUSTOM_HEADERS"`,
      copilot: `printf '%s\n' "$COPILOT_PROVIDER_HEADERS"`,
      opencode: `printf '%s\n' "$OPENCODE_CONFIG_CONTENT" "$@"`,
      pi: `cat "$PI_CODING_AGENT_DIR/models.json"`,
    });
    const basePolicy = { include: ["profile-*"], exclude: ["profile-bad"], min_context: 200000, tier: "fast" };
    writeFileSync(join(home, "env"), `LLM_HUB_URL=http://127.0.0.1:${port}/v1\n`);
    editJson(profiles, (p) => {
      p.settings = { default_profile: "gw-smart", llm_hub: { mode: "off" } };
      p.models = {
        selector: { slug: "hub/smart-auto-balance", harnesses: ["claude", "opencode", "pi", "copilot"] },
        native: { slug: "sonnet", harnesses: ["claude"] },
      };
      p.profiles = {
        "gw-smart": { harness: "claude", model: "selector", smart_auto: basePolicy },
        "gw-oc": { harness: "opencode", model: "selector", smart_auto: basePolicy, enabled: false },
        "gw-pi": { harness: "pi", model: "selector", smart_auto: basePolicy, enabled: false },
        "gw-cop": { harness: "copilot", model: "selector", smart_auto: basePolicy, enabled: false },
        native: { harness: "claude", model: "native", smart_auto: basePolicy, enabled: false },
      };
    });
    const o = orch(home, { PATH: `${shims}:${process.env.PATH}` });
    const posts = () => readText(postsFile).trim().split("\n").filter(Boolean).map((line) => JSON.parse(line.slice(line.indexOf(" ") + 1)));
    expect(o("hub", "resolve", "--profile", "gw-smart").rc).toBe(0);
    expect(o("profile", "pick", "check this").out).toContain("hub_expected=expected/fast");
    expect(posts()).toEqual([basePolicy, basePolicy]);

    const run = "sa-policy";
    expect(o("run", "start", "Policy", "--id", run).rc).toBe(0);
    expect(o("node", "add", run, "claude", "Work", "--profile", "gw-smart", "--sa-include", "node-*", "--sa-exclude", "node-bad").rc).toBe(0);
    const rows = [["oc", "gw-oc"], ["pi", "gw-pi"], ["cop", "gw-cop"], ["native", "native"], ["blocked", "gw-smart"]];
    const batch = rows.map(([id, profile]) => JSON.stringify({ op: "add", id, label: "Work", profile, sa_include: ["batch-*"], sa_exclude: ["batch-bad"] })).join("\n");
    expect(o.in(batch, "node", "batch", run).rc).toBe(0);
    expect(nodeOf(home, run, "pi").sa_include).toEqual(["batch-*"]);
    const dispatch = (id: string, extra: Record<string, string> = {}, ...flags: string[]) => {
      const result = o.env(extra, "node", "dispatch", run, id, "do it", ...flags);
      expect(result.rc, result.all).toBe(0);
      const job = result.out.trim();
      expect(o("wait", job, "--timeout", "60", "--interval", "0.1").rc).toBe(0);
      return readText(join(home, "jobs", job, "log"));
    };
    const prefix = "x-llm-hub-smart-auto-";
    const claude = dispatch("claude", { ORCH_SMART_AUTO_INCLUDE: "env-*", ORCH_SMART_AUTO_EXCLUDE: "env-bad,profile-bad" }, "--sa-include", "dispatch-*", "--sa-exclude", "dispatch-bad");
    expect(claude).toContain(`${prefix}include: env-*`);
    expect(claude).toContain(`${prefix}exclude: profile-bad,dispatch-bad,env-bad`);
    expect(claude).toContain(`${prefix}min-context: 200000`);
    expect(nodeOf(home, run, "claude")).toMatchObject({ sa_include: ["dispatch-*"], sa_exclude: ["dispatch-bad"] });
    expect(nodeOf(home, run, "claude").hub.expected.model).toBe("expected/fast");
    expect(posts()[2]).toMatchObject({ ...basePolicy, include: ["env-*"], exclude: ["profile-bad", "dispatch-bad", "env-bad"] });
    expect(events(home, run)).toContainEqual(expect.objectContaining({ kind: "warning", node: "claude", note: expect.stringContaining("ORCH_SMART_AUTO_INCLUDE") }));
    const oc = dispatch("oc");
    const ocConfig = JSON.parse(oc.split("\n")[0]!);
    expect(ocConfig.provider["orch-llm-hub"].options.headers[`${prefix}include`]).toBe("batch-*");
    expect(oc).toContain("orch-llm-hub/hub/smart-auto-balance");
    expect(oc).toContain("--standalone");
    expect(events(home, run)).toContainEqual(expect.objectContaining({ kind: "warning", node: "oc", note: expect.stringContaining("node --sa-include") }));
    const pi = JSON.parse(dispatch("pi", { ORCH_SMART_AUTO_INCLUDE: "!literal,$literal" }));
    expect(pi.providers.hub.headers[`${prefix}include`]).toBe("$!literal,$$literal");
    expect(dispatch("cop")).toContain(`${prefix}include: batch-*`);
    const count = posts().length;
    expect(dispatch("native")).not.toContain(`${prefix}include`);
    expect(posts()).toHaveLength(count);

    const jobs = listFiles(join(home, "jobs"));
    const blocked = o("node", "dispatch", run, "blocked", "do not spawn", "--sa-exclude", "*");
    expect(blocked.rc).not.toBe(0);
    expect(blocked.all).toContain("smart auto pool is empty for include=batch-* exclude=profile-bad,*");
    expect(listFiles(join(home, "jobs"))).toEqual(jobs);
    expect(nodeOf(home, run, "blocked")).toMatchObject({ status: "waiting", sa_exclude: ["*"] });
  } finally {
    hub.kill();
    await hub.exited;
  }
}, 120000);

test("invalid Smart Auto fields are rejected on load", () => {
  const home = seedHome();
  const o = orch(home);
  const profiles = join(home, "profiles.json");
  for (const [policy, field] of [[null, "smart_auto"], [{ include: "*" }, "smart_auto.include"], [{ tier: "turbo" }, "smart_auto.tier"], [{ min_context: -1 }, "smart_auto.min_context"]] as const) {
    editJson(profiles, (p) => { p.profiles["claude-default"].smart_auto = policy; });
    const result = o("profile", "list");
    expect(result.rc).toBe(2);
    expect(result.all).toContain(`profiles.claude-default.${field} must be`);
  }
});
