import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  type BuildInfo,
  checkForUpdate,
  helperPath,
  installedBuild,
  latestBuild,
  RELEASE_TAG,
  releaseFile,
  releaseUrl,
  REPO,
  UPDATE_NOTICE,
} from './release';

const INSTALLER = fileURLToPath(new URL('./install.sh', import.meta.url));
const DAY_MS = 24 * 60 * 60 * 1000;
const LATEST: BuildInfo = { commit: 'new', builtAt: '2026-12-04T10:00:00Z' };
const upToDate = () => Promise.resolve(LATEST);
const offline = () => Promise.reject(new Error('offline'));
const sha = (body: string | Buffer) => createHash('sha256').update(body).digest('hex');
const HELPER_IN_APP = join('Keys.app', 'Contents', 'MacOS', 'Keys');

let dir: string | undefined;
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

async function tempDir() {
  dir = await mkdtemp(join(tmpdir(), 'keys-release-'));
  return dir;
}

async function exists(path: string) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

describe('helper path', () => {
  it('is next to the bundle in a repo build and in an install', () => {
    expect(helperPath({}, pathToFileURL('/repo/cli/dist/keys.mjs').href)).toBe(
      '/repo/cli/dist/Keys.app/Contents/MacOS/Keys',
    );
    expect(helperPath({}, pathToFileURL('/u/.local/share/keys-cli/keys.mjs').href)).toBe(
      '/u/.local/share/keys-cli/Keys.app/Contents/MacOS/Keys',
    );
  });

  it('takes KEYS_ENCLAVE_HELPER first', () => {
    expect(helperPath({ KEYS_ENCLAVE_HELPER: '/x/fake' }, pathToFileURL('/a/keys.mjs').href)).toBe(
      '/x/fake',
    );
  });

  it('tells an install from a repo build by version.json', async () => {
    const d = await tempDir();
    expect(await installedBuild(d)).toBeUndefined();
    await writeFile(
      join(d, 'version.json'),
      '{"commit":"abc1234def","builtAt":"2026-12-04T10:00:00Z"}',
    );
    expect(await installedBuild(d)).toEqual({
      commit: 'abc1234def',
      builtAt: '2026-12-04T10:00:00Z',
    });
  });
});

describe('daily update check', () => {
  it('says so once, then waits a day before asking again', async () => {
    const home = join(await tempDir(), 'Keys');
    const fetchLatest = vi.fn<() => Promise<BuildInfo | undefined>>(() => Promise.resolve(LATEST));
    const now = Date.parse('2026-12-04T12:00:00Z');
    expect(await checkForUpdate({ home, installed: 'old', now, fetchLatest })).toBe(UPDATE_NOTICE);
    expect(
      await checkForUpdate({ home, installed: 'old', now: now + DAY_MS - 1, fetchLatest }),
    ).toBeUndefined();
    expect(fetchLatest).toHaveBeenCalledTimes(1);
    expect(await checkForUpdate({ home, installed: 'old', now: now + DAY_MS, fetchLatest })).toBe(
      UPDATE_NOTICE,
    );
    expect(fetchLatest).toHaveBeenCalledTimes(2);
  });

  it('is silent when up to date', async () => {
    const home = await tempDir();
    expect(
      await checkForUpdate({ home, installed: 'new', now: 1, fetchLatest: upToDate }),
    ).toBeUndefined();
  });

  it('is silent without a connection, and still waits a day', async () => {
    const home = await tempDir();
    const fetchLatest = vi.fn<() => Promise<BuildInfo | undefined>>(() =>
      Promise.resolve(undefined),
    );
    expect(await checkForUpdate({ home, installed: 'old', now: 1, fetchLatest })).toBeUndefined();
    expect(await checkForUpdate({ home, installed: 'old', now: 2, fetchLatest })).toBeUndefined();
    expect(fetchLatest).toHaveBeenCalledTimes(1);
  });

  it('never throws, even when the fetch does', async () => {
    const home = await tempDir();
    expect(
      await checkForUpdate({ home, installed: 'old', now: 1, fetchLatest: offline }),
    ).toBeUndefined();
  });
});

type Fetcher = (target: string, timeoutMs: number) => Promise<string | undefined>;
const VERSION = '{"commit":"abc","builtAt":"2026-12-04T10:00:00Z"}';
const unreachable = () => Promise.resolve(undefined);

