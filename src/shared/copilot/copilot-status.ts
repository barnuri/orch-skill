/** The non-secret result a Copilot login Job prints: who signed in and which plan. Never holds a token. */
export interface CopilotStatus {
  readonly signedIn: boolean;
  readonly login?: string;
  /** The plan as GitHub names it (free, individual, business, ...). */
  readonly plan?: string;
  /** When the monthly AI credits reset, when GitHub says it. */
  readonly resetDate?: string;
  readonly error?: string;
}

export const COPILOT_STATUS_PREFIX = "COPILOT_STATUS ";

/** The last `COPILOT_STATUS {json}` line of a login Job's output, or null. Ignores lines that are not valid. */
export function parseCopilotStatus(output: string): CopilotStatus | null {
  const lines = output.split(/\r?\n/).filter((line) => line.startsWith(COPILOT_STATUS_PREFIX));
  for (const line of lines.reverse()) {
    try {
      const value = JSON.parse(line.slice(COPILOT_STATUS_PREFIX.length)) as Record<string, unknown>;
      if (typeof value["signedIn"] !== "boolean") continue;
      const text = (key: string): string | undefined => (typeof value[key] === "string" ? (value[key] as string).slice(0, 80) : undefined);
      const login = text("login");
      const plan = text("plan");
      const resetDate = text("resetDate");
      const error = text("error");
      return {
        signedIn: value["signedIn"],
        ...(login === undefined ? {} : { login }),
        ...(plan === undefined ? {} : { plan }),
        ...(resetDate === undefined ? {} : { resetDate }),
        ...(error === undefined ? {} : { error }),
      };
    } catch {
      continue;
    }
  }
  return null;
}

/** True when the plan is the free one. An unknown plan counts as paid: the source stays off until the owner confirms. */
export function isFreeCopilotPlan(status: CopilotStatus): boolean {
  return status.signedIn && /free/i.test(status.plan ?? "") && !/pro|business|enterprise|max/i.test(status.plan ?? "");
}
