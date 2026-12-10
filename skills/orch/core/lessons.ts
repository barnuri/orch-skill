import { mkdir, rename } from "node:fs/promises";
import { join } from "node:path";
import { writeJsonAtomic } from "./state/store.ts";

export type LessonStatus = "applied" | "reverted";

export interface LessonEvidence {
  type: string;
  id: string;
  detail: string;
}

export interface Lesson {
  id: string;
  repo: string;
  text: string;
  status: LessonStatus;
  evidence: LessonEvidence[];
  created_at: string;
  applied_at: string | null;
  reverted_at: string | null;
}

interface LessonStore {
  lessons: Lesson[];
}

export interface NewLesson {
  id?: string;
  repo: string;
  text: string;
  evidence: LessonEvidence[];
  apply?: boolean;
}

async function readStore(file: string): Promise<LessonStore> {
  const value = await Bun.file(file).json().catch(() => ({ lessons: [] }));
  return Array.isArray(value?.lessons) ? value as LessonStore : { lessons: [] };
}

export async function listLessons(home: string, repo = ""): Promise<Lesson[]> {
  const lessons = (await readStore(join(home, "lessons.json"))).lessons;
  return repo === "" ? lessons : lessons.filter((lesson) => lesson.repo === repo);
}

function lessonId(repo: string, text: string): string {
  const data = new TextEncoder().encode(`${repo}\n${text}`);
  let hash = 2166136261;
  for (const byte of data) {
    hash ^= byte;
    hash = Math.imul(hash, 16777619);
  }
  return `lesson-${(hash >>> 0).toString(16).padStart(8, "0")}`;
}

export async function addLesson(home: string, input: NewLesson): Promise<Lesson> {
  const file = join(home, "lessons.json");
  const store = await readStore(file);
  const id = input.id ?? lessonId(input.repo, input.text);
  const existing = store.lessons.find((lesson) => lesson.id === id);
  if (existing) {
    return existing;
  }
  const now = new Date().toISOString();
  const lesson: Lesson = {
    id,
    repo: input.repo,
    text: input.text,
    status: input.apply === false ? "reverted" : "applied",
    evidence: input.evidence,
    created_at: now,
    applied_at: input.apply === false ? null : now,
    reverted_at: input.apply === false ? now : null,
  };
  store.lessons.push(lesson);
  await writeJsonAtomic(file, store);
  return lesson;
}

export async function applyLesson(home: string, id: string): Promise<Lesson | null> {
  return updateLesson(home, id, "applied");
}

export async function revertLesson(home: string, id: string): Promise<Lesson | null> {
  return updateLesson(home, id, "reverted");
}

async function updateLesson(home: string, id: string, status: LessonStatus): Promise<Lesson | null> {
  const file = join(home, "lessons.json");
  const store = await readStore(file);
  const lesson = store.lessons.find((item) => item.id === id);
  if (!lesson) {
    return null;
  }
  const now = new Date().toISOString();
  if (lesson.status !== status) {
    lesson.status = status;
    if (status === "applied") {
      lesson.applied_at = now;
      lesson.reverted_at = null;
    } else {
      lesson.reverted_at = now;
    }
  }
  await writeJsonAtomic(file, store);
  return lesson;
}
