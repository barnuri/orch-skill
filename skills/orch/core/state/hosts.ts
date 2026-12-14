import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { isSandboxHostId } from "../../../../src/shared/sandbox-host.ts";
import type { HostInput, HostRegistration } from "../../../../src/shared/types/hosts.ts";

const HOST_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const FINGERPRINT_RE = /^(?:[0-9A-Fa-f]{2}:){31}[0-9A-Fa-f]{2}$/;

export class HostConflictError extends Error {}
export class HostNotFoundError extends Error {}
export class HostStorageError extends Error {}
export class HostValidationError extends Error {}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validateRegistration(value: unknown): HostRegistration {
  if (!isObject(value)) {
    throw new HostValidationError("host must be an object");
  }
  const keys = Object.keys(value).sort();
  const optional = value.tls_fingerprint === undefined ? [] : ["tls_fingerprint"];
  const expected = ["added_at", "allow_lan", "id", "name", "token_file", "url", ...optional].sort();
  if (JSON.stringify(keys) !== JSON.stringify(expected)) {
    throw new HostValidationError("host contains unexpected or missing fields");
  }
  if (typeof value.id !== "string" || !HOST_ID_RE.test(value.id)) {
    throw new HostValidationError("id is invalid");
  }
  if (typeof value.name !== "string" || value.name.trim().length === 0 || value.name.length > 200) {
    throw new HostValidationError("name is invalid");
  }
  if (typeof value.url !== "string") {
    throw new HostValidationError("url is invalid");
  }
  const url = validateUrl(value.url);
  if (typeof value.token_file !== "string" || value.token_file.length === 0 || value.token_file.length > 500) {
    throw new HostValidationError("token_file is invalid");
  }
  if (typeof value.added_at !== "string" || Number.isNaN(Date.parse(value.added_at))) {
    throw new HostValidationError("added_at is invalid");
  }
  if (typeof value.allow_lan !== "boolean") {
    throw new HostValidationError("allow_lan is invalid");
  }
  if (value.tls_fingerprint !== undefined && (typeof value.tls_fingerprint !== "string" || !FINGERPRINT_RE.test(value.tls_fingerprint))) {
    throw new HostValidationError("tls_fingerprint is invalid");
  }
  return {
    id: value.id,
    name: value.name.trim(),
    url,
    token_file: value.token_file,
    added_at: value.added_at,
    allow_lan: value.allow_lan,
    ...(value.tls_fingerprint === undefined ? {} : { tls_fingerprint: value.tls_fingerprint }),
  };
}

function validateUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new HostValidationError("url is invalid");
  }
  if (url.protocol !== "https:") {
    throw new HostValidationError("url must use https");
  }
  if (url.username !== "" || url.password !== "") {
    throw new HostValidationError("url must not contain credentials");
  }
  if (url.hash !== "") {
    throw new HostValidationError("url must not contain a fragment");
  }
  return url.toString();
}

function atomicWrite(path: string, content: string, mode: number): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.tmp-${process.pid}`;
  writeFileSync(temporary, content, { mode });
  chmodSync(temporary, mode);
  renameSync(temporary, path);
  chmodSync(path, mode);
}

export class HostRegistry {
  private readonly registryPath: string;
  private readonly tokensPath: string;

  constructor(private readonly home: string) {
    this.registryPath = join(home, "hosts.json");
    this.tokensPath = join(home, "hosts");
  }

  list(): HostRegistration[] {
    return this.read().map((host) => ({ ...host }));
  }

  get(id: string): HostRegistration {
    const host = this.read().find((candidate) => candidate.id === id);
    if (host === undefined) {
      throw new HostNotFoundError(`host ${id} not found`);
    }
    return { ...host };
  }

  add(input: HostInput, now = new Date()): HostRegistration {
    const id = input.id ?? this.idFromUrl(input.url);
    if (!HOST_ID_RE.test(id)) {
      throw new HostValidationError("id must contain 1-100 letters, numbers, dots, underscores, or hyphens");
    }
    if (isSandboxHostId(id)) {
      throw new HostValidationError("this id is reserved for the built-in Agent Sandbox host");
    }
    if (input.name.trim().length === 0) {
      throw new HostValidationError("name must not be empty");
    }
    if (input.token.length === 0) {
      throw new HostValidationError("token must not be empty");
    }
    const tokenPath = this.tokenPath(id);
    const host = validateRegistration({
      id,
      name: input.name.trim(),
      url: validateUrl(input.url),
      token_file: tokenPath,
      added_at: now.toISOString(),
      allow_lan: input.allow_lan ?? false,
      ...(input.tls_fingerprint === undefined ? {} : { tls_fingerprint: input.tls_fingerprint.toUpperCase() }),
    });
    const hosts = this.read();
    if (hosts.some((candidate) => candidate.id === id)) {
      throw new HostConflictError(`host ${id} already exists`);
    }
    atomicWrite(tokenPath, `${input.token.trim()}\n`, 0o600);
    try {
      this.write([...hosts, host]);
    } catch (err: unknown) {
      unlinkSync(tokenPath);
      throw err;
    }
    return { ...host };
  }

  remove(id: string): void {
    const hosts = this.read();
    if (!hosts.some((host) => host.id === id)) {
      throw new HostNotFoundError(`host ${id} not found`);
    }
    const removed = hosts.find((host) => host.id === id);
    this.write(hosts.filter((host) => host.id !== id));
    if (removed !== undefined && existsSync(removed.token_file)) {
      unlinkSync(removed.token_file);
    }
  }

  token(id: string): string {
    const host = this.get(id);
    if (host.token_file !== this.tokenPath(id)) {
      throw new HostStorageError(`token path for host ${id} is invalid`);
    }
    try {
      const token = readFileSync(host.token_file, "utf8").trim();
      if (token.length === 0) {
        throw new Error("empty token file");
      }
      chmodSync(host.token_file, 0o600);
      return token;
    } catch (err: unknown) {
      const detail = err instanceof Error ? err.message : "token read failed";
      throw new HostStorageError(`could not read token for host ${id}: ${detail}`);
    }
  }

  private read(): HostRegistration[] {
    if (!existsSync(this.registryPath)) {
      return [];
    }
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.registryPath, "utf8"));
      if (!isObject(parsed) || parsed.version !== 1 || !Array.isArray(parsed.hosts) || Object.keys(parsed).sort().join(",") !== "hosts,version") {
        throw new HostStorageError("invalid registry document");
      }
      return parsed.hosts.map(validateRegistration);
    } catch (err: unknown) {
      if (err instanceof HostStorageError) {
        throw err;
      }
      const detail = err instanceof Error ? err.message : "invalid JSON";
      throw new HostStorageError(`invalid host registry: ${detail}`);
    }
  }

  private write(hosts: HostRegistration[]): void {
    atomicWrite(this.registryPath, `${JSON.stringify({ version: 1, hosts }, null, 2)}\n`, 0o600);
  }

  private tokenPath(id: string): string {
    return join(this.tokensPath, `${id}.token`);
  }

  private idFromUrl(value: string): string {
    const url = new URL(validateUrl(value));
    return url.hostname.toLowerCase().replace(/[^A-Za-z0-9._-]+/g, "-");
  }
}
