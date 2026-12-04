import { describe, expect, it } from 'vitest';

import {
  answerQuestion,
  recognizeFiles,
  recognizeFilesReport,
  recognizeText,
  TAGS,
  type Candidate,
} from '.';
import {
  makeCertificate,
  makeJks,
  makeJwt,
  makePkcs12,
  makeSshCertificateLine,
  privateKeyPem,
} from '../expiry/test-fixtures';
import { providerCredential } from '../providers';

const enc = new TextEncoder();
const file = (name: string, text: string | Uint8Array) => ({
  name,
  bytes: typeof text === 'string' ? enc.encode(text) : text,
});
const SOON = new Date('2027-03-01T12:00:00Z');

/** A made-up OpenSSH private key block: only the header matters to recognition. */
const SSH_KEY =
  '-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQ==\n-----END OPENSSH PRIVATE KEY-----\n';

function only(candidates: Candidate[]): Candidate {
  expect(candidates).toHaveLength(1);
  return candidates[0]!;
}

describe('tags', () => {
  it('names catalog entries', () => {
    for (const [p, c] of Object.values(TAGS))
      expect(providerCredential(p, c), `${p}/${c}`).toBeDefined();
  });
});

describe('files', () => {
  it('recognises an Apple .p8 key and asks its purpose', async () => {
    const cert = await makeCertificate('x', SOON);
    let c = only(
      await recognizeFiles([file('keys/AuthKey_ABCDE12345.p8', await privateKeyPem(cert.keys))]),
    );
    expect(c).toMatchObject({
      kind: 'apple.p8',
      provider: 'apple',
      providerCredential: 'p8-key',
      name: 'Apple key ABCDE12345',
    });
    expect(c.fields.key_id).toBe('ABCDE12345');
    expect(c.questions.map((q) => q.kind)).toEqual(['apple-purpose']);
    c = await answerQuestion(c, c.questions[0]!, 'push-notifications');
    expect(c).toMatchObject({ name: 'Push notifications key ABCDE12345', questions: [] });
    expect(c.fields.purpose).toBe('push-notifications');
  });

  it('pairs a lone PEM key with its certificate and reads the date', async () => {
    const cert = await makeCertificate('site.example', SOON, ['site.example', 'www.site.example']);
    const report = await recognizeFilesReport([
      file('tls/site.crt', cert.pem),
      file('tls/site.key', await privateKeyPem(cert.keys)),
    ]);
    const c = only(report.candidates);
    expect(c).toMatchObject({
      kind: 'tls.certificate',
      name: 'Certificate site.example',
      expiresAt: SOON.toISOString(),
      expiresSource: 'certificate',
    });
    expect(c.fields.domains).toBe('site.example, www.site.example');
    expect(Object.keys(c.files).toSorted()).toEqual(['site.crt', 'site.key']);
  });

  it('attaches an SSH key its .pub and certificate, reading valid before', async () => {
    const report = await recognizeFilesReport([
      file('.ssh/id_ed25519.pub', 'ssh-ed25519 AAAA test'),
      file('.ssh/id_ed25519', SSH_KEY),
      file('.ssh/id_ed25519-cert.pub', makeSshCertificateLine(SOON)),
    ]);
    const c = only(report.candidates);
    expect(c).toMatchObject({
      kind: 'ssh.key',
      note: 'SSH private key with no passphrase',
      expiresAt: SOON.toISOString(),
    });
    expect(Object.keys(c.files).toSorted()).toEqual([
      'id_ed25519',
      'id_ed25519-cert.pub',
      'id_ed25519.pub',
    ]);
    expect(report.skipped).toEqual([]);
    const lone = await recognizeFilesReport([file('id_rsa.pub', 'ssh-rsa AAAA')]);
    expect(lone.skipped[0]?.reason).toContain('Public keys aren’t secret');
  });

  it('checks keystore passwords and fills the alias', async () => {
    const cert = await makeCertificate('upload', SOON);
    const jks = await makeJks([{ alias: 'upload', der: cert.der }], 'storepw');
    let c = only(await recognizeFiles([file('android/upload.jks', jks)]));
    expect(c).toMatchObject({
      kind: 'android.keystore',
      provider: 'google-cloud',
      providerCredential: 'play-upload-keystore',
      expiresAt: SOON.toISOString(),
    });
    expect(c.fields.format).toBe('JKS');
    await expect(answerQuestion(c, c.questions[0]!, { storePassword: 'bad' })).rejects.toThrow(
      'That password doesn’t open this file.',
    );
    c = await answerQuestion(c, c.questions[0]!, { storePassword: 'storepw', keyPassword: 'kp' });
    expect(c.fields).toMatchObject({
      store_password: 'storepw',
      key_alias: 'upload',
      key_password: 'kp',
    });
    expect(c.questions).toEqual([]);
    const fake = await recognizeFilesReport([file('x.keystore', 'not a keystore')]);
    expect(fake.skipped[0]?.reason).toBe('named like a keystore but isn’t one');
  });

  it('asks for a .p12 password, checks it, then reads the date', async () => {
    const cert = await makeCertificate('Apple Distribution', SOON, []);
    let c = only(await recognizeFiles([file('dist.p12', await makePkcs12(cert, 'pw'))]));
    expect(c).toMatchObject({ kind: 'pkcs12', name: 'Certificate bundle dist' });
    expect(c.expiresAt).toBeUndefined();
    await expect(answerQuestion(c, c.questions[0]!, 'nope')).rejects.toThrow(
      'That password doesn’t open this file.',
    );
    c = await answerQuestion(c, c.questions[0]!, 'pw');
    expect(c).toMatchObject({
      expiresAt: SOON.toISOString(),
      expiresSource: 'certificate',
      questions: [],
    });
  });

  it('reads Google service accounts, OAuth clients and the iOS plist', async () => {
    const sa = JSON.stringify({
      type: 'service_account',
      project_id: 'demo',
      client_email: 'x@demo.iam.gserviceaccount.com',
      private_key_id: 'abc',
    });
    const fb = JSON.stringify({
      type: 'service_account',
      project_id: 'demo',
      client_email: 'firebase-adminsdk-x@demo.iam.gserviceaccount.com',
    });
    const oauth = JSON.stringify({
      installed: {
        client_id: '1234-4u6hhbvs.apps.googleusercontent.com',
        client_secret: 'GOCSPX-fake',
      },
    });
    const plist =
      '<plist><dict><key>CLIENT_ID</key>\n<string>1234-abcd.apps.googleusercontent.com</string><key>BUNDLE_ID</key><string>dev.example</string></dict></plist>';
    const appConfig = JSON.stringify({ project_info: {}, client: [] });
    const report = await recognizeFilesReport([
      file('sa.json', sa),
      file('fb.json', fb),
      file('client.json', oauth),
      file('GoogleService-Info.plist', plist),
      file('google-services.json', appConfig),
    ]);
    expect(report.candidates.map((c) => [c.kind, c.providerCredential, c.name])).toEqual([
      ['gcp.service-account', 'service-account', 'Google service account (demo)'],
      ['gcp.service-account', 'firebase-admin', 'Firebase admin account (demo)'],
      ['oauth-client', 'oauth-client', 'Google OAuth client 4u6h'],
      ['oauth-client', 'oauth-client', 'Google OAuth client abcd'],
    ]);
    expect(report.candidates[2]?.fields).toMatchObject({
      platform: 'installed app',
      client_secret: 'GOCSPX-fake',
    });
    expect(report.candidates[3]?.fields).toMatchObject({
      platform: 'iOS',
      bundle_id: 'dev.example',
    });
    expect(report.skipped[0]?.reason).toContain('Firebase app config');
  });

  it('joins access key files into one pair named after their prefix', async () => {
    const report = await recognizeFiles([
      file('BACKUP_R2_ACCESS_KEY_ID', 'id123'),
      file('BACKUP_R2_SECRET_ACCESS_KEY', 'secret456'),
    ]);
    const c = only(report);
    expect(c).toMatchObject({
      kind: 'access-key',
      name: 'Backup R2 keys',
      provider: 'cloudflare',
      providerCredential: 'r2-keys',
    });
    expect(c.fields).toEqual({ access_key_id: 'id123', secret_access_key: 'secret456' });
    expect(c.sources).toHaveLength(2);
  });

  it('recognises tokens, URLs, seeds, kubeconfig, .env and plain files', async () => {
    const jwt = makeJwt({ exp: 1_900_000_000 });
    const report = await recognizeFilesReport([
      file('stripe.txt', 'sk_live_fakefakefake\n'),
      file('DATABASE_URL', 'postgres://u:p@h/db'),
      file(
        'otp.txt',
        'otpauth://totp/GitHub:me%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=GitHub',
      ),
      file('jwt.txt', jwt),
      file('kube/config', 'apiVersion: v1\nkind: Config\nclusters:\n- name: x\n'),
      file('app/.env', 'A=1\nB="two"\n'),
      file('empty/.env', '# nothing\n'),
      file('notes.bin', new Uint8Array([0, 159, 146, 150])),
    ]);
    const byKind = Object.fromEntries(report.candidates.map((c) => [c.kind, c]));
    expect(byKind.token).toBeDefined();
    expect(report.candidates.find((c) => c.source === 'stripe.txt')).toMatchObject({
      provider: 'stripe',
      otherProviders: ['clerk'],
      environment: 'production',
      note: 'recognised by its prefix',
      files: {},
    });
    expect(report.candidates.find((c) => c.source === 'jwt.txt')).toMatchObject({
      expiresAt: new Date(1_900_000_000_000).toISOString(),
      expiresSource: 'jwt',
    });
    expect(byKind['database.url']?.fields.url).toBe('postgres://u:p@h/db');
    expect(byKind.totp).toMatchObject({
      name: 'GitHub (me@example.com)',
      fields: { seed: 'JBSWY3DPEHPK3PXP', issuer: 'GitHub', account: 'me@example.com' },
    });
    expect(byKind.kubeconfig?.name).toBe('kubeconfig config');
    expect(byKind['env.bundle']).toMatchObject({ name: 'app .env', fields: { A: '1', B: 'two' } });
    expect(byKind['generic.file']?.note).toBe('not recognised; can be kept as a plain file');
    expect(report.skipped.map((s) => s.path)).toEqual(['empty/.env']);
  });

  it('skips large files, dedupes names and fingerprints contents', async () => {
    const big = new Uint8Array(1024 * 1024 + 1);
    const report = await recognizeFilesReport([
      file('big.bin', big),
      file('a/token', 'abc123'),
      file('b/token', 'def456'),
    ]);
    expect(report.skipped[0]?.reason).toBe('larger than 1 MB, so probably not a credential');
    expect(report.candidates.map((c) => c.name)).toEqual(['Token', 'Token 2']);
    const again = await recognizeFiles([file('elsewhere/token', 'abc123')]);
    expect(again[0]?.fingerprint).toBe(report.candidates[0]?.fingerprint);
    expect(report.candidates[0]?.fingerprint).not.toBe(report.candidates[1]?.fingerprint);
  });
});

