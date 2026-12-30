import type { FirstRecoveryOutcome, RecoveryOutcome } from '@/vault/types';

/**
 * The words for every way replacing the recovery key, or making a first one, can end. They follow from the outcome the
 * session read from the server (`RecoveryOutcome`), never from which request failed. Only a key
 * the person holds here, and the file in place was just found not to open with, may be thrown
 * away.
 */

/** A page of its own, with only the way back to Settings. */
export interface EndingPage {
  title: string;
  text: string;
}

/** Said in place, next to the button that tries again. */
export interface EndingLine {
  line: string;
}

const COULDNT_CHECK: EndingPage = {
  title: 'Keys couldn’t check',
  text: 'Either recovery key may be the one that works. Keep both, then check again in Settings.',
};

const BOTH_WORK: EndingPage = {
  title: 'Both recovery keys work',
  text: 'The new key isn’t in place yet. Keep both, then finish or undo it in Settings.',
};

const OLD_WORKS: EndingPage = {
  title: 'Your old recovery key still works',
  text: 'Nothing was replaced. The new key doesn’t open Keys, so throw it away.',
};

const NEW_WORKS: EndingPage = {
  title: 'Your new recovery key works',
  text: 'It’s in place, so keep it. The old one no longer opens Keys.',
};

const ANOTHER_FIRST = 'If another device showed it, use that one. If not, replace it in Settings.';

/** `endingOfTyping` for a first key. */
function endingOfTypingFirst({ works }: FirstRecoveryOutcome): 'done' | EndingPage | EndingLine {
  switch (works) {
    case 'new':
      return 'done';
    case 'none':
      return { line: 'Your key isn’t in place yet. Keep it and try again.' };
    case 'another':
      return {
        title: 'Another recovery key is in place',
        text: `${ANOTHER_FIRST} The one you typed doesn’t open Keys, so throw it away.`,
      };
    default:
      return { line: 'Keys couldn’t check if your key works. Keep it and try again.' };
  }
}

/** `endingOfChecking` for a first key. */
function endingOfCheckingFirst({ works }: FirstRecoveryOutcome): EndingPage {
  switch (works) {
    case 'new':
      return {
        title: 'Your recovery key works',
        text: 'It’s in place, so keep it. It opens your vault if every passkey is lost.',
      };
    case 'none':
      return {
        title: 'You have no recovery key yet',
        text: 'The key you were shown isn’t in place. Create one in Settings.',
      };
    case 'another':
      return {
        title: 'Another recovery key is in place',
        text: `${ANOTHER_FIRST} The one shown here doesn’t open Keys, so throw it away.`,
      };
    default:
      return {
        title: 'Keys couldn’t check',
        text: 'Your recovery key may be in place or not. Keep it, then check again in Settings.',
      };
  }
}

/** After the new key was typed. `done` when it works, which has a page of its own. */
export function endingOfTyping(outcome: RecoveryOutcome): 'done' | EndingPage | EndingLine {
  if ('isFirst' in outcome) return endingOfTypingFirst(outcome);
  switch (outcome.works) {
    case 'new':
      return 'done';
    case 'old':
      if (outcome.newKey === 'waiting') {
        return { line: 'The new key isn’t in place yet. Keep both keys and try again.' };
      }
      if (outcome.newKey === 'not-stored') {
        return { line: 'Nothing was replaced. Your old key still works. Try again.' };
      }
      return {
        title: OLD_WORKS.title,
        text: 'Another device undid this. The new key doesn’t open Keys, so throw it away.',
      };
    case 'another':
      return {
        title: 'Another recovery key is in place',
        text: outcome.isNewKeyWaiting
          ? 'Another device replaced it first. Use the key it showed. Undo this one in Settings.'
          : 'Another device replaced it first. Use the key it showed. The one you typed doesn’t open Keys, so throw it away.',
      };
    default:
      return { line: 'Keys couldn’t check which key works. Keep both keys and try again.' };
  }
}

/** After a lock, a lost connection, or another device ending it first. Nothing was typed. */
export function endingOfChecking(outcome: RecoveryOutcome): EndingPage {
  if ('isFirst' in outcome) return endingOfCheckingFirst(outcome);
  switch (outcome.works) {
    case 'new':
      return NEW_WORKS;
    case 'old':
      return outcome.newKey === 'waiting' ? BOTH_WORK : OLD_WORKS;
    case 'another':
      return {
        title: 'Another recovery key is in place',
        text: 'Another device replaced it. Use the key that device showed.',
      };
    default:
      return COULDNT_CHECK;
  }
}

/** After Undo. Only what was asked for, or a failure that changed nothing, fits a toast. */
export function endingOfUndo(
  outcome: RecoveryOutcome,
): EndingPage | { toast: string; isError: boolean } {
  if ('isFirst' in outcome) return endingOfCheckingFirst(outcome);
  if (outcome.works === 'old') {
    return outcome.newKey === 'waiting'
      ? { toast: 'Couldn’t undo it. Both keys still work. Try again.', isError: true }
      : { toast: 'Undone. Your old key works, the new one doesn’t.', isError: false };
  }
  if (outcome.works === 'new') {
    return {
      title: NEW_WORKS.title,
      text: 'It was in place before Undo, so keep it. The old one no longer opens Keys.',
    };
  }
  return endingOfChecking(outcome);
}

/** After setup made the vault and couldn't make sure of its recovery key, which it never showed. */
export const SETUP_WITHOUT_RECOVERY: EndingPage = {
  title: 'Your recovery key isn’t ready',
  text: 'Your vault is, and your passkey opens it. If you lose that passkey, nothing else does. Create a recovery key in Settings.',
};
