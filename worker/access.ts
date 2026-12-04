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
  /** Local development only (`.dev.vars`): there is no Access on localhost. */
  DEV_SKIP_ACCESS?: string;
}

/**
 * Who a request comes from. A person signed in through Access, or a service
 * token (the Keys CLI uses the studio's shared one). Both get the same access
 * (Jatin's decision, 2026-12-04); the split is kept for logs.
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
 * The caller of a request with a valid Access token for this application, or
 * undefined. `keys` replaces the team's published keys in tests.
 */
export async function accessCaller(
  request: Request,
  env: AccessConfig,
  keys?: JWTVerifyGetKey,
): Promise<Caller | undefined> {
  if (env.DEV_SKIP_ACCESS === '1') {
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
    });
    return callerFromClaims(payload);
  } catch {
    return undefined;
  }
}
