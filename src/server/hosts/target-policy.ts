import { isIP } from "node:net";
import { lookup } from "node:dns/promises";

import { SANDBOX_HOST_ID, SANDBOX_HOST_PORT } from "../../shared/sandbox-host";
import type { HostRegistration } from "../../shared/types/hosts";

export class HostTargetError extends Error {}

function ipv4Bytes(address: string): number[] | null {
  const parts = address.split(".");
  if (parts.length !== 4 || parts.some((part) => !/^\d{1,3}$/.test(part))) return null;
  const values = parts.map(Number);
  return values.some((value) => value > 255) ? null : values;
}

function ipv4In(address: string, network: readonly [number, number, number, number], prefix: number): boolean {
  const values = ipv4Bytes(address);
  if (values === null) return false;
  let remaining = prefix;
  for (let index = 0; index < 4; index++) {
    const bits = Math.min(8, Math.max(0, remaining));
    const mask = bits === 0 ? 0 : 0xff << (8 - bits);
    if ((values[index]! & mask) !== (network[index]! & mask)) return false;
    remaining -= bits;
  }
  return true;
}

function expandedIpv6Parts(address: string): number[] | null {
  const normalized = address.toLowerCase().replace(/^\[|\]$/g, "");
  if (normalized.includes(".")) return null;
  const halves = normalized.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] === "" ? [] : halves[0]!.split(":");
  const right = halves.length === 2 && halves[1] !== "" ? halves[1]!.split(":") : [];
  const zeros = 8 - left.length - right.length;
  if (zeros < 0 || (halves.length === 1 && zeros !== 0)) return null;
  const values = [...left, ...Array.from({ length: zeros }, () => "0"), ...right].map((part) => {
    if (!/^[0-9a-f]{1,4}$/.test(part)) return Number.NaN;
    return Number.parseInt(part, 16);
  });
  return values.some(Number.isNaN) || values.length !== 8 ? null : values;
}

function ipv6In(address: string, network: string, prefix: number): boolean {
  const value = expandedIpv6Parts(address);
  const base = expandedIpv6Parts(network);
  if (value === null || base === null) return false;
  let remaining = prefix;
  for (let index = 0; index < 8; index++) {
    const bits = Math.min(16, Math.max(0, remaining));
    const mask = bits === 0 ? 0 : 0xffff << (16 - bits);
    if ((value[index]! & mask) !== (base[index]! & mask)) return false;
    remaining -= bits;
  }
  return true;
}

export function isTailscaleIp(address: string): boolean {
  return ipv4In(address, [100, 64, 0, 0], 10) || ipv6In(address, "fd7a:115c:a1e0::", 48);
}

export function isLoopbackIp(address: string): boolean {
  return address === "::1" || ipv4In(address, [127, 0, 0, 0], 8);
}

export function isLinkLocalOrMetadataIp(address: string): boolean {
  if (ipv4In(address, [169, 254, 0, 0], 16) || ipv6In(address, "fe80::", 10)) return true;
  return address === "169.254.169.254" || address === "169.254.170.2" || address === "100.100.100.200" || address === "168.63.129.16";
}

export function isLanIp(address: string): boolean {
  return ipv4In(address, [10, 0, 0, 0], 8)
    || ipv4In(address, [172, 16, 0, 0], 12)
    || ipv4In(address, [192, 168, 0, 0], 16)
    || ipv6In(address, "fc00::", 7);
}

function checkAddress(host: HostRegistration, address: string): void {
  if (isIP(address) === 0) throw new HostTargetError("target DNS result is not an IP address");
  if (isLoopbackIp(address)) throw new HostTargetError("loopback targets are blocked");
  if (isLinkLocalOrMetadataIp(address)) throw new HostTargetError("link-local and metadata targets are blocked");
  if (isTailscaleIp(address)) return;
  if (!host.allow_lan) throw new HostTargetError("target address is not a Tailscale address; set allow_lan to use LAN targets");
  if (!isLanIp(address)) throw new HostTargetError("target address is not a permitted LAN address");
}

/** The only plain-http target: loopback, on the port of the sandbox orch port-forward. Tests may move the port. */
export function builtinSandboxOrigin(): string {
  const testPort = process.env.NODE_ENV === "test" ? Number(process.env.ORCH_HOST_TEST_BUILTIN_PORT ?? "") : Number.NaN;
  return `http://127.0.0.1:${Number.isInteger(testPort) && testPort > 0 ? testPort : SANDBOX_HOST_PORT}`;
}

/** A built-in host may use http, but only for exactly the sandbox orch address and port. A user-added host never gets here. */
function checkBuiltinTarget(host: HostRegistration, now: URL): URL {
  const origin = builtinSandboxOrigin();
  if (host.id !== SANDBOX_HOST_ID || new URL(host.url).origin !== origin || now.origin !== origin || now.username !== "" || now.password !== "") {
    throw new HostTargetError(`the built-in host may only use ${origin}`);
  }
  return now;
}

export async function validateHostTarget(
  host: HostRegistration,
  now = new URL(host.url),
  resolve = (name: string) => lookup(name, { all: true }),
): Promise<URL> {
  if (host.builtin === true) return checkBuiltinTarget(host, now);
  if (host.allow_lan && process.env.ORCH_HOST_TEST_ALLOW_LOOPBACK === "1" && isLoopbackIp(now.hostname.replace(/^\[|\]$/g, ""))) {
    return now;
  }
  if (now.protocol !== "https:") throw new HostTargetError("target url must use https");
  if (now.username !== "" || now.password !== "") throw new HostTargetError("target url must not contain credentials");
  const hostname = now.hostname.replace(/^\[|\]$/g, "");
  if (isIP(hostname) === 0 && !hostname.endsWith(".ts.net") && !host.allow_lan) {
    throw new HostTargetError("target hostname must be a Tailscale MagicDNS name or an allowed IP address");
  }
  let addresses: { address: string }[];
  try {
    addresses = isIP(hostname) === 0 ? await resolve(hostname) : [{ address: hostname }];
  } catch (error: unknown) {
    throw new HostTargetError(`target hostname could not be resolved: ${error instanceof Error ? error.message : "DNS lookup failed"}`);
  }
  if (addresses.length === 0) throw new HostTargetError("target hostname has no DNS addresses");
  for (const { address } of addresses) checkAddress(host, address);
  return now;
}
