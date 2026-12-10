export const INTAKE_KINDS = ["chat", "run"] as const;
export const INTAKE_DATA_POLICIES = ["no-train", "may-train"] as const;

export type IntakeKind = (typeof INTAKE_KINDS)[number];
export type IntakeDataPolicy = (typeof INTAKE_DATA_POLICIES)[number];

export interface IntakeTaskMetadata {
  issue: string;
  repo: string;
  trace_id: string;
  source?: string;
  data_policy?: IntakeDataPolicy;
}

export interface IntakeChatInput extends IntakeTaskMetadata {
  kind: "chat";
  title: string;
  prompt: string;
  project_id?: string | null;
  harness: string;
  profile: string;
  model_id?: string | null;
  cwd?: string | null;
  subfolder?: string | null;
  effort?: "low" | "medium" | "high" | "max" | null;
}

export interface IntakeRunInput extends IntakeTaskMetadata {
  kind: "run";
  title: string;
  prompt: string;
  id?: string;
}

export type IntakeInput = IntakeChatInput | IntakeRunInput;

export interface IntakeResult {
  kind: IntakeKind;
  id: string;
  url: string;
  metadata: IntakeTaskMetadata;
}
