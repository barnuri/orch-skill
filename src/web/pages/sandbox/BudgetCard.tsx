import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { sandboxApi } from "../../api/sandbox";
import { useSelectedHost } from "../../api/host-store";
import { rel } from "../../lib/format";
import type { BudgetView } from "../../../shared/dto/sandbox";
import { maskKeyLabel, useShowKeySuffixes } from "./key-suffix";
import type { TaskTest } from "../../../shared/dto/sandbox-free-keys";
import { Button, Chip } from "../../components";
import { sourceTaskTest } from "../../../shared/task-test";
import { resetsIn, usedCaption, usedFraction, type BudgetSource } from "./budget-view";
import { sourceTruth, truthLabel, truthStatus, wordHelp } from "./source-truth";
import { useFreeKeys } from "./use-free-keys";
import { SetupCard } from "./SetupCard";
import { useBudget } from "./use-budget";
import { useSourceTests } from "./use-source-tests";

function Bars({ source, now }: { readonly source: BudgetSource; readonly now: number }) {
  const totals = source.totals ?? { requests: 0, passed: 0, failed: 0 };
  const seen = totals.requests === 0 ? "No requests yet." : `${totals.requests} requests so far (${totals.passed} passed, ${totals.failed} failed).`;
  if (source.windows.length === 0) return <span className="sbx-muted">{source.citation ?? "No published limit."} {seen}</span>;
  return (
    <>
    <ul className="bud-bars">
      {source.windows.map((w) => {
        const fraction = usedFraction(w);
        const label = `${w.window} ${w.metric}: ${w.used}${w.limit === null ? "" : ` of ${w.limit}`}`;
        return (
          <li key={`${w.window}/${w.metric}`}>
            <span className="sbx-key">{w.window} {w.metric}</span>
            <span className="bud-bar" role="img" aria-label={label}>
              <span style={{ width: `${Math.round((fraction ?? 0) * 100)}%` }} />
            </span>
            <span className="bud-num" title={usedCaption(w)}>{w.used}{w.limit === null ? "" : ` / ${w.limit}`}</span>
            <span className="sbx-muted">{usedCaption(w)}, {w.resets_at === null ? `rolling ${w.window}` : `resets ${resetsIn(w.resets_at, now)}`}</span>
          </li>
        );
      })}
    </ul>
    <span className="sbx-muted">{seen}</span>
    </>
  );
}

function SourceTest({ source, test, busy, start }: { readonly source: BudgetSource; readonly test: TaskTest | undefined; readonly busy: boolean; readonly start: (id: string) => Promise<string | null> }) {
  if (sourceTaskTest(source.id) === null) return null;
  const needsLogin = source.state === "needs-login";
  return (
    <p className="sbx-muted" data-testid={`src-test-${source.id}`}>
      {needsLogin ? "Needs the opt-in login (data may be used to train). " : null}
      Task test: {test === undefined ? "not run" : test.status === "running" ? "running…" : test.status === "pr_opened" ? <>PR opened in {test.seconds ?? "?"} s (<a href={test.prUrl ?? "#"} target="_blank" rel="noopener noreferrer">PR</a>)</> : `${test.status}: ${test.message}`}{" "}
      <Button disabled={busy || needsLogin} aria-label={`Run task test for ${source.label}`} onClick={() => void start(source.id)}>Run task test</Button>
    </p>
  );
}

const NATIVE_PALETTE = { ready: "done", cooling: "waiting", "probe-failed": "error", gone: "skipped" } as const;

type NativeRow = NonNullable<BudgetView["natives"]>["rows"][number];

function nativeState(row: NativeRow, now: number): string {
  if (row.state === "cooling") return `cooling ${resetsIn(row.probe_at ?? row.resets_at, now)}${row.reason ? `: ${row.reason}` : ""}`;
  if (row.state === "probe-failed") return `probe failed${row.reason ? `: ${row.reason}` : ""}`;
  return row.state;
}

