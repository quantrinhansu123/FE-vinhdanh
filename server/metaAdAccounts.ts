import type { IncomingMessage, ServerResponse } from 'node:http';
import { createClient } from '@supabase/supabase-js';
import { MetaError } from './metaClient.js';
import { decryptMetaToken, MetaTokenManagerError } from './metaTokenManager.js';
import { requireMetaQcAdminSession } from './metaQcHandler.js';
import { readLocalMetaConnection } from './metaLocalConnection.js';

export type MetaBusiness = { id: string; name: string; synced_at: string };
export type MetaAdAccount = {
  account_id: string; business_id: string; name: string; currency: string;
  account_status: number | null; relationship: 'owned' | 'client'; synced_at: string;
};

async function readAll<T>(query: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>): Promise<T[]> {
  const result: T[] = [];
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await query(offset, offset + 499);
    if (error) throw error;
    result.push(...data || []);
    if (!data || data.length < 500) return result;
  }
}

export async function discoverMetaBusinesses(token: string, version: string, request: typeof fetch = fetch,
  options: { businessesOnly?: boolean; businessIds?: string[] } = {}) {
  const deadline = AbortSignal.timeout(50000);
  const cancellation = new AbortController();
  async function pages(path: string, fields: string) {
    const url = new URL(`https://graph.facebook.com/${version}/${path}`);
    url.searchParams.set('fields', fields);
    url.searchParams.set('limit', '100');
    const rows: Record<string, unknown>[] = [];
    const seen = new Set<string>();
    for (let page = 0; page < 100; page++) {
      cancellation.signal.throwIfAborted();
      let response: Response;
      try {
        response = await request(url, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
          redirect: 'error', signal: AbortSignal.any([deadline, cancellation.signal, AbortSignal.timeout(15000)]) });
      } catch {
        throw new MetaError(502, 'meta_connection_failed', 'Kết nối Meta gián đoạn hoặc quá thời gian. Dữ liệu cũ được giữ nguyên, hãy đồng bộ lại.');
      }
      const body = await response.json().catch(() => null);
      if (!response.ok || body?.error) {
        const code = Number(body?.error?.code);
        if (code === 190) throw new MetaError(422, 'meta_token_invalid', 'Phiên Facebook hết hạn. Hãy ngắt kết nối rồi kết nối lại.');
        if ([4, 17, 32, 613].includes(code) || response.status === 429) throw new MetaError(429, 'meta_rate_limited', 'Meta giới hạn yêu cầu. Hãy chờ rồi đồng bộ lại. Dữ liệu cũ được giữ nguyên.');
        if ([10, 100, 200].includes(code)) throw new MetaError(403, 'meta_permission_denied', 'Không đủ quyền đọc Business hoặc tài khoản quảng cáo. Cần business_management, ads_management và quyền trên tài sản. Dữ liệu cũ được giữ nguyên.');
        throw new MetaError(502, 'meta_api_error', 'Meta từ chối yêu cầu. Dữ liệu cũ được giữ nguyên.');
      }
      if (!Array.isArray(body?.data)) throw new MetaError(502, 'meta_invalid_response', 'Meta trả danh sách không hợp lệ.');
      rows.push(...body.data);
      if (!body.paging?.next) return rows;
      const after = body.paging?.cursors?.after;
      if (typeof after !== 'string' || !after || seen.has(after)) throw new MetaError(502, 'meta_paging_invalid', 'Phân trang Meta không hợp lệ.');
      seen.add(after);
      // Rebuild requests on our URL; never follow URLs containing upstream tokens.
      url.searchParams.set('after', after);
    }
    throw new MetaError(422, 'meta_result_too_large', 'Danh sách vượt giới hạn phân trang. Chưa lưu thay đổi.');
  }
  const synced_at = new Date().toISOString();
  const businesses = new Map<string, MetaBusiness>();
  for (const row of await pages('me/businesses', 'id,name')) {
    if (typeof row.id !== 'string' || !/^\d+$/.test(row.id)) throw new MetaError(502, 'meta_invalid_business', 'Meta trả ID Business không hợp lệ.');
    businesses.set(row.id, { id: row.id, name: typeof row.name === 'string' ? row.name : '', synced_at });
  }
  const accounts = new Map<string, MetaAdAccount>();
  const chosenIds = options.businessIds || [...businesses.keys()];
  if (chosenIds.some(id => !businesses.has(id))) throw new MetaError(403, 'business_not_allowed', 'Business đã chọn không còn nằm trong danh sách được cấp quyền. Hãy chọn lại Business.');
  if (options.businessesOnly) return { businesses: [...businesses.values()], accounts: [], syncedAt: synced_at };
  // Bound concurrent Meta requests to two; keep pagination and owned/client ordering sequential.
  const chosen = new Set(chosenIds);
  const pending = [...businesses.values()].filter(b => chosen.has(b.id));
  let cursor = 0;
  async function worker() {
    while (cursor < pending.length && !cancellation.signal.aborted) {
      const business = pending[cursor++];
      for (const relationship of ['owned', 'client'] as const) {
        for (const row of await pages(`${business.id}/${relationship}_ad_accounts`, 'account_id,name,currency,account_status')) {
          if (typeof row.name !== 'string' || !row.name.startsWith('FBC')) continue;
          const id = String(row.account_id || row.id || '').replace(/^act_/, '');
          if (!/^\d+$/.test(id)) throw new MetaError(502, 'meta_invalid_account', 'Meta trả ID tài khoản không hợp lệ.');
          const key = `${business.id}:${id}`;
          if (accounts.has(key)) continue;
          accounts.set(key, { account_id: id, business_id: business.id,
            name: typeof row.name === 'string' ? row.name : '', currency: typeof row.currency === 'string' ? row.currency : '',
            account_status: row.account_status != null && Number.isInteger(Number(row.account_status)) ? Number(row.account_status) : null,
            relationship, synced_at });
        }
      }
    }
  }
  try {
    await Promise.all(Array.from({ length: Math.min(2, pending.length) }, () => worker()));
  } catch (error) {
    cancellation.abort();
    throw error;
  }
  return { businesses: [...businesses.values()], accounts: [...accounts.values()].sort((a, b) =>
    a.business_id.localeCompare(b.business_id) || a.account_id.localeCompare(b.account_id)), syncedAt: synced_at };
}

