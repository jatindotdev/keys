import type { DotenvEntry } from '@/core/env';

import { MORE_OPS, type MoreRequest, type MoreResult } from './agent-more';
import type { ExitCode } from './errors';
import type { ImportRequest, ImportResult } from './import';
import type { LockMode } from './lock';
import type {
  CredentialRef,
  Detail,
  Edit,
  EditResult,
  SetRequest,
  Summary,
  TagInfo,
} from './vault-ops';

/**
 * Requests to the session agent over its unix socket: one JSON line each way per
 * connection. The socket is in the 0700 CLI folder and is itself 0600, so only
 * the person's own processes reach it, the same reach a running `keys` has anyway.
 */
export type AgentRequest =
  | { op: 'status' }
  | { op: 'list'; query?: string }
  | { op: 'show'; ref: CredentialRef }
  /** `notes`: the credential's notes in place of a field. */
  | { op: 'get'; ref: CredentialRef; field?: string; notes?: true }
  | { op: 'copy'; ref: CredentialRef; field?: string; notes?: true }
  | { op: 'file'; ref: CredentialRef; file: string }
  /** `allow`: risky names to include all the same (`--allow-env`). */
  | { op: 'env'; tag: string; env?: string; allow?: string[] }
  | { op: 'tags' }
  | ({ op: 'set' } & SetRequest)
  | { op: 'edit'; edit: Edit }
  | ({ op: 'import' } & ImportRequest)
  /** The agent reads `path` (absolute) itself, so a large file never crosses the socket. */
  | { op: 'attach'; ref: CredentialRef; path: string; name: string }
  | { op: 'detach'; ref: CredentialRef; file: string }
  | { op: 'expiry-read'; ref: CredentialRef }
  | ({ op: 'new' } & NewRequest)
  | { op: 'lock' }
  | MoreRequest;

/**
 * `keys new`: with `from` (an absolute path) the file is recognised as the web's
 * Import does; else `value` is the kind's main secret, from stdin.
 */
export interface NewRequest {
  name: string;
  kind: string;
  from?: string;
  value?: string;
  tags: string[];
  env?: string;
  /** With `from`: what an Apple `.p8` key is for (an `ApplePurpose` id), as Import asks. */
  applePurpose?: string;
}

/**
 * A request as the client sends it: stamped with the client's build (`runningBuild`). An
 * agent from another build refuses it with `stale` before doing anything, since the two
 * may not agree on what a request means.
 */
export type StampedRequest = AgentRequest & { build?: string };

export interface AgentStatus {
  version?: number;
  savedAt?: string;
  /** Milliseconds until the agent locks (in idle mode, unless used again). Unset in manual mode. */
  locksInMs?: number;
  mode?: LockMode;
  /** Day mode: when the agent locks, epoch milliseconds. */
  locksAt?: number;
  /** The last read from the server failed, or its newest copy is damaged or went back. */
  syncError?: string;
}

export type AgentResult =
  | { op: 'status'; status: AgentStatus }
  | { op: 'list'; items: Summary[] }
  | { op: 'show'; detail: Detail }
  /** `secret`: the kind hides this field (unknown fields count as secret). */
  | { op: 'get'; field: string; value: string; secret: boolean }
  | { op: 'copy'; field: string; clearAfterSeconds: number }
  /** The file's bytes, base64, since the socket speaks JSON lines. */
  | { op: 'file'; name: string; base64: string }
  | { op: 'env'; entries: DotenvEntry[]; warnings: string[]; count: number }
  | { op: 'tags'; tags: TagInfo[] }
  | { op: 'set'; created: boolean; field: string }
  | ({ op: 'edit' } & EditResult)
  | ({ op: 'import' } & ImportResult)
  | { op: 'lock' }
  | MoreResult;

export type AgentResponse =
  | { ok: true; result: AgentResult }
  | {
      ok: false;
      message: string;
      code: ExitCode;
      /** The agent is from another build and did nothing. */
      stale?: true;
      /** The day ended before this request (the Mac slept past it): the agent is locking. */
      locked?: true;
    };

const OPS: ReadonlySet<string> = new Set([
  'status',
  'list',
  'show',
  'get',
  'copy',
  'file',
  'env',
  'tags',
  'set',
  'edit',
  'import',
  'attach',
  'detach',
  'expiry-read',
  'new',
  'lock',
  ...MORE_OPS,
]);

/** A shape check: requests come only from the CLI itself, through the private socket. */
export function isAgentRequest(value: unknown): value is StampedRequest {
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
