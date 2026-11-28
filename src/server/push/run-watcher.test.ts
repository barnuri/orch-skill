import { describe, expect, test } from "bun:test";

import { TempHome } from "../test-support/temp-home";
import { RunWatcher } from "./run-watcher";
import type { NotifyInput } from "./hub";
import type { PushCategory } from "../../shared/push";

const RUN = "20261123-100000-aaaa";

function writeRun(home: TempHome, nodeStatus: string): void {
  home.write(`runs/${RUN}/state.json`, JSON.stringify({
    run_id: RUN,
    title: "t",
    status: "running",
    started: "2026-11-23T10:00:00.000Z",
    nodes: [{ id: "n1", label: "build", status: nodeStatus }],
  }));
}

describe("RunWatcher", () => {
  test("announces a node finish once, and skips a run whose state.json did not change", () => {
    const home = TempHome.create();
    try {
      writeRun(home, "running");
      const sent: Array<[PushCategory, NotifyInput]> = [];
      const watcher = new RunWatcher(home.path, (category, input) => {
        sent.push([category, input]);
        return undefined;
      });
      watcher.scan();
      expect(sent).toHaveLength(0);
      writeRun(home, "done");
      watcher.scan();
      expect(sent.map(([c, i]) => [c, i.title, i.body])).toEqual([["runs", "🟢 ✅ build: Task finished", "Task finished"]]);
      watcher.scan();
      expect(sent).toHaveLength(1);
    } finally {
      home.dispose();
    }
  });

  test("a muted run and a muted schedule send nothing", () => {
    const home = TempHome.create();
    try {
      writeRun(home, "running");
      home.write("schedules/sch-1/schedule.json", JSON.stringify({ name: "s", muted: true }));
      const sent: Array<[PushCategory, NotifyInput]> = [];
      const watcher = new RunWatcher(home.path, (category, input) => {
        sent.push([category, input]);
        return undefined;
      });
      watcher.scan();
      home.write(`runs/${RUN}/state.json`, JSON.stringify({
        run_id: RUN, title: "t", status: "done", muted: true, started: "2026-11-23T10:00:00.000Z",
        nodes: [{ id: "n1", label: "build", status: "done" }],
      }));
      home.write("schedules/sch-1/claims/1000", "");
      watcher.scan();
      expect(sent).toHaveLength(0);
      home.write("schedules/sch-2/schedule.json", JSON.stringify({ name: "loud" }));
      home.write("schedules/sch-2/claims/1000", "");
      watcher.scan();
      expect(sent.map(([c]) => c)).toEqual(["schedules"]);
    } finally {
      home.dispose();
    }
  });

  test("a watchdog flag of a muted run sends nothing", () => {
    const home = TempHome.create();
    try {
      writeRun(home, "running");
      home.write("watchdog/actions.log", "");
      const sent: Array<[PushCategory, NotifyInput]> = [];
      const watcher = new RunWatcher(home.path, (category, input) => {
        sent.push([category, input]);
        return undefined;
      });
      watcher.scan();
      const flag = (run: string) => JSON.stringify({ run, node: "n1", rule: "stalled", action: "flag" }) + "\n";
      home.write("runs/muted-run/state.json", JSON.stringify({ run_id: "muted-run", title: "t", status: "running", muted: true, nodes: [] }));
      home.write("watchdog/actions.log", flag("muted-run"));
      watcher.scan();
      expect(sent).toHaveLength(0);
      home.write("watchdog/actions.log", flag("muted-run") + flag(RUN));
      watcher.scan();
      expect(sent.map(([c, i]) => [c, i.runId])).toEqual([["failures", RUN]]);
    } finally {
      home.dispose();
    }
  });
});
