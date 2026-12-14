import { describe, expect, test } from "bun:test";
import { remoteHubUrl } from "./remote-hub-url";

const HUB = "http://127.0.0.1:6742";

describe("remoteHubUrl", () => {
  test("uses the registered address of the host and the hub port", () => {
    expect(remoteHubUrl("https://100.124.199.113:6725/", HUB)).toBe("http://100.124.199.113:6742");
  });

  test("a loopback registration has no remote address", () => {
    expect(remoteHubUrl("http://127.0.0.1:6724", HUB)).toBeNull();
    expect(remoteHubUrl("http://localhost:6724", HUB)).toBeNull();
  });

  test("an IPv6 host is bracketed", () => {
    expect(remoteHubUrl("https://[fd7a::1]:6725", HUB)).toBe("http://[fd7a::1]:6742");
  });

  test("bad input gives null", () => {
    expect(remoteHubUrl("not a url", HUB)).toBeNull();
    expect(remoteHubUrl("https://pc:1", "nope")).toBeNull();
  });
});
