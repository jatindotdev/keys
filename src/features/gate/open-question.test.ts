import { describe, expect, it } from 'vitest';

import { readOnlyText } from '../shell/read-only-banner';
import { questionText } from './open-question';

const four = { version: 4, savedAt: '2026-12-30T10:00:00.000Z' };
const three = { version: 3, savedAt: '2026-12-29T10:00:00.000Z' };

const ask = (tried: number) => questionText({ kind: 'damaged', damaged: four, tried });
const back = (change: 'older' | 'changed') =>
  questionText({ kind: 'went-back', change, seen: 4, server: three });

describe('questionText', () => {
  it('names the damaged copy and the one that opens', () => {
    const asked = questionText({ kind: 'damaged', damaged: four, older: three, tried: 1 });
    expect(asked.text).toMatch(/^Copy 4, from .*2026.*, can’t be opened\. .* copy 3, from .*2026/);
    expect(asked.yes).toBe('Open copy 3, read only');
  });

  it('offers nothing to open when no copy does', () => {
    expect(ask(0).text).toContain('There is no older one.');
    expect(ask(1).text).toContain('also tried the one before it.');
    expect(ask(3).text).toContain('also tried the 3 copies before it.');
    expect(ask(3).yes).toBeUndefined();
  });

  it('tells an older copy from a changed one', () => {
    expect(back('older').title).toBe('The server has an older vault');
    expect(back('older').text).toContain('This device has seen copy 4.');
    expect(back('changed').title).toBe('Your newest copy changed');
    expect(back('older').yes).toBe('Go on with copy 3');
  });
});

it('the banner says which copy is shown and why', () => {
  expect(readOnlyText({ reason: 'damaged', damaged: four, shown: three })).toMatch(
    /^Read only\. This is copy 3, from .* The newest, copy 4, can’t be opened\.$/,
  );
  const why = { reason: 'went-back', seen: 4, server: three, shown: four } as const;
  expect(readOnlyText({ ...why, change: 'older' })).toContain('The server went back to copy 3.');
  expect(readOnlyText({ ...why, change: 'changed' })).toContain(
    'The server now has another copy 3. This is the one you opened, from ',
  );
});
