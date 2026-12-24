import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { opencodeUsage, opencodeText, opencodeErrorCategory } from "../../core/adapters/opencode-usage";
import { orch, seedHome, fakeBin, autoCleanup, tempDir } from "../helpers";
autoCleanup();

// Portable fake `opencode`: a bun script prints the events and records argv; a .cmd (Windows) or sh wrapper launches it.
function fakeOpencode(events: string, job: string): string {
  const dir = tempDir("orch-oc-bin-");
  const script = join(dir, "opencode-fake.ts");
  writeFileSync(script, `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(join(job, "argv"))}, process.argv.slice(2).join(" ") + "\\n");\nprocess.stdout.write(${JSON.stringify(events + "\n")});\n`);
  if (process.platform === "win32") writeFileSync(join(dir, "opencode.cmd"), `@echo off\r\nbun "${script}" %*\r\n`);
  else return fakeBin({ opencode: `exec bun "${script}" "$@"` });
  return dir;
}

const step = (id: string, tokens: unknown) => JSON.stringify({ type: "step_finish", sessionID: "ses_1", part: { id, messageID: "m1", type: "step-finish", cost: 0.5, tokens } });

test("sums steps, dedups repeats, skips non-JSON lines", () => {
  const out = [step("p1", { input: 1000, output: 50, cache: { read: 5, write: 2 } }), step("p1", { input: 1000, output: 50 }),
    step("p2", { input: 234, output: 6 }), "not json {"].join("\n");
  expect(opencodeUsage(out, "big-pickle")).toMatchObject({ usage_source: "provider", input_tokens: 1234, output_tokens: 56, cache_read_tokens: 5, cache_creation_tokens: 2, usd: 0, models: [{ model: "opencode/big-pickle" }] });
});
test("explicit zero is a provider measurement; no events is absent, not zero", () => {
  expect(opencodeUsage(step("p1", { input: 0, output: 0 }), "m")).toMatchObject({ usage_source: "provider", input_tokens: 0, output_tokens: 0 });
  const a = opencodeUsage("plain text\n", "m");
  expect(a).toEqual({ usage_source: "absent", models: [] });
});
test("text output keeps only text parts; plain output passes through", () => {
  expect(opencodeText(JSON.stringify({ type: "text", part: { text: "hi" } }) + "\n" + step("p", { input: 1, output: 1 }))).toBe("hi");
  expect(opencodeText("legacy\n")).toBe("legacy\n");
  const err = JSON.stringify({ type: "error", error: { message: "secret-sk-123" } });
  expect(opencodeText(err)).toBe("OpenCode reported an error (unknown).");
  expect(opencodeText(err + "\n" + JSON.stringify({ type: "text", part: { text: "ok" } }))).toBe("ok");
  expect(opencodeText('{"type":"error","error":"x"}')).toBe('{"type":"error","error":"x"}');
});

test("actual adapter with fake binary writes usage.json 1234/56 and prints human text", () => {
  const home = seedHome();
  const ev = [JSON.stringify({ type: "text", sessionID: "ses_1", part: { text: "done" } }), step("p1", { input: 1234, output: 56, cache: { read: 0, write: 0 } })].join("\n");
  const job = mkdtempSync(join(tmpdir(), "oc-usage-"));
  const sh = fakeOpencode(ev, job);
  const o = orch(home, { PATH: `${sh}${delimiter}${process.env.PATH}`, ORCH_JOB_DIR: job });
  const r = o("run", "opencode", "hello", "-m", "opencode/big-pickle");
  expect(r.out.trim()).toBe("done");
  const u = JSON.parse(readFileSync(join(job, "usage.json"), "utf8"));
  expect(u).toMatchObject({ usage_source: "provider", input_tokens: 1234, output_tokens: 56, models: [{ model: "opencode/big-pickle" }] });
  expect(readFileSync(join(job, "argv"), "utf8")).toContain("--format json");
  expect(existsSync(join(job, "usage.json"))).toBe(true);
}, 60000);

