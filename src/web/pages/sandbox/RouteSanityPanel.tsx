import { useCallback, useEffect, useState } from "react";
import { Button, Checkbox, Chip } from "../../components";
import { useSelectedHost } from "../../api/host-store";
import { routeSanityApi, type RouteSanityList, type RouteSanityPreview } from "../../api/route-sanity";
import { latestLabel, rowId, runnableIds, safeText, selectable, toggle, toggleAll, verifiedLabel } from "./route-sanity-view";
import "./quota.css";

const POLL_MS = 3_000;

/** Owner-only route sanity: pick combos, preview the exact list and count, confirm, watch, cancel. A non-owner host answers an error and the panel stays hidden. */
export function RouteSanityPanel() {
  const host = useSelectedHost();
  const [data, setData] = useState<RouteSanityList | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [preview, setPreview] = useState<RouteSanityPreview | null>(null);
  const [previewIds, setPreviewIds] = useState<string[]>([]);
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    const r = await routeSanityApi.list(host.id);
    if (r.kind === "ok") setData(r.body);
    else setData(null);
  }, [host.id]);

  useEffect(() => { void refresh(); }, [refresh]);
  const running = data?.running === true;
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(t);
  }, [running, refresh]);

  if (data === null) return null;
  const rows = data.rows;
  const ids = runnableIds(selected, rows);
  const allIds = ids;

  const askPreview = async (only?: string[]) => {
    setError("");
    const ids = only ?? allIds;
    if (ids.length === 0) { setError("Select at least one combo. Nothing runs without a selection."); return; }
    const r = await routeSanityApi.preview(host.id, ids);
    if (r.kind === "ok") { setPreview(r.body); setPreviewIds(ids); }
    else setError("Preview failed.");
  };
  const confirm = async () => {
    if (preview === null || preview.combos.length === 0) return;
    const r = await routeSanityApi.run(host.id, previewIds);
    if (r.kind !== "ok") { setError("Run was refused."); return; }
    setPreview(null);
    await refresh();
  };
  const cancel = async () => { await routeSanityApi.cancel(host.id); await refresh(); };

  return (
    <section className="rs-panel" aria-label="Route sanity">
      <div className="rs-head">
        <strong>Route sanity</strong>
        {running ? <Chip status="running">Running</Chip> : null}
        <Checkbox label="Select all shown" checked={rows.filter(selectable).length > 0 && rows.filter(selectable).every((r) => selected.has(rowId(r)))} onChange={() => setSelected(toggleAll(selected, rows))} />
        <Button onClick={() => void askPreview()} disabled={running || ids.length === 0}>Run selected ({ids.length})</Button>
        {running ? <Button onClick={() => void cancel()}>Cancel</Button> : null}
        <Button onClick={() => void refresh()}>Refresh</Button>
      </div>
      {error !== "" ? <p className="notice warn" role="alert">{error}</p> : null}
      {preview !== null ? (
        <div className="rs-confirm" role="group" aria-label="Preview">
          <p>{preview.callCount} real call{preview.callCount === 1 ? "" : "s"} will run:</p>
          <ul>{preview.combos.map((c) => <li key={`${c.route}|${c.provider}|${c.harness}|${c.model}`}>{c.provider} · {c.harness} · {c.model} ({c.route})</li>)}</ul>
          <div className="rs-actions">
            <Button onClick={() => void confirm()} disabled={preview.combos.length === 0}>Confirm run</Button>
            <Button onClick={() => setPreview(null)}>Back</Button>
          </div>
        </div>
      ) : null}
      <ul className="rs-list">
        {rows.map((row) => {
          const id = rowId(row);
          const c = row.candidate;
          const a = row.state.latestAttempt;
          return (
            <li key={id} className="rs-row">
              <Checkbox label={`Select ${c.provider} ${c.harness} ${c.model}`} checked={selected.has(id)} disabled={!selectable(row) || running} onChange={() => setSelected(toggle(selected, id))} />
              <div>
                <strong>{c.provider} · {c.harness} · {c.model}</strong>
                <div className="rs-meta">{c.route} · host {c.host}{c.unavailableReason !== null ? ` · unavailable: ${safeText(c.unavailableReason)}` : ""}</div>
                <div className="rs-meta">Last verified success: {verifiedLabel(row)}</div>
                <div className="rs-meta">Latest result: {latestLabel(row)}{a?.actualModel ? ` · actual model ${safeText(a.actualModel)}` : ""}</div>
                <Button onClick={() => void askPreview([id])} disabled={running || !selectable(row)} aria-label={`Run ${c.provider} ${c.harness} ${c.model}`}>Run this row</Button>
                {a !== null && a.result !== "success" && a.reason !== "" ? <div className="rs-fail">{safeText(a.reason)}</div> : null}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
