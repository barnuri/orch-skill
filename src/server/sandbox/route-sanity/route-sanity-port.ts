import type { RouteCandidate, ComboState } from "../../../shared/route-sanity";
import { createRouteRuntime } from "./route-runtime";
import { RouteSanityService } from "./route-sanity-service";

export interface RoutePreview {
  readonly combos: readonly RouteCandidate[];
  readonly callCount: number;
}

/** What the controller and CLI need from the runtime of `createRouteRuntime(home)`. */
export interface RouteSanityPort {
  list(): Promise<{ candidate: RouteCandidate; state: ComboState }[]>;
  preview(ids: unknown): Promise<RoutePreview>;
  start(ids: unknown): Promise<RoutePreview>;
  cancel(): boolean | Promise<boolean>;
  isRunning(): boolean | Promise<boolean>;
}

const shared = new Map<string, RouteSanityPort>();

/** One runtime per host home: every caller in the process gets the same instance. */
export function sharedRouteSanity(home: string): RouteSanityPort {
  let port = shared.get(home);
  if (port === undefined) {
    port = new RouteSanityService({ home, ...createRouteRuntime(home) });
    shared.set(home, port);
  }
  return port;
}
