import { useState } from "react";
import { Checkbox, EmptyState, PageHead, SearchField, Segmented } from "../../components";
import { logoOf } from "./credential-logos";
import { HarnessMark } from "../../components";
import { filterCards, LEVEL_LABEL, type QuotaCardData, type QuotaKind } from "./quota-view";
import { useQuota } from "./use-quota";
import { RouteSanityPanel } from "./RouteSanityPanel";
import "./quota.css";

const KINDS = [{ value: "all", label: "All" }, { value: "provider", label: "Provider" }, { value: "native", label: "Native" }, { value: "harness", label: "Harness" }];

function when(ms: number | null): string {
  if (ms === null) return "";
  const t = ms < 1e12 ? ms * 1000 : ms;
  return new Date(t).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function Logo({ card }: { card: QuotaCardData }) {
  const src = logoOf(card.logo);
  return src === "" || src === undefined ? <HarnessMark id={card.logo} size={20} /> : <img className="quota-logo" src={src} alt="" width={20} height={20} />;
}

export function QuotaCardView({ card }: { card: QuotaCardData }) {
  const pct = card.pct === null ? null : Math.round(card.pct);
  return (
    <li className={`quota-tile quota-${card.level}${card.level === "out" ? " is-bad" : ""}`} data-level={card.level} aria-label={`${card.name}: ${card.availability}, ${LEVEL_LABEL[card.level]}`}>
      <div className="quota-tile-head"><Logo card={card} /><strong>{card.name}</strong><span className="quota-kind">{card.kind}</span></div>
      <div className="quota-avail">{card.availability}</div>
      <div className="quota-state">{LEVEL_LABEL[card.level]}{pct === null ? "" : ` · ${pct}%`}</div>
      {card.used !== null && card.limit !== null ? <div className="quota-nums">{card.used.toLocaleString()} / {card.limit.toLocaleString()} {card.unit}</div> : null}
      {card.resetsAt !== null ? <div className="quota-nums">resets {when(card.resetsAt)}</div> : null}
      {card.coolingUntil !== null ? <div className="quota-nums">cooling until {when(card.coolingUntil)}</div> : null}
      {card.note !== "" ? <div className="quota-note">{card.note}</div> : null}
    </li>
  );
}

export function QuotaPage() {
  const { cards, loading, hubDown } = useQuota();
  const [onlyQuota, setOnlyQuota] = useState(false);
  const [onlyAvailable, setOnlyAvailable] = useState(false);
  const [kind, setKind] = useState<"all" | QuotaKind>("all");
  const [text, setText] = useState("");
  const shown = filterCards(cards, { onlyQuota, onlyAvailable, kind, text });
  return (
    <div className="quota-page">
      <PageHead title="Quota" subtitle="Every source the sandbox can use: llm-hub providers, native models and harnesses." />
      <RouteSanityPanel />
      {hubDown ? <p className="notice warn">The llm-hub does not answer, so provider quota is unknown.</p> : null}
      <div className="quota-filters">
        <SearchField value={text} placeholder="Search sources" label="Search sources" onChange={setText} />
        <Segmented label="Kind" value={kind} options={KINDS} onChange={(v) => setKind(v as "all" | QuotaKind)} />
        <Checkbox label="Only with quota" checked={onlyQuota} onChange={setOnlyQuota} />
        <Checkbox label="Only available" checked={onlyAvailable} onChange={setOnlyAvailable} />
      </div>
      {loading && cards.length === 0 ? <p>Loading…</p> : shown.length === 0 ? <EmptyState title="No source matches">Change the filters.</EmptyState> : (
        <ul className="quota-grid">{shown.map((c) => <QuotaCardView key={c.id} card={c} />)}</ul>
      )}
    </div>
  );
}
