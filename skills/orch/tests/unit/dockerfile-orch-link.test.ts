import { test, expect } from "bun:test";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { ORCH_DIR, autoCleanup } from "../helpers";
autoCleanup();

// R17 gap: `COPY --from=install-prod /usr/local/bin/orch` dereferences the symlink into a plain file,
// and the container then fails with "Cannot find module ../core/cli.ts". The release stage must
// recreate the link instead.
const dockerfile = readFileSync(join(ORCH_DIR, "..", "..", "Dockerfile"), "utf8");
const release = dockerfile.slice(dockerfile.lastIndexOf("AS release"));

test("release stage does not COPY the orch symlink", () => {
  expect(release).not.toMatch(/COPY[^\n]*\/usr\/local\/bin\/orch/);
});

test("release stage recreates the orch symlink to dispatch.ts", () => {
  expect(release).toMatch(/RUN ln -sf \/app\/skills\/orch\/scripts\/dispatch\.ts \/usr\/local\/bin\/orch/);
});

test("install stage takes an optional corporate CA for bun install", () => {
  const install = dockerfile.slice(0, dockerfile.indexOf("AS release"));
  expect(install).toContain('ARG EXTRA_CA_PEM=""');
  expect(install.indexOf("NODE_EXTRA_CA_CERTS")).toBeLessThan(install.indexOf("bun install --frozen-lockfile"));
});
