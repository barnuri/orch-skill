import { describe, expect, test } from "bun:test";
import { readCachedCapabilities, writeCachedCapabilities } from "./capability-cache";

function memory(): Pick<Storage, "getItem" | "setItem"> {
  const map = new Map<string, string>();
  return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v) };
}

describe("capability cache", () => {
  test("returns what it stored for the same host only", () => {
    const store = memory();
    writeCachedCapabilities(store, "windows-pc", { sandbox: true, sandboxInstall: false });
    expect(readCachedCapabilities(store, "windows-pc")).toEqual({ sandbox: true, sandboxInstall: false });
    expect(readCachedCapabilities(store, "other")).toBeUndefined();
  });

  test("ignores broken stored data", () => {
    const store = memory();
    store.setItem("orch-capabilities:h", "{not json");
    expect(readCachedCapabilities(store, "h")).toBeUndefined();
    store.setItem("orch-capabilities:h", JSON.stringify({ sandbox: "yes" }));
    expect(readCachedCapabilities(store, "h")).toBeUndefined();
  });
});