describe('pasted text', () => {
  it('names a pasted token after its provider', async () => {
    const c = only(await recognizeText('  ghp_' + 'a'.repeat(36) + '\n'));
    expect(c).toMatchObject({
      kind: 'token',
      provider: 'github',
      name: 'GitHub personal access token',
      source: 'Pasted text',
    });
  });

  it('keeps a single KEY=value line, recording a non-default env name', async () => {
    const c = only(await recognizeText('STRIPE_LIVE=sk_live_fakefakefake'));
    expect(c).toMatchObject({
      kind: 'token',
      name: 'Stripe live',
      provider: 'stripe',
      env: { value: 'STRIPE_LIVE' },
    });
    const d = only(await recognizeText('EXPO_TOKEN=whatever'));
    expect(d).toMatchObject({ provider: 'expo', env: {} });
  });

  it('turns several lines into an env bundle', async () => {
    const c = only(await recognizeText('# app\nA=1\nexport B=2\n'));
    expect(c).toMatchObject({ kind: 'env.bundle', fields: { A: '1', B: '2' } });
  });

  it('keeps pasted PEM certificates as a file', async () => {
    const cert = await makeCertificate('paste.example', SOON);
    const c = only(await recognizeText(cert.pem));
    expect(c).toMatchObject({ kind: 'tls.certificate', expiresAt: SOON.toISOString() });
    expect(Object.keys(c.files)).toEqual(['certificate.pem']);
  });

  it('returns nothing for blank text', async () => {
    expect(await recognizeText('   \n')).toEqual([]);
  });
});
