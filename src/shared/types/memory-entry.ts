export interface MemoryEntry {
  ts: string;
  task_kind?: string;
  profile: string;
  harness?: string;
  model?: string;
  model_id?: string;
  outcome: string;
  note?: string;
  id?: string;
  source?: string;
  evidence?: Readonly<Record<string, unknown>>;
  reverted_at?: string;
  revert_evidence?: Readonly<Record<string, unknown>>;
}
