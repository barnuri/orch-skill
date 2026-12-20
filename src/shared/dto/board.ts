import type { BoardColumn, BoardPrState } from "../board/board-column";

export type BoardSource = "run" | "sandbox" | "run-card";

export interface BoardRunInfo { done: number; running: number; failed: number; total: number; started: string | null; run_status: string }

export interface BoardCard {
  id: string;
  source: BoardSource;
  /** Run id for a run node; host id for a sandbox task. */
  group: string;
  group_title: string;
  label: string;
  summary: string;
  column: BoardColumn;
  status: string;
  duration_ms: number | null;
  issue_url: string | null;
  pr_url: string | null;
  pr_state: BoardPrState;
  /** owner/repo of the task or node, when known. */
  repo?: string | null;
  /** Sandbox tasks only: the task's repo is flagged as a test repo. */
  test_repo?: boolean;
  failure_id?: string;
  related_failures?: readonly BoardCard[];
  /** Newest activity, ISO. */
  updated: string | null;
  /** Run cards only: node counts and the run status. */
  run?: BoardRunInfo;
}

export interface BoardResponse { generated_at: string; cards: BoardCard[] }

export interface NodeTrace {
  run_id: string;
  node: string;
  status: string;
  handoff: string | null;
  result_reason: string | null;
  error: string | null;
  attempts: { error: string | null; finished: string | null; log_tail: string[] }[];
  log_tail: string[];
}
