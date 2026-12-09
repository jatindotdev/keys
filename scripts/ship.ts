/**
 * `pnpm ship`: checks, builds and deploys Keys to Jatin's own Cloudflare setup (docs/deploy.md).
 *
 * 1. Stops if `deploy.local.json` is missing, and says which of its values are present.
 * 2. Runs `pnpm check`, then `pnpm build`.
 * 3. Runs `cf deploy --prebuilt --dry-run` and reads the built Worker config, and stops unless
 *    the R2 bucket, both Access vars and a custom domain are all there.
 * 4. Lists the commits going live since the last deploy (`.deployed-commit`, gitignored), and
 *    warns about uncommitted changes or commits not pushed.
 * 5. Asks `Deploy to <domain>? (y/N)`. `--yes` skips the question; with no terminal and no
 *    `--yes` it stops.
 * 6. Runs `cf deploy --prebuilt`, prints the deployed version id and saves the commit it built in
 *    `.deployed-commit`.
 *
 * cf's output holds the Access values, so it is never printed as is: only a summary, or
 * the output with every binding value replaced by `(…)` when a command fails.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const LOCAL_CONFIG = fileURLToPath(new URL('../deploy.local.json', import.meta.url));
const BUILT_WORKER_CONFIG = fileURLToPath(
  new URL('../.cloudflare/output/v1/workers/default/worker.config.json', import.meta.url),
);
const DEPLOYED_COMMIT = fileURLToPath(new URL('../.deployed-commit', import.meta.url));

/** How many recent commits to list when the last deployed commit is unknown. */
const RECENT_COMMITS_WHEN_UNKNOWN = 10;

/** Matches a full git commit hash. */
const COMMIT_HASH = /^[0-9a-f]{40}$/;

/** The flag that skips the deploy question. */
const YES_FLAG = '--yes';

/** The binding that holds the vault, and the Access vars the Worker needs. */
const VAULT_BINDING = 'VAULT';
const ACCESS_VARS = ['ACCESS_TEAM_DOMAIN', 'ACCESS_AUD'] as const;

/** How cf names these kinds of resource in its bindings table. */
const R2_RESOURCE = 'R2 Bucket';
const VAR_RESOURCE = 'Environment Variable';

