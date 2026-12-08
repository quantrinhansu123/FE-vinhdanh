import { createCipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createClient } from '@supabase/supabase-js';
import { isAdminViTriPosition } from '../src/utils/crmNavAccess.js';
import { MetaError } from './metaClient.js';
import { readMetaQcSession, requireMetaQcAdminSession } from './metaQcHandler.js';
import { readLocalMetaConnection, sealLocalMetaConnection } from './metaLocalConnection.js';
import { metaTokenEncryptionKey, MetaTokenManagerError } from './metaTokenManager.js';

type Env = Record<string, string | undefined>;
const STATE_COOKIE = 'meta_oauth_state';
const CONNECTIONS_TABLE = 'meta_connections';

async function saveSingleFacebookConnection(db: any, connection: {
  business_id: string; facebook_user_id: string; facebook_user_name: string;
  encrypted_access_token: string; expires_at: string; connected_at: string;
}) {
  // The business primary key serializes concurrent inserts across tabs and server instances.
  const { error: insertError } = await db.from(CONNECTIONS_TABLE).insert(connection);
  if (!insertError) return;
  if (insertError.code !== '23505') throw insertError;
  const { data, error } = await db.from(CONNECTIONS_TABLE).update(connection)
    .eq('business_id', connection.business_id).eq('facebook_user_id', connection.facebook_user_id)
    .select('business_id').maybeSingle();
  if (error) throw error;
  if (!data) throw new MetaError(409, 'facebook_already_connected', 'Đã có một tài khoản Facebook kết nối. Hãy ngắt tài khoản hiện tại trước khi kết nối tài khoản khác.');
}

function supabaseConfig(env: Env) {
  const url = env.SUPABASE_URL?.trim() || env.VITE_SUPABASE_URL?.trim();
  const key = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !key) throw new MetaError(503, 'meta_oauth_not_configured', 'Chưa cấu hình Supabase server-side.');
  return { url, key };
}

function oauthConfig(env: Env) {
  const appId = env.META_APP_ID?.trim();
  const appSecret = env.META_APP_SECRET?.trim();
  const redirectUri = env.META_OAUTH_REDIRECT_URI?.trim() || '';
  const version = env.META_API_VERSION?.trim() || 'v26.0';
  if (!appId || !appSecret) throw new MetaError(503, 'meta_oauth_not_configured', 'Cần cấu hình META_APP_ID và META_APP_SECRET.');
  if (!/^v\d+\.\d+$/.test(version)) throw new MetaError(503, 'invalid_meta_config', 'META_API_VERSION không hợp lệ.');
  const encryptionKey = metaTokenEncryptionKey(env);
  const stateSecret = env.META_SYNC_SECRET?.trim() || '';
  if (stateSecret.length < 32) throw new MetaError(503, 'meta_oauth_not_configured', 'META_SYNC_SECRET phải có ít nhất 32 ký tự.');
  return { appId, appSecret, redirectUri, version, encryptionKey, stateSecret };
}

function validateRedirectUri(value: string, env: Env) {
  try {
    const parsed = new URL(value);
    if (parsed.protocol === 'https:' || (env.NODE_ENV !== 'production' && parsed.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(parsed.hostname))) return;
  } catch { /* handled below */ }
  throw new MetaError(503, 'meta_oauth_not_configured', 'META_OAUTH_REDIRECT_URI cần là HTTPS (localhost được phép khi chạy local).');
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const body = (req as IncomingMessage & { body?: unknown }).body;
  if (body && typeof body === 'object' && !Array.isArray(body)) return body as Record<string, unknown>;
  let raw = typeof body === 'string' ? body : '';
  if (body === undefined) {
    for await (const chunk of req) {
      raw += chunk.toString();
      if (Buffer.byteLength(raw) > 8192) throw new MetaError(413, 'request_too_large', 'Yêu cầu quá lớn.');
    }
  }
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch { /* handled below */ }
  throw new MetaError(400, 'invalid_request', 'Yêu cầu kết nối Facebook không hợp lệ.');
}

