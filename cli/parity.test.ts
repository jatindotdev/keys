import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { type Action, ACTIONS, CLI_NOT_ACTIONS } from '@/core/actions';

import { commandHelp } from './main';

/**
 * The web and the CLI stay level: every action is in `src/core/actions.ts` with both
 * sides, or a reason for one. The CLI side is read from `cli/main.ts`'s dispatch, the
 * web side from `@action <id>` markers in the web's source.
 */

const ROOT = fileURLToPath(new URL('..', import.meta.url));
/** Where the web's screens live; `src/core` is shared logic, not entry points. */
const WEB_DIRS = ['src/features', 'src/routes', 'src/ui'];
const MARKER = /@action ([a-z0-9][a-z0-9.-]*)/g;
const SOURCE_FILE = /\.(ts|tsx)$/;
const TEST_FILE = /\.test\.(ts|tsx)$/;

/** The words `main` switches on: `case 'ls':` and the like. */
function dispatchedCommands(mainSource: string): string[] {
  const start = mainSource.indexOf('export async function main(');
  const end = mainSource.indexOf('default:', start);
  if (start === -1 || end === -1) throw new Error('Couldn’t find main’s switch in cli/main.ts.');
  return [...mainSource.slice(start, end).matchAll(/case '([^']+)':/g)].map((m) => m[1] ?? '');
}

/** Every `@action` id in the web's source, with the files that hold it. */
function webMarkers(): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const dir of WEB_DIRS) {
    const files = readdirSync(join(ROOT, dir), { recursive: true, encoding: 'utf8' });
    for (const file of files) {
      if (!SOURCE_FILE.test(file) || TEST_FILE.test(file)) continue;
      const path = join(ROOT, dir, file);
      for (const match of readFileSync(path, 'utf8').matchAll(MARKER)) {
        const id = match[1] ?? '';
        found.set(id, [...(found.get(id) ?? []), relative(ROOT, path)]);
      }
    }
  }
  return found;
}

interface Sides {
  actions: readonly Action[];
  /** Words `cli/main.ts` dispatches. */
  dispatched: readonly string[];
  /** `@action` ids found in the web's source, with their files. */
  markers: ReadonlyMap<string, readonly string[]>;
  /** A command's help text, or undefined when it has none. */
  help: (command: string) => string | undefined;
  notActions: Readonly<Record<string, string>>;
}

/** Everything that's out of step, one line each; empty when the two sides match. */
function parityProblems(sides: Sides): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  const named = new Set<string>();
  for (const action of sides.actions) {
    if (ids.has(action.id)) problems.push(`${action.id}: listed twice in src/core/actions.ts.`);
    ids.add(action.id);
    const hasWeb = action.web !== undefined;
    const hasCli = (action.cli?.length ?? 0) > 0;
    if (!(hasWeb && hasCli) && !action.oneSided?.trim()) {
      const missing = hasWeb ? 'no CLI command' : hasCli ? 'no web entry point' : 'neither side';
      problems.push(`${action.id}: has ${missing}. Build it, or give a oneSided reason.`);
    }
    if (hasWeb && hasCli && action.oneSided) {
      problems.push(`${action.id}: has both sides, so drop its oneSided reason.`);
    }
    if (hasWeb && !sides.markers.has(action.id)) {
      problems.push(`${action.id}: no "@action ${action.id}" marker in the web's source.`);
    }
    for (const entry of action.cli ?? []) {
      const [command = '', ...flags] = entry.split(/\s+/);
      named.add(command);
      if (!sides.dispatched.includes(command)) {
        problems.push(`${action.id}: keys ${command} isn’t a command in cli/main.ts.`);
        continue;
      }
      const help = sides.help(command) ?? '';
      for (const flag of flags.filter((f) => f.startsWith('-'))) {
        if (!help.includes(flag)) {
          problems.push(`${action.id}: keys ${command} --help doesn’t mention ${flag}.`);
        }
      }
    }
  }
  for (const command of sides.dispatched) {
    if (!named.has(command) && !(command in sides.notActions)) {
      problems.push(`keys ${command}: not in src/core/actions.ts. Add a row for it.`);
    }
  }
  for (const [id, files] of sides.markers) {
    const action = sides.actions.find((a) => a.id === id);
    if (!action) problems.push(`@action ${id} (${files.join(', ')}): not in src/core/actions.ts.`);
    else if (action.web === undefined) {
      problems.push(`@action ${id} (${files.join(', ')}): its row has no web side.`);
    }
  }
  return problems;
}

function realSides(): Sides {
  return {
    actions: ACTIONS,
    dispatched: dispatchedCommands(readFileSync(join(ROOT, 'cli/main.ts'), 'utf8')),
    markers: webMarkers(),
    help: commandHelp,
    notActions: CLI_NOT_ACTIONS,
  };
}

describe('web and CLI parity', () => {
  it('every action has both sides or a reason, and both sides list the same actions', () => {
    expect(parityProblems(realSides())).toEqual([]);
  });

  it('reads the dispatch: every documented command is found', () => {
    const { dispatched } = realSides();
    for (const command of ['ls', 'new', 'attach', 'logout', 'update', '--version']) {
      expect(dispatched).toContain(command);
    }
  });

  it('catches a CLI command, a web action and a one-sided row that aren’t accounted for', () => {
    const real = realSides();
    const before = new Set(parityProblems(real));
    const markers = new Map(real.markers);
    markers.set('fake.web-only', ['src/features/fake.tsx']);
    const problems = parityProblems({
      ...real,
      dispatched: [...real.dispatched, 'fake-command'],
      markers,
      actions: [...real.actions, { id: 'fake.half', label: 'Half', web: 'editor' }],
    }).filter((p) => !before.has(p));
    expect(problems).toEqual([
      'fake.half: has no CLI command. Build it, or give a oneSided reason.',
      'fake.half: no "@action fake.half" marker in the web\'s source.',
      'keys fake-command: not in src/core/actions.ts. Add a row for it.',
      '@action fake.web-only (src/features/fake.tsx): not in src/core/actions.ts.',
    ]);
  });

  it('catches a command or flag a row names that the CLI doesn’t have', () => {
    const real = realSides();
    const before = new Set(parityProblems(real));
    const problems = parityProblems({
      ...real,
      actions: [
        ...real.actions,
        { id: 'fake.cli', label: 'Fake', cli: ['nope', 'ls --nope'], oneSided: 'test' },
      ],
    }).filter((p) => !before.has(p));
    expect(problems).toEqual([
      'fake.cli: keys nope isn’t a command in cli/main.ts.',
      'fake.cli: keys ls --help doesn’t mention --nope.',
    ]);
  });
});