/** Every zero-config native model as one row, with a button that probes them all now. */
function NativeModels({ natives, now }: { readonly natives: NonNullable<BudgetView["natives"]>; readonly now: number }) {
  const host = useSelectedHost();
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const probe = async (): Promise<void> => {
    setBusy(true);
    setFailed(false);
    const result = await sandboxApi.probeNatives();
    setFailed(result.kind !== "ok");
    await client.invalidateQueries({ queryKey: ["sandbox-budget", host.id] });
    setBusy(false);
  };
  return (
    <>
      <h3 className="bud-h">Native free models ({natives.usable} of {natives.total} usable{natives.fallback ? ", static fallback list" : ""})</h3>
      <p className="sbx-line"><Button onClick={() => void probe()} disabled={busy}>{busy ? "Probing…" : "Probe natives now"}</Button> {failed ? <Chip status="error">probe failed</Chip> : null}</p>
      <div className="bud-table" role="table" aria-label="Native models">
        {natives.rows.map((row) => (
          <div className="bud-row" role="row" key={row.key}>
            <div className="bud-name" role="cell"><strong>{row.label}</strong><code>{row.key}</code></div>
            <div role="cell"><Chip status={row.terms === "no-train" ? "done" : "partial"}>{row.terms}</Chip></div>
            <div role="cell" className="sbx-muted">
              used today {row.used_today} · limit {row.learned_limit ?? "unknown"} · resets {resetsIn(row.resets_at, now)}
              {row.last_probe ? ` · probed ${rel(new Date(row.last_probe.at).toISOString())} (${row.last_probe.outcome})` : " · not probed"}
              {` · probe: ${row.probe_state}${row.probe_reason === "" ? "" : ` — ${row.probe_reason}`}`}
            </div>
            <div role="cell"><Chip status={NATIVE_PALETTE[row.state]}>{nativeState(row, now)}</Chip></div>
          </div>
        ))}
      </div>
    </>
  );
}

/** One row per source: policy, used and limit per window, state and who serves now. Then the selection chain. */
export function BudgetCard() {
  const { enabled, budget, loading } = useBudget();
  const { tests, start, busy } = useSourceTests(enabled);
  const { keys } = useFreeKeys();
  const [showSuffix] = useShowKeySuffixes();
  const rows = keys?.rows ?? [];
  if (!enabled) return null;
  return (
    <SetupCard title="Budget" hint="Every model source with its used and limit per window. The dispatcher picks the best source that still has quota." wide>
      {budget === null ? (
        <p className="sbx-muted">{loading ? "Reading the budget…" : "The dispatcher did not answer."}</p>
      ) : (
        <>
          <div className="bud-table" role="table" aria-label="Sources">
            {budget.sources.map((source) => {
              const truth = sourceTruth(source, rows);
              return (
              <div className="bud-row" role="row" key={source.id} data-serving={source.serving_now ? "" : undefined}>
                <div className="bud-name" role="cell">
                  <strong>{maskKeyLabel(source.label, showSuffix)}</strong>
                  <code>{source.id}</code>
                </div>
                <div role="cell"><Chip status={source.policy === "no-train" ? "done" : "partial"}>{source.policy}</Chip></div>
                <div role="cell"><Bars source={source} now={budget.now} /></div>
                <div role="cell">
                  <Chip status={truthStatus(truth.word)} title={wordHelp(truth.word) || undefined}>{truthLabel(truth, budget.now)}</Chip>
                  {truth.reason === "" ? null : <p className="sbx-muted bud-reason" data-testid={`src-reason-${source.id}`}>{truth.reason}{truth.until === null ? "" : ` Next try ${new Date(truth.until).toLocaleTimeString()}.`}</p>}
                  {source.serving_now ? <Chip status="waiting">serving now</Chip> : null}
                  {source.kind === "harness-login" || source.kind === "native-model" ? <SourceTest source={source} test={tests[source.id]} busy={busy} start={start} /> : null}
                </div>
              </div>
              );
            })}
          </div>
          {budget.natives ? <NativeModels natives={budget.natives} now={budget.now} /> : null}
          <h3 className="bud-h">Chain order</h3>
          <ol className="bud-chain">
            {budget.chain.map((entry) => (
              <li key={`${entry.position}/${entry.id}`} data-serving={entry.serving_now ? "" : undefined}>
                <strong>{entry.position}. {entry.model}</strong> <span className="sbx-muted">{entry.label} · {entry.usable ? "usable" : entry.reason}{entry.serving_now ? " · serving now" : ""}</span>
              </li>
            ))}
          </ol>
          {budget.waiting.length === 0 ? null : (
            <p className="sbx-line"><span className="sbx-key">Waiting for quota</span> {budget.waiting.map((w) => `${w.task_id.slice(0, 8)} (${resetsIn(w.eta, budget.now)})`).join(", ")}</p>
          )}
        </>
      )}
    </SetupCard>
  );
}
