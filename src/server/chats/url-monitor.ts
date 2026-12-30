// One scheduled watch poll. Only the original URL passed the monitor's host checks.
import { pipeline } from "node:stream/promises";

const [target, mode] = process.argv.slice(2);
const url = new URL(target!);
if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("Expected an HTTP or HTTPS URL");

try {
  const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(20_000) });
  if (mode === "text") {
    if (response.body) await pipeline(response.body, process.stdout);
  } else {
    await response.body?.cancel();
    console.log(`HTTP ${response.status}`);
  }
} catch {
  // Preserve curl's status marker on connection failure; text watches checksum the received bytes.
  if (mode !== "text") console.log("HTTP 000");
  process.exitCode = 1;
}
