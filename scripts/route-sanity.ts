#!/usr/bin/env bun
/** CLI over the route sanity API of the orch server of this host (same guard as the web page). Explicit repeated `--select <id>` only: no selection runs nothing, no implicit all. */
import { homedir } from "node:os";
import { join } from "node:path";
import { comboId } from "../src/shared/route-sanity";
import type { RouteSanityPort } from "../src/server/sandbox/route-sanity/route-sanity-port";
import { HttpRouteSanity, RouteSanityUnreachableError } from "../src/server/sandbox/route-sanity/route-sanity-http";
import { RouteSanityBusyError, RouteSanityInputError } from "../src/server/sandbox/route-sanity/route-sanity-service";

export function selected(args: readonly string[]): string[] {
  return args.flatMap((a, i) => (args[i - 1] === "--select" ? [a] : []));
}

export async function main(argv: readonly string[], service: RouteSanityPort, out: (s: string) => void): Promise<number> {
  const [cmd, ...rest] = argv;
  const ids = selected(rest);
  if (cmd === "list") {
    for (const { candidate: c, state: s } of await service.list()) out(JSON.stringify({ id: comboId(c), ...c, lastVerifiedSuccess: s.lastVerifiedSuccess ?? "Never", latestAttempt: s.latestAttempt }));
    return 0;
  }
  if (cmd === "preview" || cmd === "run") {
    try {
      const p = await (cmd === "run" ? service.start(ids) : service.preview(ids));
      out(JSON.stringify({ callCount: p.callCount, combos: p.combos.map(comboId) }));
      if (cmd === "run") while (await service.isRunning()) await new Promise((r) => setTimeout(r, 1000));
      return 0;
    } catch (e) {
      if (e instanceof RouteSanityInputError || e instanceof RouteSanityBusyError || e instanceof RouteSanityUnreachableError) { out(e.message); return 2; }
      throw e;
    }
  }
  out("usage: route-sanity list | preview --select <id>... | run --select <id>...");
  return 64;
}

if (import.meta.main) {
  const home = process.env.HARNESS_ORCH_HOME ?? join(homedir(), ".harness-orch");
  process.exit(await main(process.argv.slice(2), new HttpRouteSanity(home), (s) => console.log(s)));
}
