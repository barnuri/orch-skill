export interface DeviceCode {
  url?: string;
  code?: string;
}

const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;

/** Read the device URL and one-time code from a login Job log (copilot, kiro, cursor). Never reads tokens. */
export function parseDeviceCode(output: string): DeviceCode | null {
  const text = output.replace(ANSI, "");
  const url = /https?:\/\/[^\s"'<>]+/.exec(text)?.[0]?.replace(/[.,;:)\]]+$/, "");
  const labelled = /(?:user[_ ]?code|code)\s*[:=]?\s*([A-Z0-9]{4}(?:-[A-Z0-9]{3,5})+)/i.exec(text)?.[1];
  const code = (labelled ?? /\b([A-Z0-9]{4}-[A-Z0-9]{4})\b/.exec(text)?.[1])?.toUpperCase();
  if (url === undefined && code === undefined) return null;
  return { ...(url === undefined ? {} : { url }), ...(code === undefined ? {} : { code }) };
}
