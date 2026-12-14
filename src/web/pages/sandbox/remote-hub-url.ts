const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

/**
 * The address a browser on this Mac opens for the llm-hub of a remote host: the host's own address from its
 * registration, with the port of the hub forward. Null when the host is registered by a loopback address,
 * because that name points at this Mac, not at the remote.
 */
export function remoteHubUrl(hostUrl: string, hubUrl: string): string | null {
  try {
    const host = new URL(hostUrl).hostname;
    const port = new URL(hubUrl).port;
    if (host === "" || port === "" || LOOPBACK.has(host)) return null;
    return `http://${host}:${port}`;
  } catch {
    return null;
  }
}
