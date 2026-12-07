import {
  Copy01Icon,
  Download01Icon,
  FingerPrintIcon,
  PrinterIcon,
  Tick02Icon,
} from '@hugeicons/core-free-icons';
import { useId, useState, type ReactNode } from 'react';

import { copySecret } from '@/lib/clipboard';
import { Button } from '@/ui/button';
import { Checkbox } from '@/ui/checkbox';
import { FormField, TextInput } from '@/ui/field';
import { useSession } from '@/vault/react';

import { guessDeviceName } from './device-name';
import { holdSetup } from './setup-hold';
import { Wordmark } from './wordmark';

/** How many groups of the recovery key setup asks to be typed back. */
const GROUPS_TO_CHECK = 2;

/** Seconds before a copied recovery key is cleared from the clipboard. */
const RECOVERY_CLIPBOARD_SECONDS = 60;

type Step =
  | { kind: 'welcome' }
  | { kind: 'working' }
  | { kind: 'save'; recoveryKey: string }
  | { kind: 'check'; recoveryKey: string; positions: number[] };

export function GateLayout({ children, footer }: { children: ReactNode; footer?: ReactNode }) {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center px-6 py-10 pb-[max(env(safe-area-inset-bottom),var(--space-xxl))]">
      <div className="flex w-full max-w-(--size-onboarding-text-width) flex-col gap-6">
        <Wordmark />
        {children}
      </div>
      {footer && <div className="mt-10 text-caption text-secondary">{footer}</div>}
    </main>
  );
}

function groupsOf(key: string): string[] {
  return key.split('-');
}

function pickPositions(count: number): number[] {
  const picked = new Set<number>();
  const random = new Uint32Array(1);
  while (picked.size < Math.min(GROUPS_TO_CHECK, count)) {
    crypto.getRandomValues(random);
    picked.add((random[0] ?? 0) % count);
  }
  return [...picked].toSorted((a, b) => a - b);
}

/**
 * First run: make the vault with a passkey, then show the recovery key once and
 * check it was saved by asking for two of its groups back.
 */
export function Setup() {
  const { session } = useSession();
  const [step, setStep] = useState<Step>({ kind: 'welcome' });
  const [deviceName, setDeviceName] = useState(guessDeviceName);
  const [error, setError] = useState<string>();

  // @action setup
  async function create() {
    setError(undefined);
    setStep({ kind: 'working' });
    holdSetup(true);
    try {
      const { recoveryKey } = await session.setup(deviceName.trim() || guessDeviceName());
      setStep({ kind: 'save', recoveryKey });
    } catch (cause) {
      holdSetup(false);
      setStep({ kind: 'welcome' });
      setError(cause instanceof Error ? cause.message : 'The passkey didn’t work. Try again.');
    }
  }

  switch (step.kind) {
    case 'welcome':
    case 'working':
      return (
        <GateLayout footer="Everything is encrypted on this device before it’s saved.">
          <div className="flex flex-col gap-2">
            <h1 className="text-title font-semibold leading-heading text-primary">
              Your developer credentials, understood.
            </h1>
            <p className="leading-reading text-secondary">
              Keys knows what each key is, when it expires and where it goes. A passkey unlocks it.
            </p>
          </div>
          <FormField label="Name for this passkey" hint="You’ll be asked for the passkey twice.">
            <TextInput
              value={deviceName}
              onChange={(e) => setDeviceName(e.currentTarget.value)}
              autoComplete="off"
            />
          </FormField>
          {error && <p className="text-danger">{error}</p>}
          <div className="flex items-center gap-3">
            <Button
              variant="primary"
              size="hero"
              icon={FingerPrintIcon}
              disabled={step.kind === 'working'}
              onClick={() => void create()}
            >
              {step.kind === 'working' ? 'Waiting for your passkey…' : 'Create vault'}
            </Button>
            {step.kind === 'working' && (
              <Button variant="ghost" onClick={() => session.cancelPasskey()}>
                Cancel
              </Button>
            )}
          </div>
        </GateLayout>
      );
    case 'save':
      return (
        <SaveRecovery
          recoveryKey={step.recoveryKey}
          onNext={() =>
            setStep({
              kind: 'check',
              recoveryKey: step.recoveryKey,
              positions: pickPositions(groupsOf(step.recoveryKey).length),
            })
          }
        />
      );
    default:
      return (
        <CheckRecovery
          recoveryKey={step.recoveryKey}
          positions={step.positions}
          onBack={() => setStep({ kind: 'save', recoveryKey: step.recoveryKey })}
          onDone={() => holdSetup(false)}
        />
      );
  }
}

