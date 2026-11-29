import { describe, expect, test } from "bun:test";

import type { ServerContext } from "../types/server-context";
import { OwnerActivityReader } from "../runs/owner-activity";
import { readNodeActivityHandler } from "./runs-routes";

const raw = (...seqs: number[]) => JSON.stringify({ data: seqs.map((seq) => ({ id: `m${seq}`, seq, role: "assistant", content: [] })) });

describe("GET /runs/:id/nodes/:node/activity", () => {
  const pages: unknown[] = [];
  const reader = new OwnerActivityReader(async (_r, _n, _t, page) => {
    pages.push(page);
    return { code: 0, stdout: page?.before === undefined ? raw(...Array.from({ length: 21 }, (_, i) => 40 - i)) : raw(page.before - 1, page.before - 2) };
  });
  const handler = readNodeActivityHandler({} as ServerContext, reader);
  const get = async (query: string) => handler(new Request(`http://x/api/runs/r1/nodes/n1/activity${query}`), { id: "r1", node: "n1" });

  test("the live window carries an `older` cursor", async () => {
    const res = await get("");
    expect(res.status).toBe(200);
    expect(((await res.json()) as { older: string }).older).toBe("21");
  });

  test("`before` returns one older page", async () => {
    const res = await get("?before=21");
    const body = (await res.json()) as { messages: { seq: number }[]; older: string | null };
    expect(body.messages.map((m) => m.seq)).toEqual([19, 20]);
    expect(body.older).toBeNull();
    expect(pages.at(-1)).toEqual({ limit: 31, before: 21 });
  });

  test("a bad `before` is a 400", async () => {
    expect((await get("?before=abc")).status).toBe(400);
  });
});