async function storeFacebookToken(
  accessToken: string,
  businessId: string,
  config: ReturnType<typeof oauthConfig>,
  db: any
) {
  const debugUrl = graphUrl(config.version, 'debug_token');
  debugUrl.searchParams.set('input_token', accessToken);
  debugUrl.searchParams.set('access_token', `${config.appId}|${config.appSecret}`);
  const debugBody = await fetchJson(debugUrl);
  const tokenInfo = debugBody.data && typeof debugBody.data === 'object' ? debugBody.data as Record<string, unknown> : {};
  if (tokenInfo.app_id !== config.appId || tokenInfo.is_valid !== true) throw new MetaError(401, 'oauth_token_invalid', 'Facebook trả về access token không hợp lệ cho Meta App này.');
  const granted = new Set(Array.isArray(tokenInfo.scopes) ? tokenInfo.scopes.map(String) : []);
  const missing = ['business_management', 'ads_management'].filter((permission) => !granted.has(permission));
  if (missing.length) throw new MetaError(403, 'oauth_permissions_missing', `Facebook chưa cấp quyền ${missing.join(', ')}. Hãy kết nối lại và chấp nhận các quyền này.`);

  const longUrl = graphUrl(config.version, 'oauth/access_token');
  longUrl.searchParams.set('grant_type', 'fb_exchange_token');
  longUrl.searchParams.set('client_id', config.appId);
  longUrl.searchParams.set('client_secret', config.appSecret);
  longUrl.searchParams.set('fb_exchange_token', accessToken);
  const longResult = await fetchJson(longUrl);
  const longToken = typeof longResult.access_token === 'string' ? longResult.access_token : accessToken;
  const meUrl = graphUrl(config.version, 'me');
  meUrl.searchParams.set('fields', 'id,name');
  const me = await fetchJson(meUrl, longToken);
  if (typeof me.id !== 'string') throw new MetaError(502, 'oauth_identity_invalid', 'Không xác minh được tài khoản Facebook.');
  const expiresIn = Number(longResult.expires_in) || (Number(tokenInfo.expires_at) - Date.now() / 1000);
  if (!Number.isFinite(expiresIn) || expiresIn <= 0) throw new MetaError(401, 'oauth_token_expired', 'Token Facebook đã hết hạn. Hãy đăng nhập lại.');
  const expiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();
  if (!db) {
    // Supabase writes are disabled for the SDK flow. The browser stores this encrypted capsule.
    return { facebook_user_id: me.id, facebook_user_name: typeof me.name === 'string' ? me.name : '',
      expires_at: expiresAt, connected_at: new Date().toISOString(),
      capsule: sealLocalMetaConnection({ token: longToken, appId: config.appId, userId: me.id,
        name: typeof me.name === 'string' ? me.name : '', expiresAt: Date.parse(expiresAt) }, { META_TOKEN_ENCRYPTION_KEY: config.encryptionKey }) };
  }
  await saveSingleFacebookConnection(db, {
    business_id: businessId,
    facebook_user_id: me.id,
    facebook_user_name: typeof me.name === 'string' ? me.name : '',
    encrypted_access_token: encryptToken(longToken, config.encryptionKey),
    expires_at: expiresAt,
    connected_at: new Date().toISOString(),
  });
  return { facebook_user_id: me.id, facebook_user_name: typeof me.name === 'string' ? me.name : '', expires_at: expiresAt };
}

function signState(payload: string, secret: string) {
  return createHmac('sha256', secret).update(payload).digest('base64url');
}

function equal(a: string, b: string) {
  return Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

function encryptToken(token: string, keyHex: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(keyHex, 'hex'), iv);
  const data = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return `${iv.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${data.toString('hex')}`;
}

function stateCookieHeader(value: string, maxAge: number, env: Env) {
  const secure = env.NODE_ENV === 'production' ? '; Secure' : '';
  return `${STATE_COOKIE}=${value}; HttpOnly; SameSite=Lax; Path=/api/meta-oauth; Max-Age=${maxAge}${secure}`;
}

