import { expect, test } from "bun:test";
import { drainListeners } from "./drain";

test("HTTP drain waits for a delayed response and refuses new connections", async () => {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const listener = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch() {
    started.resolve();
    await release.promise;
    return new Response("committed");
  } });
  const url = listener.url;
  const response = fetch(url, { keepalive: false });
  await started.promise;
  let closed = false;
  const stopping = drainListeners([listener]).then(() => { closed = true; });
  try {
    await expect(fetch(url, { keepalive: false, signal: AbortSignal.timeout(500) })).rejects.toThrow();
    expect(closed).toBe(false);
  } finally {
    release.resolve();
    await stopping;
  }
  expect(await (await response).text()).toBe("committed");
});