describe('release files', () => {
  it('come from the public release URL', async () => {
    const fetchText = vi.fn<Fetcher>(() => Promise.resolve(VERSION));
    expect(await latestBuild(fetchText)).toEqual({
      commit: 'abc',
      builtAt: '2026-12-04T10:00:00Z',
    });
    expect(fetchText).toHaveBeenCalledWith(
      `https://github.com/${REPO}/releases/download/${RELEASE_TAG}/version.json`,
      expect.any(Number),
    );
  });

  it('are undefined when the URL fails', async () => {
    expect(await latestBuild(unreachable)).toBeUndefined();
    expect(await releaseFile('install.sh', 1000, unreachable)).toBeUndefined();
  });

  it('name the same repo as install.sh', async () => {
    const script = await readFile(INSTALLER, 'utf8');
    expect(script).toContain(`\nREPO=${REPO}\n`);
    expect(releaseUrl('x')).toBe(`https://github.com/${REPO}/releases/download/cli-latest/x`);
  });
});

/**
 * Runs `install.sh` with the release's files, as given, in a local folder:
 * curl reads them through `KEYS_RELEASE_URL` (a file:// URL). With
 * `reachable: false` that URL leads nowhere.
 */
/**
 * `Keys.app.zip` as the release ships it, with `body` as the helper. Zipped
 * with ditto on a Mac, as CI does, else with zip.
 */
