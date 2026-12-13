import { existsSync, readdirSync, readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import data from '../src/core/data/providers.json';
import manifest from '../src/core/logos/manifest.json';

const DIR = new URL('../public/logos/', import.meta.url);

/** Providers no source has a mark for. */
const WITHOUT_LOGO = ['postmark', 'doppler'];

describe('bundled logos', () => {
  it('covers every provider but the listed ones', () => {
    const missing = data.providers.map((p) => p.id).filter((id) => !(id in manifest));
    expect(missing.toSorted()).toEqual(WITHOUT_LOGO.toSorted());
  });

  it('has every file the manifest names', () => {
    for (const [id, entry] of Object.entries(manifest)) {
      expect(existsSync(new URL(`${id}.svg`, DIR)), id).toBe(true);
      expect(existsSync(new URL(`${id}.dark.svg`, DIR)), id).toBe(entry.dark);
    }
  });

  it('holds no script, handler or outside reference', () => {
    for (const file of readdirSync(DIR)) {
      const svg = readFileSync(new URL(file, DIR), 'utf8');
      expect(svg, file).not.toMatch(/<script|<foreignObject|\son[a-z]+\s*=|javascript:/i);
      expect(svg, file).not.toMatch(/(?:href|src)\s*=\s*["'](?!#|data:image\/(?:png|jpeg))/i);
    }
  });
});
