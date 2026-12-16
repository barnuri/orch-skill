import { afterEach, describe, expect, test } from "bun:test";
import { installDom } from "../../test/dom";

installDom();
const { cleanup, render, screen } = await import("@testing-library/react");
const { PersistenceCard, backupAge, formatBytes } = await import("./PersistenceCard");
const { readDispatcherReport } = await import("./dispatcher-status");

afterEach(() => cleanup());

const METRICS = {
  persistence: {
    stores: [
      { name: "controller-db", backupBytes: 5_767_168, liveBytes: 5_800_000 },
      { name: "llm-hub-data", backupBytes: 4_534_272, liveBytes: null },
      { name: 7, backupBytes: 1 },
    ],
    lastBackupAt: "2026-12-16T02:00:12Z",
    copies: 3,
    keep: 7,
    error: null,
  },
};

describe("Setup > Persistence", () => {
  test("readDispatcherReport keeps valid stores and drops malformed ones", () => {
    const report = readDispatcherReport(METRICS);
    expect(report.persistence?.stores.map((s) => s.name)).toEqual(["controller-db", "llm-hub-data"]);
    expect(report.persistence?.lastBackupAt).toBe("2026-12-16T02:00:12Z");
    expect(readDispatcherReport({}).persistence).toBeNull();
  });

  test("lists each store with its size and the last backup time", () => {
    const now = Date.parse("2026-12-16T05:00:12Z");
    render(<PersistenceCard persistence={readDispatcherReport(METRICS).persistence} now={now} />);
    expect(screen.getByText("2026-12-16T02:00:12Z")).toBeTruthy();
    expect(screen.getByText(/3 h ago/)).toBeTruthy();
    expect(screen.getByText(/3 of 7 copies/)).toBeTruthy();
    expect(screen.getByText("Backed up")).toBeTruthy();
    const hub = document.querySelector('[data-store="llm-hub-data"]')!;
    expect(hub.textContent).toContain("LLM Hub store");
    expect(hub.textContent).toContain("4.3 MB");
  });

  test("a stale or missing backup shows the waiting chip", () => {
    render(<PersistenceCard persistence={{ stores: [], lastBackupAt: null, copies: null, keep: null, error: "no backup has run yet" }} />);
    expect(screen.getByText("Backup stale")).toBeTruthy();
    expect(screen.getByText("no backup has run yet")).toBeTruthy();
  });

  test("an older dispatcher without the field says so", () => {
    render(<PersistenceCard persistence={null} />);
    expect(screen.getByText(/does not report persistence/)).toBeTruthy();
  });

  test("formatBytes and backupAge", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(4_534_272)).toBe("4.3 MB");
    expect(formatBytes(null)).toBe("unknown");
    expect(backupAge("2026-12-14T00:00:00Z", Date.parse("2026-12-16T00:00:00Z"))).toEqual({ text: "48 h ago", stale: true });
  });
});
