import { addLesson, applyLesson, listLessons, revertLesson, type LessonEvidence } from "../lessons.ts";
import { orchHome } from "../state/home.ts";

export const LESSON_USAGE = 'dispatch.ts lessons list [--repo R] [--json] | add --repo R --text T --evidence JSON | apply <id> | revert <id>';

function out(text: string): number {
  process.stdout.write(text);
  return 0;
}

function err(text: string, code = 2): number {
  process.stderr.write(text);
  return code;
}

function parseEvidence(value: string): LessonEvidence[] | null {
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return null;
    for (const item of parsed) {
      if (item === null || typeof item !== "object") return null;
      const evidence = item as Record<string, unknown>;
      if (typeof evidence["type"] !== "string" || typeof evidence["id"] !== "string" || typeof evidence["detail"] !== "string") return null;
    }
    return parsed as LessonEvidence[];
  } catch {
    return null;
  }
}

export async function lessonsCommand(args: string[]): Promise<number> {
  const [sub = "", ...rest] = args;
  const home = orchHome();
  if (sub === "list") {
    let repo = "";
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === "--repo") repo = rest[++i] ?? "";
      else if (rest[i] !== "--json") return err(`lessons list: unknown argument ${rest[i]}\n`);
    }
    return out(JSON.stringify(await listLessons(home, repo), null, 2) + "\n");
  }
  if (sub === "add") {
    let repo = "";
    let text = "";
    let evidence: LessonEvidence[] = [];
    let apply = true;
    for (let i = 0; i < rest.length; i++) {
      const flag = rest[i];
      if (flag === "--pending") {
        apply = false;
        continue;
      }
      const value = rest[++i] ?? "";
      if (flag === "--repo") repo = value;
      else if (flag === "--text") text = value;
      else if (flag === "--evidence") {
        const parsed = parseEvidence(value);
        if (parsed === null) return err("lessons add: --evidence expects a JSON array\n");
        evidence = parsed;
      } else return err(`lessons add: unknown argument ${flag}\n`);
    }
    if (repo === "" || text === "") return err(`usage: ${LESSON_USAGE}\n`);
    return out(JSON.stringify(await addLesson(home, { repo, text, evidence, apply }), null, 2) + "\n");
  }
  if (sub === "apply" || sub === "revert") {
    const id = rest[0] ?? "";
    if (id === "") return err(`usage: ${LESSON_USAGE}\n`);
    const lesson = sub === "apply" ? await applyLesson(home, id) : await revertLesson(home, id);
    if (lesson === null) return err(`lessons ${sub}: unknown id ${id}\n`);
    return out(JSON.stringify(lesson, null, 2) + "\n");
  }
  return err(`usage: ${LESSON_USAGE}\n`);
}
