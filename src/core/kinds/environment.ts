/**
 * The fixed set of environments a credential can belong to (Arca's `docs/kinds.md`,
 * "Environment"). A fixed set, rather than free text, lets a later grant leave Production out and
 * mean it exactly. Typed and imported text is lenient (`prod`, `live`); stored values are ids.
 */
import { ENVIRONMENTS, type Environment } from '../model';

export const ENVIRONMENT_LABELS: Readonly<Record<Environment, string>> = {
  production: 'Production',
  staging: 'Staging',
  development: 'Development',
  test: 'Test',
};

/** Other spellings people type, each meaning one environment. `qa` is where tests run. */
const ALIASES: Readonly<Record<Environment, readonly string[]>> = {
  production: ['prod', 'prd', 'live'],
  staging: ['stage', 'stg'],
  development: ['dev', 'develop'],
  test: ['testing', 'qa'],
};

/** An id, label or alias, ignoring case and surrounding space; undefined for anything else. */
export function recognizeEnvironment(input: string): Environment | undefined {
  const wanted = input.trim().toLowerCase();
  return ENVIRONMENTS.find((e) => e === wanted || ALIASES[e].includes(wanted));
}

/** As `recognizeEnvironment`, with the sentence to show when the input isn't one. */
export function parseEnvironment(
  input: string,
): { ok: true; environment: Environment } | { ok: false; message: string } {
  const environment = recognizeEnvironment(input);
  if (environment) return { ok: true, environment };
  return {
    ok: false,
    message: `${input.trim()} isn’t an environment. Use production, staging, development or test.`,
  };
}
