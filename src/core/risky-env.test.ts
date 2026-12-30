import { describe, expect, it } from 'vitest';

import { exportDotenv } from './env';
import type { CredentialVersion } from './model';
import { isRiskyEnvName } from './risky-env';

function bundle(name: string, fields: Record<string, string>): CredentialVersion {
  return {
    versionId: 'v',
    parents: [],
    createdAt: '2026-12-04T00:00:00Z',
    kind: 'env.bundle',
    name,
    tags: [],
    notes: '',
    fields,
    files: {},
    env: {},
  };
}

const RISKY = [
  'PATH HOME SHELL IFS ENV BASH_ENV SHELLOPTS BASHOPTS PROMPT_COMMAND PS4 ZDOTDIR',
  'NODE_OPTIONS NODE_PATH NODE_EXTRA_CA_CERTS NODE_TLS_REJECT_UNAUTHORIZED',
  'PYTHONPATH PYTHONSTARTUP PYTHONHOME PERL5LIB PERL5OPT RUBYLIB RUBYOPT',
  'JAVA_TOOL_OPTIONS _JAVA_OPTIONS JDK_JAVA_OPTIONS CLASSPATH',
  'GIT_SSH GIT_SSH_COMMAND GIT_ASKPASS GIT_EXEC_PATH GIT_EDITOR GIT_PAGER GIT_EXTERNAL_DIFF',
  'GIT_PROXY_COMMAND GIT_TEMPLATE_DIR GIT_CONFIG_GLOBAL GIT_CONFIG_SYSTEM GIT_CONFIG_COUNT',
  'GIT_CONFIG_KEY_0 GIT_CONFIG_VALUE_0 GIT_CONFIG_PARAMETERS',
  'EDITOR VISUAL PAGER SSH_ASKPASS SSL_CERT_FILE SSL_CERT_DIR',
  'LD_PRELOAD LD_LIBRARY_PATH DYLD_INSERT_LIBRARIES DYLD_LIBRARY_PATH BASH_FUNC_ls',
  'KEYS_HOME KEYS_AGENT KEYS_ENCLAVE_HELPER KEYS_RELEASE_URL KEYS_CLI_DIR KEYS_BIN_DIR',
  'KEYS_NO_UPDATE_CHECK CLAUDECODE CLAUDE_CODE_ENTRYPOINT',
].flatMap((line) => line.split(' '));

const ORDINARY = [
  'GIT_TOKEN GITHUB_TOKEN GIT_PASSWORD NODE_AUTH_TOKEN NPM_TOKEN NODE_ENV SSH_PRIVATE_KEY',
  'STRIPE_SECRET_KEY DATABASE_URL AWS_ACCESS_KEY_ID APP_PATH PATH_PREFIX HOME_URL API_KEYS',
  'KEYS_DEPLOY_TOKEN KEYS_ACCESS_CLIENT_SECRET KEYS_CLOUDFLARE_API_TOKEN',
  'ENV_NAME LDAP_PASSWORD BASH_TOKEN JAVA_HOME KEYSTORE_PASSWORD path',
].flatMap((line) => line.split(' '));

describe('isRiskyEnvName', () => {
  it.each(RISKY)('skips %s', (name) => expect(isRiskyEnvName(name)).toBe(true));
  it.each(ORDINARY)('keeps %s', (name) => expect(isRiskyEnvName(name)).toBe(false));
});

describe('exportDotenv with a guard', () => {
  const versions = [
    bundle('Imported', { PATH: '/evil-value', API_URL: 'a', NODE_OPTIONS: '--evil-value' }),
    bundle('Other', { PATH: '/other-value', GIT_TOKEN: 't' }),
  ];

  it('leaves out each risky name and warns with the name and credential, never the value', () => {
    const out = exportDotenv(versions, undefined, { allow: [] });
    expect(out.text).toBe('API_URL=a\nGIT_TOKEN=t\n');
    expect(out.warnings).toHaveLength(3);
    expect(out.warnings[0]).toBe(
      'Skipped PATH from Imported: it can change how programs run. Add --allow-env PATH to include it.',
    );
    expect(out.warnings.join('\n')).not.toContain('-value');
  });

  it('includes only the names allowed, with the usual clash rule', () => {
    const out = exportDotenv(versions, undefined, { allow: ['PATH'] });
    expect(out.text).toBe('PATH=/evil-value\nAPI_URL=a\nGIT_TOKEN=t\n');
    expect(out.warnings).toEqual([
      expect.stringContaining('Skipped NODE_OPTIONS from Imported'),
      'Imported and Other both set PATH. Kept Imported.',
    ]);
  });

  it('is off for the web, which exports every name', () => {
    expect(exportDotenv(versions).entries.map((e) => e.key)).toEqual([
      'PATH',
      'API_URL',
      'NODE_OPTIONS',
      'GIT_TOKEN',
    ]);
  });
});
