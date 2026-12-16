import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CredentialAgentService, RECIPE_LOGIN, RunBusyError, UnknownProviderError, type Spawner } from "./credential-agent";

function setup(exitWith: (argv: readonly string[], state: string) => void = () => undefined) {
  const d = mkdtempSync(join(tmpdir(), "cred-orch-"));
  const repo = join(d, "repo");
  mkdirSync(join(repo, "src", "credentials"), { recursive: true });
  writeFileSync(join(repo, "src", "credentials", "cli.ts"), "");
  const state = join(d, "state");
  const calls: (readonly string[])[] = [];
  let release: () => void = () => undefined;
  const spawner: Spawner = {
    spawn: (argv) => { calls.push(argv); return { exited: new Promise<number>((r) => { release = () => { exitWith(argv, state); r(0); }; }) }; },
    output: async () => JSON.stringify([{ id: "github", user: "o", totp: false }]),
  };
  const published: { id: string; key: string }[] = [];
  const logins: string[] = [];
  const svc = new CredentialAgentService({ home: join(d, "home"), repoDir: () => repo, stateDir: state, spawner, publish: async (item, key) => { published.push({ id: item.id, key }); }, recordLogin: (id) => logins.push(id) });
  return { svc, calls, published, logins, state, done: () => release() };
}

const markDone = (argv: readonly string[], state: string, key?: string): void => {
  const id = argv[argv.indexOf("--run") + 1] as string;
  const f = join(state, "runs", `${id}.json`);
  const run = JSON.parse(readFileSync(f, "utf8"));
  writeFileSync(f, JSON.stringify({ ...run, status: "done", saved: "handoff:x" }));
  if (key !== undefined) { mkdirSync(join(state, "handoff"), { recursive: true }); writeFileSync(join(state, "handoff", `${run.provider}.key`), key); }
};

describe("CredentialAgentService", () => {
  test("start spawns get-key with a run id, publishes the handoff key, deletes it", async () => {
    const t = setup((a, s) => markDone(a, s, "sk-or-v1-secret"));
    const run = t.svc.start("openrouter");
    expect(t.calls[0]).toContain("get-key");
    expect(t.calls[0]).toContain(run.id);
    expect(() => t.svc.start("openrouter")).toThrow(RunBusyError);
    t.done();
    await Bun.sleep(20);
    expect(t.published).toEqual([{ id: "openrouter", key: "sk-or-v1-secret" }]);
    expect(existsSync(join(t.state, "handoff", "openrouter.key"))).toBeFalse();
    expect(JSON.stringify(t.svc.latest())).not.toContain("sk-or-v1-secret");
  });

  test("a login card records the login, no publish", async () => {
    const t = setup((a, s) => markDone(a, s));
    t.svc.start("kiro");
    t.done();
    await Bun.sleep(20);
    expect(t.logins).toEqual(["kiro"]);
    expect(t.published).toEqual([]);
  });

  test("rejects unknown cards and passes only safe device args", () => {
    const t = setup();
    expect(() => t.svc.start("minikube")).toThrow(UnknownProviderError);
    t.svc.start("copilot", { url: "https://github.com/login/device", code: "ABCD-1234" });
    t.svc.start("cursor", { url: "javascript:alert(1)", code: "a b" });
    expect(t.calls[0]).toContain("ABCD-1234");
    expect(t.calls[1]).not.toContain("--url");
    expect(t.calls[1]).not.toContain("--code");
  });

  test("answer only when the run waits", () => {
    const t = setup();
    const run = t.svc.start("zai");
    expect(() => t.svc.answer(run.id, "1")).toThrow();
    const f = join(t.state, "runs", `${run.id}.json`);
    writeFileSync(f, JSON.stringify({ ...run, status: "needs-you", need: { kind: "otp", prompt: "p", input: true } }));
    t.svc.answer(run.id, "123456");
    expect(readFileSync(join(t.state, "runs", `${run.id}.answer`), "utf8")).toBe("123456");
  });

  test("auto starts only missing key cards whose account is stored", async () => {
    const t = setup();
    const started = await t.svc.auto(["openrouter", "zai", "kiro", "minikube"], RECIPE_LOGIN, true);
    expect(started.map((r) => r.provider)).toEqual(["openrouter"]);
    expect(await t.svc.auto(["openrouter"], RECIPE_LOGIN)).toEqual([]);
  });
});
