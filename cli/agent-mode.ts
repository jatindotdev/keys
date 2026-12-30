import { createHash } from 'node:crypto';

/**
 * Agent mode: when a coding agent runs `keys`, no secret value or file byte may
 * reach stdout or stderr, since the agent's transcript is stored and sent to a
 * model. Values can still go to the clipboard, a 0600 file, a child process's
 * environment (`run`), or be compared by hash (`--sha256`, `verify`).
 */

/** What `get` and `env` say when agent mode stops them printing. */
export const AGENT_REFUSAL = 'Agents can’t print values. Use --sha256, --out or --copy.';

/**
 * The shortest value or file whose hash agent mode prints. A hash of a PIN or a short
 * password can be guessed by trying values, so it says as much as the value itself.
 */
export const MIN_HASHED_LENGTH = 16;

/** Whether a value is too short to print its hash in agent mode. Text is measured trimmed. */
export function tooShortToHash(data: string | Uint8Array): boolean {
  const text = typeof data === 'string' ? data : new TextDecoder().decode(data);
  return text.trim().length < MIN_HASHED_LENGTH;
}

/**
 * Whether the environment is a coding agent's: Claude Code (`CLAUDECODE`,
 * `CLAUDE_CODE_ENTRYPOINT`), Codex (any `CODEX_*`), or `KEYS_AGENT=1` for any other.
 */
export function isAgentEnv(env: Readonly<Record<string, string | undefined>>): boolean {
  if (env.KEYS_AGENT === '1') return true;
  if (env.CLAUDECODE || env.CLAUDE_CODE_ENTRYPOINT) return true;
  return Object.keys(env).some((key) => key.startsWith('CODEX_'));
}

/**
 * The hex SHA-256 that `--sha256` prints and `verify` compares: text is trimmed
 * of surrounding whitespace first (a trailing newline in a file isn't a
 * difference); file bytes are hashed as they are.
 */
export function sha256Hex(data: string | Uint8Array): string {
  return createHash('sha256')
    .update(typeof data === 'string' ? data.trim() : data)
    .digest('hex');
}
