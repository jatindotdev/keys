/**
 * Exit codes and the one error type commands throw. `main.ts` prints the message
 * (never a value) and exits with the code.
 */
export const EXIT = {
  ok: 0,
  /** Something failed: the network, the server, a save. */
  failed: 1,
  /** The command line was wrong. */
  usage: 2,
  /** No credential, field or tag by that name. */
  notFound: 3,
  /**
   * The vault couldn't be unlocked: the prompt was cancelled, this Mac's key is gone, or the
   * newest copy on the server is damaged or older than one this Mac has seen.
   */
  locked: 4,
  /** This Mac isn't set up, or Access refused the service token. */
  setup: 5,
} as const;

export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

export class CliError extends Error {
  override name = 'CliError';
  constructor(
    message: string,
    readonly code: ExitCode = EXIT.failed,
  ) {
    super(message);
  }
}
