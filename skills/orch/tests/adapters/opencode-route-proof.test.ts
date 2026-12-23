import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { routeProof, writeRouteProof } from "../../core/adapters/opencode-route-proof.ts";

const S = "ses_job1";
const ev = (sid: string, part: object, type = "tool_use") => JSON.stringify({ type, sessionID: sid, part });
const stdout = [ev(S, { type: "step-start" }, "step_start"), ev(S, { type: "tool", tool: "write", state: { status: "completed", output: "SECRET" } }), ev(S, { type: "text", text: "hi" }, "text")].join("\n");
// Synthetic, shaped after opencode source 81e887b packages/schema/src/session-message.ts:220 (Assistant) and :171 (Tool).
const msg = (_sid: string, p = "groq", m = "llama-x", type = "assistant") => ({ id: "msg_1", type, model: { id: m, providerID: p }, content: [{ type: "tool", id: "t1", name: "write", state: { status: "completed", input: {}, content: [{ type: "text", text: "SECRET" }] } }] });
const exp = (...messages: object[]) => ({ info: { id: S }, messages });

function home<T>(fn: (dir: string) => T): T {
  const h = mkdtempSync(join(tmpdir(), "orch-rp-"));
  const old = process.env.HARNESS_ORCH_HOME; process.env.HARNESS_ORCH_HOME = h;
  try { return fn(h); } finally { if (old === undefined) delete process.env.HARNESS_ORCH_HOME; else process.env.HARNESS_ORCH_HOME = old; rmSync(h, { recursive: true, force: true }); }
}

test("proof from served metadata, ignoring requested model", () => {
  expect(routeProof(stdout, exp(msg(S, "groq", "llama-x", "user"), msg(S)))).toEqual({ providerID: "groq", modelID: "llama-x", toolUseOk: true });
});
test("fail closed: mixed sessions, mixed models, missing ids, no events", () => {
  expect(routeProof(stdout + "\n" + ev("ses_other", {}), exp(msg(S)))).toBeNull();
  expect(routeProof(stdout, { info: { id: "ses_other" }, messages: [msg(S)] })).toBeNull();
  expect(routeProof(stdout, { messages: [msg(S)] })).toBeNull();
  expect(routeProof(stdout, { info: { id: S }, messages: [{ type: "assistant", model: { id: "x" } }] })).toBeNull();
  expect(routeProof(stdout, exp(msg(S), msg(S, "groq", "other")))).toBeNull();
  expect(routeProof(stdout, exp(msg(S, "", "x")))).toBeNull();
  expect(routeProof(stdout, exp())).toBeNull();
  expect(routeProof("noise", exp(msg(S)))).toBeNull();
});
test("tool failure gives toolUseOk false", () => {
  const m = msg(S); (m.content[0] as any).state.status = "error";
  expect(routeProof(ev(S, { type: "text" }, "text"), exp(m))?.toolUseOk).toBe(false);
});
test("writes only the three fields, only with ORCH_ROUTE_SANITY=1", () => home((h) => {
  const env = { ORCH_JOB_DIR: h } as Record<string, string>;
  expect(writeRouteProof(env, stdout, () => exp(msg(S)))).toBe(false);
  expect(existsSync(join(h, "route-proof.json"))).toBe(false);
  expect(writeRouteProof({ ...env, ORCH_ROUTE_SANITY: "1" }, stdout, () => exp(msg(S)))).toBe(true);
  const raw = readFileSync(join(h, "route-proof.json"), "utf8");
  expect(JSON.parse(raw)).toEqual({ providerID: "groq", modelID: "llama-x", toolUseOk: true });
  expect(raw).not.toContain("SECRET");
  expect(writeRouteProof({ ...env, ORCH_ROUTE_SANITY: "1" }, stdout, () => { throw new Error("x"); })).toBe(false);
}));
