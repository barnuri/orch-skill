import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BudgetViewSchema } from "../../../shared/dto/sandbox";
import { createRouteRuntime, type Runner } from "./route-runtime";

const homes: string[] = [];
afterEach(() => {
  for (const h of homes.splice(0)) rmSync(h, { recursive: true, force: true });
});
const home = () => {
  const h = mkdtempSync(join(tmpdir(), "rr-home-"));
  homes.push(h);
  return h;
};
const budget = (
  rows: unknown[] = [
    {
      key: "opencode:big-pickle",
      source: "opencode",
      model: "big-pickle",
      label: "Big Pickle",
      state: "ready",
      reason: null,
      used_today: 0,
      used_total: 0,
      learned_limit: null,
      resets_at: null,
      probe_at: null,
      terms: "may-train",
      terms_basis: "",
      terms_citation: "",
      context_tokens: null,
      max_output_tokens: null,
      tool_calling: null,
      last_probe: null,
      discovered_at: 1,
    },
  ],
) => ({
  now: 1,
  sources: [],
  chain: [],
  waiting: [],
  natives: { rows, usable: rows.length, total: rows.length, last_discovery: 1, fallback: false },
});
const hub = (rows: unknown[]) => ({ order: [], providers: rows });
const groqRow = {
  provider: "groq",
  enabled: true,
  state: "ready",
  keys: [{ last4: "abcd", state: "ready" }],
  models: ["a", "b"],
  models_verified: [
    { model: "openai/gpt-oss-120b", state: "works" },
    { model: "llama-x", state: "works" },
    { model: "dead", state: "auth" },
  ],
};
const nonceOf = (p: string) => p.split("exactly: ")[1] ?? "";
const good =
  (actual: string | null, write = true): Runner =>
  async ({ cwd, prompt }) => {
    if (write) writeFileSync(join(cwd, "proof.txt"), nonceOf(prompt));
    return { actualModel: actual };
  };
import { RouteSanityService } from "./route-sanity-service";
import { StatusSourceRegistry } from "../../health/status-sources";

const ENV = { ORCH_FREEHAND_CONTAINER: "1" };
/** A home with a registered dispatcher and a fake fetch that serves /budget and the hub status. Nothing is hand-seeded on disk. */
function fixture(
  over: { noEligible?: boolean; budgetStatus?: number; hubRows?: unknown[] | null; natives?: unknown[] } = {},
) {
  const h = home();
  process.env.AGENT_SANDBOX_STATUS_TOKEN = "t";
  new StatusSourceRegistry(h).create({
    id: "agent-dispatcher",
    name: "d",
    url: "http://dispatcher.invalid/status",
    headers_from_env: { Authorization: "AGENT_SANDBOX_STATUS_TOKEN" },
  });
  const urls: string[] = [];
  const fetcher = (async (input: string | URL | Request) => {
    const url = String(input);
    urls.push(url);
    if (url.startsWith("http://dispatcher.invalid/budget"))
      return over.budgetStatus === undefined || over.budgetStatus === 200
        ? Response.json(budget(over.natives))
        : new Response("no", { status: over.budgetStatus });
    if (url.startsWith("http://dispatcher.invalid/route-probe/eligible"))
      return over.noEligible
        ? new Response("{}", { status: 404 })
        : Response.json({
            eligible: [
              { harness: "freehand", route: "hub", provider: "groq", model: "groq/llama-x" },
              { harness: "freehand", route: "hub", provider: "groq", model: "groq/openai/gpt-oss-120b" },
              { harness: "opencode", route: "native", provider: "opencode", model: "big-pickle" },
            ],
          });
    if (url.endsWith("/api/free/status"))
      return over.hubRows === null
        ? new Response("down", { status: 503 })
        : Response.json(hub(over.hubRows ?? [groqRow]));
    return new Response("?", { status: 404 });
  }) as unknown as typeof fetch;
  return { h, urls, fetcher };
}

test("discover lists every verified hub model, native rows and unsupported harnesses", async () => {
  const f = fixture();
  const all = await createRouteRuntime(f.h, { fetcher: f.fetcher, env: ENV }).discover();
  const groq = all.filter((c) => c.provider === "groq");
  expect(groq.map((c) => c.model).sort()).toEqual(["groq/llama-x", "groq/openai/gpt-oss-120b"]);
  expect(groq.every((c) => c.unavailableReason === null)).toBe(true);
  expect(all.find((c) => c.provider === "gemini")?.unavailableReason).toContain("not configured");
  expect(all.find((c) => c.model === "big-pickle")?.unavailableReason).toBeNull();
  expect(all.find((c) => c.harness === "kilo")?.unavailableReason).toContain("unsupported route native/kilo");
  expect(all.every((c) => c.free)).toBe(true);
  expect(f.urls.some((u) => u.startsWith("http://dispatcher.invalid/budget"))).toBe(true);
});

