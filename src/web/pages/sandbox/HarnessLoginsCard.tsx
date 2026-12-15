import { Chip } from "../../components";
import { credentialsOfCard } from "../../../shared/credentials/credential-catalog";
import { CopilotLoginRow } from "./CopilotLoginRow";
import { CredentialRow } from "./CredentialRow";
import { SetupCard } from "./SetupCard";
import { useSandboxVisible } from "../../api/queries";

/** Opt-in harness logins (Cline, Gemini CLI, Cursor agent). Each is off until the owner enables it on the host. */
export function HarnessLoginsCard() {
  const { install } = useSandboxVisible();
  if (!install) return null;
  const entries = credentialsOfCard("harness-logins");
  if (entries.length === 0) return null;
  return (
    <SetupCard title="Harness logins" hint="Personal-account logins that harnesses can use. All are off by default: a login may be rate limited or banned for automated use." wide className="sbx-fk-card">
      <ul className="sbx-fk-list" aria-label="Harness logins">
        {entries.map((entry) => entry.id === "copilot-cli-login" ? <CopilotLoginRow key={entry.id} entry={entry} /> : <CredentialRow key={entry.id} entry={entry} chips={<Chip status="skipped">Not enabled</Chip>} />)}
      </ul>
    </SetupCard>
  );
}
