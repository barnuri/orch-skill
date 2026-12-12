import { useSandboxVisible } from "../api/queries";
import { NAV_LINKS } from "../router/route";

const SANDBOX_HREF = "#/sandbox";

/** The menu entries to show. Sandbox is left out until the server says this host may see it. */
export function useNavLinks(): readonly { href: string; label: string }[] {
  const { visible } = useSandboxVisible();
  return visible ? NAV_LINKS : NAV_LINKS.filter((link) => link.href !== SANDBOX_HREF);
}
