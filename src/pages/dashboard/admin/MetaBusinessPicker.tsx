import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Building2, Loader2, X } from 'lucide-react';

export function MetaBusinessPicker({ businesses, initialIds, loading, saving, error, onClose, onSave, onRefresh }: {
  businesses: { id: string; name: string }[]; initialIds: string[]; loading: boolean; saving: boolean; error: string;
  onClose: () => void; onSave: (ids: string[]) => void; onRefresh: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [selected, setSelected] = useState(initialIds);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const deferredSearch = useDeferredValue(search.toLowerCase());
  useEffect(() => { dialog.current?.showModal(); }, []);
  const available = useMemo(() => new Set(businesses.map(b => b.id)), [businesses]);
  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const validIds = useMemo(() => selected.filter(id => available.has(id)), [selected, available]);
  const indexed = useMemo(() => businesses.map(b => ({ business: b, text: `${b.name} ${b.id}`.toLowerCase() })), [businesses]);
  const visible = useMemo(() => indexed.filter(b => b.text.includes(deferredSearch)).map(b => b.business), [indexed, deferredSearch]);
  const totalPages = Math.max(1, Math.ceil(visible.length / 50));
  const safePage = Math.min(page, totalPages);
  const pageBusinesses = visible.slice((safePage - 1) * 50, safePage * 50);
  return createPortal(<dialog ref={dialog} aria-labelledby="meta-business-title"
    onCancel={event => { event.preventDefault(); if (!saving) onClose(); }}
    className="dash-theme m-auto w-[calc(100%_-_32px)] max-w-xl rounded-2xl border border-[var(--border)] bg-[var(--bg2)] p-0 text-[var(--text)] shadow-2xl backdrop:bg-black/50">
    <div className="flex items-start justify-between gap-4 border-b border-[var(--border)] p-5">
      <div><h2 id="meta-business-title" className="text-base font-bold">Chọn Business</h2><p className="mt-1 text-xs text-[var(--text3)]">Chọn các Business cần lấy tài khoản quảng cáo có tên bắt đầu bằng FBC.</p></div>
      <button autoFocus type="button" aria-label="Đóng chọn Business" disabled={saving} onClick={onClose} className="rounded-lg p-2 hover:bg-[var(--bg3)] disabled:opacity-40"><X size={18} /></button>
    </div>
    <div className="space-y-3 p-5">
      <input aria-label="Tìm Business theo tên hoặc ID" placeholder="Tìm theo tên hoặc ID Business…" value={search} onChange={e => { setSearch(e.target.value); setPage(1); }} className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg3)] px-3 py-2 text-sm" />
      <div className="flex items-center justify-between text-xs text-[var(--text3)]"><span>Đã chọn {validIds.length}/{businesses.length} Business</span><button type="button" disabled={loading || saving} onClick={() => setSelected(validIds.length === businesses.length ? [] : businesses.map(b => b.id))} className="font-bold text-[#1877f2]">{validIds.length === businesses.length ? 'Bỏ chọn tất cả' : 'Chọn tất cả'}</button></div>
      <div className="max-h-[45vh] space-y-2 overflow-y-auto">
        {loading ? <div role="status" className="flex items-center justify-center gap-2 py-10 text-sm"><Loader2 size={18} className="animate-spin" />Đang lấy danh sách Business…</div>
          : visible.length ? pageBusinesses.map(b => <label key={b.id} className="flex cursor-pointer items-center gap-3 rounded-xl border border-[var(--border)] p-3 hover:bg-[var(--bg3)]"><input type="checkbox" disabled={saving} checked={selectedSet.has(b.id)} onChange={e => setSelected(ids => e.target.checked ? [...ids, b.id] : ids.filter(id => id !== b.id))} className="h-4 w-4 accent-[#1877f2]" /><Building2 size={20} className="shrink-0 text-[#1877f2]" /><span><span className="block text-sm font-semibold">{b.name || 'Business chưa đặt tên'}</span><span className="mt-1 block text-xs text-[var(--text3)]">{b.id}</span></span></label>)
          : <p className="py-8 text-center text-sm text-[var(--text3)]">{businesses.length ? 'Không có Business khớp tìm kiếm.' : 'Facebook chưa trả Business nào được cấp quyền.'}</p>}
      </div>
      <div className="flex items-center justify-between text-xs"><button type="button" disabled={loading || saving} onClick={onRefresh} className="font-semibold text-[#1877f2] disabled:opacity-40">Làm mới danh sách</button>{totalPages > 1 && <div className="flex items-center gap-3"><button type="button" disabled={safePage === 1} onClick={() => setPage(safePage - 1)}>Trước</button><span>{safePage}/{totalPages}</span><button type="button" disabled={safePage === totalPages} onClick={() => setPage(safePage + 1)}>Sau</button></div>}</div>
      {error && <p role="alert" className="text-xs text-red-500">{error}</p>}
    </div>
    <div className="flex items-center justify-end gap-3 border-t border-[var(--border)] p-4"><button type="button" onClick={onClose} disabled={saving} className="rounded-lg border border-[var(--border)] px-4 py-2 text-xs font-bold">Hủy</button><button type="button" disabled={loading || saving || !validIds.length} onClick={() => onSave(validIds)} className="flex items-center gap-2 rounded-lg bg-[#1877f2] px-4 py-2 text-xs font-bold text-white disabled:opacity-50">{saving && <Loader2 size={14} className="animate-spin" />}{saving ? 'Đang lấy tài khoản FBC…' : 'Lấy tài khoản FBC'}</button></div>
  </dialog>, document.body);
}
