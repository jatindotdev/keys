import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..');
const html = readFileSync(join(root, 'index.html'), 'utf8');
const tokens = readFileSync(join(root, 'src', 'styles', 'tokens.generated.css'), 'utf8');

/** `surfaceBaseSolid` in the first block of tokens.css that starts with `selector`. */
function ground(selector: string): string {
  const block = tokens.slice(tokens.indexOf(selector));
  const match = block.match(/--color-role-surface-base-solid: (#[0-9a-f]{6});/i);
  const hex = match?.[1];
  if (!hex) throw new Error(`no surfaceBaseSolid after ${selector}`);
  return hex.toLowerCase();
}

/**
 * index.html paints the page ground before the stylesheet loads, and that inline
 * style outlives the first paint. A palette change has to reach it too.
 */
describe('the first paint', () => {
  it('uses the palette ground in light and dark', () => {
    const light = ground(':root,');
    const dark = ground("[data-theme='dark'] {");
    const colours = [...html.matchAll(/(?:background: |content=")(#[0-9a-f]{6})/gi)].map((m) =>
      (m[1] ?? '').toLowerCase(),
    );
    expect(colours.length).toBeGreaterThanOrEqual(6);
    expect(new Set(colours)).toEqual(new Set([light, dark]));
    expect(html).toContain(`content="${dark}" media="(prefers-color-scheme: dark)"`);
  });
});
