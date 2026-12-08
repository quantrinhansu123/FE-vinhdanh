import test from 'node:test';
import assert from 'node:assert/strict';
import { sealLocalMetaConnection, readLocalMetaConnection } from './metaLocalConnection.js';
import { createMetaOAuthHandler } from './metaOAuth.js';
import { createMetaAdAccountsHandler } from './metaAdAccounts.js';
import { signMetaQcSession } from './metaQcHandler.js';
import { metaTokenEncryptionKey } from './metaTokenManager.js';

const env = { META_APP_ID: '123', META_APP_SECRET: 'secret', META_TOKEN_ENCRYPTION_KEY: 'ab'.repeat(32),
  META_SYNC_SECRET: 'local-test-session-secret-more-than-32-characters',
  VITE_SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'service-key' };

test('HKDF fallback works without a separate encryption variable and binds ciphertext to the app and secret', () => {
  const derivedEnv = { ...env, META_TOKEN_ENCRYPTION_KEY: '' };
  const key = metaTokenEncryptionKey(derivedEnv);
  assert.match(key, /^[a-f0-9]{64}$/);
  assert.equal(key, metaTokenEncryptionKey(derivedEnv));
  assert.equal(metaTokenEncryptionKey(env), env.META_TOKEN_ENCRYPTION_KEY);
  assert.notEqual(key, metaTokenEncryptionKey({ ...derivedEnv, META_APP_ID: '456' }));
  assert.notEqual(key, metaTokenEncryptionKey({ ...derivedEnv, META_APP_SECRET: 'rotated-secret' }));
  const capsule = sealLocalMetaConnection({ token: 'private-token', appId: '123', userId: '42', name: 'User', expiresAt: Date.now() + 3600000 }, derivedEnv);
  const req = { headers: { 'x-meta-connection': capsule } } as any;
  assert.equal(readLocalMetaConnection(req, derivedEnv)?.token, 'private-token');
  assert.throws(() => readLocalMetaConnection(req, { ...derivedEnv, META_APP_SECRET: 'rotated-secret' }));
  assert.throws(() => metaTokenEncryptionKey({ ...derivedEnv, META_APP_SECRET: '' }), { errorCode: 'meta_token_encryption_not_configured' });
  assert.throws(() => metaTokenEncryptionKey({ ...derivedEnv, META_TOKEN_ENCRYPTION_KEY: 'invalid' }));
});

test('local connection is encrypted, rejects tampering, expiry, and a different Meta app', () => {
  const capsule = sealLocalMetaConnection({ token: 'private-facebook-token', userId: '42', name: 'User',
    appId: '123', expiresAt: Date.now() + 3600000 }, env);
  const req = { headers: { 'x-meta-connection': capsule } } as any;
  assert.ok(!capsule.includes('private-facebook-token'));
  assert.equal(readLocalMetaConnection(req, env)?.userId, '42');
  assert.throws(() => readLocalMetaConnection(req, { ...env, META_APP_ID: '456' }), { code: 'meta_connection_invalid' });
  assert.throws(() => readLocalMetaConnection({ headers: { 'x-meta-connection': capsule + '00' } } as any, env));
  const expired = sealLocalMetaConnection({ token: 'token', userId: '42', name: 'User', appId: '123', expiresAt: Date.now() - 1 }, env);
  assert.throws(() => readLocalMetaConnection({ headers: { 'x-meta-connection': expired } } as any, env));
});

async function call(handler: ReturnType<typeof createMetaOAuthHandler>, url: string, method: string, body?: unknown, capsule?: string) {
  const req = { url, method, body, headers: { 'x-meta-qc-request': '1',
    cookie: `meta_qc_session=${signMetaQcSession('admin', env.META_SYNC_SECRET)}`,
    ...(capsule ? { 'x-meta-connection': capsule } : {}) } } as any;
  let output = '';
  const res = { statusCode: 200, setHeader() {}, end(value = '') { output = value; } };
  await handler(req, res as any);
  return { status: res.statusCode, payload: JSON.parse(output) };
}

test('SDK connects and discovers businesses without reading or writing Meta database tables', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.hostname === 'example.supabase.co') {
      assert.equal(url.pathname, '/rest/v1/employees', 'Only the existing CRM authorization may access Supabase');
      assert.ok(!init?.method || init.method === 'GET');
      return Response.json({ email: 'admin@example.test', vi_tri: 'Admin' });
    }
    assert.equal(url.hostname, 'graph.facebook.com');
    if (url.pathname.endsWith('/debug_token')) return Response.json({ data: { app_id: '123', is_valid: true, scopes: ['business_management', 'ads_management'] } });
    if (url.pathname.endsWith('/oauth/access_token')) return Response.json({ access_token: 'long-lived-token', expires_in: 3600 });
    if (url.pathname.endsWith('/me')) return Response.json({ id: '42', name: 'Facebook User' });
    if (url.pathname.endsWith('/me/businesses')) return Response.json({ data: [{ id: '100', name: 'Business A' }] });
    if (url.pathname.endsWith('/100/owned_ad_accounts')) return Response.json({ data: [{ account_id: '200', name: 'FBC Ads A' }] });
    if (url.pathname.endsWith('/100/client_ad_accounts')) return Response.json({ data: [] });
    throw new Error('Unexpected endpoint');
  };
  try {
    const connected = await call(createMetaOAuthHandler(env), '/api/meta-oauth?action=connect', 'POST', { accessToken: 'sdk-token' });
    assert.equal(connected.status, 200);
    const capsule = connected.payload.connection.capsule;
    assert.ok(capsule);
    assert.ok(!JSON.stringify(connected.payload).includes('long-lived-token'));
    const second = await call(createMetaOAuthHandler(env), '/api/meta-oauth?action=connect', 'POST', { accessToken: 'other-token' }, capsule);
    assert.equal(second.status, 409);
    const list = await call(createMetaAdAccountsHandler(env), '/api/meta-ad-accounts?action=businesses', 'POST', undefined, capsule);
    assert.equal(list.status, 200);
    assert.equal(list.payload.accounts.length, 0);
    const result = await call(createMetaAdAccountsHandler(env), '/api/meta-ad-accounts', 'POST', { businessIds: ['100'] }, capsule);
    assert.equal(result.status, 200);
    assert.equal(result.payload.storage, 'local');
    assert.equal(result.payload.businesses[0].id, '100');
    assert.equal(result.payload.accounts[0].account_id, '200');
    const derivedEnv = { ...env, META_TOKEN_ENCRYPTION_KEY: '' };
    const derivedLogin = await call(createMetaOAuthHandler(derivedEnv), '/api/meta-oauth?action=connect', 'POST', { accessToken: 'sdk-token' });
    assert.equal(derivedLogin.status, 200);
    const derivedCapsule = derivedLogin.payload.connection.capsule;
    const derivedResult = await call(createMetaAdAccountsHandler(derivedEnv), '/api/meta-ad-accounts', 'POST', { businessIds: ['100'] }, derivedCapsule);
    assert.equal(derivedResult.status, 200);
    assert.equal(derivedResult.payload.accounts[0].account_id, '200');
  } finally { globalThis.fetch = originalFetch; }
});
