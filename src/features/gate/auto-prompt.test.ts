import { beforeEach, describe, expect, it } from 'vitest';

import { autoPromptAllowed, resetAutoPromptForTest, spendAutoPrompt } from './auto-prompt';

describe('auto prompt', () => {
  beforeEach(() => resetAutoPromptForTest(true));

  it('allows one automatic prompt on open, then never again on this page', () => {
    expect(autoPromptAllowed()).toBe(true);
    spendAutoPrompt();
    expect(autoPromptAllowed()).toBe(false);
  });
});
