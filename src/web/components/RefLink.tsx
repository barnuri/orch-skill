import type { ReactNode } from "react";
import "./RefLink.css";

export type RefKind = "repo" | "branch" | "pr" | "issue" | "task" | "external";

const GLYPH: Record<RefKind, string> = {
  repo: "M3 2h8a1 1 0 0 1 1 1v10H5a2 2 0 0 0-2 2zM3 13h9",
  branch: "M5 3v10M5 6a3 3 0 0 0 3 3h1M11 9a1.5 1.5 0 1 0 0 .01",
  pr: "M5 3v10M11 13V7a2 2 0 0 0-2-2H8M9 3l-1.5 2L9 7",
  issue: "M8 2a6 6 0 1 0 .01 0M8 5v3.5M8 11v.01",
  task: "M3 4h10M3 8h10M3 12h6",
  external: "M9 3h4v4M13 3L7 9M11 9v4H3V5h4",
};

interface RefLinkProps {
  readonly kind: RefKind;
  readonly href?: string | null | undefined;
  readonly children: ReactNode;
  readonly label?: string;
  readonly onClick?: () => void;
}

/** The one link/reference chip: accent colour, glyph, underline on hover. Without href or onClick it renders muted, non-link text. */
export function RefLink({ kind, href, children, label, onClick }: RefLinkProps) {
  const icon = <svg className="ref-ico" viewBox="0 0 16 16" width="13" height="13" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d={GLYPH[kind]} /></svg>;
  if (href) {
    const external = href.startsWith("https://");
    return <a className="ref-link" data-kind={kind} href={href} aria-label={label} {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}>{icon}<span>{children}</span>{external && kind !== "external" ? <svg className="ref-ext" viewBox="0 0 16 16" width="11" height="11" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5"><path d={GLYPH.external} /></svg> : null}</a>;
  }
  if (onClick) return <button type="button" className="ref-link" data-kind={kind} aria-label={label} onClick={onClick}>{icon}<span>{children}</span></button>;
  return <span className="ref-text" data-kind={kind}>{children}</span>;
}
