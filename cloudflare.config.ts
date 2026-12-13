import { bindings, defineConfig } from 'cf/config';

/**
 * The Keys Worker, generic: no account, domain or Access values. A gitignored
 * `deploy.local.json` adds a deployment's own (`vite.config.ts`, docs/deploy.md).
 */
export default defineConfig({
  worker: {
    name: 'keys',
    entrypoint: 'worker/index.ts',
    compatibilityDate: '2026-11-01',
    // Icon fetches go out over the public internet, even to hosts in this zone.
    compatibilityFlags: ['global_fetch_strictly_public'],
    // No invocation logs or traces: a request's URL or an outgoing fetch would name
    // the websites in the vault. The Worker's own errors are still logged.
    observability: {
      enabled: true,
      logs: { enabled: true, invocationLogs: false },
      traces: { enabled: false },
    },
    // Every request runs the Worker first, so nothing, not even index.html, is
    // served before the Cloudflare Access check passes.
    assets: {
      notFoundHandling: 'single-page-application',
      runWorkerFirst: true,
    },
    // The custom domain you add in the dashboard is the only way in, and Access
    // covers all of it; workers.dev and preview URLs would bypass Access, so both
    // stay off. With no domains here, a deploy leaves the custom domain alone.
    workersDev: false,
    previewUrls: false,
    env: {
      // Encrypted vault files only: Keys never sends plaintext.
      VAULT: bindings.r2({ name: 'keys-vault' }),
      ASSETS: bindings.assets(),
    },
    // ACCESS_TEAM_DOMAIN and ACCESS_AUD are set in the dashboard (docs/self-host.md).
    // A deploy keeps them. Without them the Worker refuses every request.
    unsafe: { metadata: { keep_bindings: ['plain_text', 'json'] } },
  },
});
