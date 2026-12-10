export interface RulesetApplyCommand {
  readonly label: string;
  readonly args: readonly string[];
  readonly body?: object;
}

export interface RepositoryRulesetPlanInput {
  readonly owner: string;
  readonly repo: string;
  readonly defaultBranch: string;
}

export interface RepositoryRulesetPlan {
  readonly owner: string;
  readonly repo: string;
  readonly ruleset: object;
  readonly commands: readonly RulesetApplyCommand[];
  readonly hostCommand: string;
}

const BRANCH_RULESET_NAME = "agent-sandbox protected branch";

export function buildRepositoryRulesetPlan(input: RepositoryRulesetPlanInput): RepositoryRulesetPlan {
  assertSegment(input.owner, "owner");
  assertSegment(input.repo, "repo");
  assertSegment(input.defaultBranch, "default branch", true);

  const ruleset = {
    name: BRANCH_RULESET_NAME,
    target: "branch",
    enforcement: "active",
    conditions: {
      ref_name: {
        include: [`refs/heads/${input.defaultBranch}`],
        exclude: [],
      },
    },
    rules: [
      { type: "deletion" },
      { type: "non_fast_forward" },
      {
        type: "pull_request",
        parameters: {
          required_approving_review_count: 0,
          dismiss_stale_reviews_on_push: false,
          require_code_owner_review: false,
          require_last_push_approval: false,
          required_review_thread_resolution: true,
          automatic_copilot_code_review_enabled: false,
          allowed_merge_methods: ["merge", "squash", "rebase"],
        },
      },
    ],
    bypass_actors: [],
  };

  return {
    owner: input.owner,
    repo: input.repo,
    ruleset,
    commands: [
      {
        label: "Create the protected-branch ruleset",
        args: ["api", "--method", "POST", `/repos/${input.owner}/${input.repo}/rulesets`, "--input", "-"],
        body: ruleset,
      },
    ],
    hostCommand: `bun scripts/apply-rulesets.ts ${shellQuote(input.owner)}/${shellQuote(input.repo)}`,
  };
}

export function ghxApplyCommand(command: RulesetApplyCommand, payload?: string): string {
  const parts = ["ghx", ...command.args].map(shellQuote);
  if (payload === undefined) {
    return parts.join(" ");
  }
  return `printf '%s' ${shellQuote(payload)} | ${parts.join(" ")}`;
}

function assertSegment(value: string, name: string, allowSlash = false): void {
  const valid = allowSlash ? /^[A-Za-z0-9._/-]+$/ : /^[A-Za-z0-9_.-]+$/;
  const parts = value.split("/");
  if (!valid.test(value) || parts.some((part) => part === "." || part === ".." || part === "") || (allowSlash === false && parts.length !== 1)) {
    throw new Error(`Invalid ${name}`);
  }
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}
