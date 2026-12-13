/** Turns the bare "not found" of a host without the sandbox routes into a sentence that says what to do. */
export function sandboxErrorText(message: string): string {
  return /^\s*(not found|404.*)\s*$/i.test(message)
    ? "This host does not offer the sandbox. Install the sandbox on it from Setup, or update its orch."
    : message;
}
