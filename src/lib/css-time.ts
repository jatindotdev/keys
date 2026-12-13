const MS_PER_SECOND = 1000;

/**
 * A CSS time token on the root element, in milliseconds. It reads `ms` and `s`:
 * the production build rewrites `30000ms` as `30s`.
 */
export function cssTimeMs(name: string): number {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return Number.parseFloat(value) * (value.endsWith('ms') ? 1 : MS_PER_SECOND);
}
