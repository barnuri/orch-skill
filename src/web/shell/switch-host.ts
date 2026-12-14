import type { HostRegistration } from "../../shared/types/hosts";
import { selectHost, type SelectedHost } from "../api/hosts";
import { dropEtags, queryClient } from "../api/queries";

/**
 * Selects a host and reloads. Pages keep host data in component state, SSE streams and effects the query cache does not own.
 * A full reload (the choice is already in localStorage) is the only way every page starts clean on the new host.
 */
export function switchHost(host: HostRegistration | SelectedHost): void {
  selectHost(host);
  dropEtags();
  void queryClient.clear();
  window.location.reload();
}
