import { expect, test } from "bun:test";
import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { maskUrl, readChannels, writeChannels } from "./store";
import { sendSlack } from "./slack";

test("slack posts text and links, and never leaks the url in errors", async () => {
  let seen: { url: string; body: string } | null = null;
  const ok = await sendSlack("https://hooks.example.com/secret", { title: "T", text: "hello", links: [{ title: "Done", url: "http://x/a" }] }, async (url, init) => {
    seen = { url, body: init.body };
    return { ok: true, status: 200 };
  });
  expect(ok.ok).toBe(true);
  expect(seen!.body).toContain("hello");
  expect(seen!.body).toContain("<http://x/a|Done>");
  const bad = await sendSlack("https://hooks.example.com/secret", { title: "T", text: "x", links: [] }, async () => {
    throw new Error("boom https://hooks.example.com/secret");
  });
  expect(bad.ok).toBe(false);
  expect(bad.error).not.toContain("secret");
  const st = await sendSlack("https://hooks.example.com/secret", { title: "T", text: "x", links: [] }, async () => ({ ok: false, status: 404 }));
  expect(st.error).toBe("slack answered 404");
});

test("channels file is 0600 and urls are masked", () => {
  const home = mkdtempSync(join(tmpdir(), "rem-"));
  writeChannels(home, { slack: { webhook_url: "https://hooks.example.com/abc" } });
  expect(statSync(join(home, "reminders", "channels.json")).mode & 0o777).toBe(0o600);
  expect(readChannels(home).slack?.webhook_url).toContain("abc");
  expect(maskUrl("https://hooks.example.com/abc")).toBe("https://hooks.example.com/…");
});
