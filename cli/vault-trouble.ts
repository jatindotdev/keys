import type { WentBack } from '@/vault/seen';
import { DamagedVaultError, WentBackError } from '@/vault/session';
import type { CopyInfo, ReadOnly } from '@/vault/types';

import { CliError, EXIT } from './errors';

/**
 * What the CLI says when the server's newest copy can't be trusted as it is. It never
 * opens an older copy: a person decides that, in the web app or with `keys accept`.
 */

const day = (iso: string) => iso.slice(0, 10);

function damaged({ version, savedAt }: CopyInfo): string {
  return `The newest copy of your vault, copy ${version} from ${day(savedAt)}, can’t be opened. The CLI stops here and saves nothing. Open Keys in your browser to use an older copy.`;
}

/** What the server did, for the refusal and for the question `keys accept` asks. */
export function wentBackText(change: WentBack, seen: number, server: CopyInfo): string {
  return change === 'older'
    ? `The server went back to copy ${server.version} from ${day(server.savedAt)}. This Mac has seen copy ${seen}.`
    : `The server changed copy ${server.version} after this Mac saw it. A saved copy never changes by itself.`;
}

function refusal(change: WentBack, seen: number, server: CopyInfo): string {
  return `${wentBackText(change, seen, server)} It can be a restored backup, or someone tampering. If you expected this, run keys accept yourself in a terminal.`;
}

export function vaultTrouble(error: unknown): CliError | undefined {
  if (error instanceof DamagedVaultError) return new CliError(damaged(error.damaged), EXIT.locked);
  if (error instanceof WentBackError) {
    return new CliError(refusal(error.change, error.seen, error.server), EXIT.locked);
  }
  return undefined;
}

/** The same, for a vault that turned read only while the agent had it open. */
export function readOnlyTrouble(why: ReadOnly): CliError {
  return new CliError(
    why.reason === 'damaged' ? damaged(why.damaged) : refusal(why.change, why.seen, why.server),
    EXIT.locked,
  );
}
