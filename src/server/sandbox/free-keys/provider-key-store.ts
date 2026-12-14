import { keyFileName, type FreeKeyProviderId } from "../../../shared/free-key-providers";
import type { SecretsDirectory } from "./secrets-directory";

/** llm-hub reads `API_KEY` and `API_KEY_2` to `_5`, and the chart maps the same slots from the Secret. */
export const MAX_KEYS = 5;
const OFF_SUFFIX = ".disabled";

export class KeyLimitError extends Error {}
export class DuplicateKeyError extends Error {}
export class UnknownKeyError extends Error {}

export interface StoredKey {
  readonly value: string;
  readonly enabled: boolean;
  readonly last4: string;
}

/** The Secret entry for slot 1 to 5 of a provider: `groq-api-key`, `groq-api-key-2`, and so on. */
export function slotName(id: FreeKeyProviderId, slot: number): string {
  return slot === 1 ? keyFileName(id) : `${keyFileName(id)}-${slot}`;
}

function offName(id: FreeKeyProviderId, position: number): string {
  return `${keyFileName(id)}-off-${position}${OFF_SUFFIX}`;
}

/**
 * The several keys of one provider on this host. Enabled keys fill slots 1..n with no gap, which is the order
 * llm-hub rotates through. A disabled key moves to a `.disabled` file that the bootstrap and the chart ignore.
 */
export class ProviderKeyStore {
  constructor(private readonly secrets: SecretsDirectory) {}

  list(id: FreeKeyProviderId): StoredKey[] {
    const on: StoredKey[] = [];
    for (let slot = 1; slot <= MAX_KEYS; slot += 1) {
      const value = this.secrets.read(slotName(id, slot));
      if (value !== null && value !== "") on.push(describe(value, true));
    }
    const off = this.secrets.names().filter((name) => name.startsWith(`${keyFileName(id)}-off-`) && name.endsWith(OFF_SUFFIX)).sort();
    const disabled = off.flatMap((name) => {
      const value = this.secrets.read(name);
      return value === null || value === "" ? [] : [describe(value, false)];
    });
    return [...on, ...disabled];
  }

  add(id: FreeKeyProviderId, value: string): void {
    const keys = this.list(id);
    if (keys.some((key) => key.value === value)) throw new DuplicateKeyError("this key is already saved");
    if (keys.length >= MAX_KEYS) throw new KeyLimitError(`at most ${MAX_KEYS} keys per provider`);
    this.write(id, [...keys, describe(value, true)]);
  }

  remove(id: FreeKeyProviderId, last4: string): void {
    const keys = this.list(id);
    this.write(id, keys.filter((key) => key !== this.find(keys, last4)));
  }

  setEnabled(id: FreeKeyProviderId, last4: string, enabled: boolean): void {
    const keys = this.list(id);
    const target = this.find(keys, last4);
    this.write(id, keys.map((key) => (key === target ? describe(key.value, enabled) : key)));
  }

  /** The Secret entry for every slot: the plain key, or `null` for an empty slot so the Secret drops it. */
  secretEntries(id: FreeKeyProviderId): Record<string, string | null> {
    const enabled = this.list(id).filter((key) => key.enabled);
    const entries: Record<string, string | null> = {};
    for (let slot = 1; slot <= MAX_KEYS; slot += 1) entries[slotName(id, slot)] = enabled[slot - 1]?.value ?? null;
    return entries;
  }

  private find(keys: readonly StoredKey[], last4: string): StoredKey {
    const matches = keys.filter((key) => key.last4 === last4);
    if (matches.length !== 1) throw new UnknownKeyError("no saved key ends with these 4 characters");
    return matches[0] as StoredKey;
  }

  private write(id: FreeKeyProviderId, keys: readonly StoredKey[]): void {
    const on = keys.filter((key) => key.enabled);
    const off = keys.filter((key) => !key.enabled);
    for (let slot = 1; slot <= MAX_KEYS; slot += 1) {
      const value = on[slot - 1]?.value;
      if (value === undefined) this.secrets.remove(slotName(id, slot));
      else this.secrets.write(slotName(id, slot), value);
    }
    for (const name of this.secrets.names().filter((entry) => entry.startsWith(`${keyFileName(id)}-off-`))) this.secrets.remove(name);
    off.forEach((key, index) => this.secrets.write(offName(id, index + 1), key.value));
  }
}

function describe(value: string, enabled: boolean): StoredKey {
  return { value, enabled, last4: value.slice(-4) };
}
