import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { isCliSlotFile, stanzaTypes } from '@/vault/slots';

import {
  HelperEnclave,
  openSlot,
  tagRecipient,
  UnlockCancelledError,
  wrapForSlot,
} from './enclave';
import { CliError } from './errors';
import { SoftwareEnclave } from './test/software-enclave';

const IDENTITY = 'AGE-SECRET-KEY-1EXAMPLEEXAMPLEEXAMPLEEXAMPLEEXAMPLEEXAMPLEEXAMPLEEXAMPLE';
const FAKE_HELPER = fileURLToPath(new URL('./test/fake-helper.ts', import.meta.url));

let dir: string;
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function tempDir() {
  dir = await mkdtemp(join(tmpdir(), 'keys-enclave-'));
  return dir;
}

describe('CLI slots', () => {
  it('wraps to an age1tag1 recipient typage writes, and opens with the key', async () => {
    const d = await tempDir();
    const enclave = new SoftwareEnclave();
    const pub = await enclave.create(join(d, 'a.key'));
    expect(tagRecipient(pub)).toMatch(/^age1tag1/);
    const slot = await wrapForSlot(pub, IDENTITY);
    expect(stanzaTypes(slot)).toEqual(['p256tag']);
    expect(isCliSlotFile(slot)).toBe(true);
    expect(await openSlot(enclave, join(d, 'a.key'), slot)).toBe(IDENTITY);
    expect(enclave.prompts).toBe(1);
  });

  it('never prompts for a slot made for another key', async () => {
    const d = await tempDir();
    const enclave = new SoftwareEnclave();
    await enclave.create(join(d, 'a.key'));
    const other = await enclave.create(join(d, 'b.key'));
    const slot = await wrapForSlot(other, IDENTITY);
    await expect(openSlot(enclave, join(d, 'a.key'), slot)).rejects.toThrow(CliError);
    expect(enclave.prompts).toBe(0);
  });

  it('speaks the helper protocol (create, public, open) through a fake helper', async () => {
    const d = await tempDir();
    const helper = new HelperEnclave(FAKE_HELPER);
    const key = join(d, 'h.key');
    const pub = await helper.create(key);
    expect(await helper.publicKey(key)).toEqual(pub);
    const slot = await wrapForSlot(pub, IDENTITY);
    expect(await openSlot(helper, key, slot)).toBe(IDENTITY);
    await expect(helper.create(key)).rejects.toThrow(CliError);
  });

  it('turns a cancelled prompt into exit code 4', async () => {
    const d = await tempDir();
    const helper = new HelperEnclave(FAKE_HELPER);
    const key = join(d, 'h.key');
    const slot = await wrapForSlot(await helper.create(key), IDENTITY);
    process.env.FAKE_ENCLAVE_CANCEL = '1';
    try {
      await expect(openSlot(helper, key, slot)).rejects.toThrow(UnlockCancelledError);
    } finally {
      delete process.env.FAKE_ENCLAVE_CANCEL;
    }
  });
});
