import {
  ACCOUNT_ID_FILE,
  DISABLED_SUFFIX,
  FREE_KEY_PROVIDERS,
  keyFileName,
  MAX_KEYS_PER_PROVIDER,
  type FreeKeyProvider,
  type FreeKeyProviderId,
} from "../../../shared/free-key-providers";
import type { FreeKeyEntry, FreeKeyInput, FreeKeyRow, FreeKeys, FreeKeySaved } from "../../../shared/dto/sandbox-free-keys";
import { ClusterKeys, ClusterStepError } from "./cluster-keys";
import { defaultPolicyOf, readFreeStatus, type HubKey, type HubStatusRow } from "./free-status-reader";
import type { SecretsDirectory } from "./secrets-directory";

const NOTES: Partial<Record<FreeKeyProviderId, string>> = {
  openrouter: "The chart keeps OpenRouter off until llm-hub lists only the :free models, so a saved key stays unused for now.",
};

export class MissingAccountIdError extends Error {}
export class NoKeyNeededError extends Error {}
export class KeySlotsFullError extends Error {}
export class KeyNotFoundError extends Error {}

export interface FreeKeysServiceOptions {
  readonly secrets: SecretsDirectory;
  readonly cluster: ClusterKeys;
  /** Base URL of the in-cluster llm-hub on the loopback forward. */
  readonly hubUrl: () => string;
  readonly request?: typeof fetch;
}

/** Saves free model keys for this host and reports the state llm-hub gives each provider and each key. */
export class FreeKeysService {
  constructor(private readonly options: FreeKeysServiceOptions) {}

  async list(): Promise<FreeKeys> {
    const status = await readFreeStatus(this.options.hubUrl(), this.options.request);
    const rows = FREE_KEY_PROVIDERS.map((provider) => this.row(provider, status.rows.get(provider.hub), status.hub));
    return { hub: status.hub, rows };
  }

  /**
   * Writes the key file into `input.slot` (or the first free slot), updates the Secret, restarts only the llm-hub
   * and reads the state again. The file is written first and stays when a later step fails, so a retry of the
   * cluster steps needs no new paste.
   */
  async save(id: FreeKeyProviderId, input: FreeKeyInput): Promise<FreeKeySaved> {
    const provider = this.keyed(id);
    if (provider.needsAccountId && input.accountId === undefined && !this.options.secrets.has(ACCOUNT_ID_FILE)) throw new MissingAccountIdError("accountId is required");
    const slot = input.slot ?? this.freeSlot(id);
    const file = keyFileName(id, slot);
    const values: Record<string, string | null> = { [file]: input.key };
    if (provider.needsAccountId && input.accountId !== undefined) values[ACCOUNT_ID_FILE] = input.accountId;
    this.options.secrets.remove(file + DISABLED_SUFFIX);
    for (const [name, value] of Object.entries(values)) if (value !== null) this.options.secrets.write(name, value);
    return this.apply(values);
  }

  /** Deletes the key of `slot` from this host and from the Secret. */
  async remove(id: FreeKeyProviderId, slot: number): Promise<FreeKeySaved> {
    this.keyed(id);
    const file = keyFileName(id, slot);
    if (!this.options.secrets.has(file) && !this.options.secrets.has(file + DISABLED_SUFFIX)) throw new KeyNotFoundError(`no key in slot ${slot}`);
    this.options.secrets.remove(file);
    this.options.secrets.remove(file + DISABLED_SUFFIX);
    return this.apply({ [file]: null });
  }

  /** Switches the key of `slot` off or on. An off key stays on this host and leaves the Secret. */
  async setDisabled(id: FreeKeyProviderId, slot: number, disabled: boolean): Promise<FreeKeySaved> {
    this.keyed(id);
    const file = keyFileName(id, slot);
    const from = disabled ? file : file + DISABLED_SUFFIX;
    if (!this.options.secrets.has(from)) throw new KeyNotFoundError(`no ${disabled ? "enabled" : "disabled"} key in slot ${slot}`);
    this.options.secrets.rename(from, disabled ? file + DISABLED_SUFFIX : file);
    return this.apply({ [file]: disabled ? null : this.options.secrets.read(file) });
  }

  private keyed(id: FreeKeyProviderId): FreeKeyProvider {
    const provider = FREE_KEY_PROVIDERS.find((candidate) => candidate.id === id);
    if (provider === undefined || !provider.needsKey) throw new NoKeyNeededError(`${id} needs no key`);
    return provider;
  }

  private freeSlot(id: FreeKeyProviderId): number {
    for (let slot = 1; slot <= MAX_KEYS_PER_PROVIDER; slot += 1) {
      const file = keyFileName(id, slot);
      if (!this.options.secrets.has(file) && !this.options.secrets.has(file + DISABLED_SUFFIX)) return slot;
    }
    throw new KeySlotsFullError(`${id} holds ${MAX_KEYS_PER_PROVIDER} keys already`);
  }

  private async apply(values: Readonly<Record<string, string | null>>): Promise<FreeKeySaved> {
    let secret = false;
    let restarted = false;
    let error = "";
    try {
      await this.options.cluster.store(values);
      secret = true;
      await this.options.cluster.restartHub();
      restarted = true;
    } catch (failure: unknown) {
      error = failure instanceof ClusterStepError ? failure.message : "the cluster update failed";
    }
    return { file: true, secret, restarted, error, keys: await this.list() };
  }

  /** The saved keys of a provider in slot order. llm-hub's state is matched by the last 4 characters. */
  private entries(provider: FreeKeyProvider, hubKeys: readonly HubKey[], hub: "ready" | "down"): FreeKeyEntry[] {
    const entries: FreeKeyEntry[] = [];
    for (let slot = 1; slot <= MAX_KEYS_PER_PROVIDER; slot += 1) {
      const file = keyFileName(provider.id, slot);
      const off = this.options.secrets.read(file + DISABLED_SUFFIX);
      const value = off ?? this.options.secrets.read(file);
      if (value === null) continue;
      const last4 = value.slice(-4);
      if (off !== null) {
        entries.push({ slot, last4, state: "disabled", coolingSeconds: null });
        continue;
      }
      const seen = hub === "ready" ? hubKeys.find((candidate) => candidate.last4 === last4) : undefined;
      entries.push({ slot, last4, state: seen?.state ?? "unknown", coolingSeconds: seen?.coolingSeconds ?? null });
    }
    return entries;
  }

  private row(provider: FreeKeyProvider, hubRow: HubStatusRow | undefined, hub: "ready" | "down"): FreeKeyRow {
    let state: FreeKeyRow["state"] = hubRow?.state ?? "unknown";
    // A keyless provider is no_key in llm-hub's own words, yet it serves its free models.
    if (!provider.needsKey && state === "no_key" && hubRow !== undefined && hubRow.enabled && (hubRow.models ?? 0) > 0) state = "ready";
    const keys = provider.needsKey ? this.entries(provider, hubRow?.keys ?? [], hub) : [];
    return {
      provider: provider.id,
      name: provider.name,
      dataPolicy: hubRow?.dataPolicy ?? defaultPolicyOf(provider.hub),
      state,
      needsKey: provider.needsKey,
      needsAccountId: provider.needsAccountId,
      keySaved: keys.length > 0,
      keys,
      models: hubRow?.models ?? null,
      coolingSeconds: state === "cooling" ? (hubRow?.coolingSeconds ?? null) : null,
      note: NOTES[provider.id] ?? "",
    };
  }
}
