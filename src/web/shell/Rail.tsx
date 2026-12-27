import { chatOnlyUrl } from "../chats/chat-only-link";
import { selectedHostSnapshot } from "../api/hosts";
import { NavIcon } from "./NavIcons";
import { UpdatesDot } from "./UpdatesDot";
import { useState } from "react";
import { useWaitingCount } from "../pages/sandbox/use-waiting";
import { useNavLinks, useSandboxMenu } from "./use-nav-links";

const SANDBOX_HREF = "#/sandbox";
const WAITING_HREF = "#/sandbox/waiting";
const GROUP_KEY = "orch-rail-sandbox";

function readOpen(): boolean {
  try {
    return localStorage.getItem(GROUP_KEY) !== "closed";
  } catch {
    return true;
  }
}

/** Sandbox with its sub menu. The group opens on its own when the current page is inside it. */
function SandboxGroup({ current }: { current: string }) {
  const children = useSandboxMenu();
  const inside = current.startsWith(SANDBOX_HREF);
  const [open, setOpen] = useState(readOpen);
  const expanded = open || inside;
  const toggle = (): void => {
    const next = !expanded;
    setOpen(next);
    try {
      localStorage.setItem(GROUP_KEY, next ? "open" : "closed");
    } catch {
      /* storage blocked: the choice lasts for this page */
    }
  };
  const first = children[0];
  const waitingCount = useWaitingCount();
  return (
    <div className="rail-group" data-inside={inside ? "1" : undefined}>
      <div className="rail-row">
        <a href={first?.href ?? SANDBOX_HREF} title="Sandbox" aria-label="Sandbox" aria-current={inside && children.length < 2 ? "page" : undefined}>
          <NavIcon href={SANDBOX_HREF} />
          <span className="rail-label">Sandbox</span>
        </a>
        {children.length < 2 ? null : (
          <button type="button" className="rail-chevron" aria-expanded={expanded} aria-controls="rail-sandbox-menu" aria-label={expanded ? "Collapse Sandbox menu" : "Expand Sandbox menu"} onClick={toggle}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d={expanded ? "M6 9l6 6 6-6" : "M9 6l6 6-6 6"} />
            </svg>
          </button>
        )}
      </div>
      {children.length < 2 || !expanded ? null : (
        <div className="rail-sub" id="rail-sandbox-menu" role="group" aria-label="Sandbox">
          {children.map((link) => (
            <a key={link.href} href={link.href} aria-current={link.href === current ? "page" : undefined} {...(link.external === true ? { target: "_blank", rel: "noopener noreferrer", title: "Opens in a new tab" } : {})}>
              <NavIcon href={link.icon ?? (link.external === true ? "#/sandbox/llm" : link.href)} />
              <span className="rail-label">{link.label}</span>
              {link.href === WAITING_HREF && waitingCount !== null && waitingCount > 0 ? <span className="rail-count" data-testid="waiting-badge" aria-label={`${waitingCount} waiting`}>{waitingCount}</span> : null}
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

export function Rail({ current, collapsed, onToggle }: { current: string; collapsed: boolean; onToggle: () => void }) {
  const links = useNavLinks();
  return (
    <aside className="rail">
      <div className="rail-brand">
        <a href="#/" aria-label="orch home">
          <svg className="brand-mark" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
            <circle cx="12" cy="12" r="3.2" fill="currentColor" stroke="none" />
            <path d="M12 8.8V4M9.2 13.6 5 16M14.8 13.6 19 16" />
            <circle cx="12" cy="3.5" r="1.6" />
            <circle cx="4.2" cy="16.6" r="1.6" />
            <circle cx="19.8" cy="16.6" r="1.6" />
          </svg>
          <span className="rail-label">orch</span>
        </a>
      </div>
      <nav className="rail-nav" aria-label="Sections">
        {links.map((link) => {
          if (link.href === SANDBOX_HREF) return <SandboxGroup key={link.href} current={current} />;
          const item = (
            <a key={link.href} href={link.href} title={link.label} aria-label={link.label} aria-current={link.href === current ? "page" : undefined}>
              <NavIcon href={link.href} />
              <span className="rail-label">{link.label}</span>
              {link.href === "#/updates" ? <UpdatesDot /> : null}
            </a>
          );
          return link.href === "#/chats" ? (
            <div key={link.href} className="rail-row">
              {item}
              <a
                className="rail-open"
                href={chatOnlyUrl(location.origin, null, selectedHostSnapshot().id)}
                target="_blank"
                rel="noopener"
                title="Open chat-only in a new tab"
                aria-label="Open chat-only in a new tab"
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
                </svg>
              </a>
            </div>
          ) : (
            item
          );
        })}
      </nav>
      <button type="button" className="rail-toggle" aria-expanded={!collapsed} aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"} onClick={onToggle}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d={collapsed ? "M9 6l6 6-6 6" : "M15 6l-6 6 6 6"} />
        </svg>
        <span className="rail-label">Collapse</span>
      </button>
    </aside>
  );
}

export function TabBar({ current }: { current: string }) {
  const links = useNavLinks();
  return (
    <nav className="tabbar" aria-label="Sections (mobile)">
      {links.map((link) => (
        <a key={link.href} href={link.href} aria-current={link.href === current || (link.href === SANDBOX_HREF && current.startsWith(SANDBOX_HREF)) ? "page" : undefined}>
          <NavIcon href={link.href} />
          <span>{link.label}</span>
          {link.href === "#/updates" ? <UpdatesDot /> : null}
        </a>
      ))}
    </nav>
  );
}
