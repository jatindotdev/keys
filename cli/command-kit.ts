import { parseArgs, type ParseArgsConfig } from 'node:util';

import { CliError, EXIT } from './errors';
import { writePrivate } from './files';
import type { LoginContext } from './login';
import type { CredentialRef } from './vault-ops';

/**
 * What every command module shares: the context a command runs in, strict argument
 * parsing, naming a credential, aligned columns and private `--out` files.
 */

export interface Context extends LoginContext {
  /**
   * A coding agent runs this (`isAgentEnv`): no secret value or file byte may
   * be printed, only copied, written to a 0600 file, or hashed.
   */
  agentMode: boolean;
  out: (text: string) => void;
  /** Raw bytes to stdout: an attached file. */
  outBytes: (bytes: Uint8Array) => void;
  /** Whether stdout is a terminal, where file bytes are refused without --force. */
  stdoutIsTTY: () => boolean;
  /** The folder holding the running `keys.mjs` and its helper. */
  bundleDir: string;
  /** Runs `keys run`'s command; resolves with the exit code to pass on. */
  exec: (command: string[], env: Record<string, string>) => Promise<number>;
  /** Whether stdin and stderr are both terminals, so a question can be asked. */
  interactive: () => boolean;
  /** The clock and time zone `keys status` shows the lock time in. */
  now: () => number;
  timeZone: () => string;
}

export type Options = NonNullable<ParseArgsConfig['options']>;

/** An unknown option or an extra word. `main` words it with the command's name. */
export class ArgsError extends CliError {
  constructor(
    readonly problem: 'option' | 'word',
    readonly what: string,
  ) {
    super(problem === 'option' ? `Unknown option ${what}.` : `Unexpected ${what}.`, EXIT.usage);
  }

  for(command: string): string {
    const help = `See keys ${command} --help.`;
    return this.problem === 'option'
      ? `Unknown option ${this.what}. ${help}`
      : `keys ${command} doesn't take ${this.what}. ${help}`;
  }
}

/** The first option in `args` that `options` doesn't name, as typed. */
function unknownOption(args: string[], options: Options): string | undefined {
  const { tokens } = parseArgs({
    args,
    options,
    allowPositionals: true,
    strict: false,
    tokens: true,
  });
  const known = new Set(Object.keys(options));
  for (const token of tokens) {
    if (token.kind === 'option' && !known.has(token.name)) return token.rawName;
  }
  return undefined;
}

/** Flags for one command. Extra words are an error when `positionals` is false. */
export function parse<T extends Options>(args: string[], options: T, positionals = true) {
  let parsed;
  try {
    parsed = parseArgs({ args, options, allowPositionals: true, strict: true });
  } catch (error) {
    const unknown = unknownOption(args, options);
    if (unknown !== undefined) throw new ArgsError('option', unknown);
    throw new CliError(error instanceof Error ? error.message : 'Bad arguments.', EXIT.usage);
  }
  if (!positionals && parsed.positionals.length > 0) {
    throw new ArgsError('word', parsed.positionals.join(' '));
  }
  return parsed;
}

export function str(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/** Flags every command that names a credential takes. */
export const REF_OPTIONS = { env: { type: 'string' }, id: { type: 'string' } } as const;

/**
 * The credential a command names, and the words after it. With `--id`, the
 * first word isn't a name, so every word is left for the command.
 */
export function credentialRef(
  values: { env?: unknown; id?: unknown },
  positionals: string[],
): { ref: CredentialRef; rest: string[] } | undefined {
  const env = str(values.env);
  const id = str(values.id);
  if (id !== undefined) return { ref: { id, ...(env ? { env } : {}) }, rest: positionals };
  const [name, ...rest] = positionals;
  if (name === undefined) return undefined;
  return { ref: { name, ...(env ? { env } : {}) }, rest };
}

export function refName(ref: CredentialRef): string {
  return ref.id === undefined ? (ref.name ?? '') : `--id ${ref.id}`;
}

/** Aligned columns, two spaces apart, no trailing spaces. */
export function columns(lines: string[][], indent = ''): string {
  const widths = lines[0]?.map((_, i) => Math.max(...lines.map((l) => (l[i] ?? '').length))) ?? [];
  return lines
    .map(
      (l) =>
        indent +
        l
          .map((cell, i) => cell.padEnd(widths[i] ?? 0))
          .join('  ')
          .trimEnd(),
    )
    .join('\n');
}

/** Writes to a new 0600 file; replaces an existing one only with `force`. */
export async function writeOut(path: string, data: string | Uint8Array, force: boolean) {
  try {
    await writePrivate(path, data, { createOnly: !force });
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EEXIST') {
      throw new CliError(`${path} exists. Add --force to replace it.`, EXIT.usage);
    }
    throw error;
  }
}

export function wholeNumber(flag: string, value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) {
    throw new CliError(`--${flag} takes a whole number.`, EXIT.usage);
  }
  return n;
}
