import { ansiSegments } from "../lib/ansi";

/** A log line with its colour: each run of text is a span, so a log stays text and nothing is injected as HTML. */
export function AnsiLog({ text }: { text: string }) {
  return (
    <>
      {ansiSegments(text).map((seg, i) => {
        const { base, rgb, bold, dim } = seg.style;
        const fg = base === null ? "" : base === 1 || base === 9 ? `ansi-error-fg-${base}` : `ansi-fg-${base}`;
        const cls = [fg, bold ? "ansi-bold" : "", dim ? "ansi-dim" : ""].filter(Boolean).join(" ");
        return cls === "" && rgb === null ? (
          seg.text
        ) : (
          // eslint-disable-next-line react/no-array-index-key -- segments have no id
          <span key={i} className={cls || undefined} style={rgb !== null ? { color: rgb } : undefined}>
            {seg.text}
          </span>
        );
      })}
    </>
  );
}
