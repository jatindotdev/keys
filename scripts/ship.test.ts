import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  hideBindingValues,
  missingFromDryRun,
  parseBindings,
  parseCustomDomains,
  parseVersionId,
  readDeployedCommit,
  readLocalConfig,
  ShipStop,
} from './ship.ts';

/** `wrangler deploy --dry-run` output (wrangler 4.171), with fake values. */
const DEPLOY_DRY_RUN = `
 ⛅️ wrangler 4.171.0
───────────────────
Using redirected Wrangler configuration.
 - Configuration being used: "dist/keys/wrangler.json"
Total Upload: 103.01 KiB / gzip: 29.01 KiB
Your Worker has access to the following bindings:
Binding                                                                  Resource
env.VAULT (test-vault)                                                   R2 Bucket
env.ASSETS                                                               Assets
env.ACCESS_TEAM_DOMAIN ("https://example.cloudflareaccess.com")          Environment Variable
env.ACCESS_AUD ("0000aaaa1111bbbb2222cccc3333dddd4444eeee5555ffff6666aaaa7777bbbb")              Environment Variable

--dry-run: exiting now.
`;

/** The same with the generic config: no Access vars. */
const GENERIC_DRY_RUN = `
Your Worker has access to the following bindings:
Binding                     Resource
env.VAULT (keys-vault)      R2 Bucket
env.ASSETS                  Assets

--dry-run: exiting now.
`;

/** `wrangler triggers deploy --dry-run` output, with a fake domain and colour codes. */
const TRIGGERS_DRY_RUN = `
\u001B[33m▲ \u001B[43;33m[\u001B[43;30mWARNING\u001B[43;33m]\u001B[0m \u001B[1m\`wrangler triggers deploy\` is an experimental command.\u001B[0m

Using redirected Wrangler configuration.
 - Configuration being used: "dist/keys/wrangler.json"
--dry-run: no changes will be made. Would deploy keys triggers:
  keys.example.com (custom domain)
`;

/** `wrangler deploy` output, with a fake version id. */
const DEPLOY = `
Uploaded keys (3.12 sec)
Deployed keys triggers (0.84 sec)
  keys.example.com (custom domain)
Current Version ID: 01234567-89ab-cdef-0123-456789abcdef
`;

function tempFile(name: string, contents?: string): string {
  const path = join(mkdtempSync(join(tmpdir(), 'keys-ship-')), name);
  if (contents !== undefined) writeFileSync(path, contents);
  return path;
}

describe('readLocalConfig', () => {
  it('stops when deploy.local.json is missing', () => {
    const path = tempFile('deploy.local.json');
    expect(() => readLocalConfig(path)).toThrow(ShipStop);
    expect(() => readLocalConfig(path)).toThrow(/deploy\.local\.json is missing/);
  });

  it('stops on a file that is not one JSON object', () => {
    expect(() => readLocalConfig(tempFile('a.json', '{'))).toThrow(/not valid JSON/);
    expect(() => readLocalConfig(tempFile('b.json', '[]'))).toThrow(/one JSON object/);
  });

  it('says which values are set, without their values', () => {
    const path = tempFile(
      'deploy.local.json',
      JSON.stringify({
        account_id: 'fake-account',
        routes: [{ pattern: 'keys.example.com', custom_domain: true }],
        vars: { ACCESS_TEAM_DOMAIN: 'https://example.cloudflareaccess.com', ACCESS_AUD: '' },
      }),
    );
    expect(readLocalConfig(path)).toEqual({
      accountId: true,
      route: true,
      accessTeamDomain: true,
      accessAud: false,
    });
  });
});

describe('parseBindings', () => {
  it('finds the bucket and both Access vars', () => {
    expect(parseBindings(DEPLOY_DRY_RUN)).toEqual({
      bucket: 'test-vault',
      accessTeamDomain: true,
      accessAud: true,
    });
  });

  it('reports the Access vars missing in a generic build', () => {
    expect(parseBindings(GENERIC_DRY_RUN)).toEqual({
      bucket: 'keys-vault',
      accessTeamDomain: false,
      accessAud: false,
    });
  });

  it('treats an empty var as missing', () => {
    const output = DEPLOY_DRY_RUN.replace(/env\.ACCESS_AUD \("\w+"\)/, 'env.ACCESS_AUD ("")');
    expect(parseBindings(output).accessAud).toBe(false);
  });
});

describe('parseCustomDomains', () => {
  it('reads the custom domain', () => {
    expect(parseCustomDomains(TRIGGERS_DRY_RUN)).toEqual(['keys.example.com']);
  });

  it('ignores routes that are not custom domains', () => {
    expect(parseCustomDomains('  example.com/* (zone name: example.com)\n')).toEqual([]);
  });
});

describe('missingFromDryRun', () => {
  it('is empty when everything is there', () => {
    const summary = { ...parseBindings(DEPLOY_DRY_RUN), customDomains: ['keys.example.com'] };
    expect(missingFromDryRun(summary)).toEqual([]);
  });

  it('lists what a generic build lacks', () => {
    const summary = { ...parseBindings(GENERIC_DRY_RUN), customDomains: [] };
    expect(missingFromDryRun(summary)).toEqual([
      'ACCESS_TEAM_DOMAIN',
      'ACCESS_AUD',
      'a custom domain',
    ]);
  });
});

describe('hideBindingValues', () => {
  it('removes every binding value', () => {
    const hidden = hideBindingValues(DEPLOY_DRY_RUN);
    expect(hidden).not.toContain('example.cloudflareaccess.com');
    expect(hidden).not.toContain('0000aaaa');
    expect(hidden).toContain('env.ACCESS_AUD (…)');
  });
});

describe('parseVersionId', () => {
  it('reads the deployed version id', () => {
    expect(parseVersionId(DEPLOY)).toBe('01234567-89ab-cdef-0123-456789abcdef');
  });

  it('is undefined when wrangler printed none', () => {
    expect(parseVersionId(GENERIC_DRY_RUN)).toBeUndefined();
  });
});

describe('readDeployedCommit', () => {
  it('reads a saved commit', () => {
    const commit = 'a'.repeat(40);
    expect(readDeployedCommit(tempFile('.deployed-commit', `${commit}\n`))).toBe(commit);
  });

  it('is undefined when the file is missing or holds no commit', () => {
    expect(readDeployedCommit(tempFile('.deployed-commit'))).toBeUndefined();
    expect(readDeployedCommit(tempFile('.deployed-commit', 'main\n'))).toBeUndefined();
  });
});
