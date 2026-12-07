import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { makeCertificate, privateKeyPem } from '@/core/expiry/test-fixtures';
import {
  folderDefaults,
  folderOf,
  groupByFolder,
  NO_CHOICES,
  rowChoice,
} from '@/core/import/folder-tags';
import {
  addImported,
  BATCH_FILES,
  batchByFolder,
  dedupeAgainst,
  type PreparedImport,
  tagsToCreate,
} from '@/core/import/plan';
import { currentVersion } from '@/core/merge';
import { newId, type FileRef, type VaultDoc } from '@/core/model';
import { answerQuestion, recognizeFilesReport, type Candidate } from '@/core/recognize';
import type { Session } from '@/vault/session';

import { EXIT } from './errors';
import { main } from './main';
import { URL_BASE, world } from './test/harness';

const TOKEN = 'client-id.access\nclient-secret-value\n';
const ENV_SECRET = 'sk_test_51NcIMPORTexample00000000000';
const SA_KEY_ID = 'f00dfeed1234';
const SOON = new Date('2027-03-01T12:00:00Z');

type World = Awaited<ReturnType<typeof world>>;
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

/** A web device makes the vault with the tag Splito and one credential, then the CLI logs in. */
async function loggedIn(): Promise<World> {
  const w = await world();
  cleanups.push(() => w.cleanup());
  const { recoveryKey } = await w.web.setup('MacBook');
  await w.web.save((draft: VaultDoc) => {
    draft.tags.push({ id: newId(), name: 'Splito', icon: 'folder', colour: 'lime' });
  });
  w.pipe(TOKEN);
  w.answer(recoveryKey);
  const code = await main(['login', '--url', URL_BASE, '--label', 'CLI on test'], w.ctx);
  expect(code, w.output.err).toBe(EXIT.ok);
  return w;
}

async function run(w: World, ...argv: string[]) {
  w.output.out = '';
  w.output.err = '';
  const code = await main(argv, w.ctx);
  return { code, out: w.output.out, err: w.output.err };
}

/** The test folder's files, by their path as a folder pick on the web names them. */
async function fixtureFiles(): Promise<Record<string, string>> {
  const p8 = await makeCertificate('apple', SOON);
  const site = await makeCertificate('site.example', SOON, ['site.example']);
  return {
    'Splito/AuthKey_ABCDE12345.p8': await privateKeyPem(p8.keys),
    'Splito/.env': `STRIPE_SECRET_KEY=${ENV_SECRET}\nDATABASE_URL=postgres://u:p@db/x\n`,
    'Splito/play-reader.json': JSON.stringify({
      type: 'service_account',
      project_id: 'demo',
      client_email: 'reader@demo.iam.gserviceaccount.com',
      private_key_id: SA_KEY_ID,
    }),
    'Splito/certs/site.crt': site.pem,
    'Splito/certs/site.key': await privateKeyPem(site.keys),
    'Splito/node_modules/pkg/key.pem': await privateKeyPem(site.keys),
  };
}

