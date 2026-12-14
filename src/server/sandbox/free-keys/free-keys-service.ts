import {
  ACCOUNT_ID_FILE,
  FREE_KEY_PROVIDERS,
  type FreeKeyProvider,
  type FreeKeyProviderId,
} from "../../../shared/free-key-providers";
import type { FreeKeyInput, FreeKeyItem, FreeKeyRow, FreeKeys, FreeKeySaved } from "../../../shared/dto/sandbox-free-keys";
import { ClusterKeys, ClusterStepError } from "./cluster-keys";
import { defaultPolicyOf, readFreeStatus, type HubStatusRow } from "./free-status-reader";
import { ProviderKeyStore } from "./provider-key-store";
import type { SecretsDirectory } from "./secrets-directory";

const NOTES: Partial<Record<FreeKeyProviderId, string>> = {
  openrouter: "The chart keeps OpenRouter off until llm-hub lists only the :free models, so a saved key stays unused for now.",
};

export class MissingAccountIdError extends Error {}
export class NoKeyNeededError extends Error {}

export interface FreeKeysServiceOptions {
  readonly secrets: SecretsDirectory;
  readonly cluster: ClusterKeys;
  /** Base URL of the in-cluster llm-hub on the loopback forward. */
  readonly hubUrl: () => string;
  readonly request?: typeof fetch;
}

/** Saves free model keys for this host and reports the state llm-hub gives each provider. */
export class FreeKeysService {
  private readonly store: ProviderKeyStore;

  constructor(private readonly options: FreeKeysServiceOptions) {
    this.store = new ProviderKeyStore(options.secrets);
  }

  async list(): Promise<FreeKeys> {
    const status = await readFreeStatus(this.options.hubUrl(), this.options.request);
    const rows = FREE_KEY_PROVIDERS.map((provider) => this.row(provider, status.rows.get(provider.hub)));
    return { hub: status.hub, rows };
  }

  /** Adds a key to the provider's list. The file is written first and stays when a later step fails. */
  async save(id: FreeKeyProviderId, input: FreeKeyInput): Promise<FreeKeySaved> {
    const provider = FREE_KEY_PROVIDERS.find((candidate) => candidate.id === id);
    if (provider === undefined || !provider.needsKey) throw new NoKeyNeededError(`${id} needs no key`);
    if (provider.needsAccountId && input.accountId === undefined) throw new MissingAccountIdError("accountId is required");
    this.store.add(id, input.key);
    const extra: Record<string, string> = provider.needsAccountId && input.accountId !== undefined ? { [ACCOUNT_ID_FILE]: input.accountId } : {};
    for (const [name, value] of Object.entries(extra)) this.options.secrets.write(name, value);
    return this.publish(id, extra);
  }

  /** Deletes the saved key that ends with `last4`. */
  async remove(id: FreeKeyProviderId, last4: string): Promise<FreeKeySaved> {
    this.store.remove(id, last4);
    return this.publish(id, {});
  }

  /** Turns the saved key that ends with `last4` on or off. A disabled key stays on this host and leaves the Secret. */
  async setEnabled(id: FreeKeyProviderId, last4: string, enabled: boolean): Promise<FreeKeySaved> {
    this.store.setEnabled(id, last4, enabled);
    return this.publish(id, {});
  }

  private async publish(id: FreeKeyProviderId, extra: Record<string, string>): Promise<FreeKeySaved> {
    let secret = false;
    let restarted = false;
    let error = "";
    try {
      await this.options.cluster.store({ ...extra, ...this.store.secretEntries(id) });
      secret = true;
      await this.options.cluster.restartHub();
      restarted = true;
    } catch (failure: unknown) {
      error = failure instanceof ClusterStepError ? failure.message : "the cluster update failed";
    }
    return { file: true, secret, restarted, error, keys: await this.list() };
  }

  private items(provider: FreeKeyProvider, hub: HubStatusRow | undefined): FreeKeyItem[] {
    return this.store.list(provider.id).map((key) => {
      if (!key.enabled) return { last4: key.last4, enabled: false, state: "disabled", coolingSeconds: null };
      const seen = hub?.keys.find((candidate) => candidate.last4 === key.last4);
      return { last4: key.last4, enabled: true, state: seen?.state ?? "unknown", coolingSeconds: seen?.coolingSeconds ?? null };
    });
  }

  private row(provider: FreeKeyProvider, hub: HubStatusRow | undefined): FreeKeyRow {
    let state: FreeKeyRow["state"] = hub?.state ?? "unknown";
    // A keyless provider is no_key in llm-hub's own words, yet it serves its free models.
    if (!provider.needsKey && state === "no_key" && hub !== undefined && hub.enabled && (hub.models ?? 0) > 0) state = "ready";
    return {
      provider: provider.id,
      name: provider.name,
      dataPolicy: hub?.dataPolicy ?? defaultPolicyOf(provider.hub),
      state,
      needsKey: provider.needsKey,
      needsAccountId: provider.needsAccountId,
      keySaved: provider.needsKey && this.store.list(provider.id).length > 0,
      keys: provider.needsKey ? this.items(provider, hub) : [],
      models: hub?.models ?? null,
      coolingSeconds: state === "cooling" ? (hub?.coolingSeconds ?? null) : null,
      note: NOTES[provider.id] ?? "",
    };
  }
}
