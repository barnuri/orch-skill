import { expect, test } from "bun:test";

import { fetchWithRetry, withLocalHost } from "./sw-strategy";

test("a navigation fetch is retried until the server answers", async () => {
  let calls = 0;
  const run = async (): Promise<string> => {
    if (++calls < 3) throw new TypeError("offline");
    return "ok";
  };
  expect(await fetchWithRetry(run, [1, 1, 1])).toBe("ok");
  expect(calls).toBe(3);
});

test("after the last retry the failure reaches the caller", async () => {
  let calls = 0;
  const run = async (): Promise<string> => {
    calls++;
    throw new TypeError("offline");
  };
  await expect(fetchWithRetry(run, [1, 1])).rejects.toThrow("offline");
  expect(calls).toBe(3);
});

test("a notification link opens on this server unless it names a host", () => {
  expect(withLocalHost("/chat/#/chats/1", "https://h")).toBe("/chat/?host=local#/chats/1");
  expect(withLocalHost("/?host=windows-pc#/", "https://h")).toBe("/?host=windows-pc#/");
});
