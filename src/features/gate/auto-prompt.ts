/**
 * Whether the lock screen may open the passkey prompt by itself. Only opening Keys earns the
 * automatic prompt (a new tab, the installed app launching, a reload the person does). A lock
 * they chose (the Lock button, ⌘⇧L) or the idle timeout never prompts, so the screen waits for
 * a click. The chance is spent by the first automatic try, by any unlock, or by switching to
 * the recovery key.
 */

let eligible = typeof window !== 'undefined';

export function autoPromptAllowed(): boolean {
  return eligible;
}

/** The automatic chance is used up: tried once, unlocked, or the person chose the recovery key. */
export function spendAutoPrompt(): void {
  eligible = false;
}

/** For tests: start over as a fresh page. */
export function resetAutoPromptForTest(value = true): void {
  eligible = value;
}
