import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { collectBenchmarks } from "./benchmark-fetch";
import { parseHfOpenLlm } from "./benchmark-parsers";

const FIXTURE = readFileSync(join(import.meta.dir, "fixtures", "hf-open-llm-rows.json"), "utf8");

describe("Hugging Face Open LLM Leaderboard source", () => {
  test("keeps official publishers only, from the recorded fixture", () => {
    const rows = parseHfOpenLlm(JSON.parse(FIXTURE));
    expect(rows.map((row) => row.key).sort()).toEqual(["llama-3-3-70b", "qwen2-5-72b"]);
    expect(Math.round(rows.find((row) => row.key === "qwen2-5-72b")?.raw ?? 0)).toBe(48);
  });

  test("the fetcher reads the dataset rows and scores them; other sources may fail", async () => {
    const request = (async (url: string | URL | Request) => {
      if (String(url).includes("open-llm-leaderboard")) return new Response(FIXTURE, { status: 200 });
      return new Response("", { status: 503 });
    }) as typeof fetch;
    const { file, statuses } = await collectBenchmarks({ artificialAnalysisKey: "", bridgebenchExport: "", request }, "2026-12-16");
    expect(statuses["hf-open-llm-leaderboard"]?.status).toBe("ok");
    expect(statuses["lmarena-text-overall"]?.status).toBe("unavailable");
    const qwen = file.models.find((model) => model.key === "qwen2-5-72b");
    expect(qwen?.scores[0]?.source).toBe("hf-open-llm-leaderboard");
  });
});
