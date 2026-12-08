import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Building2, CheckCircle2, Facebook, Loader2, RefreshCw, ShieldCheck, Unplug } from 'lucide-react';
import { SectionCard } from '../../../components/crm-dashboard/atoms/SharedAtoms';
import { MetaBusinessPicker } from './MetaBusinessPicker';

type MetaAdAccount = {
  account_id: string; business_id: string; name: string; currency: string;
  account_status: number | null; relationship: 'owned' | 'client'; synced_at: string;
};
type MetaBusiness = { id: string; name: string; synced_at: string };
type ApiPayload = { accounts?: MetaAdAccount[]; businesses?: MetaBusiness[]; selectedBusinessIds?: string[]; count?: number; message?: string };
type MetaConnection = { facebook_user_id: string; facebook_user_name: string; expires_at: string; connected_at?: string; capsule?: string };
const requestHeaders = { 'X-Meta-QC-Request': '1', 'Content-Type': 'application/json' };

function storageKey(kind: 'connection' | 'snapshot') {
  let userId = 'default';
  try { userId = JSON.parse(localStorage.getItem('fe_vinhdanh_auth_user') || '{}').id || 'default'; } catch { /* use default */ }
  return `fabico_meta_local_v1_${userId}_${kind}`;
}
function localConnection(): MetaConnection | null {
  try { return JSON.parse(localStorage.getItem(storageKey('connection')) || 'null'); } catch { return null; }
}
function metaHeaders() {
  const capsule = localConnection()?.capsule;
  return { ...requestHeaders, ...(capsule ? { 'X-Meta-Connection': capsule } : {}) };
}

type FacebookLoginResponse = { authResponse?: { accessToken?: string } | null };
declare global {
  interface Window {
    FB?: {
      init: (options: { appId: string; cookie: boolean; xfbml: boolean; version: string }) => void;
      login: (callback: (response: FacebookLoginResponse) => void, options: { scope: string; return_scopes: boolean; auth_type: string }) => void;
    };
    fbAsyncInit?: () => void;
  }
}

let facebookSdkAppId = '';
let facebookSdkLoad: { key: string; promise: Promise<void> } | null = null;
function loadFacebookSdk(appId: string, version: string): Promise<void> {
  const key = `${appId}:${version}`;
  if (facebookSdkLoad?.key === key) return facebookSdkLoad.promise;
  const promise = initializeFacebookSdk(appId, version).catch(error => {
    facebookSdkLoad = null;
    document.getElementById('facebook-jssdk')?.remove();
    throw error;
  });
  facebookSdkLoad = { key, promise };
  return promise;
}
function initializeFacebookSdk(appId: string, version: string): Promise<void> {
  if (window.FB) {
    if (facebookSdkAppId !== appId) { window.FB.init({ appId, cookie: false, xfbml: false, version }); facebookSdkAppId = appId; }
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const timeout = window.setTimeout(() => reject(new Error('Facebook SDK tải quá lâu. Kiểm tra kết nối tới connect.facebook.net.')), 12000);
    window.fbAsyncInit = () => {
      window.clearTimeout(timeout);
      if (!window.FB) { reject(new Error('Không tải được Facebook Login SDK.')); return; }
      window.FB.init({ appId, cookie: false, xfbml: false, version });
      facebookSdkAppId = appId;
      resolve();
    };
    let script = document.getElementById('facebook-jssdk') as HTMLScriptElement | null;
    if (!script) {
      const script = document.createElement('script');
      script.id = 'facebook-jssdk';
      script.async = true;
      script.defer = true;
      script.crossOrigin = 'anonymous';
      script.src = 'https://connect.facebook.net/en_US/sdk.js';
      document.head.appendChild(script);
    }
    script = document.getElementById('facebook-jssdk') as HTMLScriptElement | null;
    script?.addEventListener('error', () => { window.clearTimeout(timeout); reject(new Error('Không tải được Facebook Login SDK.')); }, { once: true });
  });
}

function statusLabel(status: number | null): string {
  if (status === 1) return 'Đang hoạt động';
  if (status === 2) return 'Đã vô hiệu hóa';
  if (status === 3) return 'Chưa thanh toán';
  if (status === 7) return 'Chờ kiểm tra rủi ro';
  if (status === 8) return 'Chờ thanh toán';
  if (status === 9) return 'Ân hạn';
  if (status === 100) return 'Chờ đóng';
  if (status === 101) return 'Đã đóng';
  if (status === 201) return 'Nhóm đang hoạt động (201)';
  if (status === 202) return 'Nhóm đã đóng (202)';
  return status == null ? 'Không rõ' : `Trạng thái ${status}`;
}

