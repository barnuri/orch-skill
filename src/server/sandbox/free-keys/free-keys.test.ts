import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startTestServer } from "../../test-support/test-server";
import { ClusterKeys, type CommandRunner } from "./cluster-keys";
import { FreeKeysService } from "./free-keys-service";
import { resolveSecretsDir, SecretsDirectory } from "./secrets-directory";

const KEY = "gsk_SECRET1234567890abcdef";
const hubRows = (rows: object[]): Response => Response.json({ providers: rows });
const row = (provider: string, extra: object = {}): object => ({ provider, data_policy: "no-train", state: "no_key", enabled: true, models: [], ...extra });

let dir = "";
let hubBody: () => Response = () => hubRows([]);
let commands: string[][] = [];
let failOn = "";
const logs: string[] = [];

const hub = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => hubBody() });
const runner: CommandRunner = async (argv) => {
  commands.push([...argv]);
  return argv.includes(failOn) ? { code: 1, stderr: "boom: Forbidden" } : { code: 0, stderr: "" };
};

function service(): FreeKeysService {
  const secrets = new SecretsDirectory(dir);
  return new FreeKeysService({ secrets, cluster: new ClusterKeys(secrets, runner), hubUrl: () => `http://127.0.0.1:${hub.port}` });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "free-keys-"));
  hubBody = () => hubRows([row("groq", { state: "ready", models: ["groq/a", "groq/b"] })]);
  commands = [];
  failOn = "";
  logs.length = 0;
});

afterAll(() => hub.stop(true));

