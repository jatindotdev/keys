import { FingerPrintIcon } from '@hugeicons/core-free-icons';
import { useEffect, useRef, useState } from 'react';

import { cn } from '@/lib/cn';
import { Button } from '@/ui/button';
import { useSession } from '@/vault/react';
import { RecoveryChangedError } from '@/vault/session';

import { GateLayout, StepTitle } from './gate-layout';
import { closeRecoveryChange, type RecoveryChange } from './recovery-change';
import { completeKey, RecoveryKeyField, recoveryHint } from './recovery-key-field';
import { SaveRecovery } from './save-recovery';

import './lock.css';

/** How to delete a replaced key's file, or put it back. */
const OLD_KEY_FILE_URL =
  'https://github.com/jatindotdev/keys/blob/main/docs/security-model.md#the-replaced-recovery-key';

type Step =
  | { kind: 'confirm' }
  | { kind: 'save'; recoveryKey: string }
  /** `recoveryKey` is unset when finishing: only the person has it. */
  | { kind: 'type'; recoveryKey?: string }
  | { kind: 'done' }
  /** Another device changed the recovery key first. */
  | { kind: 'over'; reason: string };

function messageOf(cause: unknown): string {
  const isOurs = cause instanceof Error && !(cause instanceof DOMException) && cause.message;
  return isOurs ? cause.message : 'That didn’t work. Try again.';
}

/**
 * Replacing the recovery key, from Settings: a passkey, the new key shown once, the whole key
 * typed back, done. `finish` goes on with one stored earlier, so it shows no key.
 */
// @action recovery.replace
export function ReplaceRecovery({ change }: { change: RecoveryChange }) {
  const { session } = useSession();
  const [step, setStep] = useState<Step>({ kind: 'confirm' });

  function close() {
    session.cancelRecoveryReplacement();
    closeRecoveryChange();
  }

  switch (step.kind) {
    case 'confirm':
      return (
        <ConfirmStep
          change={change}
          onKey={(recoveryKey) => setStep({ kind: 'save', recoveryKey })}
          onResumed={() => setStep({ kind: 'type' })}
          onCancel={close}
        />
      );
    case 'save':
      return (
        <SaveRecovery
          title="Save your new recovery key"
          lead="It opens your vault if every passkey is lost. Keys shows it only now. The old key works until you type this one back."
          steady
          recoveryKey={step.recoveryKey}
          onNext={() => setStep({ kind: 'type', recoveryKey: step.recoveryKey })}
          onCancel={close}
        />
      );
    case 'type': {
      const { recoveryKey } = step;
      return (
        <TypeStep
          onDone={() => setStep({ kind: 'done' })}
          onOver={(reason) => setStep({ kind: 'over', reason })}
          onBack={recoveryKey ? () => setStep({ kind: 'save', recoveryKey }) : undefined}
          onCancel={close}
        />
      );
    }
    case 'done':
      return (
        <GateLayout steady>
          <div className="flex flex-col gap-2">
            <StepTitle>Your new recovery key works</StepTitle>
            <p className="leading-reading text-secondary">
              The old one no longer opens Keys. Keep it only for backups you made before now.
            </p>
            <p className="leading-reading text-secondary">
              If the old key was stolen,{' '}
              <a
                href={OLD_KEY_FILE_URL}
                target="_blank"
                rel="noreferrer"
                className="text-primary underline underline-offset-2"
              >
                delete its file in Cloudflare too
              </a>
              .
            </p>
          </div>
          <Button variant="primary" size="hero" className="self-start" onClick={close}>
            Done
          </Button>
        </GateLayout>
      );
    default:
      return (
        <GateLayout steady>
          <div className="flex flex-col gap-2">
            <StepTitle>Nothing was replaced here</StepTitle>
            <p className="leading-reading text-secondary">{step.reason}</p>
          </div>
          <Button variant="primary" size="hero" className="self-start" onClick={close}>
            Back to Settings
          </Button>
        </GateLayout>
      );
  }
}

