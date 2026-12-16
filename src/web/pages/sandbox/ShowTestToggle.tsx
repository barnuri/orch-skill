import { setShowTest, useShowTest } from "./show-test-repos";

/** The one switch for test repos on Tasks, Results and Overview. `hidden` is how many items it hides right now. */
export function ShowTestToggle({ hidden }: { readonly hidden?: number | null }) {
  const on = useShowTest();
  return (
    <label className="sbx-test-toggle">
      <input type="checkbox" checked={on} onChange={(event) => setShowTest(event.target.checked)} />
      <span>Show test repos</span>
      {!on && hidden !== undefined && hidden !== null && hidden > 0 ? <span className="sbx-muted" role="status">{hidden} hidden</span> : null}
    </label>
  );
}
