// The secrets this process holds, hidden in each tool result before the transcript or the model
// gets it: a command never gets them (shellEnv), but can still print them, as `ps eww <server pid>`
// does. `[REDACTED:<name>]` is Alma's form.
import { accountEntries, CREDENTIALS, envEntries } from "@eidolon/config";

/** dsh's SENSITIVE_ENV_PATTERN. */
const SECRET_NAME = /KEY|PASSWORD|SECRET|TOKEN/i;
/** A shorter value is likelier a number or a flag, such as a token limit, than a key. */
const MIN_SECRET_CHARS = 8;

export function hideSecrets(text: string): string {
  const held = new Map<string, string>();
  for (const [name, value] of envEntries()) {
    if (SECRET_NAME.test(name) || CREDENTIALS.includes(name)) held.set(value, name);
  }
  for (const { id, apiKey } of accountEntries().values()) {
    if (apiKey !== null) held.set(apiKey, `${id} account key`);
  }
  // Longest first, so a value holding another goes whole.
  return [...held]
    .filter(([value]) => value.length >= MIN_SECRET_CHARS)
    .sort(([a], [b]) => b.length - a.length)
    .reduce((out, [value, name]) => out.replaceAll(value, `[REDACTED:${name}]`), text);
}
