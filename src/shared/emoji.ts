export const STATUS_EMOJI = {
  waiting: "⚪",
  running: "🔵",
  done: "🟢",
  error: "🔴",
  stale: "🟠",
  "needs-user": "❓",
  question: "❓",
  held: "⏸️",
  skipped: "⚫",
  stopped: "⚫",
  cancelled: "⚫",
  covered: "⚫",
} as const;

export const KIND_EMOJI = {
  run: "🏃",
  node: "🧩",
  task: "✅",
  chat: "💬",
} as const;

export type EmojiKind = keyof typeof KIND_EMOJI;

export interface EmojiTitle {
  readonly status: string;
  readonly kind: string;
  readonly name: string;
  readonly message: string;
}

export function statusEmoji(status: string): string {
  return Object.hasOwn(STATUS_EMOJI, status)
    ? STATUS_EMOJI[status as keyof typeof STATUS_EMOJI]
    : STATUS_EMOJI.waiting;
}

export function kindEmoji(kind: string): string {
  return Object.hasOwn(KIND_EMOJI, kind)
    ? KIND_EMOJI[kind as EmojiKind]
    : KIND_EMOJI.task;
}

export function formatTitle({ status, kind, name, message }: EmojiTitle): string {
  return `${statusEmoji(status)} ${kindEmoji(kind)} ${name}: ${message}`;
}
