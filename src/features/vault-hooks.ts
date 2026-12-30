import { useMemo, useSyncExternalStore } from 'react';

import { kind } from '@/core/kinds';
import type { VaultDoc } from '@/core/model';
import { attention, rows, type Filter } from '@/core/select';
import { fixtureVault, getFixtureMode, subscribeFixtureMode } from '@/dev/fixtures';
import { useNow } from '@/lib/now';
import { useSession } from '@/vault/react';

/** The open vault. Only used below the gate, where the vault is always unlocked. */
export function useVault(): VaultDoc {
  const { snapshot } = useSession();
  if (!snapshot.vault) throw new Error('The vault is locked.');
  return useFixture(snapshot.vault);
}

/** Whether the open vault can only be read, so everything that changes it is off. */
export function useReadOnly(): boolean {
  return useSession().snapshot.readOnly !== undefined;
}

function useDevFixture(real: VaultDoc): VaultDoc {
  const mode = useSyncExternalStore(subscribeFixtureMode, getFixtureMode);
  return fixtureVault(real, mode);
}

/** Dev builds can swap in a worst-case vault (`src/dev/fixtures.ts`); production drops it. */
const useFixture = import.meta.env.DEV ? useDevFixture : (real: VaultDoc) => real;

/** Whether a kind's field is secret, including custom kinds. Unknown fields count as secret. */
export function useSecretKeys(vault: VaultDoc) {
  const { customKinds } = vault;
  return useMemo(
    () => (kindId: string, key: string) => {
      const field = kind(kindId, customKinds)?.fields.find((f) => f.key === key);
      return field ? field.secret : true;
    },
    [customKinds],
  );
}

export function useRows(filter: Filter) {
  const vault = useVault();
  const secretKeys = useSecretKeys(vault);
  const now = useNow();
  return useMemo(
    () => rows(vault, filter, new Date(now), secretKeys),
    [vault, filter, secretKeys, now],
  );
}

export function useAttention() {
  const vault = useVault();
  const secretKeys = useSecretKeys(vault);
  const now = useNow();
  return useMemo(() => attention(vault, new Date(now), secretKeys), [vault, secretKeys, now]);
}

/** What to say of the recovery key where the vault lists what needs attention. Mostly nothing. */
export function useRecoveryNotice(): string | undefined {
  const { recovery, noRecovery } = useSession().snapshot;
  if (noRecovery?.kind === 'none') return 'No recovery key yet';
  return recovery?.isUnrecorded ? 'Check your recovery key' : undefined;
}
