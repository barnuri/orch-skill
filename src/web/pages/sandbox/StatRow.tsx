export interface Stat {
  readonly label: string;
  readonly value: string;
  /** `bad` marks a count that needs a look, such as failed tasks. */
  readonly tone?: "error";
}

/** A compact row of label and value pairs. Values stay short; long text wraps inside its own cell. */
export function StatRow({ stats, label }: { readonly stats: readonly Stat[]; readonly label: string }) {
  return (
    <dl className="sbx-stats" aria-label={label}>
      {stats.map((stat) => (
        <div className="sbx-stat" key={stat.label} data-tone={stat.tone}>
          <dt>{stat.label}</dt>
          <dd>{stat.value}</dd>
        </div>
      ))}
    </dl>
  );
}
