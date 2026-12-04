import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { CliError, EXIT } from './errors';
import { ensureDir, readJson, writePrivate } from './files';

/**
 * How the CLI ships: `.github/workflows/cli.yml` publishes `keys.mjs`,
 * `Keys.app.zip` (the helper's app bundle), `install.sh`, `version.json` and
 * `SHA256SUMS` to the rolling GitHub release `cli-latest`. `install.sh` puts
 * `keys.mjs`, `Keys.app` and `version.json` in one folder
 * (`~/.local/share/keys-cli/`). A repo build (`pnpm build:cli`) puts `keys.mjs`
 * and `Keys.app` in `cli/dist/` without `version.json`. Either way the helper
 * sits next to the bundle, and `version.json` there is what marks an installed copy.
 *
 * Release files come over plain HTTPS from the public release URLs. A private
 * repo answers those with 404, so `gh` (signed in to an account that can read
 * the repo) is the fallback.
 *
 * The release workflow also makes a GitHub artifact attestation (build
 * provenance) for `keys.mjs`, `Keys.app.zip` and `install.sh` while the repo is
 * public. `keys update` checks `install.sh`'s with `gh attestation verify`, and
 * `install.sh` checks the other two (`verifyProvenance`).
 */

/** The GitHub repo the CLI ships from. Keep it equal to `REPO` in `cli/install.sh`. */
export const REPO = 'jatindotdev/keys';

/**
 * What `gh attestation verify` requires of an attestation: made by the release
 * workflow in this repo, from `main`, on a GitHub-hosted runner. Keep it equal to
 * `ATTEST_FLAGS` in `cli/install.sh`.
 */
export const ATTESTATION_FLAGS = [
  '--repo',
  REPO,
  '--signer-workflow',
  `${REPO}/.github/workflows/cli.yml`,
  '--source-ref',
  'refs/heads/main',
  '--deny-self-hosted-runners',
] as const;
export const RELEASE_TAG = 'cli-latest';
/** The helper's app bundle. It gives the Touch ID prompt its name and icon. */
export const HELPER_APP = 'Keys.app';
const HELPER_EXECUTABLE = join('Contents', 'MacOS', 'Keys');
const VERSION_FILE = 'version.json';
const INSTALLER = 'install.sh';

const DAY_MS = 24 * 60 * 60 * 1000;
/** How long one download may take before the update check gives up quietly. */
export const UPDATE_CHECK_TIMEOUT_MS = 5000;
/** How long `keys update` waits for the installer. */
const INSTALLER_TIMEOUT_MS = 60_000;
const SHORT_SHA = 7;

/** What `version.json` holds: the commit the bundle was built from, and when. */
export interface BuildInfo {
  commit: string;
  builtAt: string;
}

/** The folder of the running bundle (`cli/dist/` or the install folder). */
export function bundleDir(moduleUrl: string): string {
  return dirname(fileURLToPath(moduleUrl));
}

/**
 * The Secure Enclave helper: `KEYS_ENCLAVE_HELPER` when set (tests, the fake
 * helper), else the executable inside `Keys.app` next to the bundle, which
 * holds for both a repo build and an installed copy.
 */
export function helperPath(env: NodeJS.ProcessEnv, moduleUrl: string): string {
  return env.KEYS_ENCLAVE_HELPER ?? join(bundleDir(moduleUrl), HELPER_APP, HELPER_EXECUTABLE);
}

export function parseBuildInfo(value: unknown): BuildInfo | undefined {
  if (
    typeof value === 'object' &&
    value !== null &&
    'commit' in value &&
    typeof value.commit === 'string' &&
    'builtAt' in value &&
    typeof value.builtAt === 'string'
  ) {
    return { commit: value.commit, builtAt: value.builtAt };
  }
  return undefined;
}

/** The installed build, or undefined for a repo build (no `version.json`). */
export async function installedBuild(dir: string): Promise<BuildInfo | undefined> {
  try {
    return parseBuildInfo(await readJson(join(dir, VERSION_FILE)));
  } catch {
    return undefined;
  }
}

/** The build a repo copy (no `version.json`) stamps on agent requests. */
export const REPO_BUILD = 'repo';

/** The running bundle's build: its commit, or `REPO_BUILD`. Agent and client compare it. */
export async function runningBuild(dir: string): Promise<string> {
  return (await installedBuild(dir))?.commit ?? REPO_BUILD;
}

export function shortSha(commit: string): string {
  return commit.slice(0, SHORT_SHA);
}

/** Runs `gh` and returns its stdout, or undefined when gh is missing, fails or is slow. */
export function gh(
  args: string[],
  timeoutMs = UPDATE_CHECK_TIMEOUT_MS,
): Promise<string | undefined> {
  return new Promise((resolve) => {
    const child = spawn('gh', args, { stdio: ['ignore', 'pipe', 'ignore'], timeout: timeoutMs });
    let out = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (out += chunk));
    child.on('error', () => resolve(undefined));
    child.on('close', (code) => resolve(code === 0 ? out : undefined));
  });
}

/** A release file's public URL. */
export function releaseUrl(file: string): string {
  return `https://github.com/${REPO}/releases/download/${RELEASE_TAG}/${file}`;
}

/** Fetches a URL as text, or undefined on any failure (offline, 404, slow). */
export async function httpText(url: string, timeoutMs: number): Promise<string | undefined> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    return response.ok ? await response.text() : undefined;
  } catch {
    return undefined;
  }
}