async function fetchJson(url: URL, token?: string) {
  const response = await fetch(url, {
    headers: { Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    redirect: 'error', signal: AbortSignal.timeout(15000),
  });
  const body = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (!response.ok || body?.error) {
    const error = body?.error && typeof body.error === 'object' ? body.error as Record<string, unknown> : {};
    const code = Number(error.code);
    if (code === 190) throw new MetaError(401, 'meta_token_invalid', 'Meta không chấp nhận access token.');
    throw new MetaError(502, 'meta_oauth_failed', `Meta từ chối yêu cầu xác thực (HTTP ${response.status}${Number.isFinite(code) ? `, mã ${code}` : ''}).`);
  }
  return body || {};
}

function graphUrl(version: string, path: string) {
  return new URL(`https://graph.facebook.com/${version}/${path}`);
}

export function createMetaOAuthHandler(env: Env) {
  return async (req: IncomingMessage, res: ServerResponse) => {
    const json = (status: number, data: unknown) => {
      res.statusCode = status;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify(data));
    };
    res.setHeader('Cache-Control', 'no-store');
    try {
      if (req.method !== 'GET' && req.method !== 'POST') {
        res.setHeader('Allow', 'GET, POST');
        throw new MetaError(405, 'method_not_allowed', 'Phương thức không hợp lệ.');
      }
      const url = new URL(req.url || '/', 'http://localhost');
      const action = url.searchParams.get('action') || 'start';
      // Local-storage mode: no Meta tables or migrations are required for these SDK actions.
      if (['status', 'connect', 'disconnect'].includes(action)) {
        await requireMetaQcAdminSession(req, env);
        if (action === 'status' && req.method === 'GET') {
          const connection = readLocalMetaConnection(req, env);
          return json(200, { connected: Boolean(connection), connection: connection ? {
            facebook_user_id: connection.userId, facebook_user_name: connection.name,
            expires_at: new Date(connection.expiresAt).toISOString(),
          } : null, appId: env.META_APP_ID?.trim() || '', version: env.META_API_VERSION?.trim() || 'v26.0' });
        }
        if (action === 'disconnect' && req.method === 'POST') return json(200, { connected: false });
        if (action === 'connect' && req.method === 'POST') {
          const existing = readLocalMetaConnection(req, env);
          if (existing) throw new MetaError(409, 'facebook_already_connected', 'Hãy ngắt tài khoản Facebook hiện tại trước.');
          const body = await readBody(req);
          const accessToken = typeof body.accessToken === 'string' ? body.accessToken.trim() : '';
          if (!accessToken || accessToken.length > 4096) throw new MetaError(400, 'invalid_access_token', 'Facebook SDK chưa trả access token hợp lệ.');
          const connection = await storeFacebookToken(accessToken, 'default', oauthConfig(env), null);
          return json(200, { connected: true, connection });
        }
        throw new MetaError(405, 'method_not_allowed', 'Phương thức không hợp lệ.');
      }
      throw new MetaError(400, 'sdk_login_required', 'Hãy dùng nút Kết nối Facebook bằng SDK trong app.');
      /* Supabase OAuth persistence is paused; SDK connections now use encrypted local storage.
      const dbConfig = supabaseConfig(env);
      const db = createClient(dbConfig.url, dbConfig.key, { auth: { persistSession: false, autoRefreshToken: false } });
      const businessId = 'default';

      if (action === 'status' && req.method === 'GET') {
        await requireMetaQcAdminSession(req, env);
        const { data, error } = await db.from(CONNECTIONS_TABLE).select('facebook_user_id,facebook_user_name,expires_at,connected_at').eq('business_id', businessId).maybeSingle();
        if (error && !['PGRST205', '42P01'].includes(error.code || '')) throw error;
        return json(200, { connected: Boolean(data), connection: data || null, appId: env.META_APP_ID?.trim() || '', version: env.META_API_VERSION?.trim() || 'v26.0' });
      }

      const config = oauthConfig(env);

      if (action === 'callback') {
        if (req.method !== 'GET') throw new MetaError(405, 'method_not_allowed', 'Phương thức không hợp lệ.');
        validateRedirectUri(config.redirectUri, env);
        const stateCookie = (req.headers.cookie || '').split(';').map((part) => part.trim()).find((part) => part.startsWith(`${STATE_COOKIE}=`))?.slice(STATE_COOKIE.length + 1) || '';
        const [encodedPayload, signature, extra] = stateCookie.split('.');
        if (!encodedPayload || !signature || extra || !equal(signature, signState(encodedPayload, config.stateSecret))) throw new MetaError(403, 'oauth_state_invalid', 'Phiên Facebook Login không hợp lệ hoặc đã hết hạn. Hãy thử lại.');
        let stateData: { state?: string; employeeId?: string; exp?: number };
        try { stateData = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8')); } catch { throw new MetaError(403, 'oauth_state_invalid', 'Phiên Facebook Login không hợp lệ.'); }
        const returnedState = url.searchParams.get('state') || '';
        if (!stateData.state || !equal(stateData.state, returnedState) || !stateData.employeeId || !stateData.exp || stateData.exp < Date.now() / 1000) throw new MetaError(403, 'oauth_state_invalid', 'Phiên Facebook Login đã hết hạn hoặc không khớp.');
        res.setHeader('Set-Cookie', stateCookieHeader('', 0, env));
        const employeeTable = env.SUPABASE_EMPLOYEES_TABLE?.trim() || env.VITE_SUPABASE_EMPLOYEES_TABLE?.trim() || 'employees';
        const { data: employee, error: employeeError } = await db.from(employeeTable).select('email,vi_tri').eq('id', stateData.employeeId).maybeSingle();
        if (employeeError || !employee || !(employee.email?.trim().toLowerCase() === 'upedu2024@gmail.com' || isAdminViTriPosition(employee.vi_tri))) throw new MetaError(403, 'forbidden', 'Tài khoản CRM không còn quyền quản trị.');
        if (url.searchParams.has('error')) throw new MetaError(401, 'oauth_denied', 'Bạn chưa cấp quyền cho Fabico kết nối Facebook.');
        const code = url.searchParams.get('code') || '';
        if (!code) throw new MetaError(400, 'oauth_code_missing', 'Meta không trả về mã xác thực.');

        const exchange = graphUrl(config.version, 'oauth/access_token');
        exchange.searchParams.set('client_id', config.appId);
        exchange.searchParams.set('client_secret', config.appSecret);
        exchange.searchParams.set('redirect_uri', config.redirectUri);
        exchange.searchParams.set('code', code);
        const shortTokenResult = await fetchJson(exchange);
        const shortToken = typeof shortTokenResult.access_token === 'string' ? shortTokenResult.access_token : '';
        if (!shortToken) throw new MetaError(502, 'oauth_token_missing', 'Meta không trả về access token.');

        const longUrl = graphUrl(config.version, 'oauth/access_token');
        longUrl.searchParams.set('grant_type', 'fb_exchange_token');
        longUrl.searchParams.set('client_id', config.appId);
        longUrl.searchParams.set('client_secret', config.appSecret);
        longUrl.searchParams.set('fb_exchange_token', shortToken);
        const longResult = await fetchJson(longUrl);
        const accessToken = typeof longResult.access_token === 'string' ? longResult.access_token : shortToken;
        const meUrl = graphUrl(config.version, 'me');
        meUrl.searchParams.set('fields', 'id,name');
        const me = await fetchJson(meUrl, accessToken);
        if (typeof me.id !== 'string') throw new MetaError(502, 'oauth_identity_invalid', 'Không xác minh được tài khoản Facebook.');
        const permissionsUrl = graphUrl(config.version, 'me/permissions');
        const permissions = await fetchJson(permissionsUrl, accessToken);
        const granted = new Set(Array.isArray(permissions.data) ? permissions.data
          .filter((item) => item && typeof item === 'object' && (item as Record<string, unknown>).status === 'granted')
          .map((item) => String((item as Record<string, unknown>).permission)) : []);
        const missing = ['business_management', 'ads_management'].filter((permission) => !granted.has(permission));
        if (missing.length) throw new MetaError(403, 'oauth_permissions_missing', `Facebook chưa cấp quyền ${missing.join(', ')}. Hãy kết nối lại và chấp nhận các quyền này.`);

        const expiresIn = Number(longResult.expires_in) || Number(shortTokenResult.expires_in) || 3600;
        const expiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();
        await saveSingleFacebookConnection(db, {
          business_id: businessId,
          facebook_user_id: me.id,
          facebook_user_name: typeof me.name === 'string' ? me.name : '',
          encrypted_access_token: encryptToken(accessToken, config.encryptionKey),
          expires_at: expiresAt,
          connected_at: new Date().toISOString(),
        });
        res.statusCode = 302;
        res.setHeader('Location', '/crm-admin/meta-accounts?facebook_connected=1');
        return res.end();
      }

      await requireMetaQcAdminSession(req, env);
      if (action === 'start') {
        if (req.method !== 'POST') throw new MetaError(405, 'method_not_allowed', 'Phương thức không hợp lệ.');
        validateRedirectUri(config.redirectUri, env);
        const employeeId = readMetaQcSession(req.headers.cookie || '', env.META_SYNC_SECRET?.trim() || '');
        if (!employeeId) throw new MetaError(401, 'session_required', 'Hãy xác nhận tài khoản quản trị CRM trước.');
        const state = randomBytes(24).toString('base64url');
        const payload = Buffer.from(JSON.stringify({ state, employeeId, exp: Math.floor(Date.now() / 1000) + 600 })).toString('base64url');
        res.setHeader('Set-Cookie', stateCookieHeader(`${payload}.${signState(payload, config.stateSecret)}`, 600, env));
        const dialog = new URL(`https://www.facebook.com/${config.version}/dialog/oauth`);
        dialog.searchParams.set('client_id', config.appId);
        dialog.searchParams.set('redirect_uri', config.redirectUri);
        dialog.searchParams.set('response_type', 'code');
        dialog.searchParams.set('scope', 'business_management,ads_management');
        dialog.searchParams.set('state', state);
        return json(200, { authorizationUrl: dialog.toString() });
      }
      if (action === 'connect' && req.method === 'POST') {
        const body = await readBody(req);
        const accessToken = typeof body.accessToken === 'string' ? body.accessToken.trim() : '';
        if (!accessToken || accessToken.length > 4096) throw new MetaError(400, 'invalid_access_token', 'Facebook SDK chưa trả access token hợp lệ.');
        const connection = await storeFacebookToken(accessToken, businessId, config, db);
        return json(200, { connected: true, connection });
      }
      if (action === 'disconnect' && req.method === 'POST') {
        const { error } = await db.from(CONNECTIONS_TABLE).delete().eq('business_id', businessId);
        if (error) throw error;
        res.setHeader('Set-Cookie', stateCookieHeader('', 0, env));
        return json(200, { connected: false });
      }
      throw new MetaError(400, 'invalid_action', 'Yêu cầu Meta OAuth không hợp lệ.');
      */
    } catch (error) {
      const status = error instanceof MetaError ? error.status : error instanceof MetaTokenManagerError ? error.statusCode : 502;
      const message = error instanceof MetaError || error instanceof MetaTokenManagerError ? error.message : 'Không hoàn tất được kết nối Facebook. Kiểm tra cấu hình app và Supabase.';
      const currentUrl = new URL(req.url || '/', 'http://localhost');
      if (currentUrl.searchParams.get('action') === 'callback') {
        res.statusCode = 302;
        res.setHeader('Location', `/crm-admin/meta-accounts?facebook_error=${encodeURIComponent(message)}`);
        return res.end();
      }
      return json(status, { error: error instanceof MetaError ? error.code : 'meta_oauth_failed', message });
    }
  };
}
