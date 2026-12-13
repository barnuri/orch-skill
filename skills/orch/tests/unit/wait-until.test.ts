import { expect, test } from "bun:test";
import { waitUntil } from "../helpers";

test("waitUntil takes seconds and rejects a milliseconds-sized value", async () => {
  await expect(waitUntil(() => false, 5000)).rejects.toThrow(/seconds/);
  expect(await waitUntil(() => true, 1)).toBe(true);
});
