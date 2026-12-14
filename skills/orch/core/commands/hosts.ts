import { orchHome } from "../state/home.ts";
import { HostConflictError, HostNotFoundError, HostRegistry, HostStorageError, HostValidationError } from "../state/hosts.ts";
import type { HostTestResult } from "../../../../src/shared/types/hosts.ts";
import { probeHost, probeRemoteSandbox } from "../../../../src/server/hosts/client.ts";
import { HostDirectory } from "../../../../src/server/hosts/directory.ts";

export const HOSTS_USAGE = "dispatch.ts hosts add --name N --url URL --token TOKEN [--id ID] [--allow-lan] [--tls-fingerprint SHA256] | list [--json] | remove ID | test ID [--json]";

const err = (message: string, code: number): number => (process.stderr.write(`${message}\n`), code);

function option(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index < 0 ? undefined : args[index + 1];
}

function unknown(args: string[], flags: ReadonlySet<string>): string | null {
  for (let index = 0; index < args.length; index++) {
    const current = args[index];
    if (current === "--allow-lan") continue;
    if (current?.startsWith("--")) {
      if (!flags.has(current) || index + 1 >= args.length) return current ?? "";
      index++;
    }
  }
  return null;
}

function reportError(error: unknown): number {
  if (error instanceof HostNotFoundError) return err(error.message, 1);
  if (error instanceof HostConflictError) return err(error.message, 1);
  if (error instanceof HostValidationError || error instanceof HostStorageError) return err(error.message, 1);
  return err("host operation failed", 1);
}

async function add(args: string[]): Promise<number> {
  const invalid = unknown(args, new Set(["--id", "--name", "--url", "--token", "--tls-fingerprint"]));
  if (invalid !== null) return err(`hosts add: unknown or missing argument ${invalid}`, 2);
  const name = option(args, "--name");
  const url = option(args, "--url");
  const token = option(args, "--token");
  if (name === undefined || url === undefined || token === undefined) {
    return err(`usage: ${HOSTS_USAGE}`, 2);
  }
  try {
    const host = new HostRegistry(orchHome()).add({
      ...(option(args, "--id") === undefined ? {} : { id: option(args, "--id") }),
      name,
      url,
      token,
      allow_lan: args.includes("--allow-lan"),
      ...(option(args, "--tls-fingerprint") === undefined ? {} : { tls_fingerprint: option(args, "--tls-fingerprint") }),
    });
    process.stdout.write(`${host.id}\n`);
    return 0;
  } catch (error: unknown) {
    return reportError(error);
  }
}

async function list(args: string[]): Promise<number> {
  if (args.some((argument) => argument !== "--json")) return err(`usage: ${HOSTS_USAGE}`, 2);
  const items = new HostRegistry(orchHome()).list();
  if (args.includes("--json")) {
    process.stdout.write(`${JSON.stringify({ items })}\n`);
    return 0;
  }
  for (const host of items) {
    process.stdout.write(`${host.id}\t${host.name}\t${host.url}\n`);
  }
  return 0;
}

async function remove(id: string | undefined, args: string[]): Promise<number> {
  if (id === undefined || args.length > 0) return err(`usage: ${HOSTS_USAGE}`, 2);
  try {
    new HostRegistry(orchHome()).remove(id);
    return 0;
  } catch (error: unknown) {
    return reportError(error);
  }
}

function printTest(result: HostTestResult, json: boolean): void {
  if (json) {
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return;
  }
  const status = result.http_status === null ? "-" : String(result.http_status);
  process.stdout.write(`${result.id}\t${result.status}\t${status}\t${result.latency_ms}ms\t${result.remote_version ?? "-"}\t${result.message}\n`);
}

async function test(id: string | undefined, args: string[]): Promise<number> {
  if (id === undefined || args.some((argument) => argument !== "--json")) return err(`usage: ${HOSTS_USAGE}`, 2);
  try {
    const result = await probeHost(new HostDirectory(new HostRegistry(orchHome()), undefined, probeRemoteSandbox), id);
    printTest(result, args.includes("--json"));
    return result.status === "ok" ? 0 : 1;
  } catch (error: unknown) {
    return reportError(error);
  }
}

export async function hostsCommand(args: string[]): Promise<number> {
  const [subcommand, ...rest] = args;
  if (subcommand === "add") return add(rest);
  if (subcommand === "list") return list(rest);
  if (subcommand === "remove") return remove(rest[0], rest.slice(1));
  if (subcommand === "test") return test(rest[0], rest.slice(1));
  return err(`usage: ${HOSTS_USAGE}`, 2);
}