function RecoveryKeyBlock({ recoveryKey }: { recoveryKey: string }) {
  return (
    <div className="value grid grid-cols-2 gap-x-4 gap-y-2 rounded-card border border-hairline bg-card p-4 text-section text-primary sm:grid-cols-4">
      {groupsOf(recoveryKey).map((group, index) => (
        // oxlint-disable-next-line react/no-array-index-key -- groups can repeat; their place is their identity
        <span key={index} className="flex items-baseline gap-2">
          <span className="w-4 text-right text-caption text-secondary tabular">{index + 1}</span>
          {group}
        </span>
      ))}
    </div>
  );
}

function SaveRecovery({ recoveryKey, onNext }: { recoveryKey: string; onNext: () => void }) {
  const [saved, setSaved] = useState(false);
  const checkboxId = useId();

  function download() {
    const text = `Keys recovery key\n\n${recoveryKey}\n\nThis opens your vault if every passkey is lost. Keep it offline.\nWith the age tool: age -d keys/recovery.age (type the key above).\n`;
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'keys-recovery-key.txt';
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <GateLayout>
      <div className="flex flex-col gap-2">
        <h1 className="text-window font-semibold leading-heading text-primary">
          Save your recovery key
        </h1>
        <p className="leading-reading text-secondary">
          It opens your vault if every passkey is lost. Keys shows it only now. Print it or keep it
          somewhere offline.
        </p>
      </div>
      <RecoveryKeyBlock recoveryKey={recoveryKey} />
      <div className="flex flex-wrap gap-2">
        <Button icon={PrinterIcon} onClick={() => window.print()}>
          Print
        </Button>
        <Button icon={Download01Icon} onClick={download}>
          Download
        </Button>
        <Button
          icon={Copy01Icon}
          onClick={() => void copySecret(recoveryKey, 'Recovery key', RECOVERY_CLIPBOARD_SECONDS)}
        >
          Copy
        </Button>
      </div>
      <label htmlFor={checkboxId} className="flex items-center gap-2.5 text-primary">
        <Checkbox
          id={checkboxId}
          checked={saved}
          onChange={setSaved}
          label="I saved my recovery key"
        />
        I saved my recovery key
      </label>
      <Button
        variant="primary"
        size="hero"
        disabled={!saved}
        onClick={onNext}
        className="self-start max-md:self-stretch"
      >
        Continue
      </Button>
    </GateLayout>
  );
}

function CheckRecovery({
  recoveryKey,
  positions,
  onBack,
  onDone,
}: {
  recoveryKey: string;
  positions: number[];
  onBack: () => void;
  onDone: () => void;
}) {
  const groups = groupsOf(recoveryKey);
  const [answers, setAnswers] = useState<string[]>(() => positions.map(() => ''));
  const correct = positions.every(
    (position, i) => answers[i]?.trim().toUpperCase() === groups[position],
  );

  return (
    <GateLayout>
      <div className="flex flex-col gap-2">
        <h1 className="text-window font-semibold leading-heading text-primary">
          Check your recovery key
        </h1>
        <p className="leading-reading text-secondary">Type these groups from the key you saved.</p>
      </div>
      <div className="flex gap-4">
        {positions.map((position, i) => (
          <FormField key={position} label={`Group ${position + 1}`} className="flex-1">
            <TextInput
              value={answers[i]}
              onChange={(e) => {
                const value = e.currentTarget.value;
                setAnswers((current) => current.map((a, j) => (j === i ? value : a)));
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && correct) onDone();
              }}
              // oxlint-disable-next-line jsx-a11y/no-autofocus -- the only task on this step
              autoFocus={i === 0}
              maxLength={groups[position]?.length}
              className="value uppercase"
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
            />
          </FormField>
        ))}
      </div>
      <div className="flex items-center gap-3">
        <Button
          variant="primary"
          size="hero"
          icon={correct ? Tick02Icon : undefined}
          disabled={!correct}
          onClick={onDone}
        >
          Open my vault
        </Button>
        <Button variant="ghost" onClick={onBack}>
          Show the key again
        </Button>
      </div>
    </GateLayout>
  );
}
