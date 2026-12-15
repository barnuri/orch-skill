import { describe, expect, test } from "bun:test";
import { isChunkLoadError, reloadOnceForChunkError } from "./chunk-reload";

function memory(): Storage {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
    clear: () => map.clear(),
    key: () => null,
    length: 0,
  } as Storage;
}

describe("chunk load errors", () => {
  test("recognises the browser messages", () => {
    expect(isChunkLoadError(new TypeError("Failed to fetch dynamically imported module: https://x/chunk-a.js"))).toBe(true);
    expect(isChunkLoadError(new Error("error loading dynamically imported module"))).toBe(true);
    expect(isChunkLoadError(new Error("Importing a module script failed."))).toBe(true);
    expect(isChunkLoadError(new Error("boom"))).toBe(false);
  });

  test("reloads once, then stops (loop guard)", () => {
    const store = memory();
    let reloads = 0;
    const reload = () => void (reloads += 1);
    const err = new Error("Failed to fetch dynamically imported module");
    expect(reloadOnceForChunkError(err, store, reload, 1_000)).toBe(true);
    expect(reloadOnceForChunkError(err, store, reload, 2_000)).toBe(false);
    expect(reloads).toBe(1);
  });

  test("allows another reload after the guard window", () => {
    const store = memory();
    let reloads = 0;
    const reload = () => void (reloads += 1);
    const err = new Error("Failed to fetch dynamically imported module");
    reloadOnceForChunkError(err, store, reload, 1_000);
    expect(reloadOnceForChunkError(err, store, reload, 1_000 + 61_000)).toBe(true);
    expect(reloads).toBe(2);
  });

  test("ignores other errors", () => {
    expect(reloadOnceForChunkError(new Error("boom"), memory(), () => {}, 1)).toBe(false);
  });
});
