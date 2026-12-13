import { existsSync, readdirSync, readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import data from '../src/core/data/providers.json';
import manifest from '../src/core/logos/manifest.json';

const DIR = new URL('../public/logos/', import.meta.url);

describe('bundled logos', () => {
  it('names only providers in the catalog', () => {
    const ids = new Set(data.providers.map((p) => p.id));
    expect(Object.keys(manifest).filter((id) => !ids.has(id))).toEqual([]);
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
