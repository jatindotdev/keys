#!/usr/bin/env node
/**
 * A stand-in for the `Keys` helper with the same commands and output, backed by a
 * software key (`software-enclave.ts`). For trying the CLI end to end on the dev
 * Worker without Touch ID: `KEYS_ENCLAVE_HELPER=cli/test/fake-helper.ts`.
 * Never point a real setup at it: the key file holds the private key in the clear.
 */
import { softwareCreate, softwareOpen, softwarePublicKey } from './software-enclave.ts';

const [command, keyFile] = process.argv.slice(2);
const print = (line: string) => process.stdout.write(`${line}\n`);
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');

async function stdinLine(): Promise<string> {
  let text = '';
  for await (const chunk of process.stdin) text += String(chunk);
  return text.trim();
}

try {
  if (!keyFile) throw new Error('usage: fake-helper create|public|open <key file>');
  if (command === 'create') print(b64(await softwareCreate(keyFile)));
  else if (command === 'public') print(b64(await softwarePublicKey(keyFile)));
  else if (command === 'open') {
    const [enc = '', body = ''] = (await stdinLine()).split(' ');
    if (process.env.FAKE_ENCLAVE_CANCEL === '1') process.exit(2);
    print(
      b64(await softwareOpen(keyFile, Buffer.from(enc, 'base64'), Buffer.from(body, 'base64'))),
    );
  } else throw new Error('usage: fake-helper create|public|open <key file>');
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
}
