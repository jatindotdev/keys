import { TOTP, URI } from 'otpauth';

/** One-time codes from a stored seed: a base32 secret or an `otpauth://totp/` URI. */

const MS_PER_SECOND = 1000;

/** The seed's generator, or undefined when it can't be read. */
export function parseTotp(seed: string): TOTP | undefined {
  try {
    if (seed.startsWith('otpauth://')) {
      const parsed = URI.parse(seed);
      return parsed instanceof TOTP ? parsed : undefined;
    }
    return new TOTP({ secret: seed.replace(/\s+/g, '') });
  } catch {
    return undefined;
  }
}

/** The code at `now` and the whole seconds until it changes (at least 1). */
export function totpAt(totp: TOTP, now: number): { code: string; secondsLeft: number } {
  const periodMs = totp.period * MS_PER_SECOND;
  return {
    code: totp.generate({ timestamp: now }),
    secondsLeft: Math.ceil((periodMs - (now % periodMs)) / MS_PER_SECOND),
  };
}
