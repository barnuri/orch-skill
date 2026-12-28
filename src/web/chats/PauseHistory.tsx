import { fmtTime, rel } from "../lib/format";
import type { PauseEvent } from "./chat-group";

function cause(content: string): string {
  const reason = content.replace(/^paused after \d+ failed runs in a row:\s*/i, "");
  return reason.split(/\.\s|\n/, 1)[0]?.replace(/\s+\(settings\.[^)]+\)$/, "") || reason;
}

export function PauseHistory({ events }: { events: PauseEvent[] }) {
  const latest = events.at(-1);
  if (!latest) return null;
  const at = latest.message.created_at;
  return <details className="pause-history" dir="ltr">
    <summary>
      <span className="pause-label">{events.length === 1 ? "Schedule pause" : `${events.length} schedule pauses`}</span>{" "}
      <bdi dir="auto">{latest.name}</bdi>{" "}
      <time dir="ltr" dateTime={at} title={at}>{rel(at)}</time>
      <span className="pause-cause" dir="auto">{cause(latest.message.content)}</span>
    </summary>
    {events.map(({ message, name }) => <div key={message.id}>
      <time dir="ltr" dateTime={message.created_at} title={message.created_at}>{fmtTime(message.created_at)}</time>{" "}
      {name !== latest.name && <bdi dir="auto">{name}</bdi>}
      <p dir="auto">{message.content}</p>
    </div>)}
  </details>;
}
