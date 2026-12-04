/**
 * Gitleaks' rules (MIT; notice in `src/core/data/gitleaks.json`), translated from Go RE2 to
 * JavaScript at build time by `scripts/build-catalog.ts`. Only rules the provider catalog
 * references are used, and only to suggest a provider: allowlists and entropy are left out.
 */
import data from '../data/gitleaks.json';

interface RawRule {
  id: string;
  regex: string;
  flags?: string;
  secretGroup?: number;
  keywords: string[];
}

interface Rule extends RawRule {
  /** Compiled on first use: most rules are skipped by their keywords and never need it. */
  compiled?: RegExp | null;
}

const RAW_RULES: readonly RawRule[] = data.rules;
const RULES = new Map<string, Rule>(RAW_RULES.map((r) => [r.id, { ...r }]));

/** Every rule id in the generated file, for the catalog test. */
export function gitleaksRuleIds(): string[] {
  return [...RULES.keys()];
}

/** Rule ids dropped at build time because their regex couldn't be translated. */
export const DROPPED_RULES: readonly { id: string; reason: string }[] = data.dropped;

function compiled(rule: Rule): RegExp | null {
  if (rule.compiled === undefined) {
    try {
      rule.compiled = new RegExp(rule.regex, rule.flags ?? '');
    } catch {
      rule.compiled = null;
    }
  }
  return rule.compiled;
}

/**
 * Whether a rule matches the whole value. Rules that expect a keyword before the value also get
 * `NAME=value` and `NAME: "value"`, the context Gitleaks would see in a config file.
 */
export function gitleaksMatches(ruleId: string, value: string, stem: string): boolean {
  const rule = RULES.get(ruleId);
  if (!rule) return false;
  const regex = compiled(rule);
  if (!regex) return false;
  for (const context of [value, `${stem}=${value}`, `${stem}: "${value}"`]) {
    const lower = context.toLowerCase();
    if (rule.keywords.length && !rule.keywords.some((k) => lower.includes(k))) continue;
    const caps: RegExpExecArray | null = regex.exec(context);
    if (!caps) continue;
    const group = rule.secretGroup ?? (caps.length > 1 ? 1 : 0);
    if (caps[group]?.trim() === value) return true;
  }
  return false;
}
