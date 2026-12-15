export interface CachedCapabilities {
  readonly sandbox: boolean;
  readonly sandboxInstall: boolean;
}

const PREFIX = "orch-capabilities:";

/** The last capabilities a host answered, so the Sandbox pages paint at once instead of waiting for a slow host. */
export function readCachedCapabilities(store: Pick<Storage, "getItem">, hostId: string): CachedCapabilities | undefined {
  try {
    const parsed: unknown = JSON.parse(store.getItem(`${PREFIX}${hostId}`) ?? "null");
    if (typeof parsed !== "object" || parsed === null) return undefined;
    const { sandbox, sandboxInstall } = parsed as Record<string, unknown>;
    return typeof sandbox === "boolean" && typeof sandboxInstall === "boolean" ? { sandbox, sandboxInstall } : undefined;
  } catch {
    return undefined;
  }
}

export function writeCachedCapabilities(store: Pick<Storage, "setItem">, hostId: string, value: CachedCapabilities): void {
  try {
    store.setItem(`${PREFIX}${hostId}`, JSON.stringify(value));
  } catch {
    /* storage blocked: the page just waits for the answer */
  }
}
