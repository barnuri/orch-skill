import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { hubCatalogEnv } from "./opencode-session";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("hubCatalogEnv", () => {
  test("fills the catalog keys from service.json when the process lacks them", () => {
    const dir = mkdtempSync(join(tmpdir(), "hub-env-"));
    dirs.push(dir);
    const file = join(dir, "service.json");
    writeFileSync(file, JSON.stringify({ env: { OPENCODE_MODELS_URL: "http://x/catalog", LLM_HUB_API_KEY: "k", OTHER: "no" } }));
    const saved = { url: process.env.OPENCODE_MODELS_URL, key: process.env.LLM_HUB_API_KEY };
    delete process.env.OPENCODE_MODELS_URL;
    delete process.env.LLM_HUB_API_KEY;
    try {
      expect(hubCatalogEnv(file)).toEqual({ OPENCODE_MODELS_URL: "http://x/catalog", LLM_HUB_API_KEY: "k" });
    } finally {
      if (saved.url !== undefined) process.env.OPENCODE_MODELS_URL = saved.url;
      if (saved.key !== undefined) process.env.LLM_HUB_API_KEY = saved.key;
    }
  });

  test("a missing or broken file gives nothing", () => {
    expect(hubCatalogEnv("/nonexistent/service.json")).toEqual({});
  });
});
