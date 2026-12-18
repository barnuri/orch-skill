import { expect, test } from "bun:test";

import { planNotification, reminderActionRequest } from "./sw-strategy";

test("a reminder notification keeps three actions", () => {
  const plan = planNotification({ category: "reminder", title: "t", actions: [{ action: "done", title: "Done" }, { action: "snooze", title: "Snooze" }, { action: "do", title: "Do it for me" }] });
  expect(plan.options.actions?.map((a) => a.action)).toEqual(["done", "snooze", "do"]);
  expect(planNotification({ actions: [{ action: "a", title: "A" }, { action: "b", title: "B" }, { action: "c", title: "C" }] }).options.actions).toHaveLength(2);
});

test("action clicks become a token POST; other clicks only navigate", () => {
  const data = { url: "/", reminder: { id: "s@1", token: "tok" } };
  expect(reminderActionRequest("done", data)).toEqual({ url: "/api/reminders/inbox/s%401/action", body: { action: "done", token: "tok" } });
  expect(reminderActionRequest("open", data)).toBeNull();
  expect(reminderActionRequest("", data)).toBeNull();
  expect(reminderActionRequest("done", { url: "/" })).toBeNull();
});