/** Writes the files under a new temp folder; returns the path of the folder `Splito`. */
async function writeFixture(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'keys-import-'));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(root, folderOf(path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
  return join(root, 'Splito');
}

/**
 * What the web's Import page does with this pick and Import pressed, step for step
 * (`import-page.tsx`: `read`, the review's folder tags, `runImport`), the Apple key
 * answered as App Store Connect.
 */
async function webImport(session: Session, files: Record<string, string>) {
  const enc = new TextEncoder();
  const listing = Object.entries(files)
    .filter(([path]) => !path.includes('node_modules'))
    .map(([path, text]) => ({ path, bytes: enc.encode(text) }));
  const found: Candidate[] = [];
  for (const batch of batchByFolder(listing, BATCH_FILES)) {
    const report = await recognizeFilesReport(batch.map((f) => ({ name: f.path, bytes: f.bytes })));
    found.push(...report.candidates);
  }
  const candidates: Candidate[] = [];
  for (const c of dedupeAgainst([], found)) {
    const question = c.questions.find((q) => q.kind === 'apple-purpose');
    candidates.push(question ? await answerQuestion(c, question, 'app-store-connect') : c);
  }
  const vault = session.getSnapshot().vault;
  if (!vault) throw new Error('locked');
  const groups = groupByFolder(candidates, (c) => c.source);
  const { defaults, suggested } = folderDefaults(
    groups.map((g) => g.folder),
    vault.tags,
  );
  const choices = candidates.map((c) => rowChoice(c.id, folderOf(c.source), NO_CHOICES, defaults));
  const toCreate = tagsToCreate(suggested, choices);
  const prepared: PreparedImport[] = [];
  for (const [index, c] of candidates.entries()) {
    const stored: Record<string, FileRef> = {};
    for (const [name, bytes] of Object.entries(c.files)) {
      stored[name] = { id: await session.putFile(bytes), size: bytes.length };
    }
    prepared.push({ candidate: c, files: stored, tags: choices[index] ?? [] });
  }
  await session.save((draft) => {
    addImported(draft, prepared, toCreate);
  });
}

/** The vault's credentials and tags without ids or times: tags by name, files by content hash. */
async function comparable(session: Session) {
  await session.refresh();
  const vault = session.getSnapshot().vault;
  if (!vault) throw new Error('locked');
  const tagName = new Map(vault.tags.map((t) => [t.id, t.name]));
  const credentials = [];
  for (const credential of Object.values(vault.credentials)) {
    const { versionId: _v, parents: _p, createdAt: _c, ...v } = currentVersion(credential);
    const files: Record<string, string> = {};
    for (const [name, ref] of Object.entries(v.files)) {
      const bytes = await session.readFile(ref.id);
      files[name] = `${ref.size} ${createHash('sha256').update(bytes).digest('hex')}`;
    }
    credentials.push({
      ...v,
      tags: v.tags.map((id) => tagName.get(id) ?? id).toSorted((a, b) => a.localeCompare(b)),
      files,
      versions: credential.versions.length,
    });
  }
  return {
    credentials: credentials.toSorted((a, b) => a.name.localeCompare(b.name)),
    tags: vault.tags.map(({ id: _id, ...t }) => t),
  };
}

describe('keys import', () => {
  it('saves what the web import of the same folder saves', async () => {
    const files = await fixtureFiles();
    const folder = await writeFixture(files);

    const cli = await loggedIn();
    const out = await run(cli, 'import', folder, '--apple-purpose', 'app-store-connect', '--yes');
    expect(out.code, out.err).toBe(EXIT.ok);
    expect(out.err).toContain('Imported 4 credentials. 1 new tag.');
    expect(out.out).toContain('+ App Store Connect key ABCDE12345');
    expect(out.out).toContain('tags: Certs (new)');
    expect(out.out).toContain('fields: STRIPE_SECRET_KEY, DATABASE_URL');
    expect(out.out).toContain('expiry: 2027-03-01');
    for (const text of [ENV_SECRET, 'postgres://u:p@db/x', 'PRIVATE KEY', SA_KEY_ID]) {
      expect(out.out + out.err).not.toContain(text);
    }

    const web = await loggedIn();
    await webImport(web.web, files);

    const fromCli = await comparable(cli.web);
    expect(fromCli.credentials.map((c) => [c.kind, c.name])).toEqual(
      [
        ['apple.p8', 'App Store Connect key ABCDE12345'],
        ['tls.certificate', 'Certificate site.example'],
        ['gcp.service-account', 'Google service account (demo)'],
        ['env.bundle', 'Splito .env'],
      ].toSorted((a, b) => String(a[1]).localeCompare(String(b[1]))),
    );
    expect(fromCli).toEqual(await comparable(web.web));
    // The Apple key's Key ID comes from its AuthKey_<id>.p8 name, as on the web.
    const apple = fromCli.credentials.find((c) => c.kind === 'apple.p8');
    expect(apple?.fields).toMatchObject({ key_id: 'ABCDE12345', purpose: 'app-store-connect' });
  });

  it('--dry-run prints the plan and saves nothing', async () => {
    const folder = await writeFixture(await fixtureFiles());
    const w = await loggedIn();
    const before = new Set(w.store.keys());
    const out = await run(w, 'import', folder, '--dry-run', '--tag', 'Play');
    expect(out.code, out.err).toBe(EXIT.ok);
    expect(out.out).toContain('Skipped: say what the Apple key is for with --apple-purpose.');
    expect(out.out).toContain('3 credentials to import, 1 skipped, 2 new tags.');
    expect(out.out).toContain('tags: Splito, Play (new)');
    expect(new Set(w.store.keys())).toEqual(before);
  });

  it('needs --yes without a terminal or in agent mode, before reading anything', async () => {
    const folder = await writeFixture(await fixtureFiles());
    const w = await loggedIn();
    const before = new Set(w.store.keys());
    for (const agent of [false, true]) {
      w.ctx.agentMode = agent;
      w.interactiveTerminal(agent);
      const out = await run(w, 'import', folder);
      expect(out.code).toBe(EXIT.usage);
      expect(out.err).toContain('Add --yes to import, or --dry-run to see the plan.');
      expect(out.out).toBe('');
    }
    expect(new Set(w.store.keys())).toEqual(before);
  });

  it('asks in a terminal, and only y or yes imports', async () => {
    const folder = await writeFixture(await fixtureFiles());
    const w = await loggedIn();
    w.interactiveTerminal(true);
    const before = new Set(w.store.keys());
    w.answer('n');
    const kept = await run(w, 'import', folder, '--no-folder-tags');
    expect(kept.code).toBe(EXIT.locked);
    expect(kept.err).toContain('Imported nothing.');
    expect(new Set(w.store.keys())).toEqual(before);
    w.answer('y');
    const done = await run(w, 'import', folder, '--no-folder-tags', '--env', 'production');
    expect(done.code, done.err).toBe(EXIT.ok);
    expect(done.err).toContain('Imported 3 credentials.');
    const { credentials, tags } = await comparable(w.web);
    expect(tags.map((t) => t.name)).toEqual(['Splito']);
    expect(credentials.every((c) => c.tags.length === 0 && c.environment === 'production')).toBe(
      true,
    );
  });

  it('skips a name already used with the same tags, as the web does', async () => {
    const folder = await writeFixture(await fixtureFiles());
    const w = await loggedIn();
    const args = ['import', folder, '--apple-purpose', 'push-notifications', '--yes'];
    expect((await run(w, ...args)).code).toBe(EXIT.ok);
    const keys = w.store.size;
    const again = await run(w, ...args);
    expect(again.code, again.err).toBe(EXIT.ok);
    expect(again.out).toContain('Skipped: one with these tags already has this name.');
    expect(again.out).toContain('0 credentials to import, 4 skipped.');
    expect(again.err).toContain('Nothing to import.');
    expect(w.store.size).toBe(keys);
    // Other tags make it a different credential, as on the web.
    const tagged = await run(w, ...args, '--tag', 'Backup');
    expect(tagged.err).toContain('Imported 4 credentials. 1 new tag.');
  });

  it('refuses a missing path, a bad --env and a bad --apple-purpose before unlocking', async () => {
    const w = await loggedIn();
    expect((await run(w, 'import', '/no/such/folder', '--dry-run')).code).toBe(EXIT.notFound);
    expect((await run(w, 'import', '.', '--dry-run', '--env', 'moon')).code).toBe(EXIT.usage);
    expect((await run(w, 'import', '.', '--dry-run', '--apple-purpose', 'x')).code).toBe(
      EXIT.usage,
    );
    expect((await run(w, 'import')).code).toBe(EXIT.usage);
  });
});
