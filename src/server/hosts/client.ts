import { isIP } from "node:net";
import { connect, type PeerCertificate } from "node:tls";
import type { HostTestResult } from "../../shared/types/hosts";
import type { HostRegistry } from "../../../skills/orch/core/state/hosts.ts";
import { HostTargetError, validateHostTarget } from "./target-policy";

export const HOST_REQUEST_TIMEOUT_MS = 15_000;
export const HOST_PROBE_TIMEOUT_MS = 8_000;
export const MAX_REMOTE_REQUEST_BYTES = 32 * 1024 * 1024;
export const MAX_REMOTE_RESPONSE_BYTES = 32 * 1024 * 1024;

export class RemoteResponseTooLargeError extends Error {}
export class RemoteTlsFingerprintError extends Error {}

const STRIP_REQUEST_HEADERS = new Set([
  "authorization", "cookie", "host", "connection", "proxy-authorization", "proxy-authenticate",
  "te", "trailer", "transfer-encoding", "upgrade", "keep-alive",
]);
const STRIP_RESPONSE_HEADERS = new Set([
  "connection", "set-cookie", "proxy-authenticate", "proxy-authorization", "trailer", "content-encoding", "content-length",
  "transfer-encoding", "upgrade", "keep-alive",
]);

function safeHeaders(source: Headers, strip: ReadonlySet<string>): Headers {
  const target = new Headers();
  for (const [name, value] of source) {
    if (!strip.has(name.toLowerCase())) target.append(name, value);
  }
  return target;
}

function withSizeLimit(stream: ReadableStream<Uint8Array> | null, limit: number): ReadableStream<Uint8Array> | null {
  if (stream === null) return null;
  const reader = stream.getReader();
  let total = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await reader.read();
        if (next.done) {
          controller.close();
          return;
        }
        total += next.value.byteLength;
        if (total > limit) {
          await reader.cancel("remote response too large");
          controller.error(new RemoteResponseTooLargeError(`remote response exceeds ${limit} bytes`));
          return;
        }
        controller.enqueue(next.value);
      } catch (error: unknown) {
        controller.error(error);
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
}

async function requestBody(req: Request): Promise<Uint8Array | null> {
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > MAX_REMOTE_REQUEST_BYTES) {
    throw new RemoteResponseTooLargeError(`remote request exceeds ${MAX_REMOTE_REQUEST_BYTES} bytes`);
  }
  if (req.body === null) return null;
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const next = await reader.read();
    if (next.done) break;
    total += next.value.byteLength;
    if (total > MAX_REMOTE_REQUEST_BYTES) {
      await reader.cancel("remote request too large");
      throw new RemoteResponseTooLargeError(`remote request exceeds ${MAX_REMOTE_REQUEST_BYTES} bytes`);
    }
    chunks.push(next.value);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

function verifyPinnedCertificate(url: URL, expected: string | undefined): Promise<void> {
  if (expected === undefined) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const hostname = url.hostname.replace(/^\[|\]$/g, "");
    const socket = connect({
      host: hostname,
      port: Number(url.port || "443"),
      ...(isIP(hostname) === 0 ? { servername: hostname } : {}),
      rejectUnauthorized: false,
    });
    socket.setTimeout(HOST_PROBE_TIMEOUT_MS, () => socket.destroy(new RemoteTlsFingerprintError("remote TLS pin check timed out")));
    socket.once("secureConnect", () => {
      const certificate = socket.getPeerCertificate(true) as PeerCertificate;
      const actual = certificate.fingerprint256?.toUpperCase();
      socket.end();
      if (actual === expected.toUpperCase()) {
        resolve();
        return;
      }
      reject(new RemoteTlsFingerprintError("remote TLS certificate fingerprint did not match"));
    });
    socket.once("error", () => reject(new RemoteTlsFingerprintError("remote TLS pin check failed")));
  });
}

function tlsOptions(fingerprint: string | undefined): BunFetchRequestInit["tls"] {
  return fingerprint === undefined ? undefined : { rejectUnauthorized: false };
}

