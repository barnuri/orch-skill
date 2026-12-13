/** `-c safe.directory=<root>` so git reads a checkout owned by another user (a Windows service account, a copied folder). The command-line form is the only one that needs no change to the user's git config. */
export function safeDirectoryArgs(root: string): string[] {
  return ["-c", `safe.directory=${root.replaceAll("\\", "/")}`];
}

export function safeDirectoryFix(root: string): string {
  return `git config --global --add safe.directory "${root.replaceAll("\\", "/")}"`;
}

/** The git error text, with the exact fix appended when git refused the folder for its owner. */
export function explainGitError(root: string, stderr: string): string {
  const text = stderr.trim().slice(0, 200);
  return /dubious ownership/i.test(stderr) ? `${text} Fix: run \`${safeDirectoryFix(root)}\` on this host.` : text;
}
