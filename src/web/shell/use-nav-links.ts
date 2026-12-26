import { useQuery } from "@tanstack/react-query";
import { api } from "../api/client";
import { useNoLocalSandbox, useSandboxVisible } from "../api/queries";
import { useLlmHub } from "../pages/sandbox/use-llm-hub";
import { NAV_LINKS, SANDBOX_LINKS } from "../router/route";

const SANDBOX_HREF = "#/sandbox";

type NavLink = { href: string; label: string; external?: boolean; icon?: string };

/** The menu entries to show. Sandbox is left out until the server says this host may see it (or install it). */
export function useNavLinks(): readonly NavLink[] {
  const { visible, install } = useSandboxVisible();
  return visible || install ? NAV_LINKS : NAV_LINKS.filter((link) => link.href !== SANDBOX_HREF);
}

/** The web terminal link of this dashboard's own settings; empty while unset. */
function useTerminalLink(): readonly NavLink[] {
  const query = useQuery({
    queryKey: ["local-server-info"],
    staleTime: 60_000,
    retry: false,
    queryFn: async () => {
      const result = await api.getLocalServerInfo();
      return result.kind === "ok" ? result.body : null;
    },
  });
  const url = query.data?.sandbox_terminal_url;
  return url ? [{ href: url, label: "Terminal", external: true, icon: "#/sandbox/terminal" }] : [];
}

/** The Sandbox sub menu. The owner of a host without agent-sandbox sees every entry: each shows the empty state, Setup keeps the Install card. */
export function useSandboxMenu(): readonly NavLink[] {
  const { visible, install } = useSandboxVisible();
  const hub = useLlmHub();
  const none = useNoLocalSandbox();
  const terminal = useTerminalLink();
  if (visible) {
    const hubLink = hub.enabled && (hub.local || hub.remoteUrl !== null) ? [{ href: hub.local ? hub.url : hub.remoteUrl ?? hub.url, label: "LLM Hub", external: true }] : [];
    return [...SANDBOX_LINKS, ...hubLink, ...terminal];
  }
  if (!install) return [];
  return [...(none ? SANDBOX_LINKS : SANDBOX_LINKS.filter((link) => link.screen === "setup")), ...terminal];
}
