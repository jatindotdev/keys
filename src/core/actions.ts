/**
 * Every user action in Keys, listed once, with where the web does it and which `keys`
 * commands do it. `src/core/actions.test.ts` keeps this list true:
 *
 * - every command `cli/main.ts` dispatches is named in some row's `cli` (or in
 *   `CLI_NOT_ACTIONS`), and every row's command exists, with its flags in that
 *   command's help;
 * - every `@action <id>` marker in the web's source (`src/features`, `src/routes`,
 *   `src/ui`) is a row here with `web`, and every row with `web` has a marker;
 * - every row has both sides, or `oneSided` with a reason.
 *
 * Adding an action: add a row here, put `// @action <id>` on the line above the web
 * code that does it (a function, handler or menu entry), and give it a CLI command,
 * or a `oneSided` reason when it should stay on one side.
 */

export interface Action {
  /** Stable id, used by the web's `@action` markers. */
  id: string;
  /** What the user does, as the parity audit names it. */
  label: string;
  /** Where the web does it, in words. Absent when the web can't. */
  web?: string;
  /** The `keys` commands that do it, with the flags that matter (`ls --env`). Absent when the CLI can't. */
  cli?: readonly string[];
  /** Why the action is on one side only (or neither), when `web` or `cli` is absent. */
  oneSided?: string;
}

