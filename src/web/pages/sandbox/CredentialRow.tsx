import type { ReactNode } from "react";
import { Disclosure } from "../../components";
import type { CredentialEntry } from "../../../shared/credentials/credential-catalog";
import { CREDENTIAL_LOGOS } from "./credential-logos";

interface Props {
  readonly entry: CredentialEntry;
  /** Chips next to the name: status, state. */
  readonly chips?: ReactNode;
  /** Right side of the head: test button, site link. */
  readonly actions?: ReactNode;
  /** Lines under the head: last fetch, reason. */
  readonly meta?: ReactNode;
  /** Paste box and its buttons. */
  readonly children?: ReactNode;
}

/**
 * One row of a credential card, drawn from a catalog entry: logo, name, what it is used for, the licence line, where it is
 * stored and how to get it. Every credential card uses this row, so a new catalog entry looks the same everywhere.
 */
export function CredentialRow({ entry, chips, actions, meta, children }: Props) {
  const logo = CREDENTIAL_LOGOS[entry.logo];
  return (
    <li className="sbx-fk-row sbx-cred-row" data-credential={entry.id}>
      <div className="sbx-fk-head">
        <span className="sbx-fk-logo">{logo === undefined ? null : <img src={logo} alt="" width={28} height={28} />}</span>
        <strong className="sbx-fk-name">{entry.name}</strong>
        {chips === undefined ? null : <span className="sbx-fk-chips">{chips}</span>}
        {actions}
      </div>
      <p className="sbx-muted sbx-fk-note">{entry.usedFor}</p>
      {meta}
      <p className="sbx-muted sbx-fk-note sbx-cred-licence" data-testid={`cred-licence-${entry.id}`}>Licence: {entry.policy}</p>
      <p className="sbx-muted sbx-fk-note">Stored in: {entry.storedIn}</p>
      <Disclosure label="How to get it, limits and cost">
        <ol className="sbx-steps">{entry.steps.map((step) => <li key={step}>{step}</li>)}</ol>
        <p className="sbx-muted">Limits: {entry.limits}</p>
        <p className="sbx-muted">Card: {entry.card}. Phone: {entry.phone}.</p>
        <p className="sbx-muted"><a href={entry.keyUrl} target="_blank" rel="noopener noreferrer">{entry.keyUrl}</a></p>
      </Disclosure>
      {children}
    </li>
  );
}
