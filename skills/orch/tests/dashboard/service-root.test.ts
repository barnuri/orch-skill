import { expect, test } from "bun:test";
import { join } from "node:path";
import { mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { platform } from "node:os";
import { tempDir, fakeBin, runCmd, REPO_ROOT, autoCleanup } from "../helpers";
autoCleanup();

const svc = ["bun", join(REPO_ROOT, "scripts/service.ts")];
const dt = platform() === "darwin" ? test : test.skip;

function skeleton(home: string, name: string): string {
  const root = join(home, name);
  mkdirSync(join(root, "skills/orch/scripts"), { recursive: true });
  writeFileSync(join(root, "skills/orch/scripts/dispatch.ts"), "process.exit(0);\n");
  return root;
}

dt("restart keeps the deploy checkout when the dev clone is named by --root and ORCH_DISPATCH", () => {
  const home = tempDir();
  const orch = join(home, "orch");
  const deploy = skeleton(orch, "deploy/orch-skill");
  const dev = skeleton(home, "dev-clone");
  mkdirSync(join(home, "Library/LaunchAgents"), { recursive: true });
  const plist = join(home, "Library/LaunchAgents/io.github.barnuri.orch.plist");
  writeFileSync(plist, `<string>${join(dev, "skills/orch/scripts/dispatch.ts")}</string>`);
  const bin = fakeBin({ launchctl: "exit 0" });
  const env = { HOME: home, HARNESS_ORCH_HOME: orch, PATH: `${bin}:${process.env.PATH}`, ORCH_DISPATCH: join(dev, "skills/orch/scripts/dispatch.ts") };
  expect(runCmd([...svc, "root"], { env }).all.trim()).toBe(dev);
  const r = runCmd([...svc, "restart", "--root", dev], { env });
  expect(r.rc).toBe(0);
  expect(readFileSync(plist, "utf8")).toContain(join(deploy, "skills/orch/scripts/dispatch.ts"));
  expect(readFileSync(plist, "utf8")).not.toContain(dev);
  expect(runCmd([...svc, "root"], { env }).all.trim()).toBe(deploy);
}, 30_000);

test("root says nothing is installed when there is no unit", () => {
  const home = tempDir();
  const r = runCmd([...svc, "root"], { env: { HOME: home, XDG_CONFIG_HOME: join(home, ".config"), HARNESS_ORCH_HOME: join(home, "orch") } });
  expect(r.rc).toBe(1);
  expect(r.all).toContain("nothing installed");
});
