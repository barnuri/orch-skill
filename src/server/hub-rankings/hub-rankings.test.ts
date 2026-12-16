import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HubRankingsReader, rankKey, rankOf } from "./hub-rankings";

const RANKS = [
  { id: "openrouter/openai/gpt-oss-120b:free", key: "gpt-oss-120b", rank: 1, composite: 61 },
  { id: "copilot/claude-opus-4.6", key: "claude-opus-4-6", rank: 2, composite: 55 },
];

describe("hub rankings", () => {
  test("rankKey and rankOf match profile models to hub ids", () => {
    expect(rankKey("groq/openai/gpt-oss-120b:free")).toBe("gpt-oss-120b");
    expect(rankKey("claude-opus-4.6")).toBe("claude-opus-4-6");
    expect(rankOf("copilot/claude-opus-4.6", RANKS)?.rank).toBe(2);
    expect(rankOf("orch-llm-hub/copilot/claude-opus-4.6", RANKS)?.rank).toBe(2);
    expect(rankOf("groq/openai/gpt-oss-120b", RANKS)?.rank).toBe(1);
    expect(rankOf("free/auto", RANKS)).toBeNull();
    expect(rankOf("", RANKS)).toBeNull();
  });

  test("reads the hub with the key, caches, and keeps the last good list on failure", async () => {
    const home = mkdtempSync(join(tmpdir(), "hub-rank-"));
    writeFileSync(join(home, "env"), "LLM_HUB_URL=http://hub.test/v1\nLLM_HUB_KEY=secret-k\n");
    const saved = { url: process.env["LLM_HUB_URL"], key: process.env["LLM_HUB_KEY"] };
    delete process.env["LLM_HUB_URL"];
    delete process.env["LLM_HUB_KEY"];
    let up = true;
    let auth = "";
    const request = (async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url)).toBe("http://hub.test/api/rankings");
      auth = new Headers(init?.headers).get("authorization") ?? "";
      return up ? Response.json({ generated: "2026-12-16", models: RANKS }) : new Response("", { status: 502 });
    }) as typeof fetch;
    let now = 0;
    const reader = new HubRankingsReader(home, request, () => now);
    try {
      const first = await reader.read();
      expect(first.ok).toBe(true);
      expect(first.models[0]?.composite).toBe(61);
      expect(JSON.stringify(first)).not.toContain("secret-k");
      expect(auth).toBe("Bearer secret-k");
      up = false;
      const stale = await reader.read(true);
      expect(stale.ok).toBe(false);
      expect(stale.models.length).toBe(2);
      expect(stale.error).toContain("502");
    } finally {
      if (saved.url !== undefined) process.env["LLM_HUB_URL"] = saved.url;
      if (saved.key !== undefined) process.env["LLM_HUB_KEY"] = saved.key;
    }
  });
});
