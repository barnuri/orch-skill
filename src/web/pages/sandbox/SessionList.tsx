import { Button, Chip, EmptyState } from "../../components";
import { Skeleton } from "../../components/Skeleton";
import type { SandboxSession } from "../../../shared/dto/sandbox-chat";
import { rel } from "../../lib/format";

interface Props {
  readonly state: "loading" | "error" | "ready";
  readonly message: string;
  readonly sessions: readonly SandboxSession[];
  readonly activeId: string | null;
  readonly onSelect: (id: string) => void;
  readonly onNew: () => void;
  readonly onRetry: () => void;
}

const shortRepo = (full: string): string => full.slice(full.indexOf("/") + 1);

export function repoSummary(repos: readonly string[]): string {
  const first = repos[0];
  if (first === undefined) return "no repositories";
  return repos.length === 1 ? first : `${shortRepo(first)} +${repos.length - 1}`;
}

/** All chat sessions, newest activity first, with a running and a waiting badge. */
export function SessionList({ state, message, sessions, activeId, onSelect, onNew, onRetry }: Props) {
  let body;
  if (state === "loading") body = <Skeleton rows={5} onRetry={onRetry} />;
  else if (state === "error") {
    body = (
      <div className="page-error" role="alert">
        <h2>Chats failed to load</h2>
        <p className="muted">{message}</p>
        <Button onClick={onRetry}>Retry</Button>
      </div>
    );
  } else if (sessions.length === 0) {
    body = <EmptyState title="No chats yet" action={<Button variant="primary" onClick={onNew}>New chat</Button>}>Pick the repositories to read, then ask about the code.</EmptyState>;
  } else {
    body = (
      <ul className="sbc-list" aria-label="Chat sessions">
        {sessions.map((session) => (
          <li key={session.id}>
            <button type="button" className="sbc-row" aria-current={session.id === activeId ? "true" : undefined} onClick={() => onSelect(session.id)}>
              <span className="sbc-row-title" dir="auto">{session.title === "" ? "Untitled chat" : session.title}</span>
              <span className="sbc-row-meta">
                <span className="mono" title={session.repos.join(", ")}>{repoSummary(session.repos)}</span>
                <span>{rel(session.last_activity ?? null)}</span>
              </span>
              {session.running || session.waiting ? (
                <span className="sbc-row-badges">
                  {session.running ? <Chip status="running">running</Chip> : null}
                  {session.waiting ? <Chip status="waiting" title="The agent asked a question and waits for your answer">waiting</Chip> : null}
                </span>
              ) : null}
            </button>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <div className="sbc-side">
      <div className="sbc-side-head">
        <h2>Chats</h2>
        <Button variant="primary" onClick={onNew}>New chat</Button>
      </div>
      {body}
    </div>
  );
}