/** Matches terminal colour codes, which cf adds to some lines. */
// oxlint-disable-next-line no-control-regex
const ANSI = /\u001B\[[0-9;]*m/g;

/** Matches a binding's value in cf's output, like `("value")` or `(bucket-name)`. */
const BINDING_VALUE = /^([\s│]*env\.\w+ )\(.*?\)/gm;

/** A stop with a message for the person running the command. */
export class ShipStop extends Error {}

/** Whether each deploy value is set in `deploy.local.json`. */
export interface LocalConfigReport {
  accountId: boolean;
  route: boolean;
  accessTeamDomain: boolean;
  accessAud: boolean;
}

/** What the two dry runs show. */
export interface DryRunSummary {
  bucket: string | undefined;
  accessTeamDomain: boolean;
  accessAud: boolean;
  customDomains: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFilled(value: unknown): boolean {
  return typeof value === 'string' && value.trim() !== '';
}

/** Reads `deploy.local.json` at `path` and says which values it sets, never what they are. */
export function readLocalConfig(path: string): LocalConfigReport {
  if (!existsSync(path)) {
    throw new ShipStop(
      'deploy.local.json is missing. Without it the build has no custom domain and no Access vars (docs/deploy.md).',
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new ShipStop('deploy.local.json is not valid JSON.');
  }
  if (!isRecord(parsed)) throw new ShipStop('deploy.local.json must hold one JSON object.');
  const vars = isRecord(parsed.vars) ? parsed.vars : {};
  const routes = Array.isArray(parsed.routes) ? parsed.routes : [];
  return {
    accountId: isFilled(parsed.account_id),
    route: routes.some((route) => isRecord(route) && route.custom_domain === true),
    accessTeamDomain: isFilled(vars.ACCESS_TEAM_DOMAIN),
    accessAud: isFilled(vars.ACCESS_AUD),
  };
}

/** Reads the last deployed commit from `path`; undefined when the file is missing or not a hash. */
export function readDeployedCommit(path: string): string | undefined {
  if (!existsSync(path)) return undefined;
  const commit = readFileSync(path, 'utf8').trim();
  return COMMIT_HASH.test(commit) ? commit : undefined;
}

/** Removes terminal colour codes. */
export function stripAnsi(text: string): string {
  return text.replace(ANSI, '');
}

/** Replaces every binding value in cf's output with `(…)`. */
export function hideBindingValues(text: string): string {
  return stripAnsi(text).replace(BINDING_VALUE, '$1(…)');
}

/** Reads the R2 bucket and the Access vars from `cf deploy --dry-run`'s bindings table. */
export function parseBindings(output: string): Omit<DryRunSummary, 'customDomains'> {
  const bindings = new Map<string, { value: string; resource: string }>();
  for (const line of stripAnsi(output).split('\n')) {
    const match = line.match(/^[\s│]*env\.(\w+)(?: \((.*)\))?\s{2,}(\S.*?)\s*$/);
    if (!match?.[1] || !match[3]) continue;
    bindings.set(match[1], { value: match[2] ?? '', resource: match[3] });
  }
  const vault = bindings.get(VAULT_BINDING);
  const varIsSet = (name: string) => {
    const binding = bindings.get(name);
    return binding?.resource === VAR_RESOURCE && !['', '""'].includes(binding.value);
  };
  return {
    bucket: vault?.resource === R2_RESOURCE && vault.value ? vault.value : undefined,
    accessTeamDomain: varIsSet('ACCESS_TEAM_DOMAIN'),
    accessAud: varIsSet('ACCESS_AUD'),
  };
}

/** Reads the custom domains from the built Worker config; none when the file or the list is missing. */
export function readBuiltDomains(path: string): string[] {
  if (!existsSync(path)) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return [];
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.domains)) return [];
  return parsed.domains.flatMap((domain: unknown) => {
    if (typeof domain === 'string') return [domain];
    if (isRecord(domain) && typeof domain.hostname === 'string') return [domain.hostname];
    return [];
  });
}

/** Reads the version id from `cf deploy`'s output. */
export function parseVersionId(output: string): string | undefined {
  return stripAnsi(output).match(/Version ID: ([0-9a-f-]+)/i)?.[1];
}

/** Lists what the dry runs are missing; empty when the deploy is ready. */
export function missingFromDryRun(summary: DryRunSummary): string[] {
  const missing: string[] = [];
  if (!summary.bucket) missing.push(`the R2 bucket (${VAULT_BINDING})`);
  if (!summary.accessTeamDomain) missing.push(ACCESS_VARS[0]);
  if (!summary.accessAud) missing.push(ACCESS_VARS[1]);
  if (summary.customDomains.length === 0) missing.push('a custom domain');
  return missing;
}

function say(line = ''): void {
  process.stdout.write(`${line}\n`);
}

function presence(set: boolean): string {
  return set ? 'present' : 'missing';
}

/** Runs a command with its output shown, and stops if it fails. */
function runShown(command: string, args: string[]): void {
  say(`\n> ${[command, ...args].join(' ')}`);
  const result = spawnSync(command, args, { cwd: ROOT, stdio: 'inherit' });
  if (result.status !== 0) throw new ShipStop(`${[command, ...args].join(' ')} failed.`);
}

/** Runs cf with its output captured, and stops (showing it with values hidden) if it fails. */
function runCf(args: string[]): string {
  say(`\n> cf ${args.join(' ')}`);
  const result = spawnSync('pnpm', ['exec', 'cf', ...args], { cwd: ROOT, encoding: 'utf8' });
  const output = `${result.stdout}${result.stderr}`;
  if (result.status !== 0) {
    process.stderr.write(hideBindingValues(output));
    throw new ShipStop(`cf ${args.join(' ')} failed.`);
  }
  return output;
}

/** Runs git and returns its trimmed output, or undefined when it fails. */
function git(args: string[]): string | undefined {
  const result = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() : undefined;
}

/** Prints the commits going live, and warns about uncommitted or unpushed work. */
function showWhatGoesLive(): void {
  const deployed = readDeployedCommit(DEPLOYED_COMMIT);
  const known = deployed && git(['cat-file', '-e', `${deployed}^{commit}`]) !== undefined;
  if (known) {
    const log = git(['log', '--oneline', `${deployed}..HEAD`]) ?? '';
    say(`\nGoing live since the last deploy (${deployed.slice(0, 7)})`);
    say(log ? log.replace(/^/gm, '  ') : '  nothing new');
  } else {
    say(`\nUnknown last deploy. The last ${RECENT_COMMITS_WHEN_UNKNOWN} commits:`);
    const log = git(['log', '--oneline', `-${RECENT_COMMITS_WHEN_UNKNOWN}`]) ?? '';
    say(log.replace(/^/gm, '  '));
  }
  if (git(['status', '--porcelain'])) {
    say('\nWarning: uncommitted changes. They are in this build.');
  }
  const unpushed = git(['rev-list', '--count', '@{upstream}..HEAD']);
  if (unpushed === undefined) say('Warning: this branch has no upstream to compare with.');
  else if (unpushed !== '0') say(`Warning: ${unpushed} commit(s) not pushed.`);
}

/** Asks whether to deploy; true only for `y`. */
async function confirm(domain: string): Promise<boolean> {
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await prompt.question(`\nDeploy to ${domain}? (y/N) `);
    return answer.trim().toLowerCase() === 'y';
  } finally {
    prompt.close();
  }
}

