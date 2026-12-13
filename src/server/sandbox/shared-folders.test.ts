import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { startTestServer } from "../test-support/test-server";
import { cliScript, SharedFoldersService } from "./shared-folders";

const FAKE_CLI = `
const [command, flag, value] = process.argv.slice(2);
const entry = flag === "--json" ? JSON.parse(value) : undefined;
if (command === "list") {
  console.log(JSON.stringify({ allowedRoots: ["/r"], strategy: "copy", maxMiB: 256, folders: [] }));
} else if (command === "boom") {
  process.exit(2);
} else if (entry?.hostPath?.startsWith("/denied")) {
  console.log(JSON.stringify({ ok: false, reasons: [{ code: "denied", message: "hostPath is on the deny list" }], warnings: [] }));
  process.exitCode = 1;
} else if (command === "remove") {
  console.log(JSON.stringify({ ok: true, reasons: [] }));
} else {
  console.log(JSON.stringify({ ok: true, reasons: [], warnings: ["size is close to the cap"], bytes: 5, files: 1 }));
}
`;

const original = process.env.ORCH_SHARED_FOLDERS_CLI;
let srv: ReturnType<typeof startTestServer>;

beforeAll(() => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "orch-sf-"));
  const script = path.join(dir, "cli.ts");
  writeFileSync(script, FAKE_CLI);
  process.env.ORCH_SHARED_FOLDERS_CLI = script;
  srv = startTestServer({ sandboxAccess: { visible: async () => true, owner: async () => true } });
});

afterAll(() => {
  srv.stop();
  if (original === undefined) delete process.env.ORCH_SHARED_FOLDERS_CLI;
  else process.env.ORCH_SHARED_FOLDERS_CLI = original;
});

const entry = (hostPath: string) => ({ name: "skills", hostPath, mountPath: "/skills", readOnly: true, purpose: "my skills" });
const post = (route: string, body: unknown): Promise<Response> =>
  srv.api(route, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

describe("/api/sandbox/shared-folders", () => {
  test("lists", async () => {
    const res = await srv.api("/api/sandbox/shared-folders");
    expect(res.status).toBe(200);
    expect((await res.json()).allowedRoots).toEqual(["/r"]);
  });

  test("adds a valid folder and returns warnings", async () => {
    const res = await post("/api/sandbox/shared-folders", entry("/ok"));
    expect(res.status).toBe(201);
    expect((await res.json()).warnings).toEqual(["size is close to the cap"]);
  });

  test("answers 422 with every reason for a rejected folder", async () => {
    const res = await post("/api/sandbox/shared-folders/validate", entry("/denied/x"));
    expect(res.status).toBe(422);
    expect((await res.json()).reasons[0].message).toBe("hostPath is on the deny list");
  });

  test("refuses a writable folder and a bad name before the CLI runs", async () => {
    expect((await post("/api/sandbox/shared-folders", { ...entry("/ok"), readOnly: false })).status).toBe(400);
    expect((await post("/api/sandbox/shared-folders", { ...entry("/ok"), name: "../x" })).status).toBe(400);
  });

  test("removes by name", async () => {
    const res = await srv.api("/api/sandbox/shared-folders/skills", { method: "DELETE" });
    expect(res.status).toBe(200);
  });
});

describe("SharedFoldersService", () => {
  test("a CLI crash becomes 502 with the last stderr line", async () => {
    const service = new SharedFoldersService(async () => ({ exitCode: 2, stdout: "", stderr: "a\nusage: bad" }));
    const reply = await service.list();
    expect(reply.status).toBe(502);
    expect(JSON.stringify(reply.body)).toContain("usage: bad");
  });

  test("a CLI that cannot start becomes 502", async () => {
    const service = new SharedFoldersService(async () => {
      throw new Error("ENOENT");
    });
    expect((await service.list()).status).toBe(502);
  });

  test("the script path defaults to the stable clone", () => {
    expect(cliScript({})).toBe(path.join(os.homedir(), ".agent-sandbox", "repo", "scripts", "shared-folders.ts"));
  });

  test("the script path honours the overrides", () => {
    expect(cliScript({ ORCH_SHARED_FOLDERS_CLI: "/x/cli.ts" })).toBe("/x/cli.ts");
    expect(cliScript({ AGENT_SANDBOX_DIR: "/a" })).toBe(path.join("/a", "scripts", "shared-folders.ts"));
  });
});
