import { useEffect, useRef, useState } from "react";
import type { SandboxChatMessage } from "../../../shared/dto/sandbox";
import { describeFailure } from "../../api/result";
import { sandboxApi, streamChat } from "../../api/sandbox";
import { Button, Chip, EmptyState, PageHead, Select } from "../../components";
import { PageLoader } from "../../components/Skeleton";
import { useToast } from "../../components/Toast";
import { SandboxInstalledGate } from "./sandbox-installed";
import { defaultPrivacy, useSandboxRepos } from "./use-sandbox-repos";
import { hashParam } from "./TasksPage";
import "./sandbox.css";
import "./sandbox-tasks.css";

export function newChatId(): string {
  return `c-${crypto.randomUUID()}`;
}

export function ChatPage() {
  return <SandboxInstalledGate><ChatContent /></SandboxInstalledGate>;
}

function ChatContent() {
  const repos = useSandboxRepos();
  const push = useToast();
  const [repo, setRepo] = useState("");
  const [chatId, setChatId] = useState(newChatId);
  const [messages, setMessages] = useState<readonly SandboxChatMessage[]>([]);
  const [draft, setDraft] = useState(() => hashParam("q") ?? "");
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState("");
  const abort = useRef<AbortController | null>(null);

  useEffect(() => {
    const first = repos.repos[0];
    if (repo === "" && first !== undefined) setRepo(first.full_name);
  }, [repo, repos.repos]);
  useEffect(() => () => abort.current?.abort(), []);

  const autoSend = useRef(hashParam("q") !== null);
  const selected = repos.repos.find((item) => item.full_name === repo);
  const policy = selected === undefined ? null : defaultPrivacy(selected);

  const reset = (next: string): void => {
    abort.current?.abort();
    setRepo(next);
    setChatId(newChatId());
    setMessages([]);
    setError("");
    setStreaming(false);
  };

  const send = async (): Promise<void> => {
    const text = draft.trim();
    if (text === "" || selected === undefined || streaming) return;
    const history: SandboxChatMessage[] = [...messages, { role: "user", content: text }];
    setMessages([...history, { role: "assistant", content: "" }]);
    setDraft("");
    setError("");
    setStreaming(true);
    const controller = new AbortController();
    abort.current = controller;
    let answer = "";
    try {
      const id = await streamChat({ chat_id: chatId, repo: selected.full_name, messages: history }, (chunk) => {
        answer += chunk;
        setMessages([...history, { role: "assistant", content: answer }]);
      }, controller.signal);
      setChatId(id);
      if (answer === "") setMessages(history);
    } catch (cause: unknown) {
      if (!controller.signal.aborted) {
        setError(cause instanceof Error ? cause.message : "The chat failed.");
        setMessages(answer === "" ? history : [...history, { role: "assistant", content: answer }]);
      }
    } finally {
      setStreaming(false);
    }
  };

  useEffect(() => {
    // A question typed on the Overview page starts the chat once, as soon as a repository is selected.
    if (!autoSend.current || selected === undefined || draft.trim() === "") return;
    autoSend.current = false;
    void send();
  });

  const createTask = async (): Promise<void> => {
    const result = await sandboxApi.chatToTask(chatId);
    if (result.kind !== "ok") {
      push("error", describeFailure(result, "Could not create the task"));
      return;
    }
    push("ok", `Task ${result.body.id} created from this chat`);
    location.hash = "#/sandbox/tasks";
  };

  let body;
  if (repos.state === "loading") body = <PageLoader label="Loading repositories…" onRetry={repos.refetch} />;
  else if (repos.state === "error") {
    body = (
      <div className="page-error" role="alert">
        <h2>Repositories failed to load</h2>
        <p className="muted">{repos.message}</p>
        <Button onClick={repos.refetch}>Retry</Button>
      </div>
    );
  } else if (repos.state === "empty") {
    body = <EmptyState title="No repositories allowed yet" action={<a className="button primary" href="#/sandbox/setup">Open Setup</a>}>{repos.message}</EmptyState>;
  } else {
    body = (
      <div className="sandbox-chat">
        <div className="sandbox-chat-bar">
          <Select value={repo} aria-label="Chat repository" options={repos.repos.map((item) => ({ value: item.full_name, label: item.full_name }))} onChange={reset} />
          <Chip status="skipped" title="The chat worker clones the repository read-only. It cannot push.">read-only</Chip>
          {policy === null ? null : <Chip status={policy.value === "no-train" ? "done" : "waiting"} title={policy.reason}>{policy.value === "no-train" ? "no-train" : "may-train"}</Chip>}
          <Button disabled={messages.length === 0 || streaming} onClick={() => { void createTask(); }}>Create task from this chat</Button>
        </div>
        {messages.length === 0 ? <EmptyState title="Ask about this repository">The chat can read the code but cannot change it. When you know what to change, create a task from the chat.</EmptyState> : (
          <ol className="sandbox-chat-log" aria-label="Chat messages" aria-live="polite">
            {messages.map((message, index) => <li key={index} data-role={message.role}><strong>{message.role === "user" ? "You" : "Agent"}</strong><p>{message.content === "" ? "Thinking…" : message.content}</p></li>)}
          </ol>
        )}
        {error === "" ? null : <div className="page-error" role="alert"><p>{error}</p></div>}
        <form className="sandbox-chat-compose" aria-label="Chat message" onSubmit={(event) => { event.preventDefault(); void send(); }}>
          <textarea className="sandbox-input" rows={2} value={draft} aria-label="Message" placeholder="Ask a question about the code" onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void send(); } }} />
          <Button variant="primary" type="submit" disabled={streaming || draft.trim() === ""}>{streaming ? "Answering…" : "Send"}</Button>
        </form>
      </div>
    );
  }
  return (
    <div className="sbx-page">
      {body}
    </div>
  );
}
