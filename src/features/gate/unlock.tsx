import { FingerPrintIcon, Key01Icon } from '@hugeicons/core-free-icons';
import { useEffect, useRef, useState } from 'react';

import { Button } from '@/ui/button';
import { FormField, TextInput } from '@/ui/field';
import { useSession } from '@/vault/react';

import { GateLayout } from './setup';

/**
 * The lock screen. The passkey is the way in; the recovery key is one step away
 * for when no passkey is at hand. WebAuthn needs a tap, so nothing starts on its
 * own.
 */
export function Unlock({ passkeys, hasRecovery }: { passkeys: number; hasRecovery: boolean }) {
  const { snapshot, session } = useSession();
  const [mode, setMode] = useState<'passkey' | 'recovery'>(passkeys > 0 ? 'passkey' : 'recovery');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [recoveryKey, setRecoveryKey] = useState('');
  const recoveryInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (mode === 'recovery') recoveryInput.current?.focus();
  }, [mode]);

  async function run(action: () => Promise<void>, failure: string) {
    setBusy(true);
    setError(undefined);
    try {
      await action();
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : failure);
    } finally {
      setBusy(false);
    }
  }

  const offline = snapshot.sync.kind === 'offline';

  return (
    <GateLayout
      footer={
        offline ? 'Offline. You can unlock and read; changes wait for a connection.' : undefined
      }
    >
      <h1 className="text-window font-semibold leading-heading text-primary">Unlock your vault</h1>
      {mode === 'passkey' ? (
        <div className="flex flex-col gap-4">
          <div className="flex items-center gap-3">
            <Button
              variant="primary"
              size="hero"
              icon={FingerPrintIcon}
              disabled={busy}
              onClick={() =>
                void run(
                  () => session.unlockWithPasskey(),
                  'The passkey didn’t open the vault. Try again.',
                )
              }
            >
              {busy ? 'Waiting for your passkey…' : 'Unlock with passkey'}
            </Button>
            {busy && (
              <Button variant="ghost" onClick={() => session.cancelPasskey()}>
                Cancel
              </Button>
            )}
          </div>
          {error && <p className="text-danger">{error}</p>}
          {hasRecovery && (
            <button
              type="button"
              className="self-start text-link hover:underline"
              onClick={() => {
                setMode('recovery');
                setError(undefined);
              }}
            >
              Use recovery key
            </button>
          )}
        </div>
      ) : (
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void run(
              () => session.unlockWithRecovery(recoveryKey.trim()),
              'That recovery key didn’t open the vault.',
            );
          }}
        >
          <FormField
            label="Recovery key"
            error={error}
            hint={busy ? 'Checking. This takes a few seconds.' : undefined}
          >
            <TextInput
              value={recoveryKey}
              onChange={(e) => setRecoveryKey(e.currentTarget.value.toUpperCase())}
              className="value"
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              ref={recoveryInput}
            />
          </FormField>
          <div className="flex items-center gap-3">
            <Button
              type="submit"
              variant="primary"
              size="hero"
              icon={Key01Icon}
              disabled={busy || recoveryKey.trim() === ''}
            >
              {busy ? 'Unlocking…' : 'Unlock'}
            </Button>
            {passkeys > 0 && (
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  setMode('passkey');
                  setError(undefined);
                }}
              >
                Use passkey
              </Button>
            )}
          </div>
        </form>
      )}
    </GateLayout>
  );
}