export const MetaAdAccountsView: React.FC = () => {
  const [accounts, setAccounts] = useState<MetaAdAccount[]>([]);
  const [businesses, setBusinesses] = useState<MetaBusiness[]>([]);
  const [selectedBusiness, setSelectedBusiness] = useState('');
  const [selectedBusinessIds, setSelectedBusinessIds] = useState<string[]>([]);
  const [metaStatus, setMetaStatus] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [businessLoading, setBusinessLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [needsLogin, setNeedsLogin] = useState(false);
  const [connected, setConnected] = useState(false);
  const [connection, setConnection] = useState<MetaConnection | null>(null);
  const [metaAppId, setMetaAppId] = useState('');
  const [graphVersion, setGraphVersion] = useState('v26.0');
  const [sdkReady, setSdkReady] = useState(false);
  const [sdkFailed, setSdkFailed] = useState(false);
  const [connectionBusy, setConnectionBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [page, setPage] = useState(1);
  const businessCache = useRef<{ capsule: string; loadedAt: number } | null>(null);
  const requestBusy = useRef(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey('snapshot')) || 'null');
      const payload: ApiPayload = saved?.userId === localConnection()?.facebook_user_id ? saved : {};
      setAccounts(Array.isArray(payload.accounts) ? payload.accounts.filter(a => a.name.startsWith('FBC')) : []);
      setBusinesses(Array.isArray(payload.businesses) ? payload.businesses : []);
      setSelectedBusinessIds(payload.selectedBusinessIds || []);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Không tải được danh sách tài khoản Meta Ads.');
    } finally { setLoading(false); }
  }, []);
  const loadConnection = useCallback(async () => {
    const response = await fetch('/api/meta-oauth?action=status', { cache: 'no-store', credentials: 'same-origin', headers: metaHeaders() });
    const payload = await response.json() as { connected?: boolean; connection?: MetaConnection | null; appId?: string; version?: string; message?: string };
    if (response.status === 401) { setNeedsLogin(true); setConnected(false); setConnection(null); return; }
    if (response.status === 422) {
      localStorage.removeItem(storageKey('connection'));
      setConnected(false); setConnection(null);
      setError(payload.message || 'Kết nối Facebook hết hạn. Hãy kết nối lại.');
      const configResponse = await fetch('/api/meta-oauth?action=status', { credentials: 'same-origin', headers: requestHeaders });
      const config = await configResponse.json();
      if (configResponse.ok) { setMetaAppId(config.appId || ''); setGraphVersion(config.version || 'v26.0'); }
      return;
    }
    if (!response.ok) throw new Error(payload.message || 'Không kiểm tra được kết nối Facebook.');
    setConnected(Boolean(payload.connected));
    setConnection(payload.connected ? { ...payload.connection!, capsule: localConnection()?.capsule } : null);
    setNeedsLogin(false);
    setMetaAppId(payload.appId || '');
    setGraphVersion(payload.version || 'v26.0');
  }, []);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('facebook_connected') === '1') setMessage('Đã kết nối Facebook thành công. Bạn có thể đồng bộ tài khoản quảng cáo.');
    if (params.get('facebook_error')) setError(params.get('facebook_error') || 'Kết nối Facebook không thành công.');
    if (params.has('facebook_connected') || params.has('facebook_error')) window.history.replaceState({}, '', window.location.pathname);
    void load();
    void loadConnection().catch((statusError) => setError(statusError instanceof Error ? statusError.message : 'Không kiểm tra được kết nối Facebook.'));
  }, [load, loadConnection]);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === storageKey('connection') || event.key === storageKey('snapshot') || event.key === null) {
        void load();
        if (event.key !== storageKey('snapshot')) {
          businessCache.current = null;
          void loadConnection().catch(e => setError(e instanceof Error ? e.message : 'Không đọc được kết nối.'));
        }
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [load, loadConnection]);

  useEffect(() => {
    if (!metaAppId) { setSdkReady(false); return; }
    let active = true;
    setSdkFailed(false);
    void loadFacebookSdk(metaAppId, graphVersion).then(() => { if (active) setSdkReady(true); })
      .catch((sdkError) => { if (active) { setSdkFailed(true); setError(sdkError instanceof Error ? sdkError.message : 'Không tải được Facebook Login SDK.'); } });
    return () => { active = false; };
  }, [metaAppId, graphVersion]);

  const connectFacebook = async () => {
    if (connectionBusy || connected) return;
    setConnectionBusy(true); setError('');
    try {
      if (needsLogin) throw new Error('Hãy đăng xuất rồi đăng nhập lại Fabico để làm mới phiên quản trị.');
      if (!metaAppId || !window.FB) throw new Error('Chưa cấu hình META_APP_ID hoặc Facebook Login SDK chưa sẵn sàng.');
      const accessToken = await new Promise<string>((resolve, reject) => {
        window.FB!.login((response) => {
          const token = response.authResponse?.accessToken;
          if (token) resolve(token);
          else reject(new Error('Bạn đã đóng cửa sổ hoặc chưa cấp quyền cho Fabico.'));
        }, { scope: 'business_management,ads_management', return_scopes: true, auth_type: 'rerequest' });
      });
      const response = await fetch('/api/meta-oauth?action=connect', {
        method: 'POST', credentials: 'same-origin', headers: metaHeaders(),
        body: JSON.stringify({ accessToken }), signal: AbortSignal.timeout(30000),
      });
      const payload = await response.json() as { connected?: boolean; connection?: MetaConnection; message?: string };
      if (response.status === 409) await loadConnection();
      if (response.status === 401) { setNeedsLogin(true); throw new Error('Hãy xác nhận tài khoản quản trị CRM trước khi kết nối Facebook.'); }
      if (!response.ok || !payload.connected) throw new Error(payload.message || 'Không lưu được kết nối Facebook.');
      if (!payload.connection?.capsule) throw new Error('Server chưa trả kết nối Facebook để lưu cục bộ.');
      // Recheck after the OAuth popup so another tab cannot silently replace an existing login.
      if (localConnection()?.capsule) throw new Error('Trình duyệt đã có một tài khoản Facebook kết nối. Hãy tải lại trang.');
      localStorage.removeItem(storageKey('snapshot'));
      localStorage.setItem(storageKey('connection'), JSON.stringify(payload.connection));
      setConnection(payload.connection); setConnected(true); setAccounts([]); setBusinesses([]);
      await openBusinessPicker();
    } catch (connectError) {
      setError(connectError instanceof Error ? connectError.message : 'Không bắt đầu được Facebook Login.');
    } finally { setConnectionBusy(false); }
  };

  const disconnectFacebook = async () => {
    if (connectionBusy) return;
    setConnectionBusy(true); setError(''); setMessage('');
    try {
      localStorage.removeItem(storageKey('connection'));
      localStorage.removeItem(storageKey('snapshot'));
      setConnected(false); setConnection(null); setAccounts([]);
      setBusinesses([]); setSelectedBusiness('');
      setSelectedBusinessIds([]); setMetaStatus(''); setPickerOpen(false);
      businessCache.current = null;
      setMessage('Đã ngắt kết nối Facebook.');
    } catch (disconnectError) {
      setError(disconnectError instanceof Error ? disconnectError.message : 'Không ngắt được kết nối Facebook.');
    } finally { setConnectionBusy(false); }
  };

  const openBusinessPicker = async (force = false) => {
    if (requestBusy.current) return;
    setPickerOpen(true); setError('');
    const cached = businessCache.current;
    if (!force && cached && cached.capsule === localConnection()?.capsule && Date.now() - cached.loadedAt < 60000) return;
    requestBusy.current = true;
    setBusinessLoading(true);
    try {
      const capsule = localConnection()?.capsule;
      if (!capsule) throw new Error('Hãy kết nối Facebook trước.');
      const response = await fetch('/api/meta-ad-accounts?action=businesses', {
        method: 'POST', credentials: 'same-origin', headers: metaHeaders(), signal: AbortSignal.timeout(55000),
      });
      const payload = await response.json() as ApiPayload;
      if (response.status === 401) setNeedsLogin(true);
      if (!response.ok) throw new Error(payload.message || 'Không lấy được danh sách Business.');
      if (capsule !== localConnection()?.capsule) throw new Error('Kết nối đã thay đổi. Hãy thử lại.');
      setBusinesses(payload.businesses || []);
      businessCache.current = { capsule, loadedAt: Date.now() };
    } catch (e) { setError(e instanceof Error ? e.message : 'Không lấy được Business.'); }
    finally { requestBusy.current = false; setBusinessLoading(false); }
  };

  const sync = async (ids: string[]) => {
    if (requestBusy.current) return;
    if (!ids.length) { await openBusinessPicker(); return; }
    requestBusy.current = true;
    setSyncing(true); setError(''); setMessage('');
    try {
      const syncCapsule = localConnection()?.capsule;
      if (!syncCapsule) throw new Error('Hãy kết nối Facebook trước khi đồng bộ.');
      const response = await fetch('/api/meta-ad-accounts', {
        method: 'POST', cache: 'no-store', credentials: 'same-origin', headers: metaHeaders(),
        body: JSON.stringify({ businessIds: ids }),
        signal: AbortSignal.timeout(65000),
      });
      const payload = await response.json() as ApiPayload;
      if (response.status === 401) { setNeedsLogin(true); throw new Error('Phiên quản trị đã hết hạn. Xác nhận lại tài khoản CRM.'); }
      if (!response.ok) throw new Error(payload.message || 'Không đồng bộ được tài khoản Meta Ads.');
      const synced = Array.isArray(payload.accounts) ? payload.accounts : [];
      const current = localConnection();
      if (!current?.capsule || current.capsule !== syncCapsule) throw new Error('Kết nối Facebook đã thay đổi trong lúc đồng bộ. Hãy thử lại.');
      localStorage.setItem(storageKey('snapshot'), JSON.stringify({ ...payload, userId: current.facebook_user_id }));
      setAccounts(synced);
      setBusinesses(payload.businesses || []); setSelectedBusiness('');
      setSelectedBusinessIds(ids); setPickerOpen(false); setMetaStatus('');
      businessCache.current = { capsule: current.capsule, loadedAt: Date.now() };
      setPage(1);
      setMessage(`Đã lấy ${payload.count ?? synced.length} tài khoản có tên bắt đầu bằng FBC từ ${ids.length} Business đã chọn và lưu trên trình duyệt.`);
    } catch (syncError) {
      setError(syncError instanceof Error ? syncError.message : 'Không đồng bộ được tài khoản Meta Ads.');
    } finally { requestBusy.current = false; setSyncing(false); }
  };

  const businessNames = useMemo(() => new Map(businesses.map(b => [b.id, b.name || b.id])), [businesses]);
  const accountCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const account of accounts) counts.set(account.business_id, (counts.get(account.business_id) || 0) + 1);
    return counts;
  }, [accounts]);
  const statusOptions = useMemo(() => [...new Set(accounts.map(a => a.account_status == null ? 'unknown' : String(a.account_status)))].sort((a, b) => Number(a) - Number(b)), [accounts]);
  const visibleAccounts = useMemo(() => accounts.filter(a => (!selectedBusiness || a.business_id === selectedBusiness) &&
    (!metaStatus || (a.account_status == null ? 'unknown' : String(a.account_status)) === metaStatus)), [accounts, selectedBusiness, metaStatus]);
  const uniqueAccountCount = useMemo(() => new Set(visibleAccounts.map(a => a.account_id)).size, [visibleAccounts]);
  const totalPages = Math.max(1, Math.ceil(visibleAccounts.length / 50));
  const safePage = Math.min(page, totalPages);
  const pageAccounts = visibleAccounts.slice((safePage - 1) * 50, safePage * 50);

  return (
    <div className="dash-fade-up">
      <SectionCard title="Tài khoản Meta Ads" subtitle="Kết nối Facebook để lấy tài khoản thuộc sở hữu hoặc được chia sẻ với Business Manager" bodyPadding={false}
        actions={<div className="flex flex-wrap gap-2"><button type="button" disabled={!connected || syncing || businessLoading || needsLogin} onClick={() => void openBusinessPicker()} className="rounded-lg border border-[var(--border)] px-3 py-2 text-xs font-bold">Chọn Business</button><button type="button" onClick={() => void sync(selectedBusinessIds)} disabled={loading || syncing || businessLoading || needsLogin || !connected} className="flex items-center gap-2 rounded-lg bg-[#1877f2] px-4 py-2 text-xs font-bold text-white disabled:opacity-50">{syncing ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}{syncing ? 'Đang đồng bộ…' : 'Đồng bộ tài khoản FBC'}</button></div>}>
        <div className="space-y-4 p-4 text-[var(--text)]">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--bg3)] p-4">
            <div className="flex items-center gap-3"><span className="rounded-lg bg-[#1877f2]/10 p-2 text-[#1877f2]"><Building2 size={19} /></span><div><div className="text-sm font-bold">Business của bạn</div><div className="text-xs text-[var(--text3)]">Tự động tìm các Business được cấp quyền sau khi kết nối Facebook</div></div></div>
            <div className="flex flex-wrap items-center gap-2">
              {connected ? <>
                <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/10 px-3 py-1.5 text-xs font-bold text-emerald-600"><CheckCircle2 size={14} />Facebook đã kết nối</span>
                <span className="text-xs text-[var(--text2)]">{connection?.facebook_user_name || 'Tài khoản Facebook'}</span>
                <button type="button" disabled={connectionBusy} onClick={() => void disconnectFacebook()} className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] px-3 py-1.5 text-xs font-bold text-[var(--text2)] disabled:opacity-50"><Unplug size={14} />{connectionBusy ? 'Đang xử lý…' : 'Ngắt kết nối'}</button>
              </> : <button type="button" disabled={connectionBusy || needsLogin || !sdkReady} onClick={() => void connectFacebook()} className="inline-flex items-center gap-2 rounded-lg bg-[#1877f2] px-4 py-2 text-xs font-bold text-white shadow-sm transition hover:bg-[#166fe5] disabled:opacity-50"><Facebook size={15} />{connectionBusy ? 'Đang kết nối…' : needsLogin ? 'Phiên Fabico hết hạn' : !metaAppId ? 'Cần cấu hình Meta App' : sdkFailed ? 'Facebook SDK lỗi' : sdkReady ? 'Kết nối Facebook' : 'Đang tải Facebook Login…'}</button>}
            </div>
          </div>
          {!metaAppId && !needsLogin && <p className="text-xs text-amber-600">Chưa cấu hình META_APP_ID. Thêm App ID và App Secret phía server để bật Facebook Login.</p>}
          {needsLogin && <p role="status" className="rounded-lg border border-amber-500/20 bg-amber-500/5 p-3 text-xs text-amber-700">Phiên quản trị Fabico đã hết hạn. Đăng xuất rồi đăng nhập lại Fabico; Facebook Login sẽ mở riêng sau đó, không cần nhập mật khẩu ở trang này.</p>}
          {sdkFailed && <p role="alert" className="text-xs text-amber-600">Không tải được Facebook SDK. Kiểm tra kết nối mạng hoặc cho phép connect.facebook.net.</p>}
          <div className="flex items-start gap-2 rounded-lg border border-[var(--border)] px-3 py-2.5 text-xs leading-relaxed text-[var(--text3)]"><ShieldCheck size={15} className="mt-0.5 shrink-0 text-emerald-600" />Kết nối Facebook, chọn Business rồi lấy các tài khoản có tên bắt đầu bằng FBC (phân biệt chữ hoa). Dữ liệu được lưu trên trình duyệt này; token được server mã hóa trước khi lưu cục bộ.</div>
          <p className="text-xs text-[var(--text3)]">Chỉ kết nối một tài khoản Facebook tại một thời điểm. Để đổi tài khoản, hãy ngắt kết nối hiện tại trước.</p>
          {error && <p role="alert" className="rounded-lg border border-red-500/20 bg-red-500/5 p-3 text-xs font-bold text-red-500">{error}</p>}
          {message && <p role="status" className="rounded-lg border border-emerald-500/20 bg-emerald-500/5 p-3 text-xs font-bold text-emerald-600">{message}</p>}
          <label className="flex flex-wrap items-center gap-3 text-xs text-[var(--text2)]">Lọc theo Business
            <select value={selectedBusiness} onChange={e => { setSelectedBusiness(e.target.value); setPage(1); }} className="max-w-full rounded-lg border border-[var(--border)] bg-[var(--bg3)] p-2">
              <option value="">Tất cả Business ({businesses.length})</option>
              {businesses.map(b => <option key={b.id} value={b.id}>{b.name || b.id} · {b.id} ({accountCounts.get(b.id) || 0} tài khoản)</option>)}
            </select>
          </label>
          <label className="flex flex-wrap items-center gap-3 text-xs text-[var(--text2)]">Trạng thái Meta
            <select value={metaStatus} onChange={e => { setMetaStatus(e.target.value); setPage(1); }} className="rounded-lg border border-[var(--border)] bg-[var(--bg3)] p-2">
              <option value="">Tất cả trạng thái</option>
              {statusOptions.map(value => <option key={value} value={value}>{statusLabel(value === 'unknown' ? null : Number(value))}</option>)}
            </select>
          </label>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--text3)]"><span>{businesses.length} Business · {uniqueAccountCount.toLocaleString('vi-VN')} tài khoản · {visibleAccounts.length} liên kết Business</span><span>{businesses[0]?.synced_at ? `Lần đồng bộ gần nhất: ${new Date(businesses[0].synced_at).toLocaleString('vi-VN')}` : 'Chưa có dữ liệu đồng bộ'}</span></div>
          <div className="overflow-x-auto rounded-lg border border-[var(--border)]"><table className="w-full min-w-[820px] text-left text-xs">
            <thead><tr className="border-b border-[var(--border)] bg-[var(--bg3)] text-[10px] font-extrabold uppercase tracking-wide text-[var(--text3)]"><th className="p-3">Business</th><th className="p-3">ID tài khoản</th><th className="p-3">Tên tài khoản</th><th className="p-3">Tiền tệ</th><th className="p-3">Quan hệ</th><th className="p-3">Trạng thái Meta</th></tr></thead>
            <tbody>{loading ? <tr><td colSpan={6} className="p-10 text-center text-[var(--text3)]"><Loader2 className="mx-auto mb-2 h-5 w-5 animate-spin" />Đang tải danh sách…</td></tr>
              : visibleAccounts.length === 0 ? <tr><td colSpan={6} className="p-10 text-center text-[var(--text3)]">{selectedBusiness ? 'Business này chưa có tài khoản quảng cáo được cấp quyền.' : 'Chưa có tài khoản. Kết nối Facebook rồi nhấn “Đồng bộ tài khoản”.'}</td></tr>
                : pageAccounts.map((account) => <tr key={`${account.business_id}:${account.account_id}`} className="border-b border-[var(--border)] last:border-0 hover:bg-[var(--bg3)]"><td className="p-3"><div className="font-semibold">{businessNames.get(account.business_id) || account.business_id}</div><div className="mt-1 text-[var(--text3)]">{account.business_id}</div></td><td className="whitespace-nowrap p-3 font-mono">act_{account.account_id}</td><td className="min-w-[240px] p-3 font-semibold">{account.name || 'Chưa đặt tên'}</td><td className="p-3">{account.currency || '—'}</td><td className="p-3">{account.relationship === 'owned' ? 'Sở hữu' : 'Được chia sẻ'}</td><td className="p-3">{statusLabel(account.account_status)}</td></tr>)}</tbody>
          </table></div>
          {totalPages > 1 && <nav aria-label="Phân trang tài khoản Meta" className="flex items-center justify-between gap-3 text-xs text-[var(--text2)]"><span>{(safePage - 1) * 50 + 1}–{Math.min(safePage * 50, visibleAccounts.length)} / {visibleAccounts.length} liên kết</span><div className="flex items-center gap-3"><button type="button" disabled={safePage === 1} onClick={() => setPage(safePage - 1)} className="rounded border border-[var(--border)] px-3 py-2 disabled:opacity-40">Trước</button><span>{safePage}/{totalPages}</span><button type="button" disabled={safePage === totalPages} onClick={() => setPage(safePage + 1)} className="rounded border border-[var(--border)] px-3 py-2 disabled:opacity-40">Sau</button></div></nav>}
        </div>
      </SectionCard>
      {pickerOpen && <MetaBusinessPicker businesses={businesses} initialIds={selectedBusinessIds} loading={businessLoading} saving={syncing} error={error}
        onClose={() => setPickerOpen(false)} onRefresh={() => void openBusinessPicker(true)} onSave={ids => void sync(ids)} />}
    </div>
  );
};
