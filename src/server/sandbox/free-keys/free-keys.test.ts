import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { startTestServer } from "../../test-support/test-server";
import { ClusterKeys, type CommandRunner } from "./cluster-keys";
import { FreeKeysService } from "./free-keys-service";
import { ProviderKeyStore } from "./provider-key-store";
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
    expect(rows.map((entry) => entry.provider)).toEqual(["groq", "gemini", "cloudflare", "zen", "cerebras", "mistral", "openrouter", "kilo", "zai", "nvidia", "cohere", "ovh", "regolo", "freeinference"]);
    expect(by.groq).toMatchObject({ state: "ready", dataPolicy: "no-train", keySaved: true, models: 1 });
    expect(by.zen?.state).toBe("cooling");
    expect(by.zen?.coolingSeconds).toBeGreaterThan(20);
    expect(by.mistral).toMatchObject({ state: "no_key", dataPolicy: "may-train", keySaved: false });
    expect(by.cloudflare).toMatchObject({ state: "unknown", dataPolicy: "no-train", needsAccountId: true });
  });

  test("verification fields come through and a model-less provider is not Ready", async () => {
    hubBody = () => hubRows([row("zai", { state: "no_working_model", verification: "no_working_model", candidate_count: 2, verified_count: 0, reason: { state: "balance", text: "needs a paid balance" }, models_verified: [{ model: "glm-5", state: "balance", standing: "unusable", latency_ms: null, tools: null, probed_at_ms: 1, detail: "1113" }, { model: "x", state: "bogus" }] })]);
    const zai = (await service().list()).rows.find((entry) => entry.provider === "zai");
    expect(zai).toMatchObject({ state: "no_working_model", verification: "no_working_model", candidateCount: 2, verifiedCount: 0, verificationReason: "needs a paid balance" });
    expect(zai?.models_verified.map((model) => model.model)).toEqual(["glm-5"]);
  });

  test("probe posts to the hub with the hub's provider name", async () => {
    const seen: string[] = [];
    const svc = new FreeKeysService({ secrets: new SecretsDirectory(dir), cluster: new ClusterKeys(new SecretsDirectory(dir), runner), hubUrl: () => "http://hub", request: (async (url: string, init: RequestInit) => { seen.push(`${url} ${String(init.body)}`); return new Response("{}", { status: 202 }); }) as unknown as typeof fetch });
    expect(await svc.probe("zai")).toBeNull();
    expect(await svc.probe()).toBeNull();
    expect(seen).toEqual(['http://hub/api/free/probe {"provider":"zai"}', "http://hub/api/free/probe {}"]);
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
  const K2 = "gsk_SECOND0000000000wxyz";
  const K3 = "gsk_THIRD00000000000abcd";

  test("a second key goes to slot 2 and the Secret gets both, never an echo", async () => {
    const svc = service();
    await svc.save("groq", { key: KEY });
    await svc.save("groq", { key: K2 });
    expect(readFileSync(join(dir, "groq-api-key-2"), "utf8")).toBe(K2);
    const patch = commands.filter((argv) => argv.includes("--patch-file")).length;
    expect(patch).toBe(2);
  });

  test("the patch deletes empty slots with null and lists the enabled keys in order", () => {
    const secrets = new SecretsDirectory(dir);
    const store = new ProviderKeyStore(secrets);
    store.add("groq", KEY);
    store.add("groq", K2);
    expect(store.secretEntries("groq")).toEqual({ "groq-api-key": KEY, "groq-api-key-2": K2, "groq-api-key-3": null, "groq-api-key-4": null, "groq-api-key-5": null });
  });

  test("a duplicate and a sixth key are refused", async () => {
    const svc = service();
    await svc.save("groq", { key: KEY });
    await expect(svc.save("groq", { key: KEY })).rejects.toThrow("already saved");
    for (const suffix of ["a", "b", "c", "d"]) await svc.save("groq", { key: `${KEY}${suffix}` });
    await expect(svc.save("groq", { key: `${KEY}z` })).rejects.toThrow("at most 5");
  });

  test("remove closes the gap, so the remaining keys keep slots 1..n", async () => {
    const svc = service();
    await svc.save("groq", { key: KEY });
    await svc.save("groq", { key: K2 });
    await svc.save("groq", { key: K3 });
    const done = await svc.remove("groq", KEY.slice(-4));
    expect(done).toMatchObject({ secret: true, restarted: true });
    expect(readFileSync(join(dir, "groq-api-key"), "utf8")).toBe(K2);
    expect(readFileSync(join(dir, "groq-api-key-2"), "utf8")).toBe(K3);
    expect(readdirSync(dir).sort()).toEqual(["groq-api-key", "groq-api-key-2"]);
  });

  test("disable moves the key out of the Secret slots and enable brings it back", async () => {
    const svc = service();
    await svc.save("groq", { key: KEY });
    await svc.save("groq", { key: K2 });
    await svc.setEnabled("groq", KEY.slice(-4), false);
    expect(readFileSync(join(dir, "groq-api-key"), "utf8")).toBe(K2);
    expect(readdirSync(dir).some((name) => name.endsWith(".disabled"))).toBe(true);
    const groq = (await svc.list()).rows.find((entry) => entry.provider === "groq");
    expect(groq?.keys.map((key) => [key.last4, key.state])).toEqual([[K2.slice(-4), "unknown"], [KEY.slice(-4), "disabled"]]);
    await svc.setEnabled("groq", KEY.slice(-4), true);
    expect(readdirSync(dir).sort()).toEqual(["groq-api-key", "groq-api-key-2"]);
  });

  test("each key shows the hub's state by its last 4, with cooling seconds, and no key text", async () => {
    const svc = service();
    await svc.save("groq", { key: KEY });
    await svc.save("groq", { key: K2 });
    hubBody = () => hubRows([row("groq", { state: "ready", keys: [{ index: 1, last4: KEY.slice(-4), state: "cooling", cooling_seconds: 42 }, { index: 2, last4: K2.slice(-4), state: "invalid", cooling_seconds: 0 }] })]);
    const result = await svc.list();
    const groq = result.rows.find((entry) => entry.provider === "groq");
    expect(groq?.keys).toEqual([
      { last4: KEY.slice(-4), enabled: true, state: "cooling", coolingSeconds: 42 },
      { last4: K2.slice(-4), enabled: true, state: "invalid", coolingSeconds: null },
    ]);
    expect(JSON.stringify(result)).not.toContain("SECOND0000");
  });

  test("an unknown last 4 is a client error and DELETE/PATCH routes work for the owner", async () => {
    const server = startTestServer({ sandboxAccess: { visible: async () => true, owner: async () => true }, freeKeys: service() });
    try {
      const h = { "content-type": "application/json" };
      await server.api("/api/sandbox/free-keys/groq", { method: "PUT", body: JSON.stringify({ key: KEY }), headers: h });
      const patch = await server.api(`/api/sandbox/free-keys/groq/${KEY.slice(-4)}`, { method: "PATCH", body: JSON.stringify({ enabled: false }), headers: h });
      expect(patch.status).toBe(200);
      expect(await server.api("/api/sandbox/free-keys/groq/zzzz", { method: "DELETE" })).toHaveProperty("status", 400);
      const del = await server.api(`/api/sandbox/free-keys/groq/${KEY.slice(-4)}`, { method: "DELETE" });
      expect(del.status).toBe(200);
      expect(readdirSync(dir)).toEqual([]);
    } finally {
      server.stop();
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
      expect(((await res.json()) as { rows: unknown[] }).rows).toHaveLength(14);
    } finally {
      server.stop();
    }
  });
});

