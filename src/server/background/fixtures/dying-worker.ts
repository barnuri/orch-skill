export {};
// Test worker: posts ready, writes no heartbeat, and exits when told to "die".
declare const self: Worker;
self.onmessage = (event: MessageEvent<{ type: string }>): void => {
  if (event.data?.type === "start") postMessage({ type: "ready" });
  if (event.data?.type === "die") process.exit(1);
};
