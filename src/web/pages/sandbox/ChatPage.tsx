import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button, EmptyState } from "../../components";
import { PageLoader } from "../../components/Skeleton";
import type { SandboxSession } from "../../../shared/dto/sandbox-chat";
import { hostQueryKey } from "../../api/hosts";
import { NewSession } from "./NewSession";
import { SandboxInstalledGate } from "./sandbox-installed";
import { SessionList } from "./SessionList";
import { SessionPane } from "./SessionPane";
import { useChatSessionList } from "./use-chat-sessions";
import { useSandboxRepos } from "./use-sandbox-repos";
import "./sandbox.css";
import "./sandbox-tasks.css";
import "./chat-sessions.css";

export { newChatId } from "./chat-id";

const SELECTED_KEY = "orch.sandbox.chat.session";

function hashChatId(): string | null {
  const id = new URLSearchParams(window.location.hash.split("?")[1] ?? "").get("chat");
  return id === null || id === "" ? null : id;
}

function storedId(): string | null {
  const linked = hashChatId();
  if (linked !== null) return linked;
  try {
    return sessionStorage.getItem(SELECTED_KEY);
  } catch {
    return null;
  }
}

function remember(id: string | null): void {
  try {
    if (id === null) sessionStorage.removeItem(SELECTED_KEY);
    else sessionStorage.setItem(SELECTED_KEY, id);
  } catch {
    // storage may be blocked: the selection then lives only in memory
  }
}

export function ChatPage() {
  return <SandboxInstalledGate><ChatContent /></SandboxInstalledGate>;
}

type MobileView = "list" | "pane";

function ChatContent() {
  const repos = useSandboxRepos();
  const list = useChatSessionList();
  const client = useQueryClient();
  const [activeId, setActiveId] = useState<string | null>(storedId);
  const [creating, setCreating] = useState(false);
  const [view, setView] = useState<MobileView>(activeId === null ? "list" : "pane");

  const refreshList = useCallback((): void => {
    void client.invalidateQueries({ queryKey: [`${hostQueryKey()}:sandbox-chat-sessions`] });
  }, [client]);

  const verified = useRef(false);
  useEffect(() => {
    if (list.state !== "ready" || verified.current) return;
    verified.current = true;
    if (activeId !== null && !list.sessions.some((session) => session.id === activeId)) {
      // The id came from storage and no longer exists on the dispatcher.
      remember(null);
      setActiveId(null);
      setView("list");
    }
  }, [list.state, list.sessions, activeId]);

  const select = (id: string): void => {
    remember(id);
    setActiveId(id);
    setCreating(false);
    setView("pane");
  };
  const created = (session: SandboxSession): void => {
    refreshList();
    select(session.id);
  };
  const startNew = (): void => {
    setCreating(true);
    setView("pane");
  };

  if (repos.state === "loading") return <div className="sbx-page"><PageLoader label="Loading repositories…" onRetry={repos.refetch} /></div>;
  if (repos.state === "error") {
    return (
      <div className="sbx-page">
        <div className="page-error" role="alert">
          <h2>Repositories failed to load</h2>
          <p className="muted">{repos.message}</p>
          <Button onClick={repos.refetch}>Retry</Button>
        </div>
      </div>
    );
  }
  if (repos.state === "empty") {
    return <div className="sbx-page"><EmptyState title="No repositories allowed yet" action={<a className="button primary" href="#/sandbox/setup">Open Setup</a>}>{repos.message}</EmptyState></div>;
  }

  let main;
  if (creating || activeId === null) main = <div className="sbc-pane"><NewSession repos={repos.repos} onCreated={created} /></div>;
  else main = <SessionPane key={activeId} id={activeId} allowed={repos.repos} onChanged={refreshList} onOpenList={() => setView("list")} />;

  return (
    <div className="sbx-page">
      <div className="sbc-shell" data-view={view}>
        <SessionList state={list.state} message={list.message} sessions={list.sessions} activeId={creating ? null : activeId} onSelect={select} onNew={startNew} onRetry={list.refetch} />
        {main}
      </div>
    </div>
  );
}
