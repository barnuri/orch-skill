import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const TOKEN_TTL_S = 7 * 24 * 3600;

export interface TokenFields {
  token_hash?: string | null;
  token_expires?: number | null;
  token_used?: boolean;
}

const hash = (token: string): string => createHash("sha256").update(token).digest("hex");

/** A fresh per-fire token: the raw value goes to the notification, only its hash is stored. */
export function newToken(nowS: number = Math.floor(Date.now() / 1000)): { token: string; fields: Required<TokenFields> } {
  const token = randomBytes(32).toString("hex");
  return { token, fields: { token_hash: hash(token), token_expires: nowS + TOKEN_TTL_S, token_used: false } };
}

/** True when `token` matches, is unused and has not expired. The caller marks the entry used. */
export function verifyToken(entry: TokenFields, token: string, nowS: number = Math.floor(Date.now() / 1000)): boolean {
  if (!entry.token_hash || entry.token_used === true || typeof token !== "string" || token === "") return false;
  if ((entry.token_expires ?? 0) <= nowS) return false;
  const a = Buffer.from(hash(token));
  const b = Buffer.from(entry.token_hash);
  return a.length === b.length && timingSafeEqual(a, b);
}
