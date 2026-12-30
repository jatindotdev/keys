import { FingerPrintIcon } from '@hugeicons/core-free-icons';
import { useRouter } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';

import { cn } from '@/lib/cn';
import { Button } from '@/ui/button';
import { useSession } from '@/vault/react';

import { GateLayout, StepTitle } from './gate-layout';
import { closeRecoveryChange, holdRecoveryChange, type RecoveryChange } from './recovery-change';
import { endingOfChecking, endingOfTyping, type EndingPage } from './recovery-ending';
import { completeKey, RecoveryKeyField, recoveryHint } from './recovery-key-field';
import { SaveRecovery } from './save-recovery';

import './lock.css';

/** How to delete a replaced key's file, or put it back. */
const OLD_KEY_FILE_URL =
  'https://github.com/jatindotdev/keys/blob/main/docs/security-model.md#the-replaced-recovery-key';

/** What the steps say, by what they are for. */
const WORDS = {
  replace: {
    confirm: 'Replace your recovery key',
    confirmLead:
      'Keys makes a new key and shows it once. The old one works until you type the new one back.',
    save: 'Save your new recovery key',
    saveLead:
      'It opens your vault if every passkey is lost. Keys shows it only now. The old key works until you type this one back.',
    type: 'Type your new recovery key',
    typeLead: 'Type it from the copy you saved. Then the old key stops working.',
    label: 'New recovery key',
    finish: 'Replace the old key',
  },
  create: {
    confirm: 'Create a recovery key',
    confirmLead:
      'It opens your vault if every passkey is lost. Keys shows it once, then you type it back.',
    save: 'Save your recovery key',
    saveLead:
      'It opens your vault if every passkey is lost. Keys shows it only now. It works once you type it back.',
    type: 'Type your recovery key',
    typeLead: 'Type it from the copy you saved. Then it works.',
    label: 'Recovery key',
    finish: 'Create recovery key',
  },
} as const;
type Words = (typeof WORDS)[keyof typeof WORDS];

type Step =
  | { kind: 'confirm' }
  | { kind: 'save'; recoveryKey: string }
  /** `recoveryKey` is unset when finishing: only the person has it. */
  | { kind: 'type'; recoveryKey?: string }
  | { kind: 'done' }
  /** It ended another way. */
  | { kind: 'over'; page: EndingPage };

function messageOf(cause: unknown): string {
  const isOurs = cause instanceof Error && !(cause instanceof DOMException) && cause.message;
  return isOurs ? cause.message : 'That didn’t work. Try again.';
}

/** Has the browser ask before a reload or a closed tab while `active`. */
function useLeaveWarning(active: boolean) {
  useEffect(() => {
    if (!active) return undefined;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [active]);
}

/**
 * Replacing the recovery key, from Settings: a passkey, the new key shown once, the whole key
 * typed back, done. `finish` goes on with one stored earlier, so it shows no key. `create` makes
 * the first one, for a vault that has none.
 */
// @action recovery.replace
// @action recovery.create
export function ReplaceRecovery({ change }: { change: RecoveryChange }) {
  const { session } = useSession();
  const { history } = useRouter();
  const [step, setStep] = useState<Step>({ kind: 'confirm' });
  const [busy, setBusy] = useState(false);
  const isKeyShown =
    step.kind === 'save' || (step.kind === 'type' && step.recoveryKey !== undefined);
  useLeaveWarning(isKeyShown || busy);

  function close() {
    session.cancelRecoveryReplacement();
    closeRecoveryChange(history);
  }

  if (typeof change === 'object') return <OverStep page={change} onClose={close} />;

  const words = WORDS[change === 'create' ? 'create' : 'replace'];

  switch (step.kind) {
    case 'confirm':
      return (
        <ConfirmStep
          change={change}
          onKey={(recoveryKey) => setStep({ kind: 'save', recoveryKey })}
          onResumed={() => setStep({ kind: 'type' })}
          onOver={(page) => setStep({ kind: 'over', page })}
          onCancel={close}
        />
      );
    case 'save':
      return (
        <SaveRecovery
          title={words.save}
          lead={words.saveLead}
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
          words={words}
          onDone={() => setStep({ kind: 'done' })}
          onOver={(page) => setStep({ kind: 'over', page })}
          busy={busy}
          onBusy={(next) => {
            holdRecoveryChange(next);
            setBusy(next);
          }}
          onBack={recoveryKey ? () => setStep({ kind: 'save', recoveryKey }) : undefined}
          onCancel={close}
        />
      );
    }
    case 'done':
      if (change === 'create') return <CreatedStep onClose={close} />;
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
      return <OverStep page={step.page} onClose={close} />;
  }
}

