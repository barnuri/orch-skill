import type { BoardCard } from "../../shared/dto/board";
import { Disclosure } from "../components/Disclosure";
import { RefLink } from "../components/RefLink";

export function RelatedFailures({ card }: { card: BoardCard }) {
  const failures = card.related_failures;
  if (!failures?.length) return null;
  return (
    <div onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
      <Disclosure label={`Failed child tasks (${failures.length})`}>
        {failures.map((failure) => (
          <div key={failure.id} className="board-card-summary">
            <RefLink kind="task" href={`#/sandbox/tasks?task=${encodeURIComponent(failure.id)}`}>{failure.id}</RefLink>
            <div>{failure.summary}</div>
          </div>
        ))}
      </Disclosure>
    </div>
  );
}
