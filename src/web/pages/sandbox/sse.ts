export interface TaskEvent {
  readonly kind: string;
  readonly text: string;
}

/** Splits a Server-Sent Events buffer into complete events and the unfinished rest. */
export function parseSse(buffer: string): { readonly events: TaskEvent[]; readonly rest: string } {
  const blocks = buffer.replace(/\r\n/g, "\n").split("\n\n");
  const rest = blocks.pop() ?? "";
  const events: TaskEvent[] = [];
  for (const block of blocks) {
    let kind = "message";
    const data: string[] = [];
    for (const line of block.split("\n")) {
      if (line.startsWith("event:")) kind = line.slice(6).trim();
      else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
    }
    if (data.length > 0) events.push({ kind, text: eventText(data.join("\n")) });
  }
  return { events, rest };
}

function eventText(data: string): string {
  try {
    const value = JSON.parse(data) as unknown;
    if (typeof value === "string") return value;
    if (value !== null && typeof value === "object") {
      const record = value as Record<string, unknown>;
      for (const key of ["line", "text", "message", "state"]) {
        if (typeof record[key] === "string") return record[key];
      }
    }
    return data;
  } catch {
    return data;
  }
}
