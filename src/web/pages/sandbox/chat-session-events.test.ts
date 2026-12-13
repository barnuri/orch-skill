import { describe, expect, test } from "bun:test";
import type { SandboxChatRow } from "../../../shared/dto/sandbox-chat";
import { applyEvent, parseSessionEvents, rowToMessage, settleRows } from "./chat-session-events";

const row = (over: Partial<SandboxChatRow> = {}): SandboxChatRow => ({
  id: "m-1", chat_id: "s-1", role: "assistant", content: "", status: "streaming", created_at: "2026-12-13T10:00:00Z", ...over,
});

describe("parseSessionEvents", () => {
  test("reads row, delta, done and error; drops unknown events", () => {
    const text = [
      'event: row\ndata: {"row":{"id":"m-1","chat_id":"s-1","role":"assistant","content":"","status":"streaming","created_at":"x"}}',
      'event: delta\ndata: {"id":"m-1","text":"Hel"}',
      'event: ping\ndata: {}',
      'event: error\ndata: {"code":"upstream","message":"pod gone"}',
      'event: done\ndata: {}',
      "",
    ].join("\n\n");
    const { events, rest } = parseSessionEvents(text);
    expect(events.map((event) => event.kind)).toEqual(["row", "delta", "error", "done"]);
    expect(events[2]).toEqual({ kind: "error", code: "upstream", message: "pod gone" });
    expect(rest).toBe("");
  });

  test("keeps an unfinished event in the rest and accepts a type field with no event line", () => {
    const first = parseSessionEvents('event: delta\ndata: {"id":"m-1","te');
    expect(first.events).toEqual([]);
    const next = parseSessionEvents(`${first.rest}xt":"a"}\n\ndata: {"type":"done"}\n\n`);
    expect(next.events).toEqual([{ kind: "delta", id: "m-1", text: "a" }, { kind: "done" }]);
  });

  test("skips malformed JSON", () => {
    expect(parseSessionEvents("event: row\ndata: {nope\n\n").events).toEqual([]);
  });
});

describe("applyEvent", () => {
  test("row appends a new id and replaces an existing one, keeping order", () => {
    const a = row({ id: "a", content: "first" });
    const b = row({ id: "b" });
    const added = applyEvent([a], { kind: "row", row: b });
    expect(added.map((r) => r.id)).toEqual(["a", "b"]);
    const upserted = applyEvent(added, { kind: "row", row: { ...a, content: "changed", status: "done" } });
    expect(upserted.map((r) => r.id)).toEqual(["a", "b"]);
    expect(upserted[0]?.content).toBe("changed");
    expect(upserted[0]?.status).toBe("done");
  });

  test("delta appends to content, in order, and to the last text part", () => {
    let rows: readonly SandboxChatRow[] = [row({ parts: [{ type: "reasoning", text: "think" }, { type: "text", text: "" }] })];
    for (const text of ["Hel", "lo ", "world"]) rows = applyEvent(rows, { kind: "delta", id: "m-1", text });
    expect(rows[0]?.content).toBe("Hello world");
    expect(rows[0]?.parts).toEqual([{ type: "reasoning", text: "think" }, { type: "text", text: "Hello world" }]);
  });

  test("delta for an unknown row is ignored and the input is not mutated", () => {
    const rows = [row()];
    expect(applyEvent(rows, { kind: "delta", id: "zzz", text: "x" })).toBe(rows);
    applyEvent(rows, { kind: "delta", id: "m-1", text: "x" });
    expect(rows[0]?.content).toBe("");
  });

  test("done and error leave the rows alone", () => {
    const rows = [row()];
    expect(applyEvent(rows, { kind: "done" })).toBe(rows);
    expect(applyEvent(rows, { kind: "error", code: "x", message: "y" })).toBe(rows);
  });

  test("a row event after deltas wins (final state)", () => {
    let rows: readonly SandboxChatRow[] = [row()];
    rows = applyEvent(rows, { kind: "delta", id: "m-1", text: "partial" });
    rows = applyEvent(rows, { kind: "row", row: row({ content: "final answer", status: "done" }) });
    expect(rows[0]?.content).toBe("final answer");
  });
});

describe("settleRows and rowToMessage", () => {
  test("settleRows ends only streaming rows", () => {
    const rows = settleRows([row({ id: "a" }), row({ id: "b", status: "done" })], "error");
    expect(rows.map((r) => r.status)).toEqual(["error", "done"]);
  });

  test("rowToMessage fills the MessageDto fields the thread reads", () => {
    const message = rowToMessage(row({ parts: [{ type: "text", text: "x" }] }));
    expect(message).toMatchObject({ error: null, model_used: null, input_tokens: 0, output_tokens: 0, cost_usd: null, started_at: null, finished_at: null, attachments: [] });
    expect(message.parts).toEqual([{ type: "text", text: "x" }]);
  });
});