describe("secret files", () => {
  test("the key file is mode 600 and holds only the key", async () => {
    await service().save("groq", { key: KEY });
    const file = join(dir, "groq-api-key");
    expect(readFileSync(file, "utf8")).toBe(KEY);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  test("Cloudflare also saves the account id, and no temp file stays", async () => {
    await service().save("cloudflare", { key: KEY, accountId: "abc123" });
    expect(readFileSync(join(dir, "cloudflare-account-id"), "utf8")).toBe("abc123");
    expect(readdirSync(dir).sort()).toEqual(["cloudflare-account-id", "cloudflare-api-key"]);
  });

  test("the secrets directory defaults to ~/.agent-sandbox/secrets and follows the environment", () => {
    expect(resolveSecretsDir({})).toMatch(/\.agent-sandbox[\\/]secrets$/);
    expect(resolveSecretsDir({ ORCH_SANDBOX_SECRETS_DIR: "/x/y" })).toBe("/x/y");
  });
});

describe("cluster steps", () => {
  test("patches the Secret by file, restarts only the llm-hub on minikube, and never puts the key in an argument", async () => {
    const saved = await service().save("groq", { key: KEY });
    expect(saved).toMatchObject({ file: true, secret: true, restarted: true, error: "" });
    expect(commands.map((argv) => argv.slice(5, 10).join(" "))).toEqual(["patch secret llm-hub-provider-keys --type merge", "rollout restart deployment/agent-sandbox-llm-hub"]);
    expect(commands.every((argv) => argv.slice(0, 3).join(" ") === "kubectl --context minikube")).toBe(true);
    expect(JSON.stringify(commands)).not.toContain(KEY);
    expect(JSON.stringify(commands)).not.toContain(Buffer.from(KEY).toString("base64"));
  });

  test("the patch file holds the base64 key, is mode 600 while it exists and is removed afterwards", async () => {
    let patch = "";
    let mode = 0;
    const secrets = new SecretsDirectory(dir);
    const spy: CommandRunner = async (argv) => {
      const file = argv[argv.indexOf("--patch-file") + 1];
      if (file !== undefined) {
        patch = readFileSync(file, "utf8");
        mode = statSync(file).mode & 0o777;
      }
      return { code: 0, stderr: "" };
    };
    await new ClusterKeys(secrets, spy).store({ "groq-api-key": KEY });
    expect(JSON.parse(patch)).toEqual({ data: { "groq-api-key": Buffer.from(KEY).toString("base64") } });
    if (process.platform !== "win32") expect(mode).toBe(0o600);
    expect(readdirSync(dir)).toEqual([]);
  });

  test("a failed Secret update keeps the file, skips the restart and names the step without the key", async () => {
    failOn = "patch";
    const saved = await service().save("groq", { key: KEY });
    expect(saved).toMatchObject({ file: true, secret: false, restarted: false });
    expect(saved.error).toContain("updating the Secret llm-hub-provider-keys failed");
    expect(JSON.stringify(saved)).not.toContain(KEY);
    expect(commands.some((argv) => argv.includes("restart"))).toBe(false);
    expect(readFileSync(join(dir, "groq-api-key"), "utf8")).toBe(KEY);
  });

  test("a missing kubectl is a plain error", async () => {
    const secrets = new SecretsDirectory(dir);
    const missing = new FreeKeysService({ secrets, cluster: new ClusterKeys(secrets, async () => ({ code: 127, stderr: "kubectl is not installed or not on PATH" })), hubUrl: () => `http://127.0.0.1:${hub.port}` });
    expect((await missing.save("groq", { key: KEY })).error).toContain("kubectl is not installed");
  });

  test("Cloudflare without an account id and Kilo (no key) are refused", async () => {
    await expect(service().save("cloudflare", { key: KEY })).rejects.toThrow("accountId is required");
    await expect(service().save("kilo", { key: KEY })).rejects.toThrow("needs no key");
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe("state mapping", () => {
  test("rows follow /api/free/status, with the hub's policy and the saved flag", async () => {
    hubBody = () => hubRows([row("groq", { state: "ready", models: ["groq/a"] }), row("zen", { state: "cooling", cooled_until_ms: Date.now() + 30_000 }), row("mistral", { data_policy: "may-train" })]);
    await new SecretsDirectory(dir).write("groq-api-key", KEY);
    const { hub: reach, rows } = await service().list();
    const by = Object.fromEntries(rows.map((entry) => [entry.provider, entry]));
    expect(reach).toBe("ready");
    expect(rows.map((entry) => entry.provider)).toEqual(["groq", "cloudflare", "zen", "cerebras", "mistral", "openrouter", "kilo"]);
    expect(by.groq).toMatchObject({ state: "ready", dataPolicy: "no-train", keySaved: true, models: 1 });
    expect(by.zen?.state).toBe("cooling");
    expect(by.zen?.coolingSeconds).toBeGreaterThan(20);
    expect(by.mistral).toMatchObject({ state: "no_key", dataPolicy: "may-train", keySaved: false });
    expect(by.cloudflare).toMatchObject({ state: "unknown", dataPolicy: "no-train", needsAccountId: true });
  });

  test("openrouter reads the hub's openrouter-free row", async () => {
    hubBody = () => hubRows([row("openrouter-free", { state: "ready", data_policy: "may-train" })]);
    expect((await service().list()).rows.find((entry) => entry.provider === "openrouter")?.state).toBe("ready");
  });

  test("Kilo with models and no key is ready, but needs no key", async () => {
    hubBody = () => hubRows([row("kilo", { data_policy: "may-train", models: ["kilo/a"] })]);
    const kilo = (await service().list()).rows.find((entry) => entry.provider === "kilo");
    expect(kilo).toMatchObject({ state: "ready", needsKey: false, keySaved: false });
  });

  test("an unreachable hub gives hub down and unknown states, not an error", async () => {
    const down = new FreeKeysService({ secrets: new SecretsDirectory(dir), cluster: new ClusterKeys(new SecretsDirectory(dir), runner), hubUrl: () => "http://127.0.0.1:1" });
    const result = await down.list();
    expect(result.hub).toBe("down");
    expect(result.rows.every((entry) => entry.state === "unknown")).toBe(true);
  });
});

describe("several keys per provider", () => {
  const KEY2 = "gsk_SECOND1234567890abc222";
  const KEY3 = "gsk_THIRD01234567890abc333";
  const post = async (provider: "groq", key: string, slot?: number) => service().save(provider, slot === undefined ? { key } : { key, slot });

  test("a second key goes to the next free slot as <provider>-api-key-2 and the first stays", async () => {
    await post("groq", KEY);
    await post("groq", KEY2);
    expect(readdirSync(dir).sort()).toEqual(["groq-api-key", "groq-api-key-2"]);
    expect(readFileSync(join(dir, "groq-api-key"), "utf8")).toBe(KEY);
    expect(readFileSync(join(dir, "groq-api-key-2"), "utf8")).toBe(KEY2);
  });

  test("a key goes into a freed slot, and an explicit slot replaces that key", async () => {
    await post("groq", KEY);
    await post("groq", KEY2);
    await service().remove("groq", 1);
    await post("groq", KEY3);
    expect(readFileSync(join(dir, "groq-api-key"), "utf8")).toBe(KEY3);
    await post("groq", KEY, 2);
    expect(readFileSync(join(dir, "groq-api-key-2"), "utf8")).toBe(KEY);
  });

  test("a sixth key is refused", async () => {
    for (let n = 0; n < 5; n += 1) await post("groq", `${KEY}${n}`);
    await expect(post("groq", KEY2)).rejects.toThrow("5 keys already");
    expect(readdirSync(dir)).toHaveLength(5);
  });

  test("remove deletes the file and sends a null for it to the Secret", async () => {
    await post("groq", KEY);
    await post("groq", KEY2);
    const secrets = new SecretsDirectory(dir);
    let patch = "";
    const spy: CommandRunner = async (argv) => {
      if (argv.includes("--patch-file")) patch = readFileSync(argv[argv.indexOf("--patch-file") + 1] ?? "", "utf8");
      return { code: 0, stderr: "" };
    };
    const own = new FreeKeysService({ secrets, cluster: new ClusterKeys(secrets, spy), hubUrl: () => `http://127.0.0.1:${hub.port}` });
    const result = await own.remove("groq", 2);
    expect(result).toMatchObject({ secret: true, restarted: true, error: "" });
    expect(JSON.parse(patch)).toEqual({ data: { "groq-api-key-2": null } });
    expect(readdirSync(dir)).toEqual(["groq-api-key"]);
    await expect(own.remove("groq", 2)).rejects.toThrow("no key in slot 2");
  });

  test("disable keeps the key on the host, leaves the Secret, and enable puts it back", async () => {
    await post("groq", KEY);
    const secrets = new SecretsDirectory(dir);
    const patchesSeen: string[] = [];
    const spy: CommandRunner = async (argv) => {
      if (argv.includes("--patch-file")) patchesSeen.push(readFileSync(argv[argv.indexOf("--patch-file") + 1] ?? "", "utf8"));
      return { code: 0, stderr: "" };
    };
    const own = new FreeKeysService({ secrets, cluster: new ClusterKeys(secrets, spy), hubUrl: () => `http://127.0.0.1:${hub.port}` });
    const off = await own.setDisabled("groq", 1, true);
    expect(readdirSync(dir)).toEqual(["groq-api-key.disabled"]);
    expect(JSON.parse(patchesSeen[0] ?? "{}")).toEqual({ data: { "groq-api-key": null } });
    expect(off.keys.rows[0]?.keys).toEqual([{ slot: 1, last4: KEY.slice(-4), state: "disabled", coolingSeconds: null }]);
    await own.setDisabled("groq", 1, false);
    expect(readdirSync(dir)).toEqual(["groq-api-key"]);
    expect(JSON.parse(patchesSeen[1] ?? "{}")).toEqual({ data: { "groq-api-key": Buffer.from(KEY).toString("base64") } });
    await expect(own.setDisabled("groq", 1, false)).rejects.toThrow("no disabled key in slot 1");
  });

  test("each key's state comes from llm-hub by its last 4 characters, never the key", async () => {
    hubBody = () => hubRows([row("groq", { state: "ready", keys: [
      { index: 1, last4: KEY.slice(-4), state: "cooling", cooling_seconds: 37 },
      { index: 2, last4: KEY2.slice(-4), state: "ready", cooling_seconds: 0 },
      { index: 3, last4: KEY3.slice(-4), state: "invalid", cooling_seconds: 0 },
    ] })]);
    await post("groq", KEY);
    await post("groq", KEY2);
    await post("groq", KEY3);
    const groq = (await service().list()).rows.find((entry) => entry.provider === "groq");
    expect(groq?.keys).toEqual([
      { slot: 1, last4: KEY.slice(-4), state: "cooling", coolingSeconds: 37 },
      { slot: 2, last4: KEY2.slice(-4), state: "ready", coolingSeconds: null },
      { slot: 3, last4: KEY3.slice(-4), state: "invalid", coolingSeconds: null },
    ]);
    expect(JSON.stringify(groq)).not.toContain(KEY);
    expect(groq?.keySaved).toBe(true);
  });

  test("a hub that does not answer, or does not know the key yet, shows unknown", async () => {
    await post("groq", KEY);
    hubBody = () => hubRows([row("groq", { state: "ready", keys: [] })]);
    expect((await service().list()).rows[0]?.keys[0]?.state).toBe("unknown");
    const down = new FreeKeysService({ secrets: new SecretsDirectory(dir), cluster: new ClusterKeys(new SecretsDirectory(dir), runner), hubUrl: () => "http://127.0.0.1:1" });
    expect((await down.list()).rows[0]?.keys[0]?.state).toBe("unknown");
  });

  test("a later key of Cloudflare reuses the saved account id", async () => {
    await service().save("cloudflare", { key: KEY, accountId: "abc123" });
    await service().save("cloudflare", { key: KEY2 });
    expect(readdirSync(dir).sort()).toEqual(["cloudflare-account-id", "cloudflare-api-key", "cloudflare-api-key-2"]);
  });

  test("routes: DELETE and PATCH work for the owner, an empty slot is 404, a stranger gets 404", async () => {
    await post("groq", KEY);
    const owner = startTestServer({ sandboxAccess: { visible: async () => true, owner: async () => true }, freeKeys: service() });
    const stranger = startTestServer({ sandboxAccess: { visible: async () => true, owner: async () => false }, freeKeys: service() });
    const json = { "content-type": "application/json" };
    try {
      const patch = await owner.api("/api/sandbox/free-keys/groq/1", { method: "PATCH", body: JSON.stringify({ disabled: true }), headers: json });
      expect(patch.status).toBe(200);
      expect(await patch.text()).not.toContain(KEY);
      expect((await owner.api("/api/sandbox/free-keys/groq/1", { method: "PATCH", body: JSON.stringify({ disabled: true }), headers: json })).status).toBe(404);
      expect((await stranger.api("/api/sandbox/free-keys/groq/1", { method: "DELETE" })).status).toBe(404);
      expect(readdirSync(dir)).toEqual(["groq-api-key.disabled"]);
      expect((await owner.api("/api/sandbox/free-keys/groq/1", { method: "DELETE" })).status).toBe(200);
      expect((await owner.api("/api/sandbox/free-keys/groq/1", { method: "DELETE" })).status).toBe(404);
      expect((await owner.api("/api/sandbox/free-keys/nope/1", { method: "DELETE" })).status).toBe(404);
      expect(readdirSync(dir)).toEqual([]);
    } finally {
      owner.stop();
      stranger.stop();
    }
  });
});

describe("routes", () => {
  function ownerWith(): ReturnType<typeof startTestServer> {
    return startTestServer({ sandboxAccess: { visible: async () => true, owner: async () => true }, freeKeys: service() });
  }

  test("a host that is not the owner gets the plain 404 on both routes and nothing is written", async () => {
    const stranger = startTestServer({ sandboxAccess: { visible: async () => true, owner: async () => false }, freeKeys: service() });
    try {
      expect((await stranger.api("/api/sandbox/free-keys")).status).toBe(404);
      const put = await stranger.api("/api/sandbox/free-keys/groq", { method: "PUT", body: JSON.stringify({ key: KEY }), headers: { "content-type": "application/json" } });
      expect(put.status).toBe(404);
      expect(readdirSync(dir)).toEqual([]);
    } finally {
      stranger.stop();
    }
  });

  test("PUT never echoes the key in the response or the server log", async () => {
    const server = ownerWith();
    const spy = console.log;
    const lines: string[] = [];
    console.log = (...args: unknown[]) => void lines.push(args.join(" "));
    try {
      const res = await server.api("/api/sandbox/free-keys/groq", { method: "PUT", body: JSON.stringify({ key: KEY }), headers: { "content-type": "application/json" } });
      const text = await res.text();
      expect(res.status).toBe(200);
      expect(text).not.toContain(KEY);
      expect(JSON.parse(text)).toMatchObject({ file: true, secret: true, restarted: true });
      expect(lines.join("\n")).not.toContain(KEY);
    } finally {
      console.log = spy;
      server.stop();
    }
  });

  test("validation errors never echo the key either", async () => {
    const server = ownerWith();
    try {
      const bad = await server.api("/api/sandbox/free-keys/groq", { method: "PUT", body: JSON.stringify({ key: "has space in it 1234" }), headers: { "content-type": "application/json" } });
      expect(bad.status).toBe(400);
      expect(await bad.text()).not.toContain("has space");
      const unknown = await server.api("/api/sandbox/free-keys/nope", { method: "PUT", body: JSON.stringify({ key: KEY }), headers: { "content-type": "application/json" } });
      expect(unknown.status).toBe(400);
      const cloudflare = await server.api("/api/sandbox/free-keys/cloudflare", { method: "PUT", body: JSON.stringify({ key: KEY }), headers: { "content-type": "application/json" } });
      expect(cloudflare.status).toBe(400);
    } finally {
      server.stop();
    }
  });

  test("GET returns the rows for the owner", async () => {
    const server = ownerWith();
    try {
      const res = await server.api("/api/sandbox/free-keys");
      expect(res.status).toBe(200);
      expect(((await res.json()) as { rows: unknown[] }).rows).toHaveLength(7);
    } finally {
      server.stop();
    }
  });
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));
