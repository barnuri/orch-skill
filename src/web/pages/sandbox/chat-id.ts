/** The id the legacy one-shot `POST /chat` expects. Kept for the contract test of that route. */
export function newChatId(): string {
  return `c-${crypto.randomUUID()}`;
}