describe("test, order and import", () => {
  test("test sends one request through the hub and maps the answer", async () => {
    await service().save("groq", { key: KEY });
    hubBody = () => Response.json({ ok: true, latency_ms: 321, message: "" });
    expect(await service().test("groq")).toEqual({ ok: true, latencyMs: 321, message: "Answered." });
    hubBody = () => Response.json({ ok: false, message: "401 invalid key" });
    expect(await service().test("groq")).toEqual({ ok: false, latencyMs: null, message: "401 invalid key" });
  });

  test("test of a provider with no key names the fix and sends nothing", async () => {
    const result = await service().test("zai");
    expect(result.ok).toBe(false);
    expect(result.message).toContain("Paste a Z.ai (GLM Flash) key");
  });

  test("order puts the saved hub order first and every other provider after", async () => {
    hubBody = () => Response.json({ providers: [], order: ["zai", "groq"] });
    const order = (await service().list()).order;
    expect(order.slice(0, 2)).toEqual(["zai", "groq"]);
    expect(order).toHaveLength(14);
  });

  test("without a saved order Gemini comes first", async () => {
    hubBody = () => Response.json({ providers: [], order: [] });
    expect((await service().list()).order[0]).toBe("gemini");
  });

  test("setOrder maps provider ids to hub names and a hub that refuses is a client error", async () => {
    let seen = "";
    const spy = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async (req) => { if (req.method === "PUT") seen = req.method + " " + new URL(req.url).pathname + " " + (await req.text()); return Response.json({ providers: [], order: [] }); } });
    const secrets = new SecretsDirectory(dir);
    const svc = new FreeKeysService({ secrets, cluster: new ClusterKeys(secrets, runner), hubUrl: () => `http://127.0.0.1:${spy.port}` });
    await svc.setOrder(["openrouter", "groq"]);
    expect(seen).toBe('PUT /api/free/order {"order":["openrouter-free","groq"]}');
    spy.stop(true);
    hubBody = () => new Response("no", { status: 404 });
    await expect(service().setOrder(["groq"])).rejects.toThrow("refused the order");
  });

  test("import saves many keys with one Secret update and one restart and reports each line", async () => {
    await service().save("groq", { key: KEY });
    commands = [];
    const result = await service().importKeys({ items: [
      { provider: "groq", key: KEY },
      { provider: "zai", key: "zai_secret_1234567890" },
      { provider: "cloudflare", key: "cf_secret_1234567890" },
      { provider: "kilo", key: "kilo_secret_1234567890" },
    ] });
    expect(result.results).toEqual([
      { provider: "groq", status: "duplicate" },
      { provider: "zai", status: "saved" },
      { provider: "cloudflare", status: "needs_account_id" },
      { provider: "kilo", status: "no_key_needed" },
    ]);
    expect(commands.filter((c) => c.includes("patch")).length).toBe(1);
    expect(commands.filter((c) => c.includes("restart")).length).toBe(1);
    expect(readFileSync(join(dir, "zai-api-key"), "utf8")).toBe("zai_secret_1234567890");
    expect(JSON.stringify(result)).not.toContain("zai_secret_1234567890");
  });
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));