async function helperZip(body: string): Promise<Buffer> {
  const root = await mkdtemp(join(tmpdir(), 'keys-app-'));
  try {
    const exe = join(root, HELPER_IN_APP);
    await mkdir(dirname(exe), { recursive: true });
    await writeFile(exe, body);
    const zip = join(root, 'Keys.app.zip');
    await new Promise<void>((resolve, reject) => {
      const done = (error: Error | null) => (error ? reject(error) : resolve());
      if (process.platform === 'darwin') {
        execFile('ditto', ['-c', '-k', '--keepParent', join(root, 'Keys.app'), zip], done);
      } else {
        execFile('zip', ['-qr', zip, 'Keys.app'], { cwd: root }, done);
      }
    });
    return await readFile(zip);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function install(
  release: Record<string, string | Buffer>,
  sums?: string,
  installed?: Record<string, string>,
  reachable = true,
) {
  const root = await tempDir();
  const assets = join(root, 'release');
  await mkdir(assets);
  for (const [name, body] of Object.entries(release)) await writeFile(join(assets, name), body);
  await writeFile(
    join(assets, 'SHA256SUMS'),
    sums ??
      Object.entries(release)
        .map(([name, body]) => `${sha(body)}  ${name}\n`)
        .join(''),
  );
  const installDir = join(root, 'share', 'keys-cli');
  const binDir = join(root, 'bin');
  if (installed) {
    await mkdir(installDir, { recursive: true });
    for (const [name, body] of Object.entries(installed)) {
      await mkdir(dirname(join(installDir, name)), { recursive: true });
      await writeFile(join(installDir, name), body);
    }
  }
  const result = await new Promise<{ code: number; stderr: string; stdout: string }>((resolve) => {
    execFile(
      'sh',
      [INSTALLER],
      {
        env: {
          ...process.env,
          KEYS_RELEASE_URL: pathToFileURL(reachable ? assets : join(root, 'none')).href,
          KEYS_CLI_DIR: installDir,
          KEYS_BIN_DIR: binDir,
        },
      },
      (error, stdout, stderr) =>
        resolve({ code: error ? Number(error.code ?? 1) : 0, stdout, stderr }),
    );
  });
  return { ...result, installDir, binDir };
}

const RELEASE = {
  'keys.mjs': '#!/usr/bin/env node\n',
  'Keys.app.zip': await helperZip('helper'),
  'version.json': '{"commit":"abcdef0123","builtAt":"2026-12-04T10:00:00Z"}\n',
};

describe('install.sh', () => {
  it('installs the files and a launcher when the checksums match', async () => {
    const r = await install(RELEASE);
    expect(r.code).toBe(0);
    expect(r.stderr).toContain("isn't on your PATH");
    expect(r.stdout).toContain('Installed keys abcdef0');
    expect(await readFile(join(r.installDir, HELPER_IN_APP), 'utf8')).toBe('helper');
    expect((await stat(join(r.installDir, HELPER_IN_APP))).mode & 0o111).toBeTruthy();
    expect(await readFile(join(r.binDir, 'keys'), 'utf8')).toContain(
      `exec node "${join(r.installDir, 'keys.mjs')}"`,
    );
  });

  it('installs nothing when the release can’t be downloaded', async () => {
    const r = await install(RELEASE, undefined, undefined, false);
    expect(r.code).not.toBe(0);
    expect(r.stderr).toContain("Can't download the release.");
    expect(await exists(r.installDir)).toBe(false);
  });

  it('prints only the result, with no escape codes, outside a terminal', async () => {
    const r = await install(RELEASE);
    expect(r.stdout).toBe(`Installed keys abcdef0 in ${r.installDir}.\n`);
    expect(r.stderr).not.toContain('\u001B');
    expect(r.stderr).not.toContain('Downloading');
  });

  it('removes the helper under its old names, Keys and keys-enclave', async () => {
    const r = await install(RELEASE, undefined, {
      Keys: 'old helper',
      'keys-enclave': 'older helper',
    });
    expect(r.code, r.stderr).toBe(0);
    expect(await exists(join(r.installDir, 'Keys'))).toBe(false);
    expect(await exists(join(r.installDir, 'keys-enclave'))).toBe(false);
    expect(await readFile(join(r.installDir, HELPER_IN_APP), 'utf8')).toBe('helper');
  });

  it('replaces an installed Keys.app whole, leaving no old files in it', async () => {
    const r = await install(RELEASE, undefined, {
      [HELPER_IN_APP]: 'old helper',
      'Keys.app/Contents/stale': 'x',
    });
    expect(r.code, r.stderr).toBe(0);
    expect(await readFile(join(r.installDir, HELPER_IN_APP), 'utf8')).toBe('helper');
    expect(await exists(join(r.installDir, 'Keys.app', 'Contents', 'stale'))).toBe(false);
    expect(await exists(join(r.installDir, '.Keys.app.old'))).toBe(false);
    expect(await exists(join(r.installDir, '.Keys.app.new'))).toBe(false);
  });

  it('installs nothing when Keys.app.zip has no Keys.app inside', async () => {
    const r = await install({ ...RELEASE, 'Keys.app.zip': Buffer.from('not a zip') });
    expect(r.code).not.toBe(0);
    expect(r.stderr).toMatch(/Nothing was installed/);
    expect(await exists(r.installDir)).toBe(false);
  });

  it('runs the new build’s __after-update only when the build changed', async () => {
    // A keys.mjs that prints what it was run with, as the real one prints its line.
    const release = {
      ...RELEASE,
      'keys.mjs': 'console.log(`ran ${process.argv.slice(2).join(" ")}`);\n',
    };
    const updated = await install(release, undefined, {
      'version.json': '{"commit":"1234567aaa","builtAt":"2026-12-01T10:00:00Z"}\n',
    });
    expect(updated.code, updated.stderr).toBe(0);
    expect(updated.stdout).toContain('Updated keys 1234567 → abcdef0.\nran __after-update\n');
    const same = await install(release, undefined, { 'version.json': RELEASE['version.json'] });
    expect(same.stdout).toContain('already the newest');
    expect(same.stdout).not.toContain('ran ');
    expect((await install(release)).stdout).not.toContain('ran ');
  });

  it('installs nothing when SHA256SUMS leaves a file out', async () => {
    const bad = await install(RELEASE, `${'0'.repeat(64)}  keys.mjs\n`);
    expect(bad.code).not.toBe(0);
    expect(bad.stderr).toMatch(/Nothing was installed/);
    expect(await exists(bad.installDir)).toBe(false);
    expect(await exists(join(bad.binDir, 'keys'))).toBe(false);
  });

  it('installs nothing when one file is changed after the sums were made', async () => {
    const sums = Object.entries(RELEASE)
      .map(([name, body]) => `${sha(body)}  ${name}\n`)
      .join('');
    const r = await install({ ...RELEASE, 'Keys.app.zip': await helperZip('tampered') }, sums);
    expect(r.code).not.toBe(0);
    expect(r.stderr).toContain("Checksums don't match. Nothing was installed.");
    expect(await exists(r.installDir)).toBe(false);
  });
});

describe('stopping install.sh', () => {
  it.each([
    ['SIGINT', 130],
    ['SIGTERM', 143],
  ] as const)('%s stops the download and installs nothing', async (signal, status) => {
    const root = await tempDir();
    // A server that accepts requests and never answers, so curl stays running.
    const server = createServer(() => undefined);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    const installDir = join(root, 'share', 'keys-cli');
    const tmp = join(root, 'tmp');
    await mkdir(tmp);
    try {
      const requested = new Promise<void>((resolve) => server.once('request', () => resolve()));
      // Its own process group, so the signal reaches it as Ctrl+C would: the shell and curl.
      const child = spawn('sh', [INSTALLER], {
        detached: true,
        stdio: 'ignore',
        env: {
          ...process.env,
          TMPDIR: tmp,
          KEYS_RELEASE_URL: `http://127.0.0.1:${port}`,
          KEYS_CLI_DIR: installDir,
          KEYS_BIN_DIR: join(root, 'bin'),
          no_proxy: '127.0.0.1',
        },
      });
      const exited = new Promise<number | null>((resolve) => child.on('exit', resolve));
      await requested;
      process.kill(-child.pid!, signal);
      expect(await exited).toBe(status);
      // Nothing left in the group: curl went with the shell.
      await vi.waitFor(() => expect(() => process.kill(-child.pid!, 0)).toThrow('ESRCH'));
      expect(await exists(installDir)).toBe(false);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
});
