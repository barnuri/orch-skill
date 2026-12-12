/** The status source id the agent-sandbox dispatcher registers with. */
export const DISPATCHER_SOURCE_ID = "agent-dispatcher";

/** The id of the pre-rename controller. Accepted for one release so an old install keeps showing. */
const LEGACY_SOURCE_ID = "agent-controller";

/** True for the registered agent-sandbox dispatcher source (`agent-dispatcher`, the legacy id or any `agent-sandbox*` id). */
export function isDispatcherSourceId(id: string): boolean {
  return id === DISPATCHER_SOURCE_ID || id === LEGACY_SOURCE_ID || id.startsWith("agent-sandbox");
}
