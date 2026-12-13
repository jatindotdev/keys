/**
 * Builds the catalog data the app bundles, from the TOML sources vendored from Arca:
 *
 * - `src/core/data/providers.toml` → `src/core/data/providers.json` (the provider catalog);
 * - `src/core/data/gitleaks.toml` → `src/core/data/gitleaks.json` (Gitleaks' rules, MIT).
 *
 * Run with `node scripts/build-catalog.ts` after editing either TOML file, and commit the JSON.
 * The app never parses TOML at runtime, so `smol-toml` stays a dev dependency.
 *
 * Gitleaks' regexes are Go RE2. JavaScript's syntax is close but not the same, so each one is
 * translated here (see `translateRe2`). A rule whose regex can't be translated, or doesn't compile
 * once translated, is dropped and listed in the JSON's `dropped` field with the reason.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { parse } from 'smol-toml';

const DATA = new URL('../src/core/data/', import.meta.url);
const PROVIDERS_TOML = new URL('providers.toml', DATA);
const GITLEAKS_TOML = new URL('gitleaks.toml', DATA);
const PROVIDERS_JSON = new URL('providers.json', DATA);
const GITLEAKS_JSON = new URL('gitleaks.json', DATA);

/** Indentation for the generated JSON, so diffs of the catalog stay readable. */
const JSON_INDENT = 2;

/** The repo's formatter, run on the output so `pnpm check` agrees with what this script writes. */
const OXFMT = new URL('../node_modules/.bin/oxfmt', import.meta.url);

/** Where the vendored Gitleaks rules came from, recorded in the generated file. */
const GITLEAKS_SOURCE =
  'https://github.com/gitleaks/gitleaks, config/gitleaks.toml at commit 5f6ec56cfa6f8c67648d863582c7ae2f206d5c1c (2026-10-23)';

const GITLEAKS_LICENSE = `MIT License

Copyright (c) 2019 Zachary Rice

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

type Toml = Record<string, unknown>;

function isTable(value: unknown): value is Toml {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asTable(value: unknown): Toml {
  if (!isTable(value)) throw new Error('expected a table');
  return value;
}

function asTables(value: unknown): Toml[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error('expected an array of tables');
  return value.map(asTable);
}

function str(table: Toml, key: string): string | undefined {
  const value = table[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new Error(`${key} must be a string`);
  return value;
}

function strs(table: Toml, key: string): string[] {
  const value = table[key];
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(`${key} must be a list of strings`);
  const out = value.filter((v): v is string => typeof v === 'string');
  if (out.length !== value.length) throw new Error(`${key} must be a list of strings`);
  return out;
}

/** Drops absent keys, so the JSON holds only what the TOML says. */
function compact(value: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined));
}

function buildProviders(): unknown {
  const toml = asTable(parse(readFileSync(PROVIDERS_TOML, 'utf8')));
  const providers = asTables(toml.provider).map((p) =>
    compact({
      id: str(p, 'id'),
      name: str(p, 'name'),
      aliases: strs(p, 'aliases'),
      console: str(p, 'console'),
      docs: str(p, 'docs'),
      credentials: asTables(p.credential).map((c) =>
        compact({
          id: str(c, 'id'),
          label: str(c, 'label'),
          shape: str(c, 'shape'),
          env: strs(c, 'env'),
          prefixes: strs(c, 'prefixes'),
          gitleaks: strs(c, 'gitleaks'),
          regex: str(c, 'regex'),
          expires: str(c, 'expires'),
          rotateUrl: str(c, 'rotate_url'),
          public: c.public === true ? true : undefined,
          fieldEnv: c.fields === undefined ? undefined : asTable(c.fields),
          environmentByPrefix:
            c.environment_by_prefix === undefined ? undefined : asTable(c.environment_by_prefix),
        }),
      ),
    }),
  );
  return {
    header: 'Generated by scripts/build-catalog.ts from src/core/data/providers.toml. Do not edit.',
    providers,
  };
}

/** A translated pattern: JavaScript source and flags. */
interface Translated {
  source: string;
  flags: string;
}

const POSIX_CLASSES: Record<string, string> = {
  alnum: 'a-zA-Z0-9',
  alpha: 'a-zA-Z',
  digit: '0-9',
  lower: 'a-z',
  upper: 'A-Z',
  space: '\\s',
  xdigit: '0-9a-fA-F',
  word: '\\w',
  punct: '!-\\/:-@\\[-`{-~',
};

const LOWER_A = 0x61;
const LOWER_Z = 0x7a;
const UPPER_A = 0x41;
const UPPER_Z = 0x5a;

/** Characters that need a backslash inside a JavaScript character class. */
function classChar(code: number): string {
  const ch = String.fromCodePoint(code);
  return /[\\\]^-]/.test(ch) ? `\\${ch}` : ch;
}

