#!/usr/bin/env bun
// A fake agent-sandbox installer for tests. Usage: fake-installer.ts check|info|apply
// FAKE_INSTALLER_MODE: ok (default) | fail | reboot | slow. FAKE_INSTALLER_COUNT_FILE: appends one line per apply.
import { appendFileSync } from "node:fs";

const [mode] = process.argv.slice(2);
const behaviour = process.env.FAKE_INSTALLER_MODE ?? "ok";
const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

if (mode === "check") {
  console.log("== installation plan");
  console.log("Dependency     Status   Version Minimum Action");
  console.log("----------     ------   ------- ------- ------");
  console.log("WSL2           missing  -       2.0     wsl --install --no-distribution");
  console.log("Docker Desktop ok       4.31.0  4.30    none");
  console.log("Helm           outdated 3.10.0  3.14    none; rerun with -Upgrade");
  console.log("");
} else if (mode === "info") {
  console.log("NEXT STEP: Run .\\scripts\\windows\\install.ps1 -InstallDeps -Yes");
} else if (mode === "apply") {
  if (process.env.FAKE_INSTALLER_COUNT_FILE) appendFileSync(process.env.FAKE_INSTALLER_COUNT_FILE, "apply\n");
  console.log("installing WSL2");
  if (process.env.FAKE_INSTALLER_ECHO_TOKEN === "1") console.log(`token is ${process.env.GH_TOKEN ?? ""}`);
  if (behaviour === "slow") await sleep(1500);
  console.log("installing Helm");
  if (behaviour === "fail") {
    console.error("winget failed for Helm");
    process.exit(3);
  }
  if (behaviour === "reboot") {
    console.log("Reboot needed after the WSL2 step. Restart Windows, then rerun the same command.");
    process.exit(0);
  }
  console.log("done");
}
