import { describe, expect, it } from 'vitest';

import { KINDS } from '@/core/kinds';
import { TAG_COLOURS } from '@/core/model';

import { KIND_ICONS } from './kind-glyph';

describe('kind glyphs', () => {
  it('gives every built-in kind its own icon and one of the tag colours', () => {
    for (const k of KINDS) {
      expect(KIND_ICONS[k.id], k.id).toBeDefined();
      expect(TAG_COLOURS).toContain(k.colour);
    }
    expect(new Set(KINDS.map((k) => KIND_ICONS[k.id])).size).toBe(KINDS.length);
  });
});
