import { createDecipheriv, hkdfSync } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

type MetaEnvironment = Record<string, string | undefined>;

export class MetaTokenManagerError extends Error {
  constructor(
    message: string,
    readonly errorCode = 'meta_token_manager_failed',
    readonly statusCode = 503
  ) {
    super(message);
    this.name = 'MetaTokenManagerError';
  }
}

/** Keep explicit keys compatible; otherwise derive a separate AES key from the server-only app secret. */
export function metaTokenEncryptionKey(env: MetaEnvironment): string {
  const rawKey = env.META_TOKEN_ENCRYPTION_KEY?.trim() || '';
  if (rawKey) {
    if (!/^[a-f\d]{64}$/i.test(rawKey)) throw new MetaTokenManagerError('META_TOKEN_ENCRYPTION_KEY không hợp lệ. Để trống để tự tạo khóa từ META_APP_SECRET, hoặc dùng khóa 64 ký tự hex.', 'meta_token_encryption_not_configured');
    return rawKey;
  }
  const appSecret = env.META_APP_SECRET?.trim();
  if (!appSecret) throw new MetaTokenManagerError('Cần cấu hình META_APP_SECRET để mã hóa kết nối Facebook.', 'meta_token_encryption_not_configured');
  return Buffer.from(hkdfSync('sha256', appSecret, 'fabico-meta-token-storage-v1',
    `aes-256-gcm:${env.META_APP_ID?.trim() || ''}`, 32)).toString('hex');
}

export function decryptMetaToken(encrypted: string, env: MetaEnvironment): string {
  const rawKey = metaTokenEncryptionKey(env);
  const [ivHex, tagHex, dataHex] = encrypted.split(':');
  if (!ivHex || !tagHex || !dataHex) throw new MetaTokenManagerError('Thông tin kết nối Meta đã lưu không hợp lệ.', 'meta_token_storage_invalid');
  try {
    const decipher = createDecipheriv('aes-256-gcm', Buffer.from(rawKey, 'hex'), Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    return Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]).toString('utf8');
  } catch {
    throw new MetaTokenManagerError('Không giải mã được kết nối Meta đã lưu. Hãy ngắt kết nối rồi kết nối Facebook lại.', 'meta_token_storage_invalid');
  }
}

/** Prefer the encrypted Facebook Login connection; retain env token as fallback during migration. */
export async function getMetaAccessToken(env: MetaEnvironment): Promise<string> {
  const businessId = 'default';
  const supabaseUrl = env.SUPABASE_URL?.trim() || env.VITE_SUPABASE_URL?.trim();
  const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (businessId && supabaseUrl && serviceKey) {
    const db = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data, error } = await db.from('meta_connections').select('encrypted_access_token,expires_at')
      .eq('business_id', businessId).abortSignal(AbortSignal.timeout(10000)).maybeSingle();
    if (error && !['PGRST205', '42P01'].includes(error.code || '')) {
      throw new MetaTokenManagerError('Không tải được kết nối Meta đã lưu.', 'meta_token_storage_failed', 502);
    }
    if (data?.encrypted_access_token) {
      const expiresAt = Date.parse(String(data.expires_at || ''));
      if (Number.isFinite(expiresAt) && expiresAt < Date.now() + 60_000) {
        throw new MetaTokenManagerError('Phiên Meta đã hết hạn. Hãy kết nối Facebook lại.', 'meta_token_expired', 401);
      }
      const token = decryptMetaToken(data.encrypted_access_token, env);
      return token;
    }
  }
  const token = env.META_ACCESS_TOKEN?.trim();
  if (!token) {
    throw new MetaTokenManagerError('Thiếu META_ACCESS_TOKEN trong cấu hình server.', 'meta_not_configured');
  }
  return token;
}
