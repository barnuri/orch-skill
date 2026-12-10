import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { TempHome } from "../test-support/temp-home";
import { StatusSourceConflictError, StatusSourceRegistry, StatusSourceValidationError } from "./status-sources";

describe("StatusSourceRegistry", () => {
  test("persists validated sources and updates them", () => {
    const home = TempHome.create();
    try {
      const registry = new StatusSourceRegistry(home.path);
      registry.create({ id: "agent", name: "Agent", url: "http://agent/health", headers_from_env: { Authorization: "AGENT_TOKEN" } });
      registry.update("agent", { enabled: false, timeout_ms: 900 });
      expect(registry.list()).toEqual([{
        id: "agent", name: "Agent", url: "http://agent/health", timeout_ms: 900, enabled: false,
        headers_from_env: { Authorization: "AGENT_TOKEN" },
      }]);
      expect(() => registry.create({ id: "agent", name: "Again", url: "https://agent/health" })).toThrow(StatusSourceConflictError);
    } finally {
      home.dispose();
    }
  });

  test("rejects credentials, non-http URLs and raw environment values", () => {
    const home = TempHome.create();
    try {
      const registry = new StatusSourceRegistry(home.path);
      expect(() => registry.create({ id: "a", name: "A", url: "https://user:secret@example.test/health" })).toThrow(StatusSourceValidationError);
      expect(() => registry.create({ id: "b", name: "B", url: "file:///tmp/health" })).toThrow(StatusSourceValidationError);
      expect(() => registry.create({ id: "c", name: "C", url: "https://example.test", headers_from_env: { Authorization: "raw-token" } })).toThrow(StatusSourceValidationError);
    } finally {
      home.dispose();
    }
  });

  test("reports corrupt storage without serving partial data", () => {
    const home = TempHome.create();
    const dir = join(home.path, "health");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "status-sources.json"), "{");
    try {
      expect(() => new StatusSourceRegistry(home.path).list()).toThrow(StatusSourceValidationError);
    } finally {
      home.dispose();
    }
  });
});
