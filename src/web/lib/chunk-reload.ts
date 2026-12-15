const KEY = "orch-chunk-reload-at";
const GUARD_MS = 60_000;
const PATTERNS = [
  /failed to fetch dynamically imported module/i,
  /error loading dynamically imported module/i,
  /importing a module script failed/i,
  /loading chunk [\w-]+ failed/i,
  /ChunkLoadError/,
];

/** True for the errors a browser raises when a code-split chunk of an older build no longer exists. */
export function isChunkLoadError(error: unknown): boolean {
  const text = error instanceof Error ? `${error.name} ${error.message}` : String(error);
  return PATTERNS.some((pattern) => pattern.test(text));
}

/**
 * Reloads the page once when a chunk is gone (the server was redeployed). A reload within one minute of the
 * last one is refused, so a chunk that stays missing cannot loop. Returns true when it reloaded.
 */
export function reloadOnceForChunkError(
  error: unknown,
  store: Pick<Storage, "getItem" | "setItem">,
  reload: () => void,
  now: number,
): boolean {
  if (!isChunkLoadError(error)) return false;
  const raw = store.getItem(KEY);
  if (raw !== null && now - Number(raw) < GUARD_MS) return false;
  store.setItem(KEY, String(now));
  reload();
  return true;
}

/** Installs the global handlers. Call once at start. */
export function installChunkReload(): void {
  const handle = (error: unknown): void => {
    try {
      reloadOnceForChunkError(error, window.sessionStorage, () => window.location.reload(), Date.now());
    } catch {
      /* storage blocked: no reload, the error boundary shows its own message */
    }
  };
  window.addEventListener("vite:preloadError", (event) => handle((event as Event & { payload?: unknown }).payload));
  window.addEventListener("unhandledrejection", (event) => handle(event.reason));
  window.addEventListener("error", (event) => handle(event.error ?? event.message));
}
