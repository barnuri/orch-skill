import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { WindowsMinikubeKey } from "./windows-minikube-key";

function home(withKey: boolean): string {
  const dir = mkdtempSync(join(tmpdir(), "mk-"));
  if (withKey) {
    mkdirSync(join(dir, ".minikube", "machines", "minikube"), { recursive: true });
    writeFileSync(join(dir, ".minikube", "machines", "minikube", "id_rsa"), "key");
  }
  return dir;
}

describe("WindowsMinikubeKey", () => {
  test("names the icacls fix when the key exists and cannot be read on Windows", () => {
    const key = new WindowsMinikubeKey(home(true), "win32", () => false);
    expect(key.problem()).toContain("Access is denied");
    expect(key.problem()).toContain('icacls "');
    expect(key.problem()).toContain('/grant "*S-1-5-18:(R)"');
  });
  test("no problem when the key is readable", () => {
    expect(new WindowsMinikubeKey(home(true), "win32", () => true).problem()).toBeNull();
  });
  test("no problem when there is no key yet", () => {
    expect(new WindowsMinikubeKey(home(false), "win32", () => false).problem()).toBeNull();
  });
  test("no problem on macOS and Linux", () => {
    expect(new WindowsMinikubeKey(home(true), "darwin", () => false).problem()).toBeNull();
  });
});
