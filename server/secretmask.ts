// The secret rules of scripts/secret-scan.mjs (RULES), copied because the server does not import from scripts/. test/secretmask.test.ts keeps the two lists the same.
// The server masks what an agent hands in, so a secret that the agent's own masking missed never reaches a finding, a sighting or the audit log.
export const SECRET_RULES: { id: string; re: RegExp }[] = [
  { id: "request-token", re: /tbrq_[A-Za-z0-9_-]{20,200}/g },
  { id: "agent-token", re: /tbag_[A-Za-z0-9_-]{20,200}/g },
  { id: "github-token", re: /\b(?:gh[pousr]_[A-Za-z0-9]{30,255}|github_pat_[A-Za-z0-9_]{30,255})\b/g },
  { id: "aws-access-key-id", re: /\bAKIA[0-9A-Z]{16}\b/g },
  { id: "anthropic-key", re: /\bsk-ant-[A-Za-z0-9_-]{20,}/g },
  { id: "openai-style-key", re: /\bsk-[A-Za-z0-9]{32,}\b/g },
  { id: "slack-token", re: /\bxox[abprs]-[A-Za-z0-9-]{20,}/g },
  { id: "google-api-key", re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { id: "private-key", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[ \t]*\r?\n?[A-Za-z0-9+/=\r\n \t]{40,}/g },
];

/** Every match of a rule becomes `[masked <rule>, <n> chars]`, placeholders included: on the way in, masking too much is cheaper than guessing. */
export const maskText = (s: string) => SECRET_RULES.reduce((t, r) => t.replace(r.re, (m) => `[masked ${r.id}, ${m.length} chars]`), s);

/** The same for every string in a value (objects and arrays walked), so a whole finding is masked in one call. */
export function maskSecrets<T>(v: T): T {
  if (typeof v === "string") return maskText(v) as T;
  if (Array.isArray(v)) return v.map(maskSecrets) as T;
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, maskSecrets(x)])) as T;
  return v;
}
