import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, it } from 'vitest';

const file = join(import.meta.dirname, '..', 'src', 'styles', 'tokens.generated.css');
const STAMP = /^.*tokens-stamp: source=[0-9a-f]{12} body=([0-9a-f]{12}).*\n/m;

/** The generated tokens carry a hash of their own text. To change one, edit tokens.json in the assets repo and sync. */
const isAsGenerated = (text: string) =>
  text.match(STAMP)?.[1] ===
  createHash('sha256').update(text.replace(STAMP, '')).digest('hex').slice(0, 12);

it('tokens.generated.css is not edited by hand', () => {
  const text = readFileSync(file, 'utf8');
  expect(isAsGenerated(text)).toBe(true);
  expect(isAsGenerated(`${text} `)).toBe(false);
});
