import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { isAgentEnv, MIN_HASHED_LENGTH, sha256Hex, tooShortToHash } from './agent-mode';

describe('isAgentEnv', () => {
  it('spots Claude Code, Codex and KEYS_AGENT=1, and nothing else', () => {
    expect(isAgentEnv({ CLAUDECODE: '1' })).toBe(true);
    expect(isAgentEnv({ CLAUDE_CODE_ENTRYPOINT: 'cli' })).toBe(true);
    expect(isAgentEnv({ CODEX_SANDBOX: 'seatbelt' })).toBe(true);
    expect(isAgentEnv({ KEYS_AGENT: '1' })).toBe(true);
    expect(isAgentEnv({ HOME: '/Users/x', KEYS_AGENT: '0', CLAUDECODE: '' })).toBe(false);
  });
});

describe('sha256Hex', () => {
  it('trims text but hashes bytes as they are', () => {
    const plain = createHash('sha256').update('abc').digest('hex');
    expect(sha256Hex('  abc\n')).toBe(plain);
    expect(sha256Hex(new TextEncoder().encode('abc\n'))).not.toBe(plain);
  });
});

describe('tooShortToHash', () => {
  it('measures text and files trimmed', () => {
    const enough = 'x'.repeat(MIN_HASHED_LENGTH);
    expect(tooShortToHash(enough)).toBe(false);
    expect(tooShortToHash(enough.slice(1))).toBe(true);
    expect(tooShortToHash(`   ${enough.slice(1)}\n`)).toBe(true);
    expect(tooShortToHash(new TextEncoder().encode(enough))).toBe(false);
    expect(tooShortToHash(new TextEncoder().encode('1234\n'))).toBe(true);
  });
});
