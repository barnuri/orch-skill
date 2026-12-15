import { describe, expect, test } from "bun:test";
import { maskKeyLabel, readShowKeySuffixes, suffixText, writeShowKeySuffixes } from "./key-suffix";

function memory() {
  const map = new Map<string, string>();
  return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) };
}

describe("key suffix option", () => {
  test("is on by default", () => expect(readShowKeySuffixes(memory())).toBe(true));
  test("can be turned off and on again", () => {
    const store = memory();
    writeShowKeySuffixes(store, false);
    expect(readShowKeySuffixes(store)).toBe(false);
    writeShowKeySuffixes(store, true);
    expect(readShowKeySuffixes(store)).toBe(true);
  });
  test("masks the suffix and the label", () => {
    expect(suffixText("OoxA", true)).toBe("OoxA");
    expect(suffixText("OoxA", false)).toBe("••••");
    expect(maskKeyLabel("Gemini key 1 (…OoxA)", false)).toBe("Gemini key 1");
    expect(maskKeyLabel("Gemini key 1 (…OoxA)", true)).toBe("Gemini key 1 (…OoxA)");
  });
});