function ConfirmStep({
  change,
  onKey,
  onResumed,
  onCancel,
}: {
  change: RecoveryChange;
  onKey: (recoveryKey: string) => void;
  onResumed: () => void;
  onCancel: () => void;
}) {
  const { session } = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function confirm() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (change === 'finish') {
        await session.resumeRecoveryReplacement();
        onResumed();
      } else {
        onKey((await session.startRecoveryReplacement()).recoveryKey);
      }
    } catch (cause) {
      setBusy(false);
      setError(messageOf(cause));
    }
  }

  return (
    <GateLayout steady>
      <div className="flex flex-col gap-2">
        <StepTitle>
          {change === 'finish' ? 'Finish replacing your key' : 'Replace your recovery key'}
        </StepTitle>
        <p className="leading-reading text-secondary">
          {change === 'finish'
            ? 'You’ll type the new key you saved. Then the old one stops working.'
            : 'Keys makes a new key and shows it once. The old one works until you type the new one back.'}
        </p>
      </div>
      <p className="rounded-card border border-hairline bg-card p-4 leading-reading text-secondary">
        Someone with the old key and their own copy of your vault files can still open those files.
        Your earlier backups still need the old key too.
      </p>
      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-3">
          <Button
            variant="primary"
            size="hero"
            icon={FingerPrintIcon}
            // Keeps focus while waiting, and after a cancelled prompt.
            focusableWhenDisabled
            disabled={busy}
            className="data-disabled:opacity-50"
            onClick={() => void confirm()}
          >
            {busy ? 'Waiting for your passkey…' : 'Confirm with passkey'}
          </Button>
          <Button variant="ghost" onClick={() => (busy ? session.cancelPasskey() : onCancel())}>
            Cancel
          </Button>
        </div>
        <p role="alert" className="min-h-[2lh] leading-reading text-danger">
          {error}
        </p>
      </div>
    </GateLayout>
  );
}

function TypeStep({
  onDone,
  onOver,
  onBack,
  onCancel,
}: {
  onDone: () => void;
  onOver: (reason: string) => void;
  /** Shows the key again. Unset when only the person has it. */
  onBack?: () => void;
  onCancel: () => void;
}) {
  const { session } = useSession();
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const input = useRef<HTMLInputElement>(null);
  const ready = completeKey(typed) !== undefined;
  const hint = recoveryHint(typed);

  useEffect(() => input.current?.focus(), []);

  async function finish() {
    if (busy || !ready) return;
    setBusy(true);
    setError(undefined);
    try {
      await session.finishRecoveryReplacement(typed);
      onDone();
    } catch (cause) {
      if (cause instanceof RecoveryChangedError) {
        onOver(cause.message);
        return;
      }
      setBusy(false);
      setError(messageOf(cause));
      input.current?.focus();
    }
  }

  let status = { text: '', bad: false };
  if (busy) status = { text: 'Checking. This takes a few seconds.', bad: false };
  else if (error) status = { text: error, bad: true };
  else if (hint) status = hint;

  return (
    <GateLayout steady>
      <div className="flex flex-col gap-2">
        <h1 className="text-window font-semibold leading-heading text-primary">
          Type your new recovery key
        </h1>
        <p className="leading-reading text-secondary">
          Type it from the copy you saved. Then the old key stops working.
        </p>
      </div>
      <div className="flex flex-col gap-3">
        <div className="@container">
          <RecoveryKeyField
            value={typed}
            onChange={(value) => {
              setTyped(value);
              setError(undefined);
            }}
            onSubmit={() => void finish()}
            busy={busy}
            inputRef={input}
            label="New recovery key"
            hasArrow={false}
          />
        </div>
        <p
          role="status"
          className={cn(
            'min-h-[2lh] leading-reading',
            status.bad ? 'text-danger' : 'text-secondary',
          )}
        >
          {status.text}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant="primary"
          size="hero"
          disabled={!ready || busy}
          onClick={() => void finish()}
        >
          Replace the old key
        </Button>
        <div className={cn('flex items-center gap-3', onBack && 'basis-full')}>
          {onBack && (
            <Button variant="ghost" disabled={busy} onClick={onBack}>
              Show the key again
            </Button>
          )}
          <Button variant="ghost" disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </div>
    </GateLayout>
  );
}
