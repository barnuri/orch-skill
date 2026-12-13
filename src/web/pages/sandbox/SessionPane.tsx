import { useState } from "react";
import { Button, Chip, useToast } from "../../components";
import { Skeleton } from "../../components/Skeleton";
import type { SandboxGroupCreated } from "../../../shared/dto/sandbox";
import type { SandboxSessionTaskReply } from "../../../shared/dto/sandbox-chat";
import { describeFailure } from "../../api/result";
import { chatSessionsApi } from "../../api/sandbox-chat";
import { QuestionCard } from "../../chats/QuestionCard";
import { VirtualMessages } from "../../chats/VirtualMessages";
import { RepoPicker } from "./RepoPicker";
import { defaultPrivacy, type SandboxRepo } from "./use-sandbox-repos";
import { useSessionThread } from "./use-chat-sessions";

interface Props {
  readonly id: string;
  readonly allowed: readonly SandboxRepo[];
  readonly onChanged: () => void;
  readonly onOpenList: () => void;
}

export function describeCreated(reply: SandboxSessionTaskReply): string {
  if ("group_id" in reply) {
    const group = reply as SandboxGroupCreated;
    const failed = group.children.filter((child) => child.error !== null).length;
    const made = group.children.length - failed;
    return `Task group ${group.group_id}: ${made} issue${made === 1 ? "" : "s"} created${failed > 0 ? `, ${failed} failed` : ""}`;
  }
  return `Task ${reply.id} created from this chat`;
}

/** The transcript, question card, repo set and composer of one session. */
export function SessionPane({ id, allowed, onChanged, onOpenList }: Props) {
  const thread = useSessionThread(id, onChanged);
  const toast = useToast();
  const [draft, setDraft] = useState("");
  const [reposOpen, setReposOpen] = useState(false);
  const [creating, setCreating] = useState(false);

  if (thread.state === "loading") return <div className="sbc-pane"><Skeleton rows={4} onRetry={thread.refetch} /></div>;
  if (thread.state === "error" || thread.session === null) {
    return (
      <div className="sbc-pane">
        <div className="page-error" role="alert">
          <h2>This chat failed to load</h2>
          <p className="muted">{thread.message}</p>
          <Button onClick={thread.refetch}>Retry</Button>
        </div>
      </div>
    );
  }

  const session = thread.session;
  const noTrain = session.repos.some((repo) => {
    const found = allowed.find((item) => item.full_name === repo);
    return found !== undefined && defaultPrivacy(found).value === "no-train";
  });

  const send = async (): Promise<void> => {
    const text = draft.trim();
    if (text === "" || thread.busy) return;
    setDraft("");
    const failure = await thread.send(text);
    if (failure !== null) setDraft(text);
  };

  const createTask = async (): Promise<void> => {
    setCreating(true);
    const result = await chatSessionsApi.createTask(id);
    setCreating(false);
    if (result.kind !== "ok") {
      toast("error", describeFailure(result, "Could not create the task"));
      return;
    }
    toast("ok", describeCreated(result.body));
    location.hash = "#/sandbox/tasks";
  };

  const changeRepos = async (next: string[]): Promise<void> => {
    const failure = await thread.setRepos(next);
    if (failure !== null) toast("error", failure);
  };

  return (
    <section className="sbc-pane chat-view" aria-label="Chat session">
      <header className="sbc-head">
        <Button className="sbc-open-list" onClick={onOpenList} aria-label="Show chats">Chats</Button>
        <h2 dir="auto">{session.title === "" ? "Untitled chat" : session.title}</h2>
        <Chip status="skipped" title="The agent reads the repositories. It cannot push.">read-only</Chip>
        <Chip status={noTrain ? "done" : "waiting"} title={noTrain ? "A repository in this chat is no-train: only models that do not train on prompts run." : "Any model may be used."}>{noTrain ? "no-train" : "may-train"}</Chip>
        <Button aria-expanded={reposOpen} onClick={() => setReposOpen(!reposOpen)}>{session.repos.length === 1 ? session.repos[0] : `${session.repos.length} repositories`}</Button>
        <Button variant="primary" disabled={thread.rows.length === 0 || thread.busy || creating} onClick={() => { void createTask(); }}>Create task from this chat</Button>
      </header>
      {reposOpen ? (
        <div className="sbc-repos">
          <RepoPicker repos={allowed} value={session.repos} disabled={thread.busy} onChange={(next) => { void changeRepos(next); }} />
          <p className="sbc-hint">A change applies from the next message.</p>
        </div>
      ) : null}
      {thread.messages.length === 0 ? (
        <div className="sbc-empty"><p>Ask a question about {session.repos.length === 1 ? "this repository" : "these repositories"}.</p></div>
      ) : (
        <VirtualMessages messages={thread.messages} hasOlder={false} loadingOlder={false} onLoadOlder={async () => undefined} onOpenImage={() => undefined} onRetry={(text) => { void thread.send(text); }} />
      )}
      {thread.error === "" ? null : <div className="sbc-error" role="alert">{thread.error}</div>}
      {thread.pending !== null && !thread.busy ? (
        <QuestionCard key={thread.pending.part.id} pinned part={thread.pending.part} now={Date.now()} onSubmit={(answers) => thread.answer(thread.pending?.part.id ?? "", answers)} />
      ) : null}
      <form className="sbc-compose" aria-label="Chat message" onSubmit={(event) => { event.preventDefault(); void send(); }}>
        <textarea
          className="sandbox-input"
          rows={2}
          value={draft}
          aria-label="Message"
          placeholder="Ask a question about the code"
          dir="auto"
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void send(); } }}
        />
        <Button variant="primary" type="submit" disabled={thread.busy || draft.trim() === ""}>{thread.busy ? "Working…" : "Send"}</Button>
      </form>
    </section>
  );
}
