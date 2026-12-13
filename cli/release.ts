import { spawn } from 'node:child_process';
import { constants } from 'node:os';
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
 * Release files come over plain HTTPS from the public release URLs.
 */

/** The GitHub repo the CLI ships from. Keep it equal to `REPO` in `cli/install.sh`. */
export const REPO = 'jatindotdev/keys';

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

/** How release files are fetched; tests replace it. */
export type FetchText = (url: string, timeoutMs: number) => Promise<string | undefined>;

/** One file of the release as text, or undefined when it can't be fetched. */
export function releaseFile(
  file: string,
  timeoutMs: number,
  fetchText: FetchText = httpText,
): Promise<string | undefined> {
  return fetchText(releaseUrl(file), timeoutMs);
}

/** The newest published build, read from the release's `version.json`. Undefined when offline. */
export async function latestBuild(fetchText: FetchText = httpText): Promise<BuildInfo | undefined> {
  const text = await releaseFile(VERSION_FILE, UPDATE_CHECK_TIMEOUT_MS, fetchText);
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
  /** Fetches the newest build; undefined when it can't (no connection). */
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

/** Redraws per second of the line shown while the installer is fetched. */
const SPINNER_FPS = 10;
const SPINNER = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏';
const CLEAR_LINE = '\r\x1b[K';
/** A shell's exit status for a signal is this plus the signal's number. */
const SIGNAL_EXIT_BASE = 128;

/**
 * The progress line until the installer takes it over, on a terminal only.
 * Returns what clears it. Ctrl+C while it shows leaves a clean line.
 */
function fetchingLine(out: NodeJS.WriteStream = process.stderr): () => void {
  if (!out.isTTY || process.env.TERM === 'dumb') return () => undefined;
  let frame = 0;
  const draw = () =>
    out.write(`\r${SPINNER.charAt(frame++ % SPINNER.length)} Fetching    installer\x1b[K`);
  const interrupted = () => {
    out.write(CLEAR_LINE);
    process.exit(SIGNAL_EXIT_BASE + constants.signals.SIGINT);
  };
  draw();
  const timer = setInterval(draw, 1000 / SPINNER_FPS);
  process.once('SIGINT', interrupted);
  return () => {
    clearInterval(timer);
    process.off('SIGINT', interrupted);
    out.write(CLEAR_LINE);
  };
}

/**
 * Runs `script` with `sh`. Ctrl+C and kill are passed to it, and this waits for
 * it to stop, so nothing is left running. Resolves with its exit status.
 */
export function runScript(script: string, env: NodeJS.ProcessEnv): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn('sh', ['-s'], { stdio: ['pipe', 'inherit', 'inherit'], env });
    const forward = (signal: NodeJS.Signals) => child.kill(signal);
    process.on('SIGINT', forward);
    process.on('SIGTERM', forward);
    const finish = (code: number) => {
      process.off('SIGINT', forward);
      process.off('SIGTERM', forward);
      resolve(code);
    };
    child.on('error', () => finish(EXIT.failed));
    child.on('close', (code, signal) =>
      finish(code ?? (signal ? SIGNAL_EXIT_BASE + constants.signals[signal] : EXIT.failed)),
    );
    child.stdin.end(script);
  });
}

/**
 * `keys update`: runs the release's own `install.sh`, so a fix to the
 * installer reaches the next update. It installs into the running copy's
 * folder, verifies `SHA256SUMS` and prints old → new commit. From a repo build
 * it installs the default copy.
 */
export async function update(dir: string, installed: BuildInfo | undefined): Promise<number> {
  const clear = fetchingLine();
  let script: string | undefined;
  try {
    script = await releaseFile(INSTALLER, INSTALLER_TIMEOUT_MS);
  } finally {
    clear();
  }
  if (script === undefined) {
    throw new CliError(`Can’t download the installer. Check your connection, then try again.`);
  }
  return runScript(script, installed ? { ...process.env, KEYS_CLI_DIR: dir } : process.env);
}
