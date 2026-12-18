import { expect, test } from "bun:test";
import { newToken, TOKEN_TTL_S, verifyToken } from "./tokens";

test("token verifies once-shaped, expires, rejects wrong and used", () => {
  const { token, fields } = newToken(1000);
  expect(fields.token_hash).not.toContain(token);
  expect(verifyToken(fields, token, 1001)).toBe(true);
  expect(verifyToken(fields, "nope", 1001)).toBe(false);
  expect(verifyToken(fields, token, 1000 + TOKEN_TTL_S)).toBe(false);
  expect(verifyToken({ ...fields, token_used: true }, token, 1001)).toBe(false);
  expect(verifyToken({}, token, 1)).toBe(false);
});