test("valid step plus invalid step is partial, never a provider total; unknown cost stays unknown", () => {
  const p = opencodeUsage([step("p1", { input: 10, output: 2 }), step("p2", { input: 5 })].join("\n"), "m") as any;
  expect(p.usage_source).toBe("absent");
  expect(p.input_tokens).toBeUndefined();
  expect(p.usd).toBeUndefined();
  expect(p).toEqual({ usage_source: "absent", models: [] });
  for (const bad of [{ input: -1, output: 1 }, { input: 1.5, output: 1 }, { input: 2 ** 60, output: 1 }, { input: 1, output: 1, cache: { read: -3 } }])
    expect((opencodeUsage([step("a", { input: 1, output: 1 }), step("b", bad)].join("\n"), "m") as any).usage_source).toBe("absent");
});
test("explicit estimated flag is kept; duplicates counted once; zero cost is basis unknown", () => {
  const ev = JSON.stringify({ type: "step_finish", part: { id: "e", messageID: "m", estimated: true, cost: 0, tokens: { input: 3, output: 4 } } });
  const u = opencodeUsage(ev + "\n" + ev, "m") as any;
  expect(u).toMatchObject({ usage_source: "estimate", input_tokens: 3, output_tokens: 4, usd: 0, cost_basis: "unknown" });
});
test("actual adapter: partial steps and JSON error lines keep human stdout, no payload in usage.json", () => {
  const home = seedHome();
  const ev = [JSON.stringify({ type: "text", sessionID: "ses_1", part: { text: "ok" } }), step("p1", { input: 7, output: 1 }), step("p2", { output: 1 }), JSON.stringify({ type: "error", error: { message: "SECRET-PAYLOAD" } })].join("\n");
  const job = mkdtempSync(join(tmpdir(), "oc-usage-"));
  const sh = fakeOpencode(ev, job);
  const r = orch(home, { PATH: `${sh}${delimiter}${process.env.PATH}`, ORCH_JOB_DIR: job })("run", "opencode", "hi", "-m", "opencode/x");
  expect(r.out.trim()).toBe("ok");
  const raw = readFileSync(join(job, "usage.json"), "utf8");
  expect(raw).not.toContain("SECRET-PAYLOAD");
  const u = JSON.parse(raw);
  expect(u.usage_source).toBe("absent");
  expect(u.input_tokens).toBeUndefined();
}, 60000);

import { test as _t, expect as _e } from "bun:test";
import { opencodeText as _ot } from "../../core/adapters/opencode-usage.ts";
_t("plain JSON that is not an OpenCode event stays intact", () => {
  const j = '{"decision":"allow","type":"x"}\n{"ok":true}\n';
  _e(_ot(j)).toBe(j);
});

test("error events emit a safe category, never the payload", () => {
  const e = (error: unknown) => opencodeText(JSON.stringify({ type: "error", error }));
  const cases: [unknown, string][] = [
    [{ name: "APIError", data: { statusCode: 429, message: "slow down sk-secret" } }, "rate-limit, HTTP 429"],
    [{ name: "APIError", data: { statusCode: 429, message: "You exceeded your current quota" } }, "quota, HTTP 429"],
    [{ name: "APIError", data: { statusCode: 402 } }, "quota, HTTP 402"],
    [{ name: "ProviderAuthError", data: { message: "bad key sk-1" } }, "auth"],
    [{ name: "APIError", data: { statusCode: 401 } }, "auth, HTTP 401"],
    [{ name: "APIError", data: { statusCode: 404, message: "model foo not found" } }, "model-not-found, HTTP 404"],
    [{ name: "UnknownError", data: { message: "Model not found: x/y" } }, "model-not-found"],
    [{ name: "ContextOverflowError", data: {} }, "context-length"],
    [{ name: "APIError", data: { statusCode: 400, message: "maximum context length exceeded" } }, "context-length, HTTP 400"],
    [{ name: "APIError", data: { statusCode: 503, message: "overloaded" } }, "server, HTTP 5xx"],
    [{ message: "rate limit reached" }, "rate-limit"],
    [{ message: "secret-sk-123" }, "unknown"],
    [{ name: "APIError", data: { statusCode: 418, message: "teapot sk-9" } }, "unknown, HTTP 418"],
  ];
  for (const [err, cat] of cases) {
    const out = e(err);
    expect(out).toBe(`OpenCode reported an error (${cat}).`);
    expect(out).not.toMatch(/sk-|secret|teapot|overloaded/);
    expect(out.startsWith("OpenCode reported an error")).toBe(true);
  }
  expect(opencodeErrorCategory(null)).toBe("unknown");
});
