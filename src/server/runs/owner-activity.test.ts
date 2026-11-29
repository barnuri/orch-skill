import { describe, expect, test } from "bun:test";

import { ACTIVITY_MAX_BYTES, OwnerActivityReader, reduceActivity } from "./owner-activity";

const msg = (id: string, parts: unknown[], role = "assistant") => ({ id, role, time: { created: 1_700_000_000 }, content: parts });
const raw = (...m: unknown[]) => JSON.stringify({ data: m });

describe("reduceActivity", () => {
  test("text, tool and reasoning retain rich parts, oldest first", () => {
    const body = reduceActivity(
      raw(
        msg("m2", [{ type: "text", text: "x".repeat(900) }, { type: "tool", tool: "bash", input: { command: "y".repeat(500) } }, { type: "reasoning", text: "z".repeat(500) }, { type: "text", text: "4th" }]),
        msg("m1", [{ type: "text", text: "hi" }], "user"),
      ),
      null,
    );
    expect(body.messages.map((m) => m.id)).toEqual(["m1", "m2"]);
    const parts = body.messages[1]!.parts;
    expect(parts.length).toBe(4);
    expect(parts[0]!.text.length).toBe(900);
    expect(parts[1]).toMatchObject({ kind: "tool", tool: "bash", input: { command: "y".repeat(500) } });
    expect(parts[1]!.text.length).toBe(500);
    expect(parts[2]!.text.length).toBe(500);
    expect(body.next).toBe("m2");
  });
  test("Markdown text, reasoning and tool input keep newlines and are not capped", () => {
    const md = "# Title\n\n- one\n- two\n\n```ts\nconst x = 1;\n  indented();\n```\n";
    const long = `${"line\n".repeat(5000)}end`;
    const body = reduceActivity(
      raw(msg("m1", [
        { type: "text", text: md },
        { type: "reasoning", text: "step 1\nstep 2\n\n  detail" },
        { type: "tool", tool: "bash", input: { command: "cat <<EOF\na\n  b\nEOF" } },
        { type: "text", text: long },
      ])),
      null,
    );
    const parts = body.messages[0]!.parts;
    expect(parts[0]!.text).toBe(md);
    expect(parts[1]!.text).toBe("step 1\nstep 2\n\n  detail");
    expect(parts[2]!.text).toBe("cat <<EOF\na\n  b\nEOF");
    expect(parts[3]!.text).toBe(long);
  });
  test("after cursor returns only newer messages", () => {
    const body = reduceActivity(raw(msg("m3", []), msg("m2", []), msg("m1", [])), "m2");
    expect(body.messages.map((m) => m.id)).toEqual(["m3"]);
  });
  test("total stays under 8 KB", () => {
    const many = Array.from({ length: 20 }, (_, i) => msg(`m${i}`, [{ type: "text", text: "a".repeat(400) }, { type: "text", text: "b".repeat(400) }, { type: "text", text: "c".repeat(400) }]));
    const body = reduceActivity(raw(...many), null);
    expect(JSON.stringify(body.messages).length).toBeLessThanOrEqual(ACTIVITY_MAX_BYTES);
    expect(body.messages.length).toBeGreaterThan(0);
  });
  test("garbage is unknown", () => {
    expect(reduceActivity("nope", null).state).toBe("unknown");
  });
  test("opencode v2: tool name and state.content output, top-level user text", () => {
    const body = reduceActivity(
      raw(
        { id: "m2", type: "assistant", time: { created: 1_700_000_001_000 }, content: [
          { type: "reasoning", text: "think" },
          { type: "tool", id: "call_1", name: "shell", state: { status: "completed", input: { command: "ls" }, content: [{ type: "text", text: "a.ts\nb.ts" }] } },
        ] },
        { id: "m1", type: "user", time: { created: 1_700_000_000_000 }, text: "List the files" },
      ),
      null,
    );
    expect(body.messages[0]).toMatchObject({ id: "m1", role: "user", parts: [{ kind: "text", text: "List the files" }] });
    expect(body.messages[1]!.parts).toEqual([
      { kind: "reasoning", text: "think" },
      expect.objectContaining({ kind: "tool", id: "call_1", tool: "shell", input: { command: "ls" }, output: "a.ts\nb.ts", state: "done" }),
    ]);
  });
});

