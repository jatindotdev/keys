import type { DotenvEntry } from '@/core/env';
import type { VaultDoc } from '@/core/model';
import { parseTotp, totpAt } from '@/core/totp';
import type { Session } from '@/vault/session';

import { CliError, EXIT } from './errors';
import { refreshed } from './refreshed';
import {
  applyChange,
  type Change,
  envScope,
  history,
  type History,
  type ListView,
  listSlots,
  type SlotLine,
  totpSeed,
  viewItems,
  type ViewItem,
} from './vault-more';
import type { CredentialRef, EditResult } from './vault-ops';

/**
 * The agent's requests for views, history, changes beyond `Edit`, one-time codes,
 * unlock slots and `.env` for one or every credential (`vault-more.ts`). An agent from
 * an older build answers "Unknown request.", which the client treats as stale.
 */
export type MoreRequest =
  | { op: 'view'; view: ListView }
  | { op: 'history'; ref: CredentialRef }
  | { op: 'change'; change: Change }
  /** `copy`: the agent copies the code instead of returning it. */
  | { op: 'totp'; ref: CredentialRef; copy: boolean }
  | { op: 'slots' }
  /** `ref` for one credential, else every live one (`env` narrows to an environment). */
  | { op: 'env-scope'; ref?: CredentialRef; env?: string; allow?: string[] };

export type MoreResult =
  | { op: 'view'; items: ViewItem[] }
  | { op: 'history'; history: History }
  | ({ op: 'change' } & EditResult)
  /** `code` is absent when it was copied. */
  | { op: 'totp'; name: string; code?: string; secondsLeft: number; clearAfterSeconds?: number }
  | { op: 'slots'; slots: SlotLine[] }
  | { op: 'env-scope'; entries: DotenvEntry[]; warnings: string[]; count: number };

export const MORE_OPS: readonly string[] = [
  'view',
  'history',
  'change',
  'totp',
  'slots',
  'env-scope',
];

export function isMoreRequest(request: { op: string }): request is MoreRequest {
  return MORE_OPS.includes(request.op);
}

/** What the agent lends these requests. */
export interface MoreDeps {
  session: Session;
  /** The unlocked vault, or a locked error. */
  vault: () => VaultDoc;
  now: () => number;
  /** Copies `value` and clears it after the vault's clipboard time; resolves with that time. */
  copy: (value: string) => Promise<number>;
  beforeSave?: () => Promise<void>;
}

export async function handleMore(request: MoreRequest, deps: MoreDeps): Promise<MoreResult> {
  const { session, vault } = deps;
  await refreshed(session);
  switch (request.op) {
    case 'view':
      return { op: 'view', items: viewItems(vault(), request.view, new Date(deps.now())) };
    case 'history':
      return { op: 'history', history: history(vault(), request.ref) };
    case 'change': {
      // A dry run first, so a change with nothing to do saves no new vault version.
      const dry = applyChange(structuredClone(vault()), request.change);
      if (!dry.changed) return { op: 'change', ...dry };
      await deps.beforeSave?.();
      let result: EditResult | undefined;
      await session.save((draft) => {
        result = applyChange(draft, request.change);
      });
      if (!result) throw new CliError('Couldn’t save.');
      return { op: 'change', ...result };
    }
    case 'totp': {
      const { name, seed } = totpSeed(vault(), request.ref);
      const totp = parseTotp(seed);
      if (!totp) throw new CliError(`${name}’s one-time code seed can’t be read.`, EXIT.failed);
      const { code, secondsLeft } = totpAt(totp, deps.now());
      if (!request.copy) return { op: 'totp', name, code, secondsLeft };
      const clearAfterSeconds = await deps.copy(code);
      return { op: 'totp', name, secondsLeft, clearAfterSeconds };
    }
    case 'slots': {
      const { unknownSlots, recovery, noRecovery } = session.getSnapshot();
      const inPlace = recovery ?? (noRecovery?.kind === 'none' ? 'missing' : undefined);
      return { op: 'slots', slots: listSlots(vault(), unknownSlots, inPlace) };
    }
    case 'env-scope':
      return {
        op: 'env-scope',
        ...envScope(vault(), {
          ...(request.ref ? { ref: request.ref } : {}),
          ...(request.env === undefined ? {} : { env: request.env }),
          ...(request.allow === undefined ? {} : { allow: request.allow }),
        }),
      };
    default:
      throw new CliError('Unknown request.', EXIT.usage);
  }
}
