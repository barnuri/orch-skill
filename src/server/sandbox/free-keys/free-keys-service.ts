import {
  ACCOUNT_ID_FILE,
  FREE_KEY_PROVIDERS,
  type FreeKeyProvider,
  type FreeKeyProviderId,
} from "../../../shared/free-key-providers";
import type { FreeKeyImportInput, FreeKeyImported, FreeKeyInput, FreeKeyItem, FreeKeyRow, FreeKeys, FreeKeySaved, FreeKeyTest } from "../../../shared/dto/sandbox-free-keys";
import type { TaskTest } from "../../../shared/dto/sandbox-free-keys";
import { NoTaskTestError } from "./task-tests";
import { ClusterKeys, ClusterStepError } from "./cluster-keys";
import { defaultPolicyOf, readFreeStatus, type HubStatusRow } from "./free-status-reader";
import { DuplicateKeyError, KeyLimitError, ProviderKeyStore } from "./provider-key-store";
import type { SecretsDirectory } from "./secrets-directory";
import type { TaskTests } from "./task-tests";

const NOTES: Partial<Record<FreeKeyProviderId, string>> = {
  openrouter: "The chart keeps OpenRouter off until llm-hub lists only the :free models, so a saved key stays unused for now.",
};

export class MissingAccountIdError extends Error {}
export class NoKeyNeededError extends Error {}
export class OrderSaveError extends Error {}

/** The saved hub order first (names mapped to ids), then every other provider in the catalog order, Gemini first. */
function effectiveOrder(saved: readonly string[]): FreeKeyProviderId[] {
  const byHub = new Map(FREE_KEY_PROVIDERS.map((provider) => [provider.hub, provider.id] as const));
  const named = saved.flatMap((name) => byHub.get(name) ?? []);
  const rest = FREE_KEY_PROVIDERS.map((provider) => provider.id).filter((id) => !named.includes(id));
  const gemini = named.length === 0 && rest.includes("gemini") ? ["gemini" as const] : [];
  return [...named, ...gemini, ...rest.filter((id) => !gemini.includes(id as "gemini"))];
}

