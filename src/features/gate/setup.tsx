import { FingerPrintIcon, Tick02Icon } from '@hugeicons/core-free-icons';
import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';

import { Button } from '@/ui/button';
import { FormField, TextInput } from '@/ui/field';
import { useSession } from '@/vault/react';
import { typedCharacters } from '@/vault/recovery';
import { NoRecoveryKeyError } from '@/vault/session';

import { guessDeviceName } from './device-name';
import { GateLayout, StepTitle } from './gate-layout';
import { SETUP_WITHOUT_RECOVERY } from './recovery-ending';
import { groupsOf, SaveRecovery } from './save-recovery';
import { holdSetup } from './setup-hold';

/** How many groups of the recovery key setup asks to be typed back. */
const GROUPS_TO_CHECK = 2;

type Step =
  | { kind: 'welcome' }
  | { kind: 'working' }
  | { kind: 'save'; recoveryKey: string }
  | { kind: 'check'; recoveryKey: string; positions: number[] }
  /** The vault is made and open, without a recovery key anyone was shown. */
  | { kind: 'without-recovery' };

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
  const navigate = useNavigate();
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
      if (cause instanceof NoRecoveryKeyError) {
        setStep({ kind: 'without-recovery' });
        return;
      }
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
          title="Save your recovery key"
          lead="It opens your vault if every passkey is lost. Keys shows it only now. Print it or keep it somewhere offline."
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
    case 'without-recovery':
      return (
        <GateLayout>
          <div className="flex flex-col gap-2">
            <StepTitle>{SETUP_WITHOUT_RECOVERY.title}</StepTitle>
            <p className="leading-reading text-secondary">{SETUP_WITHOUT_RECOVERY.text}</p>
          </div>
          <div className="flex items-center gap-3">
            <Button
              variant="primary"
              size="hero"
              onClick={() => void navigate({ to: '/settings' }).then(() => holdSetup(false))}
            >
              Open Settings
            </Button>
            <Button variant="ghost" onClick={() => holdSetup(false)}>
              Later
            </Button>
          </div>
        </GateLayout>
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
  const correct = positions.every((position, i) => answers[i] === groups[position]);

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
                const value = typedCharacters(e.currentTarget.value).slice(
                  0,
                  groups[position]?.length,
                );
                setAnswers((current) => current.map((a, j) => (j === i ? value : a)));
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && correct) onDone();
              }}
              // oxlint-disable-next-line jsx-a11y/no-autofocus -- the only task on this step
              autoFocus={i === 0}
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
