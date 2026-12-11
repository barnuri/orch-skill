import { Button, Chip, PanelBox } from "../../components";
import { SandboxLayout } from "./SandboxLayout";

const ACCOUNTS = [
  { provider: "GitHub", handle: "barnuri", usedBy: "Copilot CLI", lastCheck: "2 min ago", state: "done" },
  { provider: "Kilo", handle: "sandbox-bot", usedBy: "Kilo", lastCheck: "18 min ago", state: "done" },
  { provider: "Google", handle: "sandbox.ops", usedBy: "Antigravity", lastCheck: "not checked", state: "attention" },
] as const;

export function AccountsPage() {
  return (
    <SandboxLayout screen="accounts" title="Accounts" demoData subtitle="Bot accounts are used only by the harness that needs a first-party login." toolbar={<Button>Check all accounts</Button>}>
      <PanelBox className="sandbox-accounts-ledger">
        <div className="sandbox-panel-head"><h2>Login accounts</h2><span>handles only · no passwords</span></div>
        {ACCOUNTS.map((account) => (
          <article className="sandbox-account-row" key={account.provider}>
            <div><span className="sandbox-account-provider">{account.provider}</span><strong className="mono">@{account.handle}</strong></div>
            <span>{account.usedBy}</span>
            <span className="muted">checked {account.lastCheck}</span>
            <Chip status={account.state === "done" ? "done" : "waiting"}>{account.state === "done" ? "verified" : "needs check"}</Chip>
            <Button>{account.state === "done" ? "Re-check" : "Verify"}</Button>
          </article>
        ))}
      </PanelBox>
      <div className="sandbox-callout"><strong>Worker credentials are isolated.</strong><span>Each login volume mounts read-only into only the harness Job that needs it.</span></div>
    </SandboxLayout>
  );
}
