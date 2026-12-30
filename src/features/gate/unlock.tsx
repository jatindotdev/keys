import { useEffect, useRef, useState } from 'react';

import { Button } from '@/ui/button';
import { PasskeyCancelledError } from '@/vault/passkeys';
import { useSession } from '@/vault/react';
import { DamagedVaultError, WentBackError } from '@/vault/session';
import type { OpenQuestion as Question } from '@/vault/types';

import { autoPromptAllowed, spendAutoPrompt } from './auto-prompt';
import { FadeSwap } from './fade-swap';

import './lock.css';
import { OpenQuestion, questionKey } from './open-question';
import { PasskeyBadge, type BadgeState } from './passkey-badge';
import { completeKey, RecoveryKeyField, recoveryHint } from './recovery-key-field';

// Starts loading the display face while the vault's state loads, so the title is ready when
// the lock screen first paints (its face is `font-display: block`).
void document.fonts.load('1em "Keys Display"').catch(() => undefined);

type Mode = 'passkey' | 'recovery';
type Tone = 'secondary' | 'danger';

/** One status line: its words and tone together, so a change to either cross-fades. */
function line(text: string, tone: Tone = 'secondary'): string {
  return `${tone}|${text}`;
}

function StatusLine({ value }: { value: string }) {
  if (value === '') return <span aria-hidden>&nbsp;</span>;
  const [tone, text] = value.split('|', 2);
  return <span data-tone={tone}>{text}</span>;
}

function passkeyFailure(cause: unknown): string {
  if (cause instanceof PasskeyCancelledError) return cause.message;
  if (cause instanceof Error && cause.message && !(cause instanceof DOMException)) {
    return cause.message;
  }
  return 'That passkey didn’t open Keys. Try again.';
}

/**
 * The lock screen, Arca's `LockedView` on the web. One centred column: the app icon with the
 * passkey badge, "Keys is locked", one line of context, then fixed slots (the passkey button
 * or the recovery key field, one status line, one quiet action), so nothing moves between
 * states. Opening Keys opens the passkey prompt by itself, as Arca's Touch ID listened straight
 * away; a lock the person chose or the idle timeout waits for a click (`auto-prompt.ts`). The
 * button, and Enter on the page, are always the way to ask.
 *
 * `leaving` plays the opening once the vault is unlocked (`Gate` keeps this screen over the
 * vault for it): the icon settles, the column fades, and the screen lets every click and key
 * through to the vault from the first frame.
 */
