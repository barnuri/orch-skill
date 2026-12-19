// Complaint intake: a user message that complains about orch behaviour (not a new requirement) is recorded as a
// finding (code `complaint`, labelled `missed`) and, when it asks for work, as a requirement through `req add`.
const COMPLAINT = /\b(you (keep|always|never|forgot|missed|didn'?t|did not)|this is (wrong|broken|stuck)|why (did|didn'?t) you|not (done|finished|working)|again\b|stuck|ignored)/i;

export function isComplaint(text: string): boolean {
  return COMPLAINT.test(text);
}

// Returns the finding to record for a complaint, or null when the text is not a complaint.
export function complaintFinding(text: string, nowIso: string): { at: string; code: string; text: string; evidence: string[]; label: "missed" } | null {
  if (!isComplaint(text)) return null;
  return { at: nowIso, code: "complaint", text: text.trim().slice(0, 500), evidence: [], label: "missed" };
}