/** How release files are fetched; tests replace both. */
export interface ReleaseSources {
  http: (url: string, timeoutMs: number) => Promise<string | undefined>;
  gh: (args: string[], timeoutMs: number) => Promise<string | undefined>;
}

const SOURCES: ReleaseSources = { http: httpText, gh };

/**
 * One file of the release as text: from its public URL, else through `gh`
 * (a private repo). Undefined when neither works.
 */
export async function releaseFile(
  file: string,
  timeoutMs: number,
  sources: ReleaseSources = SOURCES,
): Promise<string | undefined> {
  return (
    (await sources.http(releaseUrl(file), timeoutMs)) ??
    (await sources.gh(
      ['release', 'download', RELEASE_TAG, '-R', REPO, '-p', file, '-O', '-'],
      timeoutMs,
    ))
  );
}

/** The newest published build, read from the release's `version.json`. Undefined when offline. */
export async function latestBuild(
  sources: ReleaseSources = SOURCES,
): Promise<BuildInfo | undefined> {
  const text = await releaseFile(VERSION_FILE, UPDATE_CHECK_TIMEOUT_MS, sources);
  if (text === undefined) return undefined;
  try {
    return parseBuildInfo(JSON.parse(text));
  } catch {
    return undefined;
  }
}

/** The update check's memory, `update-check.json` in the CLI's folder. */
interface CheckCache {
  checkedAt: number;
  latest?: string;
}

export interface UpdateCheck {
  /** The CLI's folder (`paths().home`); the cache lives there. */
  home: string;
  /** The running build's commit. */
  installed: string;
  now: number;
  /** Fetches the newest build; undefined when it can't (offline, or a private repo without gh). */
  fetchLatest: () => Promise<BuildInfo | undefined>;
}

export const UPDATE_NOTICE = 'Update available: run keys update';

/**
 * At most once a day, asks the release for its newest commit. Returns the
 * line to print when it differs from the running one, else undefined. Never
 * throws: a check that fails (offline) is silent and waits a day too.
 */
export async function checkForUpdate(check: UpdateCheck): Promise<string | undefined> {
  const cachePath = join(check.home, 'update-check.json');
  try {
    const cached = await readJson(cachePath);
    const checkedAt =
      typeof cached === 'object' && cached !== null && 'checkedAt' in cached
        ? cached.checkedAt
        : undefined;
    if (typeof checkedAt === 'number' && check.now - checkedAt < DAY_MS) return undefined;
    const latest = await check.fetchLatest();
    await ensureDir(check.home);
    const next: CheckCache = { checkedAt: check.now, latest: latest?.commit };
    await writePrivate(cachePath, `${JSON.stringify(next)}\n`);
    return latest && latest.commit !== check.installed ? UPDATE_NOTICE : undefined;
  } catch {
    return undefined;
  }
}

/** Printed when the attestation check can't run. */
export const PROVENANCE_NO_GH = 'Skipped the build attestation check: it needs gh, signed in.';
export const PROVENANCE_PRIVATE = `Skipped the build attestation check: ${REPO} is private.`;

/**
 * Checks a downloaded release file's GitHub build attestation with `gh
 * attestation verify` and `ATTESTATION_FLAGS`. Returns a one-line note when it can't check:
 * `gh` is missing or signed out, or the repo is private (GitHub makes
 * attestations for private repos only on Enterprise Cloud, so the workflow skips
 * them there). Throws when the check runs and fails.
 */
export async function verifyProvenance(
  path: string,
  name: string,
  run: ReleaseSources['gh'] = gh,
): Promise<string | undefined> {
  if ((await run(['auth', 'status'], UPDATE_CHECK_TIMEOUT_MS)) === undefined) {
    return PROVENANCE_NO_GH;
  }
  const isPrivate = await run(['api', `repos/${REPO}`, '--jq', '.private'], INSTALLER_TIMEOUT_MS);
  if (isPrivate?.trim() === 'true') return PROVENANCE_PRIVATE;
  const verified = await run(
    ['attestation', 'verify', path, ...ATTESTATION_FLAGS],
    INSTALLER_TIMEOUT_MS,
  );
  if (verified === undefined) {
    throw new CliError(
      `${name} has no valid build attestation from ${REPO}. Nothing was installed.`,
    );
  }
  return undefined;
}

/**
 * `keys update`: runs the release's own `install.sh`, so a fix to the
 * installer reaches the next update. It installs into the running copy's
 * folder, verifies `SHA256SUMS` and prints old → new commit. From a repo build
 * it installs the default copy. The installer's build attestation is checked
 * first (`verifyProvenance`).
 */
export async function update(
  dir: string,
  installed: BuildInfo | undefined,
  say: (message: string) => void,
): Promise<number> {
  const script = await releaseFile(INSTALLER, INSTALLER_TIMEOUT_MS);
  if (script === undefined) {
    throw new CliError(`Can’t download the installer. Check your connection, then try again.`);
  }
  const scratch = await mkdtemp(join(tmpdir(), 'keys-update-'));
  try {
    const path = join(scratch, INSTALLER);
    await writeFile(path, script);
    const note = await verifyProvenance(path, INSTALLER);
    if (note) say(note);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
  const env = installed ? { ...process.env, KEYS_CLI_DIR: dir } : process.env;
  return new Promise((resolve) => {
    const child = spawn('sh', ['-s'], { stdio: ['pipe', 'inherit', 'inherit'], env });
    child.on('error', () => resolve(EXIT.failed));
    child.on('close', (code) => resolve(code ?? EXIT.failed));
    child.stdin.end(script);
  });
}