// @action unlock
export function Unlock({
  passkeys,
  hasRecovery,
  question,
  leaving = false,
}: {
  passkeys: number;
  hasRecovery: boolean;
  /** Shown in place of the ways to unlock until it's answered (`open-question.tsx`). */
  question?: Question;
  leaving?: boolean;
}) {
  const { session } = useSession();
  const [mode, setMode] = useState<Mode>(passkeys > 0 ? 'passkey' : 'recovery');
  // Nothing animates until the first switch, so the screen doesn't play its own entrance.
  const [switched, setSwitched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [recoveryKey, setRecoveryKey] = useState('');
  const recoveryInput = useRef<HTMLInputElement>(null);
  const passkeyButton = useRef<HTMLButtonElement>(null);

  async function run(action: () => Promise<void>, failure: (cause: unknown) => string | undefined) {
    setBusy(true);
    setError(undefined);
    try {
      await action();
      spendAutoPrompt();
      // Unlocked: the screen stays as it is while it fades, then leaves.
    } catch (cause) {
      // These ask their question instead of failing.
      const asks = cause instanceof DamagedVaultError || cause instanceof WentBackError;
      setError(asks ? undefined : failure(cause));
      setBusy(false);
    }
  }

  function unlockWithPasskey() {
    if (busy || leaving) return;
    void run(() => session.unlockWithPasskey(), passkeyFailure);
  }

  /**
   * The automatic prompt. A closed or refused prompt says nothing: the person may have
   * dismissed it on purpose, or the browser (Safari) may not allow a prompt without a click.
   * Either way the button is there. Any other failure shows, as for a click.
   */
  function autoUnlockWithPasskey() {
    if (busy || leaving) return;
    void run(
      () => session.unlockWithPasskey(),
      (cause) => (cause instanceof PasskeyCancelledError ? undefined : passkeyFailure(cause)),
    );
  }

  // Only when Keys was just opened (`auto-prompt.ts`), and only once the page is visible and
  // focused, so a tab opened in the background prompts when it's first looked at.
  useEffect(() => {
    if (passkeys === 0 || mode !== 'passkey' || leaving || question) return undefined;
    function onChange() {
      if (!autoPromptAllowed()) return;
      if (document.visibilityState !== 'visible' || !document.hasFocus()) return;
      spendAutoPrompt();
      autoUnlockWithPasskey();
    }
    onChange();
    window.addEventListener('focus', onChange);
    document.addEventListener('visibilitychange', onChange);
    return () => {
      window.removeEventListener('focus', onChange);
      document.removeEventListener('visibilitychange', onChange);
    };
  });

  function unlockWithRecovery() {
    const key = completeKey(recoveryKey);
    if (busy || leaving || key === undefined) return;
    void run(
      () => session.unlockWithRecovery(key),
      (cause) =>
        cause instanceof Error && cause.message
          ? cause.message
          : 'That recovery key didn’t open the vault.',
    );
  }

  function answerYes() {
    if (busy || leaving) return;
    void run(() => session.openAnyway(), passkeyFailure);
  }

  // @action copy.look-further
  async function lookFurther() {
    if (busy || leaving) return;
    setBusy(true);
    setError(undefined);
    try {
      await session.lookFurther();
    } catch (cause) {
      setError(passkeyFailure(cause));
    } finally {
      setBusy(false);
    }
  }

  function answerNo() {
    session.cancelOpening();
    setError(undefined);
    setRecoveryKey('');
    // Hands focus back to the passkey button or the key field (the effect below).
    setSwitched(true);
  }

  function switchTo(next: Mode) {
    if (next === 'recovery') {
      spendAutoPrompt();
      if (busy) session.cancelPasskey();
    }
    setMode(next);
    setSwitched(true);
    setError(undefined);
    setRecoveryKey('');
  }

  // The field takes focus as it appears, and Back gives it to the passkey button.
  useEffect(() => {
    if (question) return;
    if (mode === 'recovery') recoveryInput.current?.focus();
    else if (switched) passkeyButton.current?.focus();
  }, [mode, switched, question]);

  // Enter unlocks when nothing else has focus (a key press is the gesture WebAuthn needs);
  // Esc cancels the prompt, or goes back from the recovery key.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (leaving || event.isComposing) return;
      if (question) {
        if (event.key === 'Escape' && !busy) answerNo();
        return;
      }
      // Esc always stops a waiting prompt. The waiting button keeps focus and Base UI swallows
      // every key on a disabled button, so this one ignores `defaultPrevented`.
      if (event.key === 'Escape' && mode === 'passkey' && busy) {
        session.cancelPasskey();
        return;
      }
      if (event.defaultPrevented) return;
      const free = document.activeElement === null || document.activeElement === document.body;
      if (event.key === 'Enter' && mode === 'passkey' && free && !busy) {
        event.preventDefault();
        unlockWithPasskey();
      } else if (event.key === 'Escape' && mode === 'recovery' && !busy && passkeys > 0) {
        event.preventDefault();
        switchTo('passkey');
      }
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  });

  const recovery = mode === 'recovery';
  const badge: BadgeState = recovery ? 'idle' : busy ? 'waiting' : error ? 'failed' : 'idle';
  const subtitle = recovery
    ? 'Type or paste the key from your saved page.'
    : 'Use your passkey to continue.';

  let status = '';
  if (recovery) {
    const hint = recoveryHint(recoveryKey);
    if (busy) status = line('Checking. This takes a few seconds.');
    else if (error) status = line(error, 'danger');
    else if (hint) status = line(hint.text, hint.bad ? 'danger' : 'secondary');
  } else if (busy) {
    status = line('Waiting for your passkey…');
  } else if (error) {
    status = line(error, 'danger');
  }

  const quiet = recovery
    ? passkeys > 0
      ? 'back'
      : undefined
    : busy
      ? 'cancel'
      : hasRecovery
        ? 'recovery'
        : undefined;

  function swap(active: boolean): 'in' | 'out' | 'shown' | 'hidden' {
    if (!switched) return active ? 'shown' : 'hidden';
    return active ? 'in' : 'out';
  }

  return (
    <main className="lock" data-leaving={leaving ? '' : undefined} inert={leaving}>
      <div className="lock-column">
        <div className="lock-mark">
          <img src="/icon.svg" alt="" className="lock-icon" />
          <PasskeyBadge
            state={badge}
            hidden={recovery || passkeys === 0 || question !== undefined}
          />
        </div>
        {question ? (
          <OpenQuestion
            key={questionKey(question)}
            question={question}
            busy={busy}
            error={error}
            onYes={answerYes}
            onLook={() => void lookFurther()}
            onNo={answerNo}
          />
        ) : (
          <>
            <h1 className="lock-title">Keys is locked</h1>
            <FadeSwap
              className="lock-subtitle"
              value={subtitle}
              render={(text) => <p className="text-balance">{text}</p>}
            />

            <div className="lock-stack lock-slot">
              {passkeys > 0 && (
                <div className="lock-swap" data-swap={swap(!recovery)} inert={recovery}>
                  <Button
                    ref={passkeyButton}
                    variant="primary"
                    size="hero"
                    // Keeps focus while waiting, so Esc and Enter still have somewhere to land.
                    focusableWhenDisabled
                    disabled={busy}
                    className="data-disabled:opacity-(--keys-disabled-opacity)"
                    onClick={unlockWithPasskey}
                  >
                    Unlock with passkey
                  </Button>
                </div>
              )}
              {hasRecovery && (
                <div
                  className="lock-swap lock-rises w-full grid justify-items-center"
                  data-swap={swap(recovery)}
                  inert={!recovery}
                >
                  <RecoveryKeyField
                    value={recoveryKey}
                    onChange={(value) => {
                      setRecoveryKey(value);
                      setError(undefined);
                    }}
                    onSubmit={unlockWithRecovery}
                    busy={busy}
                    inputRef={recoveryInput}
                  />
                </div>
              )}
            </div>

            <FadeSwap
              className="lock-stack lock-status"
              value={status}
              render={(value) => (
                <p aria-hidden>
                  <StatusLine value={value} />
                </p>
              )}
            />
            <p className="sr-only" role="status">
              {status.split('|', 2)[1]}
            </p>

            <div className="lock-stack lock-action">
              {hasRecovery && (
                <Button
                  variant="ghost"
                  className="lock-quiet text-secondary"
                  inert={quiet !== 'recovery'}
                  onClick={() => switchTo('recovery')}
                >
                  Use your recovery key
                </Button>
              )}
              <Button
                variant="ghost"
                className="lock-quiet"
                inert={quiet !== 'cancel'}
                onClick={() => session.cancelPasskey()}
              >
                Cancel
              </Button>
              {passkeys > 0 && hasRecovery && (
                <Button
                  variant="ghost"
                  className="lock-quiet"
                  inert={quiet !== 'back'}
                  disabled={busy}
                  onClick={() => switchTo('passkey')}
                >
                  Back
                </Button>
              )}
            </div>
          </>
        )}
      </div>
    </main>
  );
}