function CreatedStep({ onClose }: { onClose: () => void }) {
  return (
    <GateLayout steady>
      <div className="flex flex-col gap-2">
        <StepTitle>Your recovery key works</StepTitle>
        <p className="leading-reading text-secondary">
          It opens your vault if every passkey is lost, and the backups you make from now on. Keep
          it offline.
        </p>
      </div>
      <Button variant="primary" size="hero" className="self-start" onClick={onClose}>
        Done
      </Button>
    </GateLayout>
  );
}

/** How it ended, when it isn't the new key just typed back. */
function OverStep({ page: { title, text }, onClose }: { page: EndingPage; onClose: () => void }) {
  return (
    <GateLayout steady>
      <div className="flex flex-col gap-2">
        <StepTitle>{title}</StepTitle>
        <p className="leading-reading text-secondary">{text}</p>
      </div>
      <Button variant="primary" size="hero" className="self-start" onClick={onClose}>
        Back to Settings
      </Button>
    </GateLayout>
  );
}

function ConfirmStep({
  change,
  onKey,
  onResumed,
  onOver,
  onCancel,
}: {
  change: 'replace' | 'create' | 'finish';
  onKey: (recoveryKey: string) => void;
  onResumed: () => void;
  /** Another device finished or undid it first. */
  onOver: (page: EndingPage) => void;
  onCancel: () => void;
}) {
  const { session } = useSession();
  // The replacement this page was opened for: a refresh may find it gone, or another one.
  const [since] = useState(() => session.getSnapshot().recovery?.unfinishedSince);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function confirm() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (change === 'finish') {
        const outcome = await session.resumeRecoveryReplacement(since);
        if (outcome) onOver(endingOfChecking(outcome));
        else onResumed();
      } else {
        const start =
          change === 'create' ? session.startFirstRecovery() : session.startRecoveryReplacement();
        onKey((await start).recoveryKey);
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
          {change === 'finish' ? 'Finish replacing your key' : WORDS[change].confirm}
        </StepTitle>
        <p className="leading-reading text-secondary">
          {change === 'finish'
            ? 'You’ll type the new key you saved. Then the old one stops working.'
            : WORDS[change].confirmLead}
        </p>
      </div>
      <p className="rounded-card border border-hairline bg-card p-4 leading-reading text-secondary">
        {change === 'create'
          ? 'Keep it offline, printed or saved somewhere safe. It won’t open backups you made before now.'
          : 'Someone with the old key and their own copy of your vault files can still open those files. Your earlier backups still need the old key too.'}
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
            className="data-disabled:opacity-(--keys-disabled-opacity)"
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
  words,
  onDone,
  onOver,
  busy,
  onBusy,
  onBack,
  onCancel,
}: {
  words: Words;
  onDone: () => void;
  onOver: (page: EndingPage) => void;
  /** While Keys checks and replaces, nothing leaves this step. */
  busy: boolean;
  onBusy: (busy: boolean) => void;
  /** Shows the key again. Unset when only the person has it. */
  onBack?: () => void;
  onCancel: () => void;
}) {
  const { session } = useSession();
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string>();
  const input = useRef<HTMLInputElement>(null);
  const ready = completeKey(typed) !== undefined;
  const hint = recoveryHint(typed);

  useEffect(() => input.current?.focus(), []);

  async function finish() {
    if (busy || !ready) return;
    onBusy(true);
    setError(undefined);
    try {
      const ending = endingOfTyping(await session.finishRecoveryReplacement(typed));
      onBusy(false);
      if (ending === 'done') onDone();
      else if ('line' in ending) fail(ending.line);
      else onOver(ending);
    } catch (cause) {
      onBusy(false);
      fail(messageOf(cause));
    }
  }

  function fail(text: string) {
    setError(text);
    input.current?.focus();
  }

  let status = { text: '', bad: false };
  if (busy) status = { text: 'Checking. This takes a few seconds.', bad: false };
  else if (error) status = { text: error, bad: true };
  else if (hint) status = hint;

  return (
    <GateLayout steady>
      <div className="flex flex-col gap-2">
        <h1 className="text-window font-semibold leading-heading text-primary">{words.type}</h1>
        <p className="leading-reading text-secondary">{words.typeLead}</p>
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
            label={words.label}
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
          {words.finish}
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
