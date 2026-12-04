/**
 * Whether the lock screen may open the passkey prompt by itself. Only opening Keys earns the
 * automatic prompt (a new tab, the installed app launching, a reload the person does). A lock
 * they chose (the Lock button, ⌘⇧L) or the idle timeout never prompts, so the screen waits for
 * a click. The chance is spent by the first automatic try, by any unlock, or by switching to
 * the recovery key.
 *
 * Keys sometimes reloads itself while locked (installing an update, renewing the Access
 * sign-in). Those reloads carry this page's answer to the next one through sessionStorage, so
 * a reload after a timeout still doesn't prompt, and an update landing just as Keys opens still
 * does.
 */

const NEXT_LOAD_KEY = 'keys.autoPrompt';

function readCarried(): boolean {
  try {
    const carried = sessionStorage.getItem(NEXT_LOAD_KEY);
    sessionStorage.removeItem(NEXT_LOAD_KEY);
    return carried === null ? true : carried === '1';
  } catch {
    return true;
  }
}

let eligible = typeof window === 'undefined' ? false : readCarried();

export function autoPromptAllowed(): boolean {
  return eligible;
}

/** The automatic chance is used up: tried once, unlocked, or the person chose the recovery key. */
export function spendAutoPrompt(): void {
  eligible = false;
}

/**
 * Call just before Keys reloads itself. `prompt` overrides the carried answer: the update
 * toast's Reload is the person's own action, so the next load may prompt.
 */
export function carryAutoPromptToNextLoad(prompt: boolean = eligible): void {
  try {
    sessionStorage.setItem(NEXT_LOAD_KEY, prompt ? '1' : '0');
  } catch {
    // Storage blocked: the next load treats itself as a fresh open.
  }
}

/** For tests: start over as a fresh page. */
export function resetAutoPromptForTest(value = true): void {
  eligible = value;
}