/** The other-case ranges a range needs so it matches without case (`a-f` gains `A-F`). */
function foldRange(lo: number, hi: number): string {
  let out = '';
  const add = (from: number, to: number, base: number, otherBase: number) => {
    const a = Math.max(lo, from);
    const b = Math.min(hi, to);
    if (a > b) return;
    const x = a - base + otherBase;
    const y = b - base + otherBase;
    out += x === y ? classChar(x) : `${classChar(x)}-${classChar(y)}`;
  };
  add(LOWER_A, LOWER_Z, LOWER_A, UPPER_A);
  add(UPPER_A, UPPER_Z, UPPER_A, LOWER_A);
  return out;
}

class Untranslatable extends Error {}

/**
 * Translates a Go RE2 pattern to a JavaScript one with the same meaning on the inputs Keys gives
 * it (single values and short `NAME=value` lines):
 *
 * - a leading `(?i)` with no `(?-i` anywhere becomes the `i` flag;
 * - any other case-insensitive part (`(?i)` mid-pattern, `(?i:…)`) is case-folded by hand, since
 *   regex modifiers aren't in every browser Keys supports yet;
 * - `(?-i:…)` and `(?s:…)` become plain groups, with `.` inside `(?s:…)` written as `[\s\S]`;
 * - `(?P<name>` becomes `(?<name>`, `\z` becomes `$` and `\A` becomes `^` (no `m` flag);
 * - POSIX classes (`[[:alnum:]]`) are spelled out.
 *
 * Anything else RE2-only (`\Q…\E`, `\pN`, `\C`, other flags) throws `Untranslatable`.
 */
function translateRe2(pattern: string): Translated {
  let flags = '';
  let body = pattern;
  if (body.startsWith('(?i)') && !body.includes('(?-i')) {
    flags = 'i';
    body = body.slice('(?i)'.length);
  }
  const globalFold = flags.includes('i');

  /** Each open group's state: whether case folding and dot-all apply inside it. */
  const stack: { fold: boolean; dotAll: boolean }[] = [];
  let fold = globalFold;
  let dotAll = false;
  let out = '';
  let i = 0;

  const foldChar = (ch: string): string => {
    if (!fold || globalFold) return ch;
    const lower = ch.toLowerCase();
    const upper = ch.toUpperCase();
    return lower === upper ? ch : `[${lower}${upper}]`;
  };

  while (i < body.length) {
    const ch = body[i]!;
    if (ch === '\\') {
      const next = body[i + 1];
      if (next === undefined) throw new Untranslatable('trailing backslash');
      if (next === 'z') {
        out += '$';
      } else if (next === 'A') {
        out += '^';
      } else if ('QECpP'.includes(next)) {
        throw new Untranslatable(`\\${next} has no JavaScript equivalent`);
      } else if (next === 'x' && body[i + 2] === '{') {
        throw new Untranslatable('\\x{…} needs the u flag');
      } else if (/[a-zA-Z]/.test(next) || /\d/.test(next)) {
        out += `\\${next}`;
      } else {
        out += `\\${next}`;
      }
      i += 2;
      continue;
    }
    if (ch === '[') {
      const { text, end } = translateClass(body, i, fold && !globalFold);
      out += text;
      i = end;
      continue;
    }
    if (ch === '(') {
      if (body.startsWith('(?P<', i)) {
        stack.push({ fold, dotAll });
        out += '(?<';
        i += '(?P<'.length;
        continue;
      }
      const flagGroup = /^\(\?([a-zA-Z]*)(?:-([a-zA-Z]*))?([:)])/.exec(body.slice(i));
      if (
        flagGroup &&
        body[i + 1] === '?' &&
        !body.startsWith('(?:', i) &&
        !body.startsWith('(?=', i) &&
        !body.startsWith('(?!', i)
      ) {
        const [whole, on = '', off = '', end] = flagGroup;
        let nextFold: boolean = fold;
        let nextDotAll: boolean = dotAll;
        for (const f of on) {
          if (f === 'i') nextFold = true;
          else if (f === 's') nextDotAll = true;
          else throw new Untranslatable(`flag ${f}`);
        }
        for (const f of off) {
          if (f === 'i') nextFold = false;
          else if (f === 's') nextDotAll = false;
          else throw new Untranslatable(`flag -${f}`);
        }
        if (!nextFold && globalFold)
          throw new Untranslatable('(?-i) inside a case-insensitive pattern');
        if (end === ')') {
          fold = nextFold;
          dotAll = nextDotAll;
        } else {
          stack.push({ fold, dotAll });
          fold = nextFold;
          dotAll = nextDotAll;
          out += '(?:';
        }
        i += whole.length;
        continue;
      }
      stack.push({ fold, dotAll });
      out += '(';
      i += 1;
      continue;
    }
    if (ch === ')') {
      const outer = stack.pop();
      if (!outer) throw new Untranslatable('unbalanced )');
      fold = outer.fold;
      dotAll = outer.dotAll;
      out += ')';
      i += 1;
      continue;
    }
    if (ch === '.') {
      out += dotAll ? '[\\s\\S]' : '.';
      i += 1;
      continue;
    }
    if (ch === '{') {
      const quantifier = /^\{(\d*)(,?)(\d*)\}/.exec(body.slice(i));
      if (quantifier) {
        out += quantifier[0];
        i += quantifier[0].length;
        continue;
      }
      out += '\\{';
      i += 1;
      continue;
    }
    out += foldChar(ch);
    i += 1;
  }
  return { source: out, flags };
}

