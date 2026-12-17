import { Checkbox } from "../../components/Checkbox";
import { useId } from "react";
import { Chip } from "../../components";
import { CHAT_SESSION_REPOS_MAX } from "../../../shared/dto/sandbox-chat";
import { defaultPrivacy, type SandboxRepo } from "./use-sandbox-repos";

interface Props {
  readonly repos: readonly SandboxRepo[];
  readonly value: readonly string[];
  readonly onChange: (next: string[]) => void;
  readonly disabled?: boolean;
  readonly label?: string;
}

/** Multi-select over the dispatcher allow-list. At least one and at most CHAT_SESSION_REPOS_MAX repos stay selected. */
export function RepoPicker({ repos, value, onChange, disabled = false, label = "Repositories" }: Props) {
  const name = useId();
  const full = value.length >= CHAT_SESSION_REPOS_MAX;
  const toggle = (repo: string): void => {
    if (value.includes(repo)) {
      if (value.length > 1) onChange(value.filter((item) => item !== repo));
    } else if (!full) {
      onChange([...value, repo]);
    }
  };
  return (
    <fieldset className="sbc-picker" disabled={disabled}>
      <legend>{label}</legend>
      <ul>
        {repos.map((repo) => {
          const checked = value.includes(repo.full_name);
          const policy = defaultPrivacy(repo);
          const locked = (checked && value.length === 1) || (!checked && full);
          return (
            <li key={repo.full_name}>
              <label className="sbc-pick" data-checked={checked ? "1" : "0"}>
                <Checkbox name={name} aria-label={repo.full_name} checked={checked} disabled={locked} onChange={() => toggle(repo.full_name)} />
                <span className="sbc-pick-name mono">{repo.full_name}</span>
                <Chip status={policy.value === "no-train" ? "done" : "waiting"} title={policy.reason}>{policy.value === "no-train" ? "no-train" : "may-train"}</Chip>
              </label>
            </li>
          );
        })}
      </ul>
      <p className="sbc-hint">{value.length} of {CHAT_SESSION_REPOS_MAX} selected. A no-train repo makes the whole chat no-train.</p>
    </fieldset>
  );
}
