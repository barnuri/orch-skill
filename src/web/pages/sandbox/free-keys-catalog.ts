import { credentialById } from "../../../shared/credentials/credential-catalog";
import type { FreeKeyProviderId } from "../../../shared/free-key-providers";
import { logoOf } from "./credential-logos";

export interface FreeKeyGuide {
  readonly logo: string;
  /** Where the owner creates the key. */
  readonly keyUrl: string;
  /** "yes", "no" or "check on the site". */
  readonly card: string;
  readonly phone: string;
  readonly limits: string;
  readonly steps: readonly string[];
}

/** What the owner needs to get a key, read from the credential catalog. A fact the page cannot promise says "check on the site". */
export function freeKeyGuide(provider: FreeKeyProviderId): FreeKeyGuide {
  const entry = credentialById(provider);
  if (entry === undefined) throw new Error(`no credential catalog entry for ${provider}`);
  return { logo: logoOf(entry.logo), keyUrl: entry.keyUrl, card: entry.card, phone: entry.phone, limits: entry.limits, steps: entry.steps };
}
