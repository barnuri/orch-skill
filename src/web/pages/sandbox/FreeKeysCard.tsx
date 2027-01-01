import { Checkbox } from "../../components/Checkbox";
import { useShowKeySuffixes } from "./key-suffix";
import { useState } from "react";
import { Button, Chip, EmptyState, SearchField } from "../../components";
import { FREE_KEY_PROVIDERS } from "../../../shared/free-key-providers";
import { DismissAll, waitingIds } from "./DismissAll";
import { FreeKeyRow } from "./FreeKeyRow";
import { FreeKeysChain } from "./FreeKeysChain";
import { FreeKeysImport } from "./FreeKeysImport";
import { SetupCard } from "./SetupCard";
import { countFor, FILTER_LABEL, FREE_KEY_FILTERS, matchesFilter, matchesQuery, type FreeKeyFilter } from "./free-keys-filter";
import type { TestState } from "./free-keys-test-state";
import { useBudget } from "./use-budget";
import { useFreeKeys } from "./use-free-keys";

/** The free model keys of this host: filter, test, import, the chain order, and one row per free provider. */
export function FreeKeysCard() {
  const [showSuffix, setShowSuffix] = useShowKeySuffixes();
  const { enabled, keys, loading, refresh, save, remove, setEnabled, test, taskTest, probe, setOrder, importKeys } = useFreeKeys();
  const sources = useBudget().budget?.sources ?? [];
  const [filter, setFilter] = useState<FreeKeyFilter>("all");
  const [query, setQuery] = useState("");
  const [tests, setTests] = useState<Readonly<Record<string, TestState>>>({});
  const [testing, setTesting] = useState(false);
  const [probeMessage, setProbeMessage] = useState("");
  if (!enabled) return null;

  const runTest = async (provider: string): Promise<void> => {
    setTests((all) => ({ ...all, [provider]: "running" }));
    const result = await test(provider);
    setTests((all) => ({ ...all, [provider]: result }));
  };

  const testAll = async (): Promise<void> => {
    if (keys === null) return;
    setTesting(true);
    const targets = keys.rows.filter((row) => !row.needsKey || row.keys.length > 0).map((row) => row.provider);
    for (const provider of targets) await runTest(provider);
    setTesting(false);
  };

  const runProbe = async (provider?: string): Promise<void> => {
    setProbeMessage((await probe(provider)) ?? "Probe started. Results appear below in a few seconds.");
  };

  const aside = keys === null ? null : <Chip status={keys.hub === "ready" ? "done" : "waiting"}>{keys.hub === "ready" ? "llm-hub reachable" : "llm-hub not reachable"}</Chip>;
  const visible = keys === null ? [] : keys.rows.filter((row) => matchesFilter(row, filter) && matchesQuery(row, query));
  const total = FREE_KEY_PROVIDERS.length;

  return (
    <SetupCard
      title="Free model keys"
      hint="Keys for the free providers behind free/auto and free/private. A key is saved on this host, sent to the in-cluster llm-hub and never shown again."
      aside={aside}
      wide
      className="sbx-fk-card"
    >
      {keys === null ? <p className="sbx-muted">{loading ? "Reading the llm-hub…" : "The orch server could not read the free providers. Reload the page. If it stays, check that this host runs the sandbox."}</p> : (
        <>
          {keys.hub === "down" ? <p className="sbx-line sbx-muted" role="alert">The in-cluster llm-hub does not answer, so states show Unknown. Start the sandbox cluster, then reload. You can still save keys.</p> : null}
          <FreeKeysChain sources={sources} rows={keys.rows} order={keys.order} onReorder={setOrder} />
          <div className="sbx-fk-toolbar">
            <SearchField label="Search providers" placeholder={`Search ${total} providers`} value={query} onChange={setQuery} />
            <div className="sbx-fk-filters" role="group" aria-label="Filter providers">
              {FREE_KEY_FILTERS.map((name) => (
                <button key={name} type="button" className="sbx-fk-filter" aria-pressed={filter === name} onClick={() => setFilter(name)}>
                  {FILTER_LABEL[name]} <span className="sbx-fk-count">{countFor(keys.rows, name)}</span>
                </button>
              ))}
            </div>
            <Button disabled={testing} onClick={() => void testAll()}>{testing ? "Testing…" : "Test all"}</Button>
            <Button aria-label="Probe all providers" onClick={() => void runProbe()}>Probe all</Button>
            <span className="sbx-repo-only"><Checkbox label="Show key suffixes" checked={showSuffix} onChange={setShowSuffix} /></span>
          </div>
          {probeMessage === "" ? null : <p className="sbx-line sbx-muted" role="status">{probeMessage}</p>}
          <FreeKeysImport onImport={importKeys} />
          <DismissAll what="free model keys" getIds={() => waitingIds((id) => id.startsWith("credential:key:"))} />
          {visible.length === 0 ? (
            <EmptyState title="No provider matches" action={<Button onClick={() => { setFilter("all"); setQuery(""); }}>Clear filters</Button>}>
              Change the search or choose All to see every provider.
            </EmptyState>
          ) : (
            <ul className="sbx-fk-list" aria-label="Free model providers">
              {visible.map((row) => <FreeKeyRow key={row.provider} sources={sources} row={row} save={save} remove={remove} setEnabled={setEnabled} refresh={refresh} testState={tests[row.provider]} onTest={(provider) => void runTest(provider)} onTaskTest={taskTest} onProbe={runProbe} taskTestBusy={keys.rows.some((other) => other.taskTest?.status === "running")} />)}
            </ul>
          )}
        </>
      )}
    </SetupCard>
  );
}