export interface FreeKeysServiceOptions {
  readonly secrets: SecretsDirectory;
  readonly cluster: ClusterKeys;
  /** Base URL of the in-cluster llm-hub on the loopback forward. */
  readonly hubUrl: () => string;
  readonly request?: typeof fetch;
  /** Last task test per provider and the runner. Without it rows carry no task test. */
  readonly taskTests?: TaskTests;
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
    return { hub: status.hub, rows, order: effectiveOrder(status.order) };
  }

  /** One real tiny request to the provider through the hub. Never throws and never holds a key. */
  async test(id: FreeKeyProviderId): Promise<FreeKeyTest> {
    const provider = FREE_KEY_PROVIDERS.find((candidate) => candidate.id === id);
    if (provider === undefined) return { ok: false, latencyMs: null, message: "Unknown provider." };
    if (provider.needsKey && this.store.list(id).length === 0) return { ok: false, latencyMs: null, message: `No key saved. Paste a ${provider.name} key above, then test again.` };
    try {
      const res = await (this.options.request ?? fetch)(`${this.options.hubUrl()}/api/profiles/${encodeURIComponent(provider.hub)}/test`, { method: "POST", signal: AbortSignal.timeout(20_000) });
      if (res.status === 404) return { ok: false, latencyMs: null, message: "The llm-hub has no such provider yet. Save a key and wait about 20 seconds for it to restart." };
      if (!res.ok) return { ok: false, latencyMs: null, message: `The llm-hub answered ${res.status}. Check the key, then test again.` };
      const body = (await res.json()) as { ok?: unknown; latency_ms?: unknown; message?: unknown };
      const message = typeof body.message === "string" ? body.message.slice(0, 200) : "";
      return { ok: body.ok === true, latencyMs: typeof body.latency_ms === "number" ? body.latency_ms : null, message: body.ok === true ? message || "Answered." : message || "The provider refused the request. Check the key." };
    } catch {
      return { ok: false, latencyMs: null, message: "The llm-hub does not answer. Check that the sandbox is running, then test again." };
    }
  }

  /** Starts a forced probe pass in the hub for one provider, or all. Returns an error sentence or null. */
  async probe(id?: FreeKeyProviderId): Promise<string | null> {
    const provider = id === undefined ? undefined : FREE_KEY_PROVIDERS.find((candidate) => candidate.id === id);
    try {
      const res = await (this.options.request ?? fetch)(`${this.options.hubUrl()}/api/free/probe`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(provider === undefined ? {} : { provider: provider.hub }),
        signal: AbortSignal.timeout(10_000),
      });
      if (res.status === 404 || res.status === 405) return "The llm-hub is too old to probe models. Update the llm-hub image.";
      if (!res.ok) return `The llm-hub refused the probe (${res.status}).`;
      return null;
    } catch {
      return "The llm-hub does not answer, so no probe started.";
    }
  }

  /** Saves the order the free groups try providers in, in the hub. */
  async setOrder(order: readonly FreeKeyProviderId[]): Promise<FreeKeys> {
    const names = order.map((id) => FREE_KEY_PROVIDERS.find((candidate) => candidate.id === id)?.hub ?? id);
    try {
      const res = await (this.options.request ?? fetch)(`${this.options.hubUrl()}/api/free/order`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ order: names }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new OrderSaveError(`The llm-hub refused the order (${res.status}). Update the llm-hub image, then try again.`);
    } catch (error: unknown) {
      if (error instanceof OrderSaveError) throw error;
      throw new OrderSaveError("The llm-hub does not answer, so the order was not saved. Try again when it is reachable.");
    }
    return this.list();
  }

  /** Adds many keys with one Secret update and one hub restart. Duplicates and over-limit lines are reported, not fatal. */
  async importKeys(input: FreeKeyImportInput): Promise<FreeKeyImported> {
    const results: FreeKeyImported["results"] = [];
    const touched = new Set<FreeKeyProviderId>();
    let extra: Record<string, string> = {};
    for (const item of input.items) {
      const provider = FREE_KEY_PROVIDERS.find((candidate) => candidate.id === item.provider);
      if (provider === undefined || !provider.needsKey) {
        results.push({ provider: item.provider, status: "no_key_needed" });
        continue;
      }
      if (provider.needsAccountId && item.accountId === undefined) {
        results.push({ provider: item.provider, status: "needs_account_id" });
        continue;
      }
      try {
        this.store.add(item.provider, item.key);
      } catch (error: unknown) {
        if (error instanceof DuplicateKeyError) results.push({ provider: item.provider, status: "duplicate" });
        else if (error instanceof KeyLimitError) results.push({ provider: item.provider, status: "limit" });
        else throw error;
        continue;
      }
      if (provider.needsAccountId && item.accountId !== undefined) {
        this.options.secrets.write(ACCOUNT_ID_FILE, item.accountId);
        extra = { ...extra, [ACCOUNT_ID_FILE]: item.accountId };
      }
      touched.add(item.provider);
      results.push({ provider: item.provider, status: "saved" });
    }
    if (touched.size === 0) return { file: true, secret: false, restarted: false, error: "", keys: await this.list(), results };
    const entries = [...touched].reduce<Record<string, string | null>>((all, id) => ({ ...all, ...this.store.secretEntries(id) }), { ...extra });
    return { ...(await this.publishEntries(entries)), results };
  }

  /** Starts one task test in the public test repository. Throws TaskTestBusyError or NoTaskTestError. */
  startTaskTest(id: FreeKeyProviderId): TaskTest {
    if (this.options.taskTests === undefined) throw new NoTaskTestError("task tests are not available");
    return this.options.taskTests.start(id);
  }

  /** Starts a task test of a harness or native source (budget source id). */
  startSourceTest(sourceId: string): TaskTest {
    if (this.options.taskTests === undefined) throw new NoTaskTestError("task tests are not available");
    return this.options.taskTests.start(sourceId);
  }

  /** The last task test per budget source id. */
  sourceTests(): Readonly<Record<string, TaskTest>> {
    return this.options.taskTests?.all() ?? {};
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
    return this.publishEntries({ ...extra, ...this.store.secretEntries(id) });
  }

  private async publishEntries(entries: Record<string, string | null>): Promise<FreeKeySaved> {
    let secret = false;
    let restarted = false;
    let error = "";
    try {
      await this.options.cluster.store(entries);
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
      taskTest: this.options.taskTests?.get(provider.id) ?? null,
      verification: hub?.verification ?? "unknown",
      candidateCount: hub?.candidateCount ?? 0,
      verifiedCount: hub?.verifiedCount ?? 0,
      probing: hub?.probing ?? false,
      verificationReason: hub?.verificationReason ?? "",
      models_verified: hub?.models_verified ?? [],
      cooldownReason: state === "cooling" ? (hub?.cooldownReason ?? "") : "",
      cooledUntilMs: state === "cooling" ? (hub?.cooledUntilMs ?? null) : null,
    };
  }
}
