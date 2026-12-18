import { afterEach, describe, expect, test } from "bun:test";

import { deliverReminder } from "../reminders/deliver";
import { readSchedules } from "../schedules/schedule-reader";
import { startTestServer } from "../test-support/test-server";
import type { TestServerHandle } from "../types/test-server-handle";

const servers: TestServerHandle[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.stop();
});
const start = (): TestServerHandle => {
  const s = startTestServer();
  servers.push(s);
  return s;
};
const send = (srv: TestServerHandle, method: string, path: string, body?: unknown): Promise<Response> =>
  srv.api(path, { method, headers: { "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

describe("/api/reminders", () => {
  test("requires the token", async () => {
    const srv = start();
    expect((await srv.api("/api/reminders/inbox", {}, false)).status).toBe(401);
  });

  test("create, list, deliver to the inbox, snooze with a single-use token", async () => {
    const srv = start();
    const bad = await send(srv, "POST", "/api/reminders", { when: "soonish", text: "x" });
    expect(bad.status).toBe(400);
    const res = await send(srv, "POST", "/api/reminders", { when: "in 2 hours", text: "call mom", channels: ["push"] });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    const list = (await (await send(srv, "GET", "/api/reminders")).json()) as { reminders: { id: string; payload: { text: string } }[] };
    expect(list.reminders.find((r) => r.id === id)?.payload.text).toBe("call mom");

    const sched = readSchedules(srv.home.path).find((s) => s.id === id)!;
    const { entry, token } = await deliverReminder(srv.home.path, sched, 1000);
    const inbox = (await (await send(srv, "GET", "/api/reminders/inbox")).json()) as { entries: Record<string, unknown>[] };
    expect(inbox.entries).toHaveLength(1);
    expect(JSON.stringify(inbox)).not.toContain(token);
    expect(JSON.stringify(inbox)).not.toContain("token_hash");

    const url = `/api/reminders/inbox/${encodeURIComponent(entry.id)}/action`;
    expect((await send(srv, "POST", url, { action: "snooze", snooze: "1h", token: "wrong" })).status).toBe(403);
    expect((await send(srv, "POST", url, { action: "snooze", snooze: "1h", token })).status).toBe(200);
    expect((await send(srv, "POST", url, { action: "done", token })).status).toBe(403);
    expect((await send(srv, "POST", url, { action: "done" })).status).toBe(200);
    expect(readSchedules(srv.home.path).find((s) => s.id === id)?.snoozed_until).toBeGreaterThan(0);
    expect((await send(srv, "POST", "/api/reminders/inbox/nope/action", { action: "done" })).status).toBe(404);
  });

  test("channels are masked and a non-https webhook is refused", async () => {
    const srv = start();
    expect((await send(srv, "PUT", "/api/reminders/channels", { slack_webhook_url: "http://x/y" })).status).toBe(400);
    const ok = await send(srv, "PUT", "/api/reminders/channels", { slack_webhook_url: "https://hooks.example.com/SECRET", base_url: "http://lan:6724" });
    const j = (await ok.json()) as { slack: string; base_url: string };
    expect(j.slack).not.toContain("SECRET");
    const got = JSON.stringify(await (await send(srv, "GET", "/api/reminders/channels")).json());
    expect(got).not.toContain("SECRET");
  });

  test("GET action link bypasses the bearer guard; the token is the only auth", async () => {
    const srv = start();
    const id = ((await (await send(srv, "POST", "/api/reminders", { when: "in 2 hours", text: "x" })).json()) as { id: string }).id;
    const sched = readSchedules(srv.home.path).find((x) => x.id === id)!;
    const { entry, token } = await deliverReminder(srv.home.path, sched, 1000);
    const url = `/api/reminders/inbox/${encodeURIComponent(entry.id)}/action`;
    expect((await srv.api(`${url}?action=done&token=nope`, {}, false)).status).toBe(403);
    expect((await srv.api(`${url}?action=done&token=${token}`, {}, false)).status).toBe(200);
    expect((await srv.api(`${url}?action=done&token=${token}`, {}, false)).status).toBe(403);
    expect((await srv.api("/api/reminders/inbox", {}, false)).status).toBe(401);
  });

  test("do: 409 when it already ran, run_in new starts a session, token kept when the action fails", async () => {
    const srv = start();
    const id = ((await (await send(srv, "POST", "/api/reminders", { when: "in 2 hours", text: "go", prompt: true })).json()) as { id: string }).id;
    const sched = readSchedules(srv.home.path).find((x) => x.id === id)!;
    const { entry, token } = await deliverReminder(srv.home.path, sched, 1000);
    const url = `/api/reminders/inbox/${encodeURIComponent(entry.id)}/action`;
    const first = await send(srv, "POST", url, { action: "do", token });
    if (first.status === 200) {
      expect(((await first.json()) as { message: string }).message).toBe("started a new session");
      expect((await send(srv, "POST", url, { action: "do" })).status).toBe(409);
    } else {
      // fake dispatch cannot start: the token must stay usable
      expect(first.status).toBe(400);
      expect((await send(srv, "POST", url, { action: "done", token })).status).toBe(200);
    }
  });
});
