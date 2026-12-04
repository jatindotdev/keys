import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  ATTESTATION_FLAGS,
  type BuildInfo,
  checkForUpdate,
  helperPath,
  installedBuild,
  latestBuild,
  PROVENANCE_NO_GH,
  PROVENANCE_PRIVATE,
  RELEASE_TAG,
  releaseFile,
  releaseUrl,
  REPO,
  UPDATE_NOTICE,
  verifyProvenance,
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

  it('is silent offline or without gh, and still waits a day', async () => {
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
type GhCall = (args: string[], timeoutMs: number) => Promise<string | undefined>;
const VERSION = '{"commit":"abc","builtAt":"2026-12-04T10:00:00Z"}';
const unreachable = () => Promise.resolve(undefined);

describe('release files', () => {
  it('come from the public release URL, without gh', async () => {
    const http = vi.fn<Fetcher>(() => Promise.resolve(VERSION));
    const ghCall = vi.fn<GhCall>(unreachable);
    expect(await latestBuild({ http, gh: ghCall })).toEqual({
      commit: 'abc',
      builtAt: '2026-12-04T10:00:00Z',
    });
    expect(http).toHaveBeenCalledWith(
      `https://github.com/${REPO}/releases/download/${RELEASE_TAG}/version.json`,
      expect.any(Number),
    );
    expect(ghCall).not.toHaveBeenCalled();
  });

  it('fall back to gh when the URL fails, as a private repo’s does', async () => {
    const ghCall = vi.fn<GhCall>(() => Promise.resolve('script'));
    expect(await releaseFile('install.sh', 1000, { http: unreachable, gh: ghCall })).toBe('script');
    expect(ghCall.mock.calls[0]?.[0]).toEqual([
      'release',
      'download',
      RELEASE_TAG,
      '-R',
      REPO,
      '-p',
      'install.sh',
      '-O',
      '-',
    ]);
  });

  it('are undefined when neither works', async () => {
    expect(await latestBuild({ http: unreachable, gh: unreachable })).toBeUndefined();
  });

  it('name the same repo as install.sh', async () => {
    const script = await readFile(INSTALLER, 'utf8');
    expect(script).toContain(`\nREPO=${REPO}\n`);
    const flags = /\nATTEST_FLAGS="(.+)"\n/.exec(script)?.[1];
    expect(flags?.replaceAll('$REPO', REPO).split(' ')).toEqual([...ATTESTATION_FLAGS]);
    expect(releaseUrl('x')).toBe(`https://github.com/${REPO}/releases/download/cli-latest/x`);
  });
});

describe('the release workflow', () => {
  const WORKFLOW = fileURLToPath(new URL('../.github/workflows/cli.yml', import.meta.url));

  it('checks a reused helper with the same flags as the installer', async () => {
    const yml = await readFile(WORKFLOW, 'utf8');
    const block = /\n {6}ATTEST_FLAGS: >-\n((?: {8}.+\n)+)/.exec(yml)?.[1];
    const words = block?.replaceAll('${{ github.repository }}', REPO).trim().split(/\s+/);
    expect(words).toEqual([...ATTESTATION_FLAGS]);
    expect(yml).toContain('gh attestation verify old/Keys.app.zip $ATTEST_FLAGS');
  });

  it('attests the helper only in a run that built it', async () => {
    const yml = await readFile(WORKFLOW, 'utf8');
    const attests = yml
      .split('\n      - name: ')
      .filter((step) => step.includes('attest-build-provenance@'));
    const helper = attests.filter((step) => step.includes('Keys.app.zip'));
    expect(helper).toHaveLength(1);
    expect(helper[0]).toContain("needs.enclave.result == 'success'");
  });
});

/** What the fake `gh` answers: signed in or not, the repo private or not, attestations valid. */
interface GhState {
  signedIn?: boolean;
  private?: boolean;
  attested?: boolean;
}

/**
 * Runs `install.sh` with the release's files, as given, in a local folder:
 * curl reads them through `KEYS_RELEASE_URL` (a file:// URL). With
 * `via: 'gh'` that URL leads nowhere and a fake `gh` copies them instead.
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
  via: 'curl' | 'gh' | 'nothing' = 'curl',
  ghState: GhState = {},
) {
  const root = await tempDir();
  const assets = join(root, 'release');
  const fakeBin = join(root, 'fake-bin');
  await mkdir(assets);
  await mkdir(fakeBin);
  for (const [name, body] of Object.entries(release)) await writeFile(join(assets, name), body);
  await writeFile(
    join(assets, 'SHA256SUMS'),
    sums ??
      Object.entries(release)
        .map(([name, body]) => `${sha(body)}  ${name}\n`)
        .join(''),
  );
  // `gh release download <tag> -R <repo> -D <dir> -p <file>...`: copies each file.
  // `auth status`, `api repos/<repo>` and `attestation verify` answer from FAKE_GH_*.
  await writeFile(
    join(fakeBin, 'gh'),
    `#!/bin/sh
case "$1 $2" in
  "auth status") [ "$FAKE_GH_AUTH" = yes ]; exit ;;
  "api repos/"*) echo "$FAKE_GH_PRIVATE"; exit 0 ;;
  "attestation verify")
    f=$(basename "$3"); shift 3
    echo "$f $*" >>"$FAKE_GH_LOG"
    [ "$FAKE_GH_ATTEST" = pass ]; exit ;;
esac
[ "$FAKE_GH" = works ] || exit 1
dest=.
while [ $# -gt 0 ]; do
  case "$1" in
    -D) dest=$2; shift 2 ;;
    -p) cp "$FAKE_RELEASE/$2" "$dest/" || exit 1; shift 2 ;;
    *) shift ;;
  esac
done
`,
  );
  await chmod(join(fakeBin, 'gh'), 0o755);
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
          PATH: `${fakeBin}:${process.env.PATH ?? ''}`,
          FAKE_RELEASE: assets,
          FAKE_GH: via === 'gh' ? 'works' : 'fails',
          FAKE_GH_AUTH: ghState.signedIn ? 'yes' : 'no',
          FAKE_GH_PRIVATE: ghState.private ? 'true' : 'false',
          FAKE_GH_ATTEST: ghState.attested === false ? 'fail' : 'pass',
          FAKE_GH_LOG: join(root, 'gh.log'),
          KEYS_RELEASE_URL:
            via === 'curl' ? pathToFileURL(assets).href : pathToFileURL(join(root, 'none')).href,
          KEYS_CLI_DIR: installDir,
          KEYS_BIN_DIR: binDir,
        },
      },
      (error, stdout, stderr) =>
        resolve({ code: error ? Number(error.code ?? 1) : 0, stdout, stderr }),
    );
  });
  const ghLog = await readFile(join(root, 'gh.log'), 'utf8').catch(() => '');
  return { ...result, installDir, binDir, ghLog };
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

  it('falls back to gh when curl can’t reach the release (a private repo)', async () => {
    const r = await install(RELEASE, undefined, undefined, 'gh');
    expect(r.code, r.stderr).toBe(0);
    expect(r.stdout).toContain('Installed keys abcdef0');
    expect(await readFile(join(r.installDir, HELPER_IN_APP), 'utf8')).toBe('helper');
  });

  it('installs nothing when neither curl nor gh can download', async () => {
    const r = await install(RELEASE, undefined, undefined, 'nothing');
    expect(r.code).not.toBe(0);
    expect(r.stderr).toContain("Can't download the release.");
    expect(await exists(r.installDir)).toBe(false);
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

  it('skips the attestation check with a note when gh isn’t signed in', async () => {
    const r = await install(RELEASE);
    expect(r.code, r.stderr).toBe(0);
    expect(r.stderr).toContain('Skipped the build attestation check: it needs gh, signed in.');
    expect(r.ghLog).toBe('');
  });

  it('checks both files’ attestations against the release workflow on main', async () => {
    const r = await install(RELEASE, undefined, undefined, 'curl', { signedIn: true });
    expect(r.code, r.stderr).toBe(0);
    expect(r.stderr).not.toContain('Skipped');
    const flags = ATTESTATION_FLAGS.join(' ');
    expect(r.ghLog).toBe(`keys.mjs ${flags}\nKeys.app.zip ${flags}\n`);
    expect(flags).toContain(`--signer-workflow ${REPO}/.github/workflows/cli.yml`);
    expect(flags).toContain('--source-ref refs/heads/main');
  });

  it('installs nothing when an attestation doesn’t verify', async () => {
    const r = await install(RELEASE, undefined, undefined, 'curl', {
      signedIn: true,
      attested: false,
    });
    expect(r.code).not.toBe(0);
    expect(r.stderr).toContain(`keys.mjs has no valid build attestation from ${REPO}.`);
    expect(await exists(r.installDir)).toBe(false);
  });

  it('skips the check while the repo is private, so installs still work', async () => {
    const r = await install(RELEASE, undefined, undefined, 'gh', {
      signedIn: true,
      private: true,
      attested: false,
    });
    expect(r.code, r.stderr).toBe(0);
    expect(r.stderr).toContain(`Skipped the build attestation check: ${REPO} is private.`);
    expect(r.ghLog).toBe('');
  });
});

/** A fake `gh` for `verifyProvenance` that records its calls. */
const ghAnswers =
  (state: { signedIn: boolean; isPrivate?: boolean; verifies?: boolean }, calls: string[][]) =>
  (args: string[]) => {
    calls.push(args);
    if (args[0] === 'auth') return Promise.resolve(state.signedIn ? '' : undefined);
    if (args[0] === 'api') return Promise.resolve(state.isPrivate ? 'true\n' : 'false\n');
    return Promise.resolve(state.verifies ? 'ok' : undefined);
  };

describe('keys update’s attestation check', () => {
  it('verifies install.sh against the release workflow on main', async () => {
    const calls: string[][] = [];
    expect(
      await verifyProvenance(
        '/t/install.sh',
        'install.sh',
        ghAnswers({ signedIn: true, verifies: true }, calls),
      ),
    ).toBeUndefined();
    expect(calls.at(-1)).toEqual([
      'attestation',
      'verify',
      '/t/install.sh',
      '--repo',
      REPO,
      '--signer-workflow',
      `${REPO}/.github/workflows/cli.yml`,
      '--source-ref',
      'refs/heads/main',
      '--deny-self-hosted-runners',
    ]);
  });

  it('stops when the attestation doesn’t verify', async () => {
    await expect(
      verifyProvenance('/t/install.sh', 'install.sh', ghAnswers({ signedIn: true }, [])),
    ).rejects.toThrow(`install.sh has no valid build attestation from ${REPO}.`);
  });

  it('skips with a note without gh, or while the repo is private', async () => {
    expect(await verifyProvenance('/t/x', 'x', ghAnswers({ signedIn: false }, []))).toBe(
      PROVENANCE_NO_GH,
    );
    const calls: string[][] = [];
    expect(
      await verifyProvenance('/t/x', 'x', ghAnswers({ signedIn: true, isPrivate: true }, calls)),
    ).toBe(PROVENANCE_PRIVATE);
    expect(calls.some((c) => c[0] === 'attestation')).toBe(false);
  });
});
