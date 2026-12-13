import { useSandboxVisible } from "../api/queries";
import { NAV_LINKS, SANDBOX_LINKS } from "../router/route";

const SANDBOX_HREF = "#/sandbox";

type NavLink = { href: string; label: string };

/** The menu entries to show. Sandbox is left out until the server says this host may see it (or install it). */
export function useNavLinks(): readonly NavLink[] {
  const { visible, install } = useSandboxVisible();
  return visible || install ? NAV_LINKS : NAV_LINKS.filter((link) => link.href !== SANDBOX_HREF);
}

/** The Sandbox sub menu. The owner of a host without agent-sandbox sees only Setup, where the Install card is. */
export function useSandboxMenu(): readonly NavLink[] {
  const { visible, install } = useSandboxVisible();
  if (visible) return SANDBOX_LINKS;
  return install ? SANDBOX_LINKS.filter((link) => link.screen === "setup") : [];
}