/** Translates the character class starting at `start` (`[`), folding case when asked. */
function translateClass(body: string, start: number, fold: boolean): { text: string; end: number } {
  let i = start + 1;
  let out = '[';
  if (body[i] === '^') {
    out += '^';
    i += 1;
  }
  let extra = '';
  let first = true;
  /** The previous literal's code point, for ranges; undefined after an escape class like `\w`. */
  const literal = (): { code: number; next: number } | undefined => {
    const ch = body[i];
    if (ch === undefined) throw new Untranslatable('unterminated class');
    if (ch === '\\') {
      const next = body[i + 1];
      if (next === undefined) throw new Untranslatable('unterminated class');
      if (next === 'x' && /^[0-9a-fA-F]{2}/.test(body.slice(i + 2))) {
        return { code: Number.parseInt(body.slice(i + 2, i + 4), 16), next: i + 4 };
      }
      if (/[a-zA-Z0-9]/.test(next)) {
        const simple: Record<string, number> = { n: 0x0a, r: 0x0d, t: 0x09, f: 0x0c, v: 0x0b };
        const code = simple[next];
        return code === undefined ? undefined : { code, next: i + 2 };
      }
      return { code: next.codePointAt(0)!, next: i + 2 };
    }
    return { code: ch.codePointAt(0)!, next: i + 1 };
  };
  while (i < body.length) {
    const ch = body[i]!;
    if (ch === ']' && !first) {
      return { text: `${out}${extra}]`, end: i + 1 };
    }
    first = false;
    if (body.startsWith('[:', i)) {
      const end = body.indexOf(':]', i);
      const name = body.slice(i + 2, end);
      const expansion = POSIX_CLASSES[name];
      if (end < 0 || expansion === undefined) throw new Untranslatable(`POSIX class ${name}`);
      out += expansion;
      i = end + 2;
      continue;
    }
    if (ch === '[') {
      out += '\\[';
      i += 1;
      continue;
    }
    const lo = literal();
    if (lo === undefined) {
      out += body.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (body[lo.next] === '-' && body[lo.next + 1] !== ']' && body[lo.next + 1] !== undefined) {
      i = lo.next + 1;
      const hi = literal();
      if (hi === undefined) throw new Untranslatable('range to a class escape');
      out += `${classChar(lo.code)}-${classChar(hi.code)}`;
      if (fold) extra += foldRange(lo.code, hi.code);
      i = hi.next;
      continue;
    }
    out += classChar(lo.code);
    if (fold) extra += foldRange(lo.code, lo.code);
    i = lo.next;
  }
  throw new Untranslatable('unterminated class');
}

interface GitleaksJson {
  header: string;
  dropped: { id: string; reason: string }[];
  rules: unknown[];
}

function buildGitleaks(): GitleaksJson {
  const toml = asTable(parse(readFileSync(GITLEAKS_TOML, 'utf8')));
  const rules: unknown[] = [];
  const dropped: { id: string; reason: string }[] = [];
  for (const rule of asTables(toml.rules)) {
    const id = str(rule, 'id');
    const regex = str(rule, 'regex');
    if (id === undefined) continue;
    if (regex === undefined) {
      dropped.push({ id, reason: 'matches file paths only, with no regex' });
      continue;
    }
    try {
      const { source, flags } = translateRe2(regex);
      new RegExp(source, flags).test('');
      const secretGroup = rule.secretGroup;
      rules.push(
        compact({
          id,
          regex: source,
          flags: flags || undefined,
          secretGroup: typeof secretGroup === 'number' ? secretGroup : undefined,
          keywords: strs(rule, 'keywords').map((k) => k.toLowerCase()),
        }),
      );
    } catch (error) {
      dropped.push({ id, reason: error instanceof Error ? error.message : String(error) });
    }
  }
  return {
    header: `Generated by scripts/build-catalog.ts from src/core/data/gitleaks.toml. Do not edit. Rules from Gitleaks (${GITLEAKS_SOURCE}), regexes translated from Go RE2 to JavaScript, allowlists and entropy left out. Used under the MIT License:\n\n${GITLEAKS_LICENSE}`,
    dropped,
    rules,
  };
}

function write(url: URL, value: unknown): void {
  writeFileSync(url, `${JSON.stringify(value, null, JSON_INDENT)}\n`);
  process.stdout.write(`wrote ${fileURLToPath(url)}\n`);
}

write(PROVIDERS_JSON, buildProviders());
const gitleaks = buildGitleaks();
write(GITLEAKS_JSON, gitleaks);
process.stdout.write(
  `gitleaks: ${gitleaks.rules.length} rules, ${gitleaks.dropped.length} dropped\n`,
);
for (const d of gitleaks.dropped) process.stdout.write(`  dropped ${d.id}: ${d.reason}\n`);
execFileSync(fileURLToPath(OXFMT), [fileURLToPath(PROVIDERS_JSON), fileURLToPath(GITLEAKS_JSON)], {
  stdio: 'inherit',
});
