import { describe, expect, test } from "bun:test";

import { sessionMessages, sessionMessagesFromParts } from "./session-messages";

describe("session messages", () => {
  test("converts Claude text, reasoning and tool output into chat rows", () => {
    const messages = sessionMessagesFromParts([
      {
        id: "a1",
        role: "assistant",
        timestamp: "2026-11-29T12:00:00Z",
        parts: [
          { type: "reasoning", text: "inspect the file" },
          { type: "text", text: "**Done.**" },
          { type: "tool-call", id: "t1", name: "Read", summary: "x.ts", input: { file_path: "x.ts" }, output: "content", state: "done" },
        ],
      },
    ], "job");
    expect(messages.map((message) => message.role)).toEqual(["tool", "assistant", "tool"]);
    expect(messages[0]?.parts).toEqual([{ type: "reasoning", text: "inspect the file" }]);
    expect(messages[1]?.id).toBe("a1");
    expect(messages[1]?.content).toBe("**Done.**");
    expect(messages[2]?.parts).toContainEqual(expect.objectContaining({ name: "Read", input: { file_path: "x.ts" }, output: "content" }));
  });

  test("appended OpenCode events keep earlier ids stable", () => {
    const first = sessionMessages({ state: "ok", messages: [{ id: "m1", role: "user", time: "t1", parts: [{ kind: "text", text: "go" }] }], next: "m1" }, "run:node");
    const second = sessionMessages({ state: "ok", messages: [{ id: "m1", role: "user", time: "t1", parts: [{ kind: "text", text: "go" }] }, { id: "m2", role: "assistant", time: "t2", parts: [{ kind: "text", text: "going" }] }], next: "m2" }, "run:node");
    expect(first[0]?.id).toBe(second[0]?.id);
    expect(second.map((message) => message.id)).toEqual(["m1", "m2"]);
  });

  test("drops empty idle markers and shows opencode synthetic input as a user row", () => {
    const messages = sessionMessages({ state: "ok", messages: [
      { id: "s1", role: "synthetic", time: "t1", parts: [{ kind: "text", text: "background result" }] },
      { id: "i1", role: "idle", time: "t2", parts: [] },
    ], next: "i1" }, "run:node");
    expect(messages.map((message) => [message.id, message.role])).toEqual([["s1", "user"]]);
  });

  test("maps 1200 OpenCode events within 250ms", () => {
    const events = Array.from({ length: 1200 }, (_, index) => ({ id: `m${index}`, role: index % 2 === 0 ? "user" : "assistant", time: "t", parts: [{ kind: "text" as const, text: `event ${index}` }] }));
    const started = performance.now();
    const messages = sessionMessages({ state: "ok", messages: events, next: "m1199" }, "large");
    const elapsed = performance.now() - started;
    expect(messages).toHaveLength(1200);
    expect(elapsed).toBeLessThan(250);
  });
});
