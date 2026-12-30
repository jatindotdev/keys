import { wentBack } from '@/vault/seen';
import { newestCopy } from '@/vault/session';

import { lockAgent } from './client';
import { type Context, parse } from './command-kit';
import { readAccess, requireConfig } from './config';
import { CliError, EXIT, type ExitCode } from './errors';
import { remoteStorage } from './remote';
import { SeenFile } from './seen';
import { wentBackText } from './vault-trouble';

/**
 * `keys accept`: takes what the server has now as this Mac's newest copy, after a person
 * says yes in a terminal. There is no flag to skip the question, and agents are refused.
 * It reads only encrypted bytes; the next command unlocks as usual.
 */
export async function acceptCommand(ctx: Context, args: string[]): Promise<ExitCode> {
  parse(args, {}, false);
  if (ctx.agentMode) {
    throw new CliError(
      'Agents can’t accept this. Run keys accept yourself in a terminal.',
      EXIT.usage,
    );
  }
  if (!ctx.interactive()) {
    throw new CliError('keys accept asks first, so it needs a terminal.', EXIT.usage);
  }
  const config = await requireConfig(ctx.paths);
  const file = new SeenFile(ctx.paths, config.url);
  const seen = await file.get();
  const newest = await newestCopy(
    remoteStorage(config.url, await readAccess(ctx.paths), ctx.fetcher),
  );
  if (!newest) throw new CliError(`There is no vault at ${config.url}.`);
  const change = wentBack(newest, seen);
  if (!seen || !change) {
    ctx.say('Nothing to accept. The server hasn’t gone back.');
    return EXIT.ok;
  }
  const server = { version: newest.version, savedAt: newest.uploaded };
  ctx.say(wentBackText(change, seen.version, server));
  const answer = await ctx.prompter.ask(`Go on with copy ${newest.version}? [y/N] `);
  if (!['y', 'yes'].includes(answer.trim().toLowerCase())) {
    ctx.say('Nothing changed.');
    return EXIT.locked;
  }
  // A running agent still holds the copy from before; the next command unlocks a new one.
  await lockAgent(ctx.paths.socket);
  await file.reset(newest);
  ctx.say(`Accepted copy ${newest.version}. Run your command again.`);
  return EXIT.ok;
}
