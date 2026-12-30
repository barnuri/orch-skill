import type { Server } from "bun";

/** Stop accepting, but let Bun flush response bodies (including streams) before exit. */
export async function drainListeners(listeners: readonly Server<undefined>[], graceMs = 95_000): Promise<void> {
  const deadline = setTimeout(() => {
    console.warn("serve: HTTP drain deadline exceeded");
    for (const listener of listeners) void listener.stop(true);
  }, graceMs);
  try {
    await Promise.all(listeners.map((listener) => listener.stop(false)));
  } finally {
    clearTimeout(deadline);
  }
}
