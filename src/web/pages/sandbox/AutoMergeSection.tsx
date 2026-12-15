/**
 * Slot of Setup > GitHub > Auto-merge. The auto-merge feature replaces this body with its own cards.
 * Until it exists the slot only says so.
 */
export function AutoMergeSection() {
  return (
    <div className="sbx-card" data-slot="auto-merge">
      <div className="sbx-card-head">
        <div>
          <h2>Auto-merge</h2>
          <p className="sbx-card-hint">Per repository or global switch, default deny. Coming soon.</p>
        </div>
      </div>
    </div>
  );
}
