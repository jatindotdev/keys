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

export interface ListSearch {
  view?: View;
  project?: string;
  env?: Environment;
  q?: string;
}

/** The list's filters live in the URL, so they survive a reload and the back button. */
export const Route = createFileRoute('/_app/_list')({
  validateSearch: (search: Record<string, unknown>): ListSearch => ({
    view: isView(search.view) ? search.view : undefined,
    project: typeof search.project === 'string' ? search.project : undefined,
    env: isEnvironment(search.env) ? search.env : undefined,
    q: typeof search.q === 'string' && search.q !== '' ? search.q : undefined,
  }),
  component: ListLayout,
});
