import { describe, expect, test } from "bun:test";

import type { HostRegistration } from "../../shared/types/hosts";
import { isLanIp, isLinkLocalOrMetadataIp, isLoopbackIp, isTailscaleIp, validateHostTarget } from "./target-policy";

function host(url: string, allow_lan = false): HostRegistration {
  return { id: "remote", name: "Remote", url, token_file: "/secret", added_at: "2026-12-10T00:00:00Z", allow_lan };
}

describe("host target policy", () => {
  test("classifies Tailscale, LAN, loopback and metadata addresses", () => {
    expect(isTailscaleIp("100.64.0.1")).toBe(true);
    expect(isTailscaleIp("100.127.255.255")).toBe(true);
    expect(isTailscaleIp("fd7a:115c:a1e0::1")).toBe(true);
    expect(isLanIp("192.168.1.2")).toBe(true);
    expect(isLoopbackIp("127.0.0.1")).toBe(true);
    expect(isLoopbackIp("::1")).toBe(true);
    expect(isLinkLocalOrMetadataIp("169.254.169.254")).toBe(true);
  });

  test("blocks loopback, metadata, public and unapproved LAN literals", async () => {
    for (const address of ["127.0.0.1", "169.254.169.254", "8.8.8.8", "192.168.1.5"]) {
      await expect(validateHostTarget(host(`https://${address}`))).rejects.toThrow();
    }
  });

  test("allows Tailscale literals and explicit LAN", async () => {
    await expect(validateHostTarget(host("https://100.88.1.2"))).resolves.toBeInstanceOf(URL);
    await expect(validateHostTarget(host("https://192.168.1.5", true))).resolves.toBeInstanceOf(URL);
  });

  test("accepts MagicDNS names but blocks DNS results that resolve to private addresses", async () => {
    await expect(validateHostTarget(host("https://desk.example.ts.net"), new URL("https://desk.example.ts.net"), async () => [{ address: "10.0.0.5", family: 4 }])).rejects.toThrow();
    await expect(validateHostTarget(host("https://desk.example.ts.net", true), new URL("https://desk.example.ts.net"), async () => [{ address: "192.168.1.5", family: 4 }])).resolves.toBeInstanceOf(URL);
    await expect(validateHostTarget(host("https://localhost", true))).rejects.toThrow("loopback");
  });

  test("allows plain http only for the built-in sandbox host on 127.0.0.1:6743", async () => {
    const builtin = { ...host("http://127.0.0.1:6743"), id: "agent-sandbox", builtin: true };
    await expect(validateHostTarget(builtin)).resolves.toBeInstanceOf(URL);
    await expect(validateHostTarget(builtin, new URL("http://127.0.0.1:6743/api/profiles?x=1"))).resolves.toBeInstanceOf(URL);
  });

  test("denies http loopback for a user-added host, with or without allow_lan", async () => {
    await expect(validateHostTarget(host("http://127.0.0.1:6743"))).rejects.toThrow("https");
    await expect(validateHostTarget({ ...host("http://127.0.0.1:6743", true), id: "agent-sandbox" })).rejects.toThrow("https");
    await expect(validateHostTarget(host("https://127.0.0.1:6743", true))).rejects.toThrow("loopback");
  });

  test("denies the built-in host on any other port, address, scheme, id or credentials", async () => {
    const builtin = { ...host("http://127.0.0.1:6743"), id: "agent-sandbox", builtin: true };
    for (const url of ["http://127.0.0.1:6742", "http://127.0.0.1:80", "http://127.0.0.2:6743", "http://localhost:6743", "https://127.0.0.1:6743", "http://user:pw@127.0.0.1:6743", "http://10.0.0.5:6743"]) {
      await expect(validateHostTarget(builtin, new URL(url))).rejects.toThrow("built-in");
    }
    await expect(validateHostTarget({ ...builtin, url: "http://127.0.0.1:6742" })).rejects.toThrow("built-in");
    await expect(validateHostTarget({ ...builtin, id: "other" })).rejects.toThrow("built-in");
  });
});
