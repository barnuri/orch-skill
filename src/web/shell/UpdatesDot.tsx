import { useUpdatesAttention } from "../pages/updates/use-host-builds";

/** The amber dot on the Updates menu entry: some host is behind master or its last deploy failed. */
export function UpdatesDot() {
  const attention = useUpdatesAttention();
  return attention ? <span className="rail-dot" role="img" aria-label="An update is waiting" /> : null;
}