export function createMetaAdAccountsHandler(env: Record<string, string | undefined>) {
  return async (req: IncomingMessage, res: ServerResponse) => {
    const json = (status: number, body: unknown) => {
      res.statusCode = status;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify(body));
    };
    res.setHeader('Cache-Control', 'no-store');
    try {
      if (!['GET', 'POST'].includes(req.method || '')) {
        res.setHeader('Allow', 'GET, POST');
        throw new MetaError(405, 'method_not_allowed', 'Phương thức không hợp lệ.');
      }
      await requireMetaQcAdminSession(req, env);
      // Meta database reads/writes are temporarily bypassed. The client persists the snapshot locally.
      {
        if (req.method === 'GET') return json(200, { businesses: [], accounts: [], storage: 'local' });
        const localConnection = readLocalMetaConnection(req, env);
        if (!localConnection) throw new MetaError(409, 'facebook_connection_required', 'Hãy kết nối Facebook trước khi đồng bộ.');
        const version = env.META_API_VERSION?.trim() || 'v26.0';
        if (!/^v\d+\.\d+$/.test(version)) throw new MetaError(503, 'invalid_meta_config', 'META_API_VERSION không hợp lệ.');
        const action = new URL(req.url || '/', 'http://localhost').searchParams.get('action');
        let businessIds: string[] | undefined;
        if (action !== 'businesses') {
          let body = (req as IncomingMessage & { body?: unknown }).body;
          if (!body || typeof body === 'string') {
            let raw = typeof body === 'string' ? body : '';
            if (body === undefined) for await (const chunk of req) {
              raw += chunk.toString();
              if (Buffer.byteLength(raw) > 8192) throw new MetaError(413, 'request_too_large', 'Yêu cầu quá lớn.');
            }
            try { body = JSON.parse(raw); } catch { throw new MetaError(400, 'invalid_selection', 'Hãy chọn Business để lấy tài khoản quảng cáo.'); }
          }
          const ids = (body as { businessIds?: unknown })?.businessIds;
          if (!Array.isArray(ids) || !ids.length || ids.length > 200 || ids.some(id => typeof id !== 'string' || !/^\d+$/.test(id)))
            throw new MetaError(400, 'invalid_selection', 'Hãy chọn từ 1 đến 200 Business hợp lệ.');
          businessIds = [...new Set(ids)] as string[];
        }
        const snapshot = await discoverMetaBusinesses(localConnection.token, version, fetch, { businessesOnly: action === 'businesses', businessIds });
        return json(200, { ...snapshot, selectedBusinessIds: businessIds || [], count: new Set(snapshot.accounts.map(a => a.account_id)).size, storage: 'local' });
      }
      /* Supabase persistence paused while testing Facebook Login and Business discovery.
      const db = createClient((env.SUPABASE_URL || env.VITE_SUPABASE_URL)!.trim(), env.SUPABASE_SERVICE_ROLE_KEY!.trim(),
        { auth: { persistSession: false, autoRefreshToken: false } });
      const { data: connection, error: connectionError } = await db.from('meta_connections')
        .select('facebook_user_id,encrypted_access_token,expires_at').eq('business_id', 'default').maybeSingle();
      if (connectionError) throw connectionError;
      if (!connection) {
        if (req.method === 'GET') return json(200, { businesses: [], accounts: [] });
        throw new MetaError(409, 'facebook_connection_required', 'Hãy kết nối Facebook trước khi đồng bộ.');
      }
      const userId = connection.facebook_user_id;
      if (req.method === 'GET') {
        const [businesses, accounts] = await Promise.all([
          readAll<MetaBusiness>((from, to) => db.from('meta_businesses').select('id,name,synced_at')
            .eq('facebook_user_id', userId).order('id').range(from, to)),
          readAll<MetaAdAccount>((from, to) => db.from('meta_ad_accounts').select('account_id,business_id,name,currency,account_status,relationship,synced_at')
            .eq('facebook_user_id', userId).order('business_id').order('account_id').range(from, to)),
        ]);
        return json(200, { businesses, accounts });
      }
      if (!Number.isFinite(Date.parse(connection.expires_at)) || Date.parse(connection.expires_at) <= Date.now() + 60000)
        throw new MetaError(422, 'meta_token_expired', 'Kết nối Facebook hết hạn. Hãy ngắt rồi kết nối lại.');
      const version = env.META_API_VERSION?.trim() || 'v26.0';
      if (!/^v\d+\.\d+$/.test(version)) throw new MetaError(503, 'invalid_meta_config', 'META_API_VERSION không hợp lệ.');
      const snapshot = await discoverMetaBusinesses(decryptMetaToken(connection.encrypted_access_token, env), version);
      const { error } = await db.rpc('replace_meta_business_snapshot', {
        p_user_id: userId, p_businesses: snapshot.businesses, p_accounts: snapshot.accounts,
      });
      if (error) throw error;
      return json(200, { ...snapshot, count: new Set(snapshot.accounts.map(a => a.account_id)).size });
      */
    } catch (error) {
      if (error instanceof MetaError) return json(error.status, { error: error.code, message: error.message });
      if (error instanceof MetaTokenManagerError) return json(error.statusCode, { error: error.errorCode, message: error.message });
      const code = (error as { code?: string })?.code;
      return json(503, { error: 'meta_storage_failed', message: ['PGRST205', '42P01', 'PGRST202', '42703'].includes(code || '')
        ? 'Cần chạy đủ ba migration Meta trong Supabase trước khi đồng bộ Business và tài khoản.'
        : 'Không lưu hoặc đọc được dữ liệu Meta. Dữ liệu cũ được giữ nguyên; hãy thử lại.' });
    }
  };
}
