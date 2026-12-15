/** What a credential is. Each owner-facing kind has one card in Setup > Models (see `CARD_OF_KIND`). */
export const CREDENTIAL_KINDS = [
  "model-provider-key",
  "ranking-source-key",
  "ranking-source-file",
  "ranking-source-public",
  "harness-login",
  "github-token",
  "internal-token",
] as const;

export type CredentialKind = (typeof CREDENTIAL_KINDS)[number];

/** The Setup card that renders a kind. `none` is for a token the owner never supplies. */
export const CARD_OF_KIND: Readonly<Record<CredentialKind, "free-keys" | "ranking" | "harness-logins" | "github-token" | "none">> = {
  "model-provider-key": "free-keys",
  "ranking-source-key": "ranking",
  "ranking-source-file": "ranking",
  "ranking-source-public": "ranking",
  "harness-login": "harness-logins",
  "github-token": "github-token",
  "internal-token": "none",
};

/** How the page checks the credential with one cheap call. */
export type CredentialValidation =
  | { readonly type: "hub-status"; readonly call: string }
  | { readonly type: "http"; readonly call: string }
  | { readonly type: "file"; readonly call: string }
  | { readonly type: "none"; readonly call: string };

export interface CredentialEntry {
  readonly id: string;
  readonly name: string;
  readonly kind: CredentialKind;
  /** File name (without extension) of the logo in `src/web/pages/sandbox/free-logos`. */
  readonly logo: string;
  readonly usedFor: string;
  /** The secrets file name and the helm value or env var that carry it. */
  readonly storedIn: string;
  /** Data policy or licence note. */
  readonly policy: string;
  /** Where the owner creates the credential. */
  readonly keyUrl: string;
  readonly steps: readonly string[];
  /** "yes", "no" or "check on the site". */
  readonly card: string;
  readonly phone: string;
  readonly limits: string;
  readonly validation: CredentialValidation;
  /** Every env var and secret file name the code reads for this credential. A test finds the names in the code and requires each one here. */
  readonly reads: readonly string[];
}
