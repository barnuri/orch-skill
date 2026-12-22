// True when `ps` and `pgrep` are on PATH. A container without procps lacks them.
export const hasPs: boolean = !!Bun.which("ps") && !!Bun.which("pgrep");
if (!hasPs) console.warn("SKIP: ps/pgrep not found on PATH (install procps); process-inspection assertions skipped");
