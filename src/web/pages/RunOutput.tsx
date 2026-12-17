import { Checkbox } from "../components/Checkbox";
import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "../components/Button";
import { AnsiLog } from "../components/AnsiLog";
import { Chip } from "../components/Chip";
import { Segmented } from "../components/Segmented";
import { fmtDur, rel } from "../lib/format";
import { lineLevel, logStats, looksLikeMarkdown } from "../lib/log-lines";
import { stripAnsi } from "../lib/ansi";
import type { ScheduleRun } from "../../shared/types/schedule";
import "./run-output.css";

const Markdown = lazy(() => import("../chats/Markdown"));
const RENDER_CAP = 4000;

type View = "log" | "markdown";
type Filter = "all" | "problems";

interface RunOutputProps {
  scheduleName: string;
  run: ScheduleRun;
  /** The output text, or undefined while it loads. */
  text: string | undefined;
  /** Position among the schedule's runs, for the previous and next buttons. */
  position: { index: number; total: number };
  onClose: () => void;
  onReload: () => void;
  onStep: (delta: -1 | 1) => void;
}

function statusOf(run: ScheduleRun): { status: string; label: string } {
  return run.status === "ok" ? { status: "done", label: "ok" } : { status: run.status ?? "waiting", label: run.status ?? "never run" };
}

/** The full-screen output of one schedule run: coloured log lines or rendered Markdown, with search, a problems filter, copy and download. */
export function RunOutput({ scheduleName, run, text, position, onClose, onReload, onStep }: RunOutputProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [wrap, setWrap] = useState(true);
  const [all, setAll] = useState(false);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    const node = dialog.current;
    if (node !== null && !node.open) {
      node.showModal();
    }
  }, []);
  const lines = useMemo(() => (text === undefined || text.trim() === "" ? [] : text.replace(/\n$/, "").split("\n")), [text]);
  const stats = useMemo(() => logStats(lines), [lines]);
  const markdown = text !== undefined && looksLikeMarkdown(text);
  const mode: View = view ?? (markdown ? "markdown" : "log");
  const needle = query.trim().toLowerCase();
  const shown = useMemo(
    () =>
      lines
        .map((line, i) => ({ line, n: i + 1, level: lineLevel(line) }))
        .filter((row) => (filter === "problems" ? row.level === "error" || row.level === "warn" : true))
        .filter((row) => needle === "" || stripAnsi(row.line).toLowerCase().includes(needle)),
    [lines, filter, needle],
  );
  const visible = all ? shown : shown.slice(0, RENDER_CAP);
  const { status, label } = statusOf(run);
  const jumpToError = (): void => {
    const target = body.current?.querySelector<HTMLElement>(".ro-line.is-error");
    target?.scrollIntoView({ block: "center" });
  };
  const copy = (): void => {
    void navigator.clipboard.writeText(text === undefined ? "" : stripAnsi(text)).then(() => {
      setCopied(true);
      setTimeout(() => { setCopied(false); }, 1500);
    });
  };
  const download = (): void => {
    const blob = new Blob([text === undefined ? "" : stripAnsi(text)], { type: "text/plain" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `${scheduleName.replace(/[^\w.-]+/g, "-")}-${run.started_at.replace(/[:.]/g, "-")}.log`;
    link.click();
    URL.revokeObjectURL(link.href);
  };
  return (
    <dialog
      ref={dialog}
      className="run-output"
      aria-labelledby="ro-title"
      onClose={onClose}
      onClick={(event) => {
        if (event.target === dialog.current) {
          dialog.current?.close();
        }
      }}
    >
      <header className="ro-head">
        <div className="ro-title">
          <h2 id="ro-title">{scheduleName}</h2>
          <Chip status={status}>{label}</Chip>
          <span className="muted">{rel(run.started_at)}</span>
          <span className="muted">{run.status === "running" ? "running…" : fmtDur(run.started_at, run.ended_at)}</span>
          {run.exit === null ? null : <span className={run.exit === 0 ? "muted mono" : "ro-exit-error mono"}>{`exit ${run.exit}`}</span>}
        </div>
        <div className="ro-nav">
          <Button aria-label="Older run" disabled={position.index >= position.total - 1} onClick={() => { onStep(1); }}>←</Button>
          <span className="muted mono">{`${position.index + 1}/${position.total}`}</span>
          <Button aria-label="Newer run" disabled={position.index <= 0} onClick={() => { onStep(-1); }}>→</Button>
          <Button onClick={() => dialog.current?.close()} aria-label="Close output">Close</Button>
        </div>
      </header>
      <div className="ro-tools">
        <Segmented
          label="Output view"
          value={mode}
          options={[{ value: "log", label: "Log" }, { value: "markdown", label: "Markdown" }]}
          onChange={(next) => { setView(next as View); }}
        />
        <Segmented
          label="Which lines"
          value={filter}
          options={[{ value: "all", label: `All ${stats.lines}` }, { value: "problems", label: `Problems ${stats.errors + stats.warnings}` }]}
          onChange={(next) => { setFilter(next as Filter); }}
        />
        <input type="search" className="ro-search" aria-label="Search the output" placeholder="Search" value={query} onChange={(e) => { setQuery(e.target.value); }} />
        <span className="ro-spacer" />
        {stats.errors > 0 ? <Button onClick={jumpToError}>{`Jump to first error (${stats.errors})`}</Button> : null}
        <span className="ro-wrap"><Checkbox label="Wrap" checked={wrap} onChange={setWrap} /></span>
        <Button onClick={copy}>{copied ? "Copied" : "Copy"}</Button>
        <Button onClick={download} disabled={text === undefined}>Download</Button>
        <Button onClick={onReload}>Reload</Button>
      </div>
      <div className="ro-body" ref={body} data-wrap={wrap || undefined}>
        {text === undefined ? (
          <p className="ro-note" role="status">Loading the output…</p>
        ) : text.trim() === "" ? (
          <p className="ro-note">This run printed nothing. A silent run is normal for a command that only changes files.</p>
        ) : mode === "markdown" ? (
          <div className="ro-md">
            <Suspense fallback={<pre>{text}</pre>}>
              <Markdown text={stripAnsi(text)} />
            </Suspense>
          </div>
        ) : shown.length === 0 ? (
          <p className="ro-note">{needle === "" ? "No errors or warnings in this output." : `No line contains “${query.trim()}”.`}</p>
        ) : (
          <ol className="ro-lines mono">
            {visible.map((row) => (
              <li key={row.n} className={`ro-line is-${row.level}`}>
                <span className="ro-n" aria-hidden="true">{row.n}</span>
                <span className="ro-t"><AnsiLog text={row.line} /></span>
              </li>
            ))}
          </ol>
        )}
        {!all && shown.length > RENDER_CAP && mode === "log" ? (
          <p className="ro-note">
            {`Showing the first ${RENDER_CAP} of ${shown.length} lines. `}
            <button type="button" className="link-btn" onClick={() => { setAll(true); }}>Show all</button>
          </p>
        ) : null}
      </div>
      <footer className="ro-foot muted">
        {`${stats.lines} lines · ${stats.errors} with errors · ${stats.warnings} with warnings · the last 64 KB of the run's output`}
      </footer>
    </dialog>
  );
}
