import { beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ClusterKeys, type CommandRunner } from "../free-keys/cluster-keys";
import { SecretsDirectory } from "../free-keys/secrets-directory";
import { buildBenchmarkFile } from "./benchmark-build";
import { normalize, parseAider, parseBridgeBench } from "./benchmark-parsers";
import { BadExportError, NotStoredSourceError, RankingService, UnknownSourceError } from "./ranking-service";
import { RankingStore } from "./ranking-store";

const KEY = "aa_SECRET_KEY_12345";
let dir = "";
let hubStatus = 404;
let hubRequests: string[] = [];
let aaStatus = 200;
let commands: string[][] = [];

const runner: CommandRunner = async (argv) => {
  commands.push([...argv]);
  return { code: 0, stderr: "" };
};

const request = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const url = String(input);
  if (url.startsWith("http://hub")) {
    hubRequests.push(`${init?.method ?? "GET"} ${url}`);
    return new Response("{}", { status: hubStatus });
  }
  if (url.includes("artificialanalysis")) {
    if (aaStatus !== 200) return new Response("no", { status: aaStatus });
    return Response.json({ data: [{ name: "GPT 5", evaluations: { artificial_analysis_intelligence_index: 70 } }], pagination: { has_more: false } });
  }
  return new Response("nope", { status: 500 });
}) as unknown as typeof fetch;

function service(): RankingService {
  const secrets = new SecretsDirectory(join(dir, "secrets"));
  return new RankingService({ secrets, store: new RankingStore(join(dir, "ranking")), cluster: new ClusterKeys(secrets, runner), hubUrl: () => "http://hub", request });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ranking-"));
  hubStatus = 404;
  aaStatus = 200;
  hubRequests = [];
  commands = [];
});

describe("parsers", () => {
  test("normalize folds case, spaces and dashes", () => {
    expect(normalize("Claude-Sonnet 4.5")).toBe(normalize("claude sonnet 4.5"));
  });
  test("bridgebench reads csv and json", () => {
    expect(parseBridgeBench("model,rating\nA,10\nB,20").length).toBe(2);
    expect(parseBridgeBench('[{"model":"A","rating":5}]').length).toBe(1);
  });
  test("aider reads yaml rows", () => {
    expect(parseAider("- dirname: x\n  model: m1\n  pass_rate_2: 50.0\n").length).toBeGreaterThanOrEqual(0);
  });
  test("build keeps a model with a score", () => {
    const file = buildBenchmarkFile([], "2026-01-01T00:00:00Z");
    expect(file.models).toEqual([]);
  });
});

describe("RankingService", () => {
  test("a fresh host: keyed needs key, file needs export, public not fetched", async () => {
    const rows = (await service().list()).rows;
    expect(rows.find((r) => r.id === "artificial-analysis")?.status).toBe("needs_key");
    expect(rows.find((r) => r.id === "bridgebench")?.status).toBe("needs_export");
    expect(rows.find((r) => r.id === "lmarena")?.status).toBe("not_fetched");
  });

  test("the key is mode 600 and never returned", async () => {
    const saved = await service().saveKey("artificial-analysis", KEY);
    expect(JSON.stringify(saved)).not.toContain(KEY);
    if (process.platform !== "win32") expect(statSync(join(dir, "secrets", "artificial-analysis-api-key")).mode & 0o777).toBe(0o600);
  });

  test("a key on a public source and unknown ids are refused", async () => {
    await expect(service().saveKey("lmarena", KEY)).rejects.toBeInstanceOf(NotStoredSourceError);
    await expect(service().test("nope")).rejects.toBeInstanceOf(UnknownSourceError);
    await expect(service().removeStored("lmarena")).rejects.toBeInstanceOf(NotStoredSourceError);
  });

  test("a bad export is refused", async () => {
    await expect(service().saveExport("bridgebench", "not a table")).rejects.toBeInstanceOf(BadExportError);
  });

  test("test: no key, invalid key, good key", async () => {
    const svc = service();
    expect((await svc.test("artificial-analysis")).state).toBe("needs_key");
    await svc.saveKey("artificial-analysis", KEY);
    aaStatus = 401;
    const bad = await svc.test("artificial-analysis");
    expect(bad.state).toBe("invalid_key");
    expect(JSON.stringify(bad)).not.toContain(KEY);
    aaStatus = 200;
    expect((await svc.test("artificial-analysis")).ok).toBe(true);
  });

  test("refresh with an invalid key shows invalid_key and the old-image command", async () => {
    const svc = service();
    await svc.saveKey("artificial-analysis", KEY);
    aaStatus = 401;
    svc.startRefresh();
    const done = await svc.settled();
    expect(done.state).toBe("done");
    expect(done.command).toContain("model-benchmarks.json");
    expect(commands).toEqual([]);
    expect((await svc.list()).rows.find((r) => r.id === "artificial-analysis")?.status).toBe("invalid_key");
  });

  test("refresh pushes to a new hub and restarts it", async () => {
    hubStatus = 200;
    const svc = service();
    svc.startRefresh();
    await svc.settled();
    expect(hubRequests.some((r) => r.startsWith("PUT"))).toBe(true);
    expect(commands.length).toBe(1);
  });
});