test("fails closed: no budget, no hub, wrong runtime", async () => {
  const noBudget = fixture({ budgetStatus: 502 });
  const a = await createRouteRuntime(noBudget.h, { fetcher: noBudget.fetcher, env: ENV }).discover();
  expect(a.every((c) => (c.unavailableReason ?? "").startsWith("owner budget unavailable (dispatcher 502"))).toBe(true);
  const noHub = fixture({ hubRows: null });
  const b = await createRouteRuntime(noHub.h, { fetcher: noHub.fetcher, env: ENV }).discover();
  expect(b.find((c) => c.provider === "groq")?.unavailableReason).toBe("hub unavailable");
  expect(b.find((c) => c.model === "big-pickle")?.unavailableReason).toBeNull();
  const f = fixture();
  const c = await createRouteRuntime(f.h, { fetcher: f.fetcher, env: {} }).discover();
  expect(c.find((x) => x.provider === "groq")?.unavailableReason).toBeNull();
});

test("a per-model limit source from the dispatcher does not reject the owner budget", () => {
  const source = {
    id: "groq:openai/gpt-oss-120b",
    kind: "provider-model",
    label: "groq gpt-oss-120b",
    group: "groq",
    policy: "may-train",
    state: "cooling",
    until: 1,
    reason: "rate limited",
    confidence: "known",
    windows: [],
    serving_now: false,
  };
  const parsed = BudgetViewSchema.safeParse({ now: 1, sources: [source], chain: [], waiting: [] });
  expect(parsed.success).toBe(true);
});

test("an uncertified source state does not reject the owner budget", () => {
  const source = { id: "login:kilo", kind: "harness-login", label: "kilo", group: "kilo", policy: "may-train", state: "uncertified", until: null, reason: null, confidence: "unknown", windows: [], serving_now: false };
  const parsed = BudgetViewSchema.safeParse({ now: 1, sources: [source], chain: [], waiting: [] });
  expect(parsed.data?.sources.map((x) => x.state)).toEqual(["uncertified"]);
});

test("probe proves exact model and tool use", async () => {
  const f = fixture();
  const rt = createRouteRuntime(f.h, { fetcher: f.fetcher, env: ENV, runner: good("groq/openai/gpt-oss-120b") });
  const c = (await rt.discover()).find((x) => x.model === "groq/openai/gpt-oss-120b")!;
  expect(await rt.probe(c, new AbortController().signal)).toEqual({
    actualModel: "groq/openai/gpt-oss-120b",
    toolUseOk: true,
  });
});

test("probe reports no tool proof when file missing, and unavailable never runs", async () => {
  let calls = 0;
  const f = fixture();
  const rt = createRouteRuntime(f.h, {
    fetcher: f.fetcher,
    env: ENV,
    runner: async (i) => {
      calls++;
      return good("groq/openai/gpt-oss-120b", false)(i);
    },
  });
  const all = await rt.discover();
  expect(
    (
      await rt.probe(
        all.find((x) => x.model === "groq/openai/gpt-oss-120b")!,
        new AbortController().signal,
      )
    )?.toolUseOk,
  ).toBe(false);
  expect(
    await rt.probe(
      all.find((x) => x.provider === "gemini")!,
      new AbortController().signal,
    ),
  ).toBeNull();
  expect(calls).toBe(1);
});