describe("OwnerActivityReader", () => {
  test("exit codes map to none / gone / unknown, and answers are cached 5 s", async () => {
    let calls = 0;
    let code = 4;
    let t = 0;
    const r = new OwnerActivityReader(async () => { calls += 1; return { code, stdout: raw(msg("m1", [])) }; }, () => t);
    expect((await r.read("run1", "n1", null)).kind).toBe("none");
    expect((await r.read("run1", "n1", null)).kind).toBe("none");
    expect(calls).toBe(1);
    t = 6000; code = 3;
    expect(await r.read("run1", "n1", null)).toMatchObject({ kind: "ok", body: { state: "gone" } });
    t = 12000; code = 1;
    expect(await r.read("run1", "n1", null)).toMatchObject({ body: { state: "unknown" } });
    t = 18000; code = 0;
    expect(await r.read("run1", "n1", null)).toMatchObject({ body: { state: "ok" } });
  });
  test("calls never overlap and bad ids are none", async () => {
    let active = 0; let max = 0;
    const r = new OwnerActivityReader(async () => { active += 1; max = Math.max(max, active); await new Promise((x) => setTimeout(x, 20)); active -= 1; return { code: 0, stdout: raw() }; });
    await Promise.all([r.read("r1", "a", null), r.read("r1", "b", null), r.read("r1", "c", null)]);
    expect(max).toBe(1);
    expect((await r.read("../x", "a", null)).kind).toBe("none");
  });
});

describe("older history paging", () => {
  const seqMsg = (seq: number, text = "t") => ({ id: `m${seq}`, seq, role: "assistant", time: { created: 1_700_000_000 }, content: [{ type: "text", text }] });
  const newestFirst = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => seqMsg(to - i));

  test("a window with more rows than the limit points `older` at its oldest message", () => {
    const body = reduceActivity(raw(...newestFirst(1, 21)), null);
    expect(body.messages.map((m) => m.seq)).toEqual(Array.from({ length: 20 }, (_, i) => i + 2));
    expect(body.older).toBe("2");
  });

  test("the whole session in one window has no `older`", () => {
    expect(reduceActivity(raw(...newestFirst(1, 5)), null).older).toBeNull();
  });

  test("messages dropped by the byte cap stay reachable through `older`", () => {
    const body = reduceActivity(raw(...Array.from({ length: 5 }, (_, i) => seqMsg(5 - i, "x".repeat(3000)))), null);
    expect(body.messages.length).toBeLessThan(5);
    expect(body.older).toBe(String(body.messages[0]!.seq));
  });

  test("readOlder asks dispatch for one page before the cursor and is not cached", async () => {
    const pages: unknown[] = [];
    const r = new OwnerActivityReader(async (_run, _node, _t, page) => {
      pages.push(page);
      const before = page?.before ?? 46;
      return { code: 0, stdout: raw(...newestFirst(Math.max(1, before - (page?.limit ?? 21)), before - 1)) };
    });
    const live = await r.read("run1", "n1", null);
    expect(live).toMatchObject({ kind: "ok", body: { older: "26" } });
    const first = await r.readOlder("run1", "n1", 26);
    expect(first.kind === "ok" && first.body.messages.map((m) => m.seq)).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
    expect(first.kind === "ok" && first.body.older).toBeNull();
    await r.readOlder("run1", "n1", 26);
    expect(pages).toEqual([{ limit: 21 }, { limit: 31, before: 26 }, { limit: 31, before: 26 }]);
    expect((await r.readOlder("../x", "n1", 3)).kind).toBe("none");
  });
});
