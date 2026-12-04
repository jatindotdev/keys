import type { DotenvEntry } from '@/core/env';

import type { ExitCode } from './errors';
import type { SetRequest, Summary } from './vault-ops';

/**
 * Requests to the session agent over its unix socket: one JSON line each way per
 * connection. The socket is in the 0700 CLI folder and is itself 0600, so only
 * Jatin's own processes reach it, the same reach a running `keys` has anyway.
 */
export type AgentRequest =
  | { op: 'status' }
  | { op: 'list'; query?: string }
  | { op: 'get'; name: string; field?: string; env?: string }
  | { op: 'copy'; name: string; field?: string; env?: string }
  | { op: 'env'; tag: string; env?: string }
  | ({ op: 'set' } & SetRequest)
  | { op: 'lock' };

export interface AgentStatus {
  version?: number;
  savedAt?: string;
  /** Milliseconds until the agent locks, unless used again. */
  locksInMs: number;
  /** Reads come from the cached copy: the server couldn't be reached or refused. */
  syncError?: string;
}

export type AgentResult =
  | { op: 'status'; status: AgentStatus }
  | { op: 'list'; items: Summary[] }
  | { op: 'get'; field: string; value: string }
  | { op: 'copy'; field: string; clearAfterSeconds: number }
  | { op: 'env'; entries: DotenvEntry[]; warnings: string[]; count: number }
  | { op: 'set'; created: boolean; field: string }
  | { op: 'lock' };

export type AgentResponse =
  | { ok: true; result: AgentResult; syncError?: string }
  | { ok: false; message: string; code: ExitCode };

const OPS: ReadonlySet<string> = new Set(['status', 'list', 'get', 'copy', 'env', 'set', 'lock']);

/** A shape check: requests come only from the CLI itself, through the private socket. */
export function isAgentRequest(value: unknown): value is AgentRequest {
  return (
    typeof value === 'object' &&
    value !== null &&
    'op' in value &&
    typeof value.op === 'string' &&
    OPS.has(value.op)
  );
}

export function isAgentResponse(value: unknown): value is AgentResponse {
  return (
    typeof value === 'object' && value !== null && 'ok' in value && typeof value.ok === 'boolean'
  );
}
