import { Toggle } from "../../components/Toggle";
import { setShowTest, useShowTest } from "./show-test-repos";

/** The one switch for test repos on Tasks, Results and Overview. `hidden` is how many items it hides right now. */
export function ShowTestToggle({ hidden }: { readonly hidden?: number | null }) {
  const on = useShowTest();
  return (
    <span className="sbx-test-toggle">
      <Toggle label="Show test repos" on={on} onChange={setShowTest} />
      <span>Show test repos</span>
      {!on && hidden !== undefined && hidden !== null && hidden > 0 ? <span className="sbx-muted" role="status">{hidden} hidden</span> : null}
    </span>
  );
}
