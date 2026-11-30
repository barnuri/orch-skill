import { test, expect } from "bun:test";
import { isChatModel, hubSlug, hubCatalogKey } from "../../core/commands/hub-models.ts";

test("embeddings, speech and video ids are not chat models", () => {
  expect(isChatModel("llmgw/azure/text-embedding-3-small")).toBe(false);
  expect(isChatModel("whisper/whisper-large-v3")).toBe(false);
  expect(isChatModel("llmgw/bedrock/twelvelabs.pegasus-1-5-v1:0")).toBe(false);
  expect(isChatModel("copilot/claude-opus-5-5[1m]")).toBe(true);
});

test("slug keeps an existing hub/ prefix and adds one otherwise", () => {
  expect(hubSlug("hub/smart-auto-balance")).toBe("hub/smart-auto-balance");
  expect(hubSlug("copilot/claude-opus-5-5[1m]")).toBe("hub/copilot/claude-opus-5-5[1m]");
});

test("catalog key is hub- plus the slug without its prefix, with unsafe characters replaced", () => {
  expect(hubCatalogKey("hub/smart-auto-balance")).toBe("hub-smart-auto-balance");
  expect(hubCatalogKey("hub/copilot/claude-opus-5-5[1m]")).toBe("hub-copilot-claude-opus-5-5-1m");
});

test("hub provider entry keeps the real window in limit.context and caps compaction in limit.input", () => {
  const { hubProviderEntry, WINDOW_CAP } = require("../../core/commands/hub-models.ts");
  const price = { input_usd_per_1m: 0.5, output_usd_per_1m: 2.5, cache_read_usd_per_1m: 0.025, cache_write_usd_per_1m: 0.5 };
  expect(hubProviderEntry({ id: "copilot/mai-code-2", context_window: 922000, max_output_tokens: 128000, llm_hub_price: price })).toEqual({
    id: "copilot/mai-code-2",
    limit: { context: 922000, output: 128000, input: WINDOW_CAP },
    cost: { input: 0.5, output: 2.5, cache_read: 0.025, cache_write: 0.5 },
  });
  // A 200k model keeps its window and gets no input cap; no price means no cost field.
  expect(hubProviderEntry({ id: "hub/smart-auto-balance", context_window: 200000, max_output_tokens: 64000 })).toEqual({
    id: "hub/smart-auto-balance",
    limit: { context: 200000, output: 64000 },
  });
});

test("refreshHubModels updates limit and cost of declared entries and adds missing ones only when asked", () => {
  const { refreshHubModels } = require("../../core/commands/hub-models.ts");
  const hub = new Map([
    ["copilot/mai-code-2", { id: "copilot/mai-code-2", context_window: 922000, max_output_tokens: 128000, llm_hub_price: { input_usd_per_1m: 0.5, output_usd_per_1m: 2.5 } }],
    ["copilot/grok-4.7", { id: "copilot/grok-4.7", context_window: 256000, max_output_tokens: 32000 }],
  ]);
  const pinned: Record<string, any> = { "copilot/mai-code-2": { id: "copilot/mai-code-2", limit: { context: 200000, output: 32768 } } };
  expect(refreshHubModels(pinned, hub, false)).toBe(1);
  expect(pinned).toEqual({
    "copilot/mai-code-2": { id: "copilot/mai-code-2", limit: { context: 922000, output: 128000, input: 200000 }, cost: { input: 0.5, output: 2.5, cache_read: 0, cache_write: 0 } },
  });
  expect(refreshHubModels(pinned, hub, false)).toBe(0);
  expect(refreshHubModels(pinned, hub, true)).toBe(1);
  expect(pinned["copilot/grok-4.7"]).toEqual({ id: "copilot/grok-4.7", limit: { context: 256000, output: 32000 } });
});
