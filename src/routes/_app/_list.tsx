import { createFileRoute } from '@tanstack/react-router';

import { ENVIRONMENTS, type Environment } from '@/core/model';
import type { View } from '@/core/select';
import { ListLayout } from '@/features/list/list-layout';

const VIEWS: ReadonlySet<string> = new Set<View>(['expiring', 'rotation', 'conflicts', 'deleted']);
const ENVS: ReadonlySet<string> = new Set<Environment>(ENVIRONMENTS);

function isView(value: unknown): value is View {
  return typeof value === 'string' && VIEWS.has(value);
}

function isEnvironment(value: unknown): value is Environment {
  return typeof value === 'string' && ENVS.has(value);
}

/** Tag ids from the URL: a list, or one id on its own (a hand-typed link). */
function tagIds(value: unknown): string[] | undefined {
  const list = Array.isArray(value) ? value : [value];
  const ids = list.filter((x): x is string => typeof x === 'string' && x !== '');
  return ids.length > 0 ? [...new Set(ids)] : undefined;
}

export interface ListSearch {
  view?: View;
  /** Tag ids; the list shows credentials carrying all of them. */
  tags?: string[];
  env?: Environment;
  q?: string;
}

/** The list's filters live in the URL, so they survive a reload and the back button. */
export const Route = createFileRoute('/_app/_list')({
  validateSearch: (search: Record<string, unknown>): ListSearch => ({
    view: isView(search.view) ? search.view : undefined,
    tags: tagIds(search.tags),
    env: isEnvironment(search.env) ? search.env : undefined,
    q: typeof search.q === 'string' && search.q !== '' ? search.q : undefined,
  }),
  component: ListLayout,
});
