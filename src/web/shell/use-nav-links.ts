import { useNoLocalSandbox, useSandboxVisible } from "../api/queries";
import { useLlmHub } from "../pages/sandbox/use-llm-hub";
import { NAV_LINKS, SANDBOX_LINKS } from "../router/route";

const SANDBOX_HREF = "#/sandbox";

type NavLink = { href: string; label: string; external?: boolean };

/** The menu entries to show. Sandbox is left out until the server says this host may see it (or install it). */
export function useNavLinks(): readonly NavLink[] {
  const { visible, install } = useSandboxVisible();
  return visible || install ? NAV_LINKS : NAV_LINKS.filter((link) => link.href !== SANDBOX_HREF);
}

/** The Sandbox sub menu. The owner of a host without agent-sandbox sees every entry: each shows the empty state, Setup keeps the Install card. */
export function useSandboxMenu(): readonly NavLink[] {
  const { visible, install } = useSandboxVisible();
  const hub = useLlmHub();
  const none = useNoLocalSandbox();
  if (visible) return hub.enabled && (hub.local || hub.remoteUrl !== null) ? [...SANDBOX_LINKS, { href: hub.local ? hub.url : hub.remoteUrl ?? hub.url, label: "LLM Hub", external: true }] : SANDBOX_LINKS;
  if (!install) return [];
  return none ? SANDBOX_LINKS : SANDBOX_LINKS.filter((link) => link.screen === "setup");
}
