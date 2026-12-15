import { CARD_OF_KIND, type CredentialEntry, type CredentialKind } from "./credential-types";
import { MODEL_PROVIDER_CREDENTIALS } from "./model-provider-credentials";
import { OTHER_CREDENTIALS, RANKING_CREDENTIALS } from "./other-credentials";

export { CARD_OF_KIND, CREDENTIAL_KINDS } from "./credential-types";
export type { CredentialEntry, CredentialKind, CredentialValidation } from "./credential-types";

/**
 * Every credential or setting the sandbox supports. Setup > Models renders one card per kind from this list.
 * Add an entry here (docs/adding-a-credential.md) and the card shows it.
 */
export const CREDENTIAL_CATALOG: readonly CredentialEntry[] = [...MODEL_PROVIDER_CREDENTIALS, ...RANKING_CREDENTIALS, ...OTHER_CREDENTIALS];

export function credentialsOfKind(...kinds: readonly CredentialKind[]): CredentialEntry[] {
  return CREDENTIAL_CATALOG.filter((entry) => kinds.includes(entry.kind));
}

export function credentialById(id: string): CredentialEntry | undefined {
  return CREDENTIAL_CATALOG.find((entry) => entry.id === id);
}

/** The entries a card renders. Internal tokens have no card. */
export function credentialsOfCard(card: (typeof CARD_OF_KIND)[CredentialKind]): CredentialEntry[] {
  return CREDENTIAL_CATALOG.filter((entry) => CARD_OF_KIND[entry.kind] === card);
}
