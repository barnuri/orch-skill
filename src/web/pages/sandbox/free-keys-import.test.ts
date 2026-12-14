import { describe, expect, test } from "bun:test";
import { parseImport } from "./free-keys-import";

describe("parseImport", () => {
  test("maps KEY=value lines, export, quotes and comments by provider name", () => {
    const parsed = parseImport(`# my keys\nexport GROQ_API_KEY="gsk_aaaaaaaa1111"\nZAI_API_KEY=zai_bbbbbbbb2222\n\nCOHERE_API_KEY='co_cccccccc3333'\n`);
    expect(parsed.lines.map((line) => [line.provider, line.last4])).toEqual([["groq", "1111"], ["zai", "2222"], ["cohere", "3333"]]);
    expect(parsed.unknown).toBe(0);
  });

  test("reads a list: provider then key, or a bare key with a known prefix", () => {
    const parsed = parseImport("nvidia: nvapi-abcdefgh9999\nMistral mkey_12345678abcd\nAIzaSyDEADBEEF1234\ngsk_zzzzzzzz0000");
    expect(parsed.lines.map((line) => line.provider)).toEqual(["nvidia", "mistral", "gemini", "groq"]);
  });

  test("counts lines it cannot map and never keeps them", () => {
    const parsed = parseImport("SOMETHING_ELSE=abcdefgh12345678\nrandom words here\nGROQ_API_KEY=short");
    expect(parsed.lines).toEqual([]);
    expect(parsed.unknown).toBe(3);
  });

  test("attaches the Cloudflare account id to the Cloudflare key", () => {
    const parsed = parseImport("CLOUDFLARE_ACCOUNT_ID=abc123def456\nCLOUDFLARE_API_TOKEN=cfkey_12345678wxyz");
    expect(parsed.lines).toEqual([{ provider: "cloudflare", key: "cfkey_12345678wxyz", last4: "wxyz", accountId: "abc123def456" }]);
  });
});
