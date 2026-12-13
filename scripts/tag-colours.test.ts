import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..');
/** `TAG_COLOURS` from model.ts, read as text: this project can't import app code. */
const TAG_COLOURS = [
  ...(readFileSync(join(root, 'src', 'core', 'model.ts'), 'utf8')
    .match(/export const TAG_COLOURS = \[([^\]]+)\]/)?.[1]
    ?.matchAll(/'([a-z]+)'/g) ?? []),
].map((m) => m[1] ?? '');
const css = readFileSync(join(root, 'src', 'styles', 'index.css'), 'utf8');
const tokens = readFileSync(join(root, 'src', 'styles', 'tokens.generated.css'), 'utf8');

/** WCAG 2 minimums: text on its tint, and a non-text mark on the page. */
const TEXT_CONTRAST = 4.5;
const MARK_CONTRAST = 3;

/** The CSS after the first occurrence of `marker`, up to its closing brace. */
function block(marker: string): string {
  const start = css.indexOf(marker);
  if (start < 0) throw new Error(`no block ${marker}`);
  return css.slice(start, css.indexOf('}', start));
}

function variables(text: string): Map<string, string> {
  return new Map(
    [...text.matchAll(/(--keys-tag-[a-z]+-(?:tint|fg|dot)): ([^;]+);/g)].map((m) => [
      m[1] ?? '',
      m[2] ?? '',
    ]),
  );
}

/** Relative luminance of an `oklch(L C H)` colour, clamped to sRGB. */
function oklchLuminance(value: string): number {
  const match = value.match(/oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)/);
  if (!match) throw new Error(`not oklch: ${value}`);
  const [l, c, h] = [Number(match[1]), Number(match[2]), (Number(match[3]) * Math.PI) / 180];
  const a = c * Math.cos(h);
  const b = c * Math.sin(h);
  const lCone = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const mCone = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const sCone = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const rgb = [
    4.0767416621 * lCone - 3.3077115913 * mCone + 0.2309699292 * sCone,
    -1.2684380046 * lCone + 2.6097574011 * mCone - 0.3413193965 * sCone,
    -0.0041960863 * lCone - 0.7034186147 * mCone + 1.707614701 * sCone,
  ].map((x) => Math.min(1, Math.max(0, x)));
  return 0.2126 * (rgb[0] ?? 0) + 0.7152 * (rgb[1] ?? 0) + 0.0722 * (rgb[2] ?? 0);
}

function hexLuminance(hex: string): number {
  const channel = (i: number) => {
    const v = Number.parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(1) + 0.0722 * channel(2);
}

/** The luminance of one variable in one look, failing loudly when it's missing. */
function luminanceOf(vars: Map<string, string>, name: string, look: string): number {
  const value = vars.get(name);
  if (!value) throw new Error(`${name} missing in ${look}`);
  return oklchLuminance(value);
}

const ratio = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

/** `surfaceBaseSolid` in the first tokens block that starts with `selector`. */
function ground(selector: string): number {
  const match = tokens
    .slice(tokens.indexOf(selector))
    .match(/--color-role-surface-base-solid: (#[0-9a-f]{6});/i);
  if (!match?.[1]) throw new Error(`no ground after ${selector}`);
  return hexLuminance(match[1]);
}

const light = variables(block(":root,\n[data-theme='light'] {"));
const dark = variables(block("[data-theme='dark'] {"));
const looks = {
  light: { vars: light, ground: ground(':root,') },
  dark: { vars: dark, ground: ground("[data-theme='dark'] {") },
  'light, Increase Contrast': {
    vars: new Map([
      ...light,
      ...variables(block('@media (prefers-contrast: more) {\n  :root:not([data-theme]) {')),
    ]),
    ground: ground(':root,'),
  },
  'dark, Increase Contrast': {
    vars: new Map([
      ...dark,
      ...variables(
        block(
          '@media (prefers-color-scheme: dark) and (prefers-contrast: more) {\n  :root:not([data-theme]) {',
        ),
      ),
    ]),
    ground: ground("[data-theme='dark'] {"),
  },
};

describe('tag and kind colours', () => {
  it('has the 12 colours model.ts lists', () => {
    expect(TAG_COLOURS).toHaveLength(12);
  });

  for (const [look, { vars, ground: page }] of Object.entries(looks)) {
    for (const colour of TAG_COLOURS) {
      it(`${colour} reads in ${look}`, () => {
        const name = `--keys-tag-${colour}`;
        const tint = luminanceOf(vars, `${name}-tint`, look);
        const fg = luminanceOf(vars, `${name}-fg`, look);
        const dot = luminanceOf(vars, `${name}-dot`, look);
        // Chip text and the kind icon share the foreground: text needs 4.5:1, which covers the icon's 3:1.
        expect(ratio(fg, tint)).toBeGreaterThanOrEqual(TEXT_CONTRAST);
        expect(ratio(dot, page)).toBeGreaterThanOrEqual(MARK_CONTRAST);
        // A chosen filter chip is the ground colour on the foreground.
        expect(ratio(page, fg)).toBeGreaterThanOrEqual(TEXT_CONTRAST);
      });
    }
  }

  it('the system dark look matches the pinned one', () => {
    expect(
      variables(block('@media (prefers-color-scheme: dark) {\n  :root:not([data-theme]) {')),
    ).toEqual(dark);
  });
});
