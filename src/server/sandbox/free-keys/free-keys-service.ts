import {
  ACCOUNT_ID_FILE,
  FREE_KEY_PROVIDERS,
  keyFileName,
  type FreeKeyProvider,
  type FreeKeyProviderId,
} from "../../../shared/free-key-providers";
import type { FreeKeyInput, FreeKeyRow, FreeKeys, FreeKeySaved } from "../../../shared/dto/sandbox-free-keys";
import { ClusterKeys, ClusterStepError } from "./cluster-keys";
import { defaultPolicyOf, readFreeStatus, type HubStatusRow } from "./free-status-reader";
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
  constructor(private readonly options: FreeKeysServiceOptions) {}

  async list(): Promise<FreeKeys> {
    const status = await readFreeStatus(this.options.hubUrl(), this.options.request);
    const rows = FREE_KEY_PROVIDERS.map((provider) => this.row(provider, status.rows.get(provider.hub)));
    return { hub: status.hub, rows };
  }

  /**
   * Writes the key file, updates the Secret, restarts only the llm-hub and reads the state again. The
   * file is written first and stays when a later step fails, so a retry of the cluster steps needs no new paste.
   */
  async save(id: FreeKeyProviderId, input: FreeKeyInput): Promise<FreeKeySaved> {
    const provider = FREE_KEY_PROVIDERS.find((candidate) => candidate.id === id);
    if (provider === undefined || !provider.needsKey) throw new NoKeyNeededError(`${id} needs no key`);
    if (provider.needsAccountId && input.accountId === undefined) throw new MissingAccountIdError("accountId is required");
    const values: Record<string, string> = { [keyFileName(id)]: input.key };
    if (provider.needsAccountId && input.accountId !== undefined) values[ACCOUNT_ID_FILE] = input.accountId;
    for (const [name, value] of Object.entries(values)) this.options.secrets.write(name, value);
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
      keySaved: provider.needsKey && this.options.secrets.has(keyFileName(provider.id)),
      models: hub?.models ?? null,
      coolingSeconds: state === "cooling" ? (hub?.coolingSeconds ?? null) : null,
      note: NOTES[provider.id] ?? "",
    };
  }
}
