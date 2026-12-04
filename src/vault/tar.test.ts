import { describe, expect, it } from 'vitest';

import { tar } from './tar';

const BLOCK = 512;
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes).replace(/\0.*$/s, '');

describe('tar', () => {
  it('writes ustar headers, padded contents and two end blocks', () => {
    const bytes = new Uint8Array(600).fill(7);
    const out = tar([{ name: 'vault/00000001.age', bytes, modified: new Date(1_000_000) }]);
    expect(out.length).toBe(BLOCK + 2 * BLOCK + 2 * BLOCK);
    expect(text(out.subarray(0, 100))).toBe('vault/00000001.age');
    expect(Number.parseInt(text(out.subarray(124, 136)), 8)).toBe(600);
    expect(Number.parseInt(text(out.subarray(136, 148)), 8)).toBe(1000);
    expect(text(out.subarray(257, 263))).toBe('ustar');
    expect(out[156]).toBe('0'.codePointAt(0));
    expect(out.subarray(BLOCK, BLOCK + 600)).toEqual(bytes);
    expect(out.subarray(out.length - 2 * BLOCK).every((b) => b === 0)).toBe(true);
  });

  it('has a valid header checksum', () => {
    const out = tar([{ name: 'keys/recovery.age', bytes: new Uint8Array([1]) }]);
    const header = out.slice(0, BLOCK);
    const stored = Number.parseInt(text(header.subarray(148, 156)), 8);
    header.fill(0x20, 148, 156);
    expect(header.reduce((sum, b) => sum + b, 0)).toBe(stored);
  });

  it('refuses names tar cannot hold', () => {
    expect(() => tar([{ name: 'x'.repeat(101), bytes: new Uint8Array() }])).toThrow('too long');
  });
});
