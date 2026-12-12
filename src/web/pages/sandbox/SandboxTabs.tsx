const TABS = [
  { href: "#/sandbox", label: "Setup", screen: "overview" },
  { href: "#/sandbox/tasks", label: "Tasks", screen: "tasks" },
  { href: "#/sandbox/chat", label: "Chat", screen: "chat" },
] as const;

/** Links between Setup, Tasks and Chat. The caller renders it only when agent-sandbox is installed. */
export function SandboxTabs({ current }: { readonly current: "overview" | "tasks" | "chat" }) {
  return (
    <nav className="sandbox-tabs" aria-label="Sandbox sections">
      {TABS.map((tab) => (
        <a key={tab.href} href={tab.href} aria-current={tab.screen === current ? "page" : undefined}>{tab.label}</a>
      ))}
    </nav>
  );
}