export async function proxyHostRequest(registry: HostRegistry, hostId: string, incoming: Request): Promise<Response> {
  const host = registry.get(hostId);
  const base = await validateHostTarget(host);
  const incomingUrl = new URL(incoming.url);
  const prefix = `/api/remote/${encodeURIComponent(hostId)}/`;
  const suffix = incomingUrl.pathname.startsWith(prefix) ? `/${incomingUrl.pathname.slice(prefix.length)}` : "/";
  const target = new URL(`${suffix || "/"}${incomingUrl.search}`, base);
  await validateHostTarget(host, target);
  if (target.origin !== base.origin) throw new HostTargetError("remote target origin changed");
  const headers = safeHeaders(incoming.headers, STRIP_REQUEST_HEADERS);
  headers.set("Authorization", `Bearer ${registry.token(hostId)}`);
  const body = incoming.method === "GET" || incoming.method === "HEAD" ? undefined : await requestBody(incoming);
  await verifyPinnedCertificate(target, host.tls_fingerprint);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), HOST_REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(target, {
      method: incoming.method,
      headers,
      body,
      duplex: body === undefined ? undefined : "half",
      redirect: "manual",
      signal: controller.signal,
      tls: tlsOptions(host.tls_fingerprint),
    } as RequestInit);
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel("redirects are disabled");
      throw new HostTargetError("remote redirects are blocked");
    }
    const declared = Number(response.headers.get("content-length") ?? "0");
    if (Number.isFinite(declared) && declared > MAX_REMOTE_RESPONSE_BYTES) {
      await response.body?.cancel("remote response too large");
      throw new RemoteResponseTooLargeError(`remote response exceeds ${MAX_REMOTE_RESPONSE_BYTES} bytes`);
    }
    const responseHeaders = safeHeaders(response.headers, STRIP_RESPONSE_HEADERS);
    responseHeaders.set("Cache-Control", "no-store");
    return new Response(withSizeLimit(response.body, MAX_REMOTE_RESPONSE_BYTES), {
      status: response.status,
      statusText: response.statusText,
      headers: responseHeaders,
    });
  } finally {
    clearTimeout(timeout);
  }
}

export async function probeHost(registry: HostRegistry, hostId: string): Promise<HostTestResult> {
  const start = Date.now();
  const host = registry.get(hostId);
  let status: number | null = null;
  try {
    const base = await validateHostTarget(host);
    const target = new URL("/api/health", base);
    await verifyPinnedCertificate(target, host.tls_fingerprint);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), HOST_PROBE_TIMEOUT_MS);
    try {
      const response = await fetch(target, {
        headers: { Authorization: `Bearer ${registry.token(hostId)}` },
        redirect: "manual",
        signal: controller.signal,
        tls: tlsOptions(host.tls_fingerprint),
      } as RequestInit);
      status = response.status;
      if (response.status >= 300 && response.status < 400) throw new HostTargetError("remote redirects are blocked");
      const text = await new Response(withSizeLimit(response.body, 1024 * 1024)).text();
      let version: string | null = null;
      try {
        const body = JSON.parse(text) as Record<string, unknown>;
        version = typeof body.version === "string" ? body.version : typeof body.bun_version === "string" ? body.bun_version : null;
      } catch {
        version = null;
      }
      return {
        id: hostId,
        status: response.ok ? "ok" : "error",
        http_status: status,
        latency_ms: Date.now() - start,
        remote_version: version,
        message: response.ok ? "remote orch server is healthy" : `remote orch server returned HTTP ${status}`,
      };
    } finally {
      clearTimeout(timeout);
    }
  } catch (error: unknown) {
    return {
      id: hostId,
      status: "error",
      http_status: status,
      latency_ms: Date.now() - start,
      remote_version: null,
      message: error instanceof HostTargetError || error instanceof RemoteTlsFingerprintError
        ? error.message
        : error instanceof RemoteResponseTooLargeError
          ? "remote response is too large"
          : "remote host probe failed",
    };
  }
}