async function main(args: string[]): Promise<void> {
  const unknown = args.filter((arg) => arg !== YES_FLAG);
  if (unknown.length > 0)
    throw new ShipStop(`Unknown option: ${unknown.join(' ')}. Only ${YES_FLAG}.`);
  const yes = args.includes(YES_FLAG);

  const config = readLocalConfig(LOCAL_CONFIG);
  say('deploy.local.json');
  say(`  account_id          ${presence(config.accountId)}`);
  say(`  custom domain       ${presence(config.route)}`);
  say(`  ACCESS_TEAM_DOMAIN  ${presence(config.accessTeamDomain)}`);
  say(`  ACCESS_AUD          ${presence(config.accessAud)}`);

  const builtCommit = git(['rev-parse', 'HEAD']);
  runShown('pnpm', ['check']);
  runShown('pnpm', ['build']);

  const summary: DryRunSummary = {
    ...parseBindings(runCf(['deploy', '--prebuilt', '--dry-run'])),
    customDomains: readBuiltDomains(BUILT_WORKER_CONFIG),
  };
  say('\nDry run');
  say(`  R2 bucket           ${summary.bucket ?? 'missing'}`);
  say(`  ACCESS_TEAM_DOMAIN  ${presence(summary.accessTeamDomain)}`);
  say(`  ACCESS_AUD          ${presence(summary.accessAud)}`);
  say(`  custom domain       ${summary.customDomains.join(', ') || 'missing'}`);
  const missing = missingFromDryRun(summary);
  if (missing.length > 0) throw new ShipStop(`The build is missing ${missing.join(', ')}.`);

  const domain = summary.customDomains.join(', ');
  showWhatGoesLive();
  if (!yes) {
    if (!process.stdin.isTTY) {
      throw new ShipStop(`No terminal to ask in. Run with ${YES_FLAG} to deploy without asking.`);
    }
    if (!(await confirm(domain))) throw new ShipStop('Not deployed.');
  }

  const deployed = runCf(['deploy', '--prebuilt']);
  const versionId = parseVersionId(deployed);
  say(`\nDeployed to ${domain}.`);
  say(`  version id          ${versionId ?? 'not found in cf output'}`);
  if (builtCommit) writeFileSync(DEPLOYED_COMMIT, `${builtCommit}\n`);
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    if (!(error instanceof ShipStop)) throw error;
    process.stderr.write(`\nship: ${error.message}\n`);
    process.exitCode = 1;
  });
}