export const ACTIONS: readonly Action[] = [
  // Credentials
  {
    id: 'credential.new',
    label: 'New credential, one field',
    web: 'editor',
    cli: ['set --kind', 'new'],
  },
  {
    id: 'credential.new-from-file',
    label: 'New credential, fields from a file',
    web: 'Import',
    cli: ['new --from', 'import'],
  },
  { id: 'credential.field.edit', label: 'Edit a field value', web: 'editor', cli: ['set'] },
  { id: 'credential.field.clear', label: 'Clear or remove a field', web: 'editor', cli: ['unset'] },
  {
    id: 'credential.rows',
    label: 'Free key and value rows (.env bundle)',
    web: 'editor, paste',
    cli: ['set'],
  },
  { id: 'credential.rename', label: 'Rename', web: 'editor', cli: ['rename'] },
  { id: 'credential.kind', label: 'Change kind', web: 'editor', cli: ['kind'] },
  { id: 'credential.environment', label: 'Environment', web: 'editor', cli: ['environment'] },
  { id: 'credential.provider', label: 'Provider', web: 'editor', cli: ['provider'] },
  { id: 'credential.notes.write', label: 'Notes: write', web: 'editor', cli: ['notes'] },
  { id: 'credential.notes.read', label: 'Notes: read', web: 'detail', cli: ['get --notes'] },
  {
    id: 'credential.expiry.set',
    label: 'Expiry: set or clear by hand',
    web: 'editor',
    cli: ['expiry'],
  },
  {
    id: 'credential.expiry.read',
    label: 'Expiry: read from the credential',
    web: 'editor',
    cli: ['expiry --read'],
  },
  { id: 'credential.rotation', label: 'Rotation reminder', web: 'editor', cli: ['rotate'] },
  { id: 'credential.delete', label: 'Delete (soft)', web: 'More menu', cli: ['delete'] },
  { id: 'credential.restore', label: 'Restore deleted', web: 'More menu, Undo', cli: ['restore'] },
  {
    id: 'credential.archive',
    label: 'Archive',
    oneSided:
      'Neither side: delete is already soft and restorable (Recently deleted), so there is nothing separate to archive.',
  },
  { id: 'history.list', label: 'History: list versions', web: 'History', cli: ['history'] },
  { id: 'history.compare', label: 'History: compare versions', web: 'History', cli: ['history'] },
  { id: 'history.restore', label: 'History: restore a version', web: 'History', cli: ['revert'] },
  { id: 'history.keep-one', label: 'Conflict: keep one version', web: 'History', cli: ['revert'] },
  { id: 'credential.show', label: 'Show details, no values', web: 'detail', cli: ['show'] },
  { id: 'credential.reveal', label: 'Reveal or print a value', web: 'detail', cli: ['get'] },
  { id: 'credential.copy', label: 'Copy a value', web: 'detail', cli: ['get --copy'] },
  {
    id: 'credential.copy-name',
    label: 'Copy the name',
    web: 'detail',
    oneSided: 'Web only: a screen nicety; the CLI prints names already.',
  },
  { id: 'credential.totp', label: 'TOTP code', web: 'detail', cli: ['totp'] },
  {
    id: 'credential.open-provider',
    label: 'Open provider console',
    web: 'More menu',
    cli: ['show'],
  },
  {
    id: 'credential.verify',
    label: 'Hash or compare with a local file',
    cli: ['verify', 'get --sha256'],
    oneSided: 'CLI only: a browser can’t read a local path.',
  },

  // Files
  { id: 'file.attach', label: 'Attach a file', web: 'editor', cli: ['attach'] },
  { id: 'file.replace', label: 'Replace a file', web: 'editor', cli: ['attach'] },
  { id: 'file.rename', label: 'Rename a file', web: 'editor', cli: ['file-rename'] },
  { id: 'file.remove', label: 'Remove a file', web: 'editor', cli: ['detach'] },
  { id: 'file.download', label: 'Download a file', web: 'detail', cli: ['get --file'] },
  {
    id: 'file.recognise',
    label: 'Recognise kind and fields from a file',
    web: 'Import',
    cli: ['new --from', 'import'],
  },
  {
    id: 'file.apple-key-id',
    label: 'Fill Apple Key ID from a .p8 name',
    web: 'editor',
    cli: ['attach', 'new --apple-purpose', 'import --apple-purpose'],
  },
  { id: 'file.env-name', label: 'Env name for a file', web: 'editor', cli: ['env-name --file'] },

  // Tags
  { id: 'tag.list', label: 'List tags with counts', web: 'sidebar, Settings', cli: ['tags'] },
  { id: 'tag.new', label: 'Create a tag on its own', web: 'New tag', cli: ['tag-new'] },
  {
    id: 'tag.new-while-assigning',
    label: 'Create a tag while assigning',
    web: 'tag picker',
    cli: ['tag'],
  },
  { id: 'tag.rename', label: 'Rename a tag', web: 'tag sheet', cli: ['tag-rename'] },
  {
    id: 'tag.appearance',
    label: 'Tag icon and colour',
    web: 'tag sheet',
    cli: ['tag-new --icon', 'tag-edit --colour'],
  },
  { id: 'tag.delete', label: 'Delete a tag', web: 'Settings', cli: ['tag-delete'] },
  { id: 'tag.assign', label: 'Assign or remove tags', web: 'editor', cli: ['tag', 'untag'] },

  // Env names and .env
  {
    id: 'env-name.set',
    label: 'Set, clear, turn off an env name',
    web: 'editor',
    cli: ['env-name --off'],
  },
  { id: 'dotenv.one', label: '.env for one credential', web: 'Copy as .env', cli: ['env'] },
  { id: 'dotenv.tag', label: '.env for a tag and env', web: 'Copy .env', cli: ['env --tag'] },
  {
    id: 'dotenv.all',
    label: '.env for everything',
    web: 'Copy .env, no filter',
    cli: ['env --env'],
  },
  {
    id: 'dotenv.run',
    label: 'Run with env vars',
    cli: ['run', 'run --tag'],
    oneSided: 'CLI only: a browser can’t start a process.',
  },

  // Finding
  { id: 'find.search', label: 'Search', web: 'search box', cli: ['search'] },
  { id: 'find.all', label: 'List all', web: 'All credentials', cli: ['ls'] },
  { id: 'find.environment', label: 'Filter by environment', web: 'env filter', cli: ['ls --env'] },
  { id: 'find.expiring', label: 'Expiring soon', web: 'sidebar, palette', cli: ['ls --expiring'] },
  { id: 'find.rotation', label: 'Rotation due', web: 'sidebar, palette', cli: ['ls --rotation'] },
  { id: 'find.conflicts', label: 'Edited in two places', web: 'sidebar', cli: ['ls --conflicts'] },
  { id: 'find.deleted', label: 'Recently deleted', web: 'sidebar', cli: ['ls --deleted'] },

  // Import and export
  { id: 'import.files', label: 'Import files', web: 'Import', cli: ['import'] },
  {
    id: 'import.folder',
    label: 'Import a folder (folders become tags)',
    web: 'Import',
    cli: ['import'],
  },
  {
    id: 'import.paste',
    label: 'Import a pasted .env or token',
    web: 'Import',
    cli: ['import', 'set'],
  },
  { id: 'backup', label: 'Encrypted backup', web: 'Settings, Export', cli: ['backup --out'] },

  // Settings, unlocking, other
  {
    id: 'settings.auto-lock',
    label: 'Auto-lock minutes',
    web: 'Settings',
    oneSided:
      'Web only: vault settings stay on the web (Jatin, 2026-12-07); the CLI has its own config lock.',
  },
  {
    id: 'settings.clipboard',
    label: 'Clipboard clear seconds',
    web: 'Settings',
    oneSided: 'Web only: vault settings stay on the web (Jatin, 2026-12-07).',
  },
  {
    id: 'settings.expiry-warning',
    label: 'Expiry warning days',
    web: 'Settings',
    oneSided: 'Web only: vault settings stay on the web (Jatin, 2026-12-07).',
  },
  {
    id: 'settings.theme',
    label: 'Theme',
    web: 'Settings',
    oneSided: 'Web only: a screen nicety.',
  },
  { id: 'slots.list', label: 'List unlock slots', web: 'Settings', cli: ['slots'] },
  {
    id: 'slots.remove',
    label: 'Remove a passkey or Mac',
    web: 'Settings',
    oneSided: 'Web only: an agent must never remove a way in.',
  },
  {
    id: 'slots.add-passkey',
    label: 'Add a passkey',
    web: 'Settings',
    oneSided:
      'Web only: WebAuthn needs a browser, and a passkey works only on the host that made it.',
  },
  {
    id: 'slots.add-mac',
    label: 'Add this Mac (Secure Enclave slot)',
    cli: ['login --url'],
    oneSided: 'CLI only: the Secure Enclave slot exists only on a Mac, made by Keys.app.',
  },
  {
    id: 'slots.remove-mac-setup',
    label: 'Remove this Mac’s local setup',
    cli: ['logout'],
    oneSided: 'CLI only: it removes this Mac’s local files; the web has none.',
  },
  { id: 'recovery.when', label: 'Recovery key: see when made', web: 'Settings', cli: ['slots'] },
  {
    id: 'recovery.replace',
    label: 'Recovery key: replace',
    web: 'Settings',
    oneSided:
      'Web only: it asks for a passkey, and the CLI’s service token must never change a way in.',
  },
  {
    id: 'recovery.create',
    label: 'Recovery key: create one when there is none',
    web: 'Settings',
    oneSided: 'Web only: the same as replacing it.',
  },
  {
    id: 'recovery.undo',
    label: 'Recovery key: undo an unfinished replacement',
    web: 'Settings',
    oneSided: 'Web only: the same as replacing it.',
  },
  {
    id: 'recovery.check',
    label: 'Recovery key: check which one works after a lost connection',
    web: 'Settings',
    oneSided: 'Web only: the same as replacing it.',
  },
  {
    id: 'setup',
    label: 'First setup (new vault)',
    web: 'setup',
    oneSided: 'Web only: it makes the first passkey and shows the recovery key once.',
  },
  {
    id: 'unlock',
    label: 'Unlock with a passkey or the recovery key',
    web: 'unlock screen',
    oneSided:
      'Web only: the CLI unlocks with its own Secure Enclave slot (Touch ID, no command); typing a recovery key into an agent’s shell is what Keys avoids.',
  },
  {
    id: 'copy.accept',
    label: 'Go on when the server went back to an older copy',
    web: 'unlock screen',
    cli: ['accept'],
  },
  {
    id: 'copy.open-older',
    label: 'Open an older copy, read only, when the newest is damaged',
    web: 'unlock screen',
    oneSided:
      'Web only: the CLI never opens an older copy, so a script can’t work from old values.',
  },
  {
    id: 'copy.look-further',
    label: 'Try older copies when the ones tried so far don’t open',
    web: 'unlock screen, read-only banner',
    oneSided: 'Web only: it goes with opening an older copy.',
  },
  {
    id: 'copy.make-newest',
    label: 'Make the older copy the newest',
    web: 'read-only banner',
    oneSided: 'Web only: it goes with opening an older copy, and asks what may be lost first.',
  },
  { id: 'lock', label: 'Lock', web: 'Lock, auto-lock', cli: ['lock'] },
  {
    id: 'lock.status',
    label: 'Lock status',
    cli: ['status'],
    oneSided: 'CLI only: it’s about the session agent on this Mac; the web shows its lock screen.',
  },
  {
    id: 'lock.config',
    label: 'How long an unlock lasts on this Mac',
    cli: ['config'],
    oneSided: 'CLI only: the session agent’s setting on this Mac; the web has its own auto-lock.',
  },
  {
    id: 'password.characters',
    label: 'Password: characters',
    web: 'generator',
    cli: ['gen --length'],
  },
  {
    id: 'password.passphrase',
    label: 'Password: passphrase',
    web: 'generator',
    cli: ['gen --words'],
  },
  {
    id: 'password.options',
    label: 'Password: letters, digits, look-alikes, separator, capitals',
    web: 'generator',
    cli: ['gen --no-letters', 'gen --avoid-look-alikes', 'gen --separator', 'gen --capitalize'],
  },
  {
    id: 'update',
    label: 'Update the CLI',
    cli: ['update'],
    oneSided: 'The web app is served fresh on every load, so only the CLI has something to update.',
  },
  { id: 'version', label: 'Version', web: 'About', cli: ['--version'] },
];

/**
 * Words `cli/main.ts` dispatches that aren't actions of their own: help, and other
 * names for a command.
 */
export const CLI_NOT_ACTIONS: Readonly<Record<string, string>> = {
  help: 'prints the usage',
  '--help': 'prints the usage',
  '-h': 'prints the usage',
  version: 'another name for --version',
  '-v': 'another name for --version',
};
