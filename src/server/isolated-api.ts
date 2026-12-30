import { readFileSync } from "node:fs";
import { hostname } from "node:os";
import { orchPaths } from "./files/paths";
import { digestToken } from "./http/auth";
import { apiRoute } from "./http/route";
import { jsonResponse } from "./http/responses";
import { healthHandler } from "./routes/health-route";
import { listRunsHandler } from "./routes/runs-routes";
import type { ServeArgs } from "./types/serve-args";

/** P2 rehearsal only. Never construct the full controller graph: even some GETs start writers.
 * Runs require a read-only snapshot. No readiness until the shared projection and command inbox exist. */
export function startIsolatedApi(args: ServeArgs) {
  if (args.host !== "127.0.0.1" || !args.requireRemoteToken) {
    throw new Error("API role requires 127.0.0.1 and forbids --allow-remote");
  }
  const paths = orchPaths(args.home);
  const token = readFileSync(paths.tokenFile, "utf8").trim();
  if (!token) throw new Error("API role needs a provisioned serve.token");
  const ctx = { ...args, bindHost: args.host, hostname: hostname(), paths, tokenDigest: digestToken(token), requireToken: true };
  const health = healthHandler(ctx);
  const runs = listRunsHandler(ctx);
  return Bun.serve({
    hostname: args.host, port: args.port, development: false, reusePort: false,
    fetch: apiRoute(ctx, {
      GET(req, params) {
        switch (new URL(req.url).pathname) {
          case "/api/health": return health(req, params);
          case "/api/runs": return runs(req, params);
          default: return jsonResponse(503, { error: "serving state unavailable" });
        }
      },
    }),
  });
}
