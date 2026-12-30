import { createRemoteJWKSet, type JWTPayload, type JWTVerifyGetKey, jwtVerify } from 'jose';

/**
 * Checks the Cloudflare Access token on a request and says who sent it. Access
 * sits in front of the whole hostname, so a request without a valid token never
 * reached us through Access (for example a misconfigured route); it's refused,
 * not trusted.
 */

const jwksByTeam = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

function jwks(teamDomain: string) {
  let set = jwksByTeam.get(teamDomain);
  if (!set) {
    set = createRemoteJWKSet(new URL(`https://${teamDomain}/cdn-cgi/access/certs`));
    jwksByTeam.set(teamDomain, set);
  }
  return set;
}

export interface AccessConfig {
  ACCESS_TEAM_DOMAIN: string;
  ACCESS_AUD: string;
  /**
   * Local development only (`.dev.vars`): there is no Access on localhost. Honoured
   * only when neither Access setting is set and the request went to `localhost` or
   * `127.0.0.1` (`DEV_HOSTS`).
   */
  DEV_SKIP_ACCESS?: string;
}

/** The only hostnames `DEV_SKIP_ACCESS` works on. */
export const DEV_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1']);

/** Logged once per Worker instance when `DEV_SKIP_ACCESS` is set but can't apply. */
export const DEV_SKIP_IGNORED =
  'DEV_SKIP_ACCESS is set but ignored: it works only on localhost with no Access settings. Remove it from this deployment.';

let warnedDevSkip = false;

/**
 * Whether this request may skip Access: `DEV_SKIP_ACCESS` is on, no Access setting
 * is set, and the request came to localhost. A deployment always sets both Access
 * settings, so the flag can never open it, whatever the request's `Host` says.
 */
export function skipsAccess(
  request: Request,
  env: AccessConfig,
  // oxlint-disable-next-line no-console -- the Worker's log is where a deployment's owner sees this
  warn: (message: string) => void = console.warn,
): boolean {
  if (env.DEV_SKIP_ACCESS !== '1') return false;
  const accessConfigured = Boolean(env.ACCESS_AUD || env.ACCESS_TEAM_DOMAIN);
  if (!accessConfigured && DEV_HOSTS.has(new URL(request.url).hostname)) return true;
  if (!warnedDevSkip) {
    warnedDevSkip = true;
    warn(DEV_SKIP_IGNORED);
  }
  return false;
}

/** Lets tests see the one warning again. */
export function resetDevSkipWarning() {
  warnedDevSkip = false;
}

/**
 * Who a request comes from. A person signed in through Access, or a service
 * token (the Keys CLI uses the studio's shared one). Both read and create objects;
 * only a person may delete one (`app.ts`).
 */
export type Caller = { kind: 'person'; email: string } | { kind: 'service'; clientId: string };

/** The caller `DEV_SKIP_ACCESS` stands in for a signed-in person. */
export const DEV_PERSON: Caller = { kind: 'person', email: 'dev@localhost' };

/**
 * Service tokens send this header to Access. Locally, with no Access, a request
 * carrying it counts as a service caller, so the CLI path can be tried end to end.
 */
const CLIENT_ID_HEADER = 'cf-access-client-id';

/**
 * The caller in a verified Access token. A person's token carries `email`; a
 * service token's has no email and names its client id in `common_name`.
 */
export function callerFromClaims(claims: JWTPayload): Caller | undefined {
  if (typeof claims.email === 'string' && claims.email !== '') {
    return { kind: 'person', email: claims.email };
  }
  if (typeof claims.common_name === 'string' && claims.common_name !== '') {
    return { kind: 'service', clientId: claims.common_name };
  }
  return undefined;
}

/**
 * The one algorithm Access signs with, and a claim every token must carry. `jwtVerify`
 * checks the signature, issuer, audience and expiry, but an absent expiry passes unless
 * it's required.
 */
const ACCESS_ALGORITHMS = ['RS256'];
const REQUIRED_CLAIMS = ['exp'];

/**
 * The caller of a request with a valid Access token for this application, or
 * undefined. `keys` replaces the team's published keys in tests.
 */
export async function accessCaller(
  request: Request,
  env: AccessConfig,
  keys?: JWTVerifyGetKey,
  warn?: (message: string) => void,
): Promise<Caller | undefined> {
  if (skipsAccess(request, env, warn)) {
    const clientId = request.headers.get(CLIENT_ID_HEADER);
    return clientId ? { kind: 'service', clientId } : DEV_PERSON;
  }
  if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) return undefined;
  const token = request.headers.get('cf-access-jwt-assertion');
  if (!token) return undefined;
  try {
    const { payload } = await jwtVerify(token, keys ?? jwks(env.ACCESS_TEAM_DOMAIN), {
      issuer: `https://${env.ACCESS_TEAM_DOMAIN}`,
      audience: env.ACCESS_AUD,
      algorithms: ACCESS_ALGORITHMS,
      requiredClaims: REQUIRED_CLAIMS,
    });
    return callerFromClaims(payload);
  } catch {
    return undefined;
  }
}
