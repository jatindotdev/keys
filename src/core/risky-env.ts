/**
 * Environment variables that change how programs load or run, rather than carry a
 * credential: which file a command name finds, code a runtime loads at start, the
 * program Git or a shell calls, or Keys' own settings. `keys run` and `keys env` leave
 * them out unless `--allow-env NAME` asks for one, so a stored name (say, from an
 * imported `.env`) can't quietly change what a command does.
 *
 * This is a guard against mistakes, not a sandbox: a command still gets every other
 * value it was given.
 */

const RISKY_NAMES: ReadonlySet<string> = new Set([
  // Shells and what they find.
  'PATH',
  'HOME',
  'SHELL',
  'IFS',
  'ENV',
  'BASH_ENV',
  'SHELLOPTS',
  'BASHOPTS',
  'PROMPT_COMMAND',
  'PS4',
  'ZDOTDIR',
  // Language runtimes.
  'NODE_OPTIONS',
  'NODE_PATH',
  'NODE_EXTRA_CA_CERTS',
  'NODE_TLS_REJECT_UNAUTHORIZED',
  'PYTHONPATH',
  'PYTHONSTARTUP',
  'PYTHONHOME',
  'PERL5LIB',
  'PERL5OPT',
  'RUBYLIB',
  'RUBYOPT',
  'JAVA_TOOL_OPTIONS',
  '_JAVA_OPTIONS',
  'JDK_JAVA_OPTIONS',
  'CLASSPATH',
  // Git, by exact name: `GIT_TOKEN` and the like are ordinary secrets.
  'GIT_SSH',
  'GIT_SSH_COMMAND',
  'GIT_ASKPASS',
  'GIT_EXEC_PATH',
  'GIT_EDITOR',
  'GIT_PAGER',
  'GIT_EXTERNAL_DIFF',
  'GIT_PROXY_COMMAND',
  'GIT_TEMPLATE_DIR',
  // Programs other programs start.
  'EDITOR',
  'VISUAL',
  'PAGER',
  'SSH_ASKPASS',
  // Which certificates are trusted.
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  // What `keys` itself reads to tell it runs inside a coding agent.
  'CLAUDECODE',
  'CLAUDE_CODE_ENTRYPOINT',
]);

/** The dynamic linker, exported shell functions, Git's configuration, and Keys' own settings. */
const RISKY_PREFIXES: readonly string[] = ['LD_', 'DYLD_', 'BASH_FUNC_', 'GIT_CONFIG_', 'KEYS_'];

/** Whether a variable changes how programs load or run. Names are case-sensitive, as on macOS. */
export function isRiskyEnvName(name: string): boolean {
  return RISKY_NAMES.has(name) || RISKY_PREFIXES.some((prefix) => name.startsWith(prefix));
}
