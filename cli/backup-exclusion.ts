import { execFile } from 'node:child_process';

/** The attribute Time Machine reads to skip a file; it stays with the file when it's renamed. */
export const BACKUP_EXCLUSION = 'com.apple.metadata:com_apple_backup_excludeItem';

/** The binary property list `tmutil addexclusion` stores in it: the string `com.apple.backupd`. */
const BACKUP_EXCLUSION_HEX =
  '62706c69737430305f1011636f6d2e6170706c652e6261636b757064' +
  '08000000000000010100000000000000010000000000000000000000000000001c';

const XATTR = '/usr/bin/xattr';

/**
 * Keeps a file out of Time Machine, and of other backup tools that honour the same
 * attribute. False when it couldn't be set. Only macOS has it; elsewhere this does
 * nothing.
 */
export function excludeFromBackups(path: string): Promise<boolean> {
  if (process.platform !== 'darwin') return Promise.resolve(true);
  return new Promise((resolve) => {
    execFile(XATTR, ['-wx', BACKUP_EXCLUSION, BACKUP_EXCLUSION_HEX, path], (error) =>
      resolve(!error),
    );
  });
}
