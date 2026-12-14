import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HostConflictError, HostNotFoundError, HostRegistry, HostValidationError } from "./hosts.ts";

const homes: string[] = [];

function home(): string {
  const path = mkdtempSync(join(tmpdir(), "orch-hosts-"));
  homes.push(path);
  return path;
}

afterEach(() => {
  for (const path of homes.splice(0)) {
    Bun.spawnSync(["chmod", "-R", "u+rwX", path]);
    Bun.spawnSync(["trash", path]);
  }
});

describe("HostRegistry", () => {
  test("stores metadata separately from a 0600 token file", () => {
    const dir = home();
    const registry = new HostRegistry(dir);
    const host = registry.add({ id: "desk", name: "Desk", url: "https://desk.example.ts.net:8443", token: "remote-secret" }, new Date("2026-12-10T00:00:00Z"));

    expect(host).toMatchObject({ id: "desk", name: "Desk", added_at: "2026-12-10T00:00:00.000Z", allow_lan: false });
    expect(readFileSync(join(dir, "hosts.json"), "utf8")).not.toContain("remote-secret");
    expect(readFileSync(host.token_file, "utf8")).toBe("remote-secret\n");
    expect(statSync(host.token_file).mode & 0o777).toBe(0o600);
    expect(statSync(join(dir, "hosts.json")).mode & 0o777).toBe(0o600);
    expect(registry.list()).toEqual([host]);
    expect(registry.token("desk")).toBe("remote-secret");
  });

  test("rejects duplicate ids and insecure urls", () => {
    const registry = new HostRegistry(home());
    registry.add({ id: "desk", name: "Desk", url: "https://desk.example.ts.net", token: "secret" });

    expect(() => registry.add({ id: "desk", name: "Other", url: "https://other.example.ts.net", token: "other" })).toThrow(HostConflictError);
    expect(() => registry.add({ id: "local", name: "Local", url: "http://127.0.0.1", token: "secret" })).toThrow(HostValidationError);
    expect(() => registry.add({ id: "bad!", name: "Bad", url: "https://bad.example.ts.net", token: "secret" })).toThrow(HostValidationError);
  });

  test("remove deletes the token file", () => {
    const dir = home();
    const registry = new HostRegistry(dir);
    const host = registry.add({ id: "desk", name: "Desk", url: "https://desk.example.ts.net", token: "secret" });
    registry.remove("desk");

    expect(registry.list()).toEqual([]);
    expect(Bun.file(host.token_file).exists()).resolves.toBe(false);
    expect(() => registry.get("desk")).toThrow(HostNotFoundError);
  });

  test("token reads restore 0600 mode", () => {
    const registry = new HostRegistry(home());
    const host = registry.add({ id: "desk", name: "Desk", url: "https://desk.example.ts.net", token: "secret" });
    chmodSync(host.token_file, 0o644);

    expect(registry.token("desk")).toBe("secret");
    expect(statSync(host.token_file).mode & 0o777).toBe(0o600);
  });

  test("rejects token paths changed outside the host directory", () => {
    const registry = new HostRegistry(home());
    registry.add({ id: "desk", name: "Desk", url: "https://desk.example.ts.net", token: "secret" });
    const path = registry.list()[0]!.token_file;
    const registryPath = join(path, "..", "..", "hosts.json");
    const document = JSON.parse(readFileSync(registryPath, "utf8"));
    document.hosts[0].token_file = "/etc/passwd";
    Bun.write(registryPath, JSON.stringify(document));

    expect(() => registry.token("desk")).toThrow("token path");
  });
});

describe("reserved built-in host ids", () => {
  test("a user cannot register the Agent Sandbox ids", () => {
    const registry = new HostRegistry(mkdtempSync(join(tmpdir(), "orch-hosts-")));
    for (const id of ["agent-sandbox", "win--agent-sandbox"]) {
      expect(() => registry.add({ id, name: "X", url: "https://100.88.1.2", token: "t" })).toThrow("reserved");
    }
  });
});
