// Library errors can embed request URLs with credentials (Twurple's token errors include
// `client_secret=...`), so every error message is scrubbed before it reaches a log line.
const SECRET_PARAMS = /\b(client_secret|client_id|access_token|refresh_token|code|token|key)=[^&\s"']+/gi;
const BEARER = /\b(Bearer)\s+[\w.~+/-]+=*/gi;
// Discord bot tokens: three base64url parts (`Authorization: Bot <id>.<time>.<hmac>`).
const BOT_TOKEN = /\b[\w-]{20,}\.[\w-]{4,}\.[\w-]{20,}/g;
const DISCORD_WEBHOOK = /(\/webhooks\/\d+\/)[\w-]+/g;
const DB_URL_PASSWORD = /(postgres(?:ql)?:\/\/[^:/@\s]+:)[^@\s]+@/gi;

export function redactSecrets(text: string): string {
  return text
    .replace(SECRET_PARAMS, '$1=[redacted]')
    .replace(BEARER, '$1 [redacted]')
    .replace(BOT_TOKEN, '[redacted]')
    .replace(DISCORD_WEBHOOK, '$1[redacted]')
    .replace(DB_URL_PASSWORD, '$1[redacted]@');
}

/** One-line, secret-free description of anything thrown. */
export function errorMessage(err: unknown): string {
  let raw = err instanceof Error ? err.message : String(err);
  // Prisma's driver-adapter errors (e.g. an unreachable DB) put the cause only in `code`.
  const code = err instanceof Error && 'code' in err ? err.code : undefined;
  if ((typeof code === 'string' || typeof code === 'number') && !raw.includes(String(code))) raw = `[${code}] ${raw}`;
  return redactSecrets(raw).replace(/\s*\n\s*/g, ' ').trim();
}
