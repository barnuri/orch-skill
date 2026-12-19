// Repeated findings become lessons: a finding code seen twice or more in one run, with no lesson saved yet for the
// repo, gets one lesson (`repeat <code>: ...`). Pure selection here; the caller writes with addLesson.
export interface RepeatedCode { code: string; count: number; sample: string }

export function repeatedCodes(findings: { code: string; text: string }[], minCount = 2): RepeatedCode[] {
  const by = new Map<string, { count: number; sample: string }>();
  for (const f of findings) {
    const cur = by.get(f.code);
    if (cur) cur.count++;
    else by.set(f.code, { count: 1, sample: f.text });
  }
  return [...by].filter(([, v]) => v.count >= minCount).map(([code, v]) => ({ code, ...v })).sort((a, b) => a.code.localeCompare(b.code));
}

// Codes that still need a lesson: repeated and not already saved for this repo.
export function lessonsDue(repeated: RepeatedCode[], savedTexts: string[]): RepeatedCode[] {
  return repeated.filter((r) => !savedTexts.some((t) => t.startsWith(`repeat ${r.code}:`)));
}

export function lessonText(r: RepeatedCode): string {
  return `repeat ${r.code}: seen ${r.count} times in one run, e.g. "${r.sample.slice(0, 160)}"`;
}
