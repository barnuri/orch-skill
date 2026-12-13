import { useId, type ReactNode } from "react";

interface SetupCardProps {
  readonly title: string;
  readonly hint?: string;
  /** Right side of the header: a status chip or an action button. */
  readonly aside?: ReactNode;
  readonly wide?: boolean;
  readonly className?: string;
  readonly children: ReactNode;
}

/** One card of the Setup page: a title row and a body. Every Setup card uses this shell. */
export function SetupCard({ title, hint, aside, wide = false, className, children }: SetupCardProps) {
  const id = useId();
  return (
    <section className={["sbx-card", wide ? "is-wide" : "", className ?? ""].filter(Boolean).join(" ")} aria-labelledby={id}>
      <header className="sbx-card-head">
        <div>
          <h2 id={id}>{title}</h2>
          {hint === undefined ? null : <p className="sbx-card-hint">{hint}</p>}
        </div>
        {aside === undefined ? null : <div className="sbx-card-aside">{aside}</div>}
      </header>
      <div className="sbx-card-body">{children}</div>
    </section>
  );
}
