import { createRemoteJWKSet, jwtVerify } from 'jose';

/**
 * Checks the Cloudflare Access token on a request. Access sits in front of the
 * whole hostname, so a request without a valid token never reached us through
 * Access (for example a misconfigured route); it's refused, not trusted.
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

/** Whether the request carries a valid Access token for this application. */
export async function hasAccess(request: Request, env: AccessConfig): Promise<boolean> {
  if (env.DEV_SKIP_ACCESS === '1') return true;
  if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) return false;
  const token = request.headers.get('cf-access-jwt-assertion');
  if (!token) return false;
  try {
    await jwtVerify(token, jwks(env.ACCESS_TEAM_DOMAIN), {
      issuer: `https://${env.ACCESS_TEAM_DOMAIN}`,
      audience: env.ACCESS_AUD,
    });
    return true;
  } catch {
    return false;
  }
}
