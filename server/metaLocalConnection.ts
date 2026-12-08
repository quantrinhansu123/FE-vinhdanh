import { createCipheriv, randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { MetaError } from './metaClient.js';
import { decryptMetaToken } from './metaTokenManager.js';

type Env = Record<string, string | undefined>;
export type LocalMetaConnection = {
  token: string; appId: string; userId: string; name: string; expiresAt: number;
};

export function sealLocalMetaConnection(connection: LocalMetaConnection, env: Env): string {
  const key = env.META_TOKEN_ENCRYPTION_KEY?.trim() || '';
  if (!/^[a-f0-9]{64}$/i.test(key)) throw new MetaError(503, 'meta_config_missing', 'Chưa cấu hình khóa mã hóa kết nối Meta.');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(key, 'hex'), iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(connection), 'utf8'), cipher.final()]);
  return `${iv.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${encrypted.toString('hex')}`;
}

export function readLocalMetaConnection(req: IncomingMessage, env: Env): LocalMetaConnection | null {
  const capsule = req.headers['x-meta-connection'];
  if (!capsule) return null;
  if (typeof capsule !== 'string' || capsule.length > 14000) throw new MetaError(422, 'meta_connection_invalid', 'Kết nối lưu trên trình duyệt không hợp lệ. Hãy ngắt và kết nối lại.');
  try {
    const connection = JSON.parse(decryptMetaToken(capsule, env)) as LocalMetaConnection;
    if (!connection.token || !connection.userId || connection.appId !== env.META_APP_ID?.trim() ||
      !Number.isFinite(connection.expiresAt) || connection.expiresAt <= Date.now() + 60000) throw new Error();
    return connection;
  } catch {
    throw new MetaError(422, 'meta_connection_invalid', 'Kết nối Facebook hết hạn hoặc không hợp lệ. Hãy ngắt rồi kết nối lại.');
  }
}
