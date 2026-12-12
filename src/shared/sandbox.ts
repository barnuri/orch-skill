/** The status source id the agent-sandbox controller registers with. */
export const CONTROLLER_SOURCE_ID = "agent-controller";

/** True for the registered agent-sandbox controller source (`agent-controller` or any `agent-sandbox*` id). */
export function isControllerSourceId(id: string): boolean {
  return id === CONTROLLER_SOURCE_ID || id.startsWith("agent-sandbox");
}