test("default host path forwards to the dispatcher, no host spawn, bounded cancel", async () => {
  const f = fixture();
  const posts: { path: string; auth: string | null; body: Record<string, unknown> }[] = [];
  let mode: "ok" | "hang" | "bad" = "ok";
  const inner = f.fetcher;
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.host !== "dispatcher.invalid" || !url.pathname.startsWith("/route-probe")) return inner(input, init);
    if (url.pathname === "/route-probe/eligible") return inner(input, init);
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    posts.push({ path: url.pathname, auth: new Headers(init?.headers).get("Authorization"), body });
    if (url.pathname.endsWith("/cancel")) return Response.json({ id: body.id });
    if (mode === "hang")
      return new Promise<Response>((_, reject) =>
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))),
      );
    if (mode === "bad") return Response.json({ id: "other", actualModel: null, toolUseOk: true, reason: "" });
    if (url.pathname.endsWith("/start")) return Response.json({ id: body.id }, { status: 202 });
    return Response.json({ id: body.id, actualModel: "groq/openai/gpt-oss-120b", toolUseOk: true, reason: "ok" });
  }) as unknown as typeof fetch;
  const spawn = spyOn(Bun, "spawn");
  const opts = { fetcher, env: ENV };
  const rt = createRouteRuntime(f.h, opts);
  const c = (await rt.discover()).find((x) => x.model === "groq/openai/gpt-oss-120b")!;
  expect(await rt.probe(c, new AbortController().signal)).toEqual({
    actualModel: "groq/openai/gpt-oss-120b",
    toolUseOk: true,
  });
  expect(posts.map((x) => x.path)).toEqual(["/route-probe/start", "/route-probe/result"]);
  expect(posts[0]!.auth).toBe("Bearer t");
  expect(Object.keys(posts[0]!.body).sort()).toEqual(["harness", "id", "model", "provider", "route"]);
  mode = "bad";
  expect(await rt.probe(c, new AbortController().signal)).toBeNull();
  mode = "hang";
  const ac = new AbortController();
  const p = createRouteRuntime(f.h, opts).probe(c, ac.signal);
  await new Promise((r) => setTimeout(r, 10));
  ac.abort();
  expect(await p).toBeNull();
  const cancel = posts.filter((x) => x.path === "/route-probe/cancel");
  expect(cancel).toHaveLength(1);
  expect(cancel[0]!.body.id).toBe(posts[posts.length - 2]!.body.id);
  const t = Date.now();
  expect(await createRouteRuntime(f.h, { ...opts, timeoutMs: 20 }).probe(c, new AbortController().signal)).toBeNull();
  expect(Date.now() - t).toBeLessThan(5000);
  expect(posts.filter((x) => x.path === "/route-probe/cancel")).toHaveLength(2);
  expect(spawn).not.toHaveBeenCalled();
  spawn.mockRestore();
});

test("Windows host env, no container marker: list -> preview -> run through the dispatcher, no runner", async () => {
  const f = fixture();
  const seen: string[] = [];
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.host === "dispatcher.invalid" && url.pathname === "/route-probe") {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      seen.push(String(body.model));
      return Response.json({ id: body.id, actualModel: body.model, toolUseOk: true, reason: "ok" });
    }
    return f.fetcher(input, init);
  }) as unknown as typeof fetch;
  const rt = createRouteRuntime(f.h, { fetcher, env: { OS: "Windows_NT", USERPROFILE: "C:\\Users\\x" } });
  const svc = new RouteSanityService({ home: f.h, discover: rt.discover, probe: rt.probe });
  const row = (await svc.list()).find((r) => r.candidate.model === "groq/llama-x")!;
  expect(row.candidate.unavailableReason).toBeNull();
  const id = (await import("../../../shared/route-sanity")).comboId(row.candidate);
  expect((await svc.preview([id])).callCount).toBe(1);
  await svc.start([id]);
  await svc.idle();
  expect(seen).toEqual(["groq/llama-x"]);
  expect((await svc.list()).find((r) => r.candidate.model === "groq/llama-x")?.state.latestAttempt?.result).toBe(
    "success",
  );
});

test("dispatcher failure surfaces a sanitized reason", async () => {
  const f = fixture();
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.host === "dispatcher.invalid" && url.pathname === "/route-probe")
      return Response.json({ error: "down Bearer abc123def456" }, { status: 503 });
    return f.fetcher(input, init);
  }) as unknown as typeof fetch;
  const rt = createRouteRuntime(f.h, { fetcher, env: {} });
  const svc = new RouteSanityService({ home: f.h, discover: rt.discover, probe: rt.probe });
  const row = (await svc.list()).find((r) => r.candidate.model === "groq/llama-x")!;
  const id = (await import("../../../shared/route-sanity")).comboId(row.candidate);
  await svc.start([id]);
  await svc.idle();
  const a = (await svc.list()).find((r) => r.candidate.model === "groq/llama-x")?.state.latestAttempt;
  expect(a?.result).toBe("failed");
  expect(a?.reason).toContain("503");
  expect(a?.reason).not.toContain("abc123");
});

test("missing eligibility endpoint (404) fails closed: no option is enabled, clear reason", async () => {
  const f = fixture({ noEligible: true });
  const all = await createRouteRuntime(f.h, { fetcher: f.fetcher, env: ENV }).discover();
  expect(all.find((c) => c.model === "groq/llama-x")?.unavailableReason).toContain("eligibility unavailable");
  expect(all.find((c) => c.model === "big-pickle")?.unavailableReason).toContain("eligibility unavailable");
  expect(all.some((c) => c.unavailableReason === null)).toBe(false);
});
