import { describe, expect, it } from 'vitest';

import type { RecoveryOutcome } from '@/vault/types';

import { endingOfChecking, endingOfTyping, endingOfUndo } from './recovery-ending';

const OUTCOMES: RecoveryOutcome[] = [
  { works: 'new' },
  { works: 'old', newKey: 'waiting' },
  { works: 'old', newKey: 'removed' },
  { works: 'old', newKey: 'not-stored' },
  { works: 'another', isNewKeyWaiting: false },
  { works: 'another', isNewKeyWaiting: true },
  { works: 'unknown' },
  { isFirst: true, works: 'new' },
  { isFirst: true, works: 'none' },
  { isFirst: true, works: 'another' },
  { isFirst: true, works: 'unknown' },
];

/** Everything said about an outcome, after typing, a check and an undo. */
function allWords(outcome: RecoveryOutcome): string[] {
  return [endingOfTyping, endingOfChecking, endingOfUndo].map((endingOf) =>
    Object.values(endingOf(outcome)).join(' '),
  );
}

describe('what is said when a replacement ends', () => {
  it('says these words', () => {
    const said = OUTCOMES.map((outcome) => ({
      outcome,
      typing: endingOfTyping(outcome),
      checking: endingOfChecking(outcome),
      undo: endingOfUndo(outcome),
    }));
    expect(said).toMatchSnapshot();
  });

  it('throws a key away only when it opens nothing', () => {
    const throwing = OUTCOMES.filter((outcome) => /throw/i.test(allWords(outcome).join(' ')));
    expect(throwing).toEqual([
      { works: 'old', newKey: 'removed' },
      { works: 'old', newKey: 'not-stored' },
      { works: 'another', isNewKeyWaiting: false },
      { isFirst: true, works: 'another' },
    ]);
  });

  it('keeps both keys when Keys couldn’t check', () => {
    for (const words of allWords({ works: 'unknown' })) expect(words).toMatch(/keep both/i);
    const first = allWords({ isFirst: true, works: 'unknown' });
    for (const words of first) expect(words).toMatch(/keep it/i);
  });

  it('is short, without em dashes', () => {
    for (const words of OUTCOMES.flatMap(allWords)) {
      expect(words).not.toContain('\u2014');
      expect(words.length).toBeLessThan(170);
    }
  });
});
