import { describe, expect, test } from "bun:test";
import { buildServiceEnv, buildServiceXml, xmlEscape, workerImageOf } from "./winsw.ts";

const base = {
  id: "orch",
  bun: "C:\\bun\\bun.exe",
  dispatch: "C:\\orch\\skills\\orch\\scripts\\dispatch.ts",
  workingDirectory: "C:\\orch\\skills\\orch",
  logDirectory: "C:\\ProgramData\\orch\\logs",
  env: { HARNESS_ORCH_HOME: "C:\\Users\\a\\.harness-orch" },
};

describe("winsw service xml", () => {
  test("runs bun dispatch.ts serve with restart policy and the orch home", () => {
    const xml = buildServiceXml(base);
    expect(xml).toContain("<executable>C:\\bun\\bun.exe</executable>");
    expect(xml).toContain('<arguments>"C:\\orch\\skills\\orch\\scripts\\dispatch.ts" serve</arguments>');
    expect(xml).toContain('<env name="HARNESS_ORCH_HOME" value="C:\\Users\\a\\.harness-orch"/>');
    expect(xml).toContain('<onfailure action="restart" delay="10 sec"/>');
    expect(xml).not.toContain("<serviceaccount>");
  });

  test("an account block carries the password only when given one", () => {
    const account = { domain: "PC", user: "me" };
    expect(buildServiceXml({ ...base, account })).not.toContain("<password>");
    expect(buildServiceXml({ ...base, account: { ...account, password: "p&w" } })).toContain("<password>p&amp;w</password>");
  });

  test("xml special characters are escaped", () => {
    expect(xmlEscape(`a&b<c>"d`)).toBe("a&amp;b&lt;c&gt;&quot;d");
  });

  test("service env keeps the user profile, drops fnm shims and puts bun first", () => {
    const env = buildServiceEnv({ USERPROFILE: "C:\\u", PATH: "C:\\x;C:\\fnm_multishells\\1;C:\\x" }, "C:\\h", "C:\\bun\\bun.exe");
    expect(env["HOME"]).toBe("C:\\u");
    expect(env["HARNESS_ORCH_HOME"]).toBe("C:\\h");
    expect(env["PATH"]?.split(";")[0]).toBe("C:\\bun");
    expect(env["PATH"]).not.toContain("fnm_multishells");
  });

  test("gives the service the llm-hub url profiles reference, the shell value winning", () => {
    const bun = "C:\\\\bun\\\\bun.exe";
    expect(buildServiceEnv({ USERPROFILE: "C:\\\\u" }, "C:\\\\h", bun)["ORCH_HARNESS_LOGINS_CLAIM"]).toBe("agent-sandbox-harness-logins");
    expect(buildServiceEnv({ USERPROFILE: "C:\\\\u" }, "C:\\\\h", bun)["LLM_HUB_URL"]).toBe("http://127.0.0.1:8888");
    expect(buildServiceEnv({ USERPROFILE: "C:\\\\u", LLM_HUB_URL: "http://hub:1" }, "C:\\\\h", bun)["LLM_HUB_URL"]).toBe("http://hub:1");
  });
});

describe("winsw worker image", () => {
  test("reads WORKER_IMAGE from the dispatcher deployment", () => {
    const list = { items: [{ metadata: { name: "agent-sandbox-dispatcher" }, spec: { template: { spec: { containers: [{ name: "dispatcher", env: [{ name: "WORKER_IMAGE", value: "w:sha-1" }] }] } } } }] };
    expect(workerImageOf(list)).toBe("w:sha-1");
    expect(workerImageOf({})).toBe("");
  });
  test("an explicit ORCH_WORKER_IMAGE wins", () => {
    expect(buildServiceEnv({ ORCH_WORKER_IMAGE: "x:1" }, "h", "b")["ORCH_WORKER_IMAGE"]).toBe("x:1");
  });
});
