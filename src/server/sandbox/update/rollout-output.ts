interface RolloutProcess {
  readonly stdout: ReadableStream<Uint8Array>;
  readonly stderr: ReadableStream<Uint8Array>;
  readonly exited: Promise<number>;
}

async function readLines(stream: ReadableStream<Uint8Array>, onLine: (line: string) => void): Promise<void> {
  const decoder = new TextDecoder();
  let rest = "";
  let failure: { readonly error: unknown } | undefined;
  for await (const chunk of stream) {
    // Keep draining after a handler fails. Otherwise the writer may block on a full pipe before exit.
    if (failure !== undefined) { continue; }
    try {
      rest += decoder.decode(chunk, { stream: true });
      const parts = rest.split(/\r?\n/);
      rest = parts.pop() ?? "";
      for (const part of parts) { onLine(part); }
    } catch (error: unknown) {
      failure = { error };
    }
  }
  if (failure !== undefined) { throw failure.error; }
  rest += decoder.decode();
  if (rest !== "") { onLine(rest); }
}

async function readStderr(stream: ReadableStream<Uint8Array>, onLine?: (line: string) => void): Promise<string> {
  if (onLine === undefined) { return new Response(stream).text(); }
  await readLines(stream, onLine);
  return "";
}

/** A reader failure must not unwind the caller's lease while the rollout child is alive. */
export async function rolloutOutput(proc: RolloutProcess, onLine: (line: string) => void, onErrorLine?: (line: string) => void): Promise<{ code: number; stderr: string }> {
  const [out, err, exit] = await Promise.allSettled([
    readLines(proc.stdout, onLine),
    readStderr(proc.stderr, onErrorLine),
    proc.exited,
  ]);
  if (exit.status === "rejected") { throw exit.reason; }
  if (out.status === "rejected") { throw out.reason; }
  if (err.status === "rejected") { throw err.reason; }
  return { code: exit.value, stderr: err.value };
}
