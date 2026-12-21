/** A parent lease is valid only for the direct Windows apply child. Windows keys ignore case. */
export function rolloutChildEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = { ...source };
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === "SANDBOX_PARENT_OWNER") { delete env[key]; }
  }
  return env;
}
