import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { StatusSourceRegistry } from "../src/server/health/status-sources";
import { HttpRouteSanity } from "../src/server/sandbox/route-sanity/route-sanity-http";
import { createRouteRuntime } from "../src/server/sandbox/route-sanity/route-runtime";
import { RouteSanityService } from "../src/server/sandbox/route-sanity/route-sanity-service";
import { startTestServer, TEST_TOKEN } from "../src/server/test-support/test-server";
import { main } from "./route-sanity";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const natives = [{ key: "opencode:big-pickle", source: "opencode", model: "big-pickle", label: "Big Pickle", state: "ready", reason: null, used_today: 0, used_total: 0, learned_limit: null, resets_at: null, probe_at: null, terms: "may-train", terms_basis: "", terms_citation: "", context_tokens: null, max_output_tokens: null, tool_calling: null, last_probe: null, discovered_at: 1 }];
const hubRow = { provider: "groq", enabled: true, state: "ready", keys: [{ last4: "abcd", state: "ready" }], models: ["x"], models_verified: [{ model: "openai/gpt-oss-120b", state: "works" }, { model: "llama-x", state: "works" }] };
const fakeFetch = (async (input: string | URL | Request) => {
  const url = String(input);
  if (url.startsWith("http://dispatcher.invalid/budget")) return Response.json({ now: 1, sources: [], chain: [], waiting: [], natives: { rows: natives, usable: 1, total: 1, last_discovery: 1, fallback: false } });
  if (url.startsWith("http://dispatcher.invalid/route-probe/eligible"))
    return Response.json({ eligible: [
      { harness: "freehand", route: "hub", provider: "groq", model: "groq/openai/gpt-oss-120b" },
      { harness: "freehand", route: "hub", provider: "groq", model: "groq/llama-x" },
      { harness: "opencode", route: "native", provider: "opencode", model: "big-pickle" },
    ] });
  if (url.endsWith("/api/free/status")) return Response.json({ order: [], providers: [hubRow] });
  return new Response("?", { status: 404 });
}) as unknown as typeof fetch;

/** Real controller + service + runtime over fake budget and hub responses. The CLI talks to it over HTTP. */
function setup(release?: Promise<void>) {
  const home = mkdtempSync(join(tmpdir(), "rs-cli-"));
  dirs.push(home);
  process.env.AGENT_SANDBOX_STATUS_TOKEN = "t";
  new StatusSourceRegistry(home).create({ id: "agent-dispatcher", name: "d", url: "http://dispatcher.invalid/status", headers_from_env: { Authorization: "AGENT_SANDBOX_STATUS_TOKEN" } });
  const runtime = createRouteRuntime(home, {
    fetcher: fakeFetch,
    env: { ORCH_FREEHAND_CONTAINER: "1" },
    runner: async ({ cwd, prompt, combo }) => {
      await release;
      writeFileSync(join(cwd, "proof.txt"), prompt.split("exactly: ")[1] ?? "");
      return { actualModel: combo.model };
    },
  });
  const service = new RouteSanityService({ home, ...runtime });
  const server = startTestServer({ sandboxAccess: { visible: async () => true, owner: async () => true }, routeSanity: service });
  const authed: typeof fetch = ((u: string | URL | Request, init?: RequestInit) => fetch(u, { ...init, headers: { ...(init?.headers as Record<string, string>), Authorization: `Bearer ${TEST_TOKEN}` } })) as typeof fetch;
  const cli = new HttpRouteSanity(home, authed, server.url);
  return { server, cli, service, stop: () => server.stop() };
}

test("CLI lists the real discovered combos through the API and runs only a selection", async () => {
  const t = setup();
  try {
    const lines: string[] = [];
    expect(await main(["list"], t.cli, (l) => lines.push(l))).toBe(0);
    const rows = lines.map((l) => JSON.parse(l) as { id: string; provider: string; model: string; unavailableReason: string | null });
    expect(rows.filter((r) => r.provider === "groq").map((r) => r.model).sort()).toEqual(["groq/llama-x", "groq/openai/gpt-oss-120b"]);
    const ok = rows.filter((r) => r.unavailableReason === null).map((r) => r.id);
    expect(ok).toHaveLength(3);
    expect(rows.find((r) => r.model === "kilo login")?.unavailableReason).toContain("unsupported");
    expect(await main(["run"], t.cli, (l) => lines.push(l))).toBe(2);
    expect(await main(["preview", "--select", "bogus"], t.cli, (l) => lines.push(l))).toBe(2);
    const bad = rows.find((r) => r.unavailableReason !== null)!.id;
    expect(await main(["run", "--select", bad], t.cli, (l) => lines.push(l))).toBe(2);
    expect(await main(["run", "--select", rows.find((r) => r.model === "big-pickle")!.id], t.cli, (l) => lines.push(l))).toBe(0);
    const after = (await t.service.list()).find((r) => r.candidate.model === "big-pickle");
    expect(after?.state.latestAttempt?.result).toBe("success");
  } finally {
    t.stop();
  }
});

test("a CLI start and a web start cannot run at once: one guard", async () => {
  let open!: () => void;
  const t = setup(new Promise<void>((r) => { open = r; }));
  try {
    const rows = await t.cli.list();
    const ids = rows.filter((r) => r.candidate.unavailableReason === null).map((r) => comboIdOf(r.candidate));
    const [a, b] = await Promise.allSettled([t.cli.start([ids[0]]), t.cli.start([ids[1]])]);
    expect([a.status, b.status].sort()).toEqual(["fulfilled", "rejected"]);
    expect(await t.cli.isRunning()).toBe(true);
    open();
    await t.service.idle();
  } finally {
    open();
    t.stop();
  }
});

test("no server or no budget fails closed", async () => {
  const dead = new HttpRouteSanity(mkdtempSync(join(tmpdir(), "rs-dead-")), (async () => { throw new Error("refused"); }) as unknown as typeof fetch);
  const lines: string[] = [];
  expect(await main(["preview", "--select", "x"], dead, (l) => lines.push(l))).toBe(2);
  expect(lines[0]).toContain("nothing runs");
});

import { comboId as comboIdOf } from "../src/shared/route-sanity";
