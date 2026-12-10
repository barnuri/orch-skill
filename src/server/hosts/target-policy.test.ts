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
});
