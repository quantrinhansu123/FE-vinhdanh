import test from 'node:test';
import assert from 'node:assert/strict';
import { discoverMetaBusinesses } from './metaAdAccounts.js';

test('discovers all business pages, including empty businesses, and keeps shared account relationships', async () => {
  const calls: string[] = [];
  const result = await discoverMetaBusinesses('private-token', 'v26.0', async (input, init) => {
    const url = new URL(String(input));
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer private-token');
    assert.equal(url.origin, 'https://graph.facebook.com');
    assert.equal(url.searchParams.has('access_token'), false);
    calls.push(url.pathname);
    if (url.pathname.endsWith('/me/businesses')) return Response.json(url.searchParams.has('after')
      ? { data: [{ id: '2', name: 'Shared Business' }, { id: '3', name: 'Empty' }] }
      : { data: [{ id: '1', name: 'Owner' }], paging: { next: 'https://untrusted.example/token', cursors: { after: 'next-business' } } });
    if (url.pathname.endsWith('/1/owned_ad_accounts')) return Response.json(url.searchParams.has('after')
      ? { data: [{ account_id: '20', name: 'FBC Second', account_status: 1 }] }
      : { data: [{ account_id: '10', name: 'FBC Shared', account_status: 1 }], paging: { next: 'unused', cursors: { after: 'next-account' } } });
    if (url.pathname.endsWith('/1/client_ad_accounts') || url.pathname.endsWith('/2/client_ad_accounts'))
      return Response.json({ data: [{ account_id: '10', name: 'FBC Shared', account_status: 1 }] });
    return Response.json({ data: [] });
  });
  assert.equal(result.businesses.length, 3);
  assert.equal(result.accounts.length, 3);
  assert.equal(new Set(result.accounts.map(a => a.account_id)).size, 2);
  assert.equal(result.accounts.find(a => a.business_id === '1' && a.account_id === '10')?.relationship, 'owned');
  assert.equal(result.accounts.find(a => a.business_id === '2')?.relationship, 'client');
  assert.ok(calls.some(p => p.endsWith('/3/client_ad_accounts')));
});

test('business picker discovery never fetches ad accounts; selection only reads chosen business and filters FBC prefix', async () => {
  const request: typeof fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/me/businesses')) return Response.json({ data: [{ id: '1' }, { id: '2' }] });
    assert.ok(url.pathname.includes('/2/'), 'Unselected Business must not be queried');
    return Response.json({ data: [
      { account_id: '10', name: 'FBC Valid', account_status: 2 },
      { account_id: '11', name: 'Other FBC' }, { account_id: '12', name: 'fbc lowercase' },
      { account_id: '13', name: ' FBC leading space' },
    ] });
  };
  let calls = 0;
  const list = await discoverMetaBusinesses('token', 'v26.0', async (input, init) => { calls++; return request(input, init); }, { businessesOnly: true });
  assert.equal(calls, 1);
  assert.equal(list.businesses.length, 2);
  assert.equal(list.accounts.length, 0);
  const selected = await discoverMetaBusinesses('token', 'v26.0', request, { businessIds: ['2'] });
  assert.equal(selected.accounts.length, 1);
  assert.equal(selected.accounts[0].name, 'FBC Valid');
  assert.equal(selected.accounts[0].account_status, 2);
  await assert.rejects(discoverMetaBusinesses('token', 'v26.0', request, { businessIds: ['999'] }), { code: 'business_not_allowed' });
});

test('fails a snapshot on a business permission error, without returning incomplete results', async () => {
  await assert.rejects(discoverMetaBusinesses('token', 'v26.0', async input => {
    if (String(input).includes('/me/businesses')) return Response.json({ data: [{ id: '1' }] });
    return Response.json({ error: { code: 200 } }, { status: 403 });
  }), { code: 'meta_permission_denied' });
});

test('stops on Meta rate limiting and invalid pagination', async () => {
  await assert.rejects(discoverMetaBusinesses('token', 'v26.0', async () =>
    Response.json({ error: { code: 4 } }, { status: 429 })), { code: 'meta_rate_limited' });
  await assert.rejects(discoverMetaBusinesses('token', 'v26.0', async () =>
    Response.json({ data: [], paging: { next: 'untrusted-url' } })), { code: 'meta_paging_invalid' });
});

test('fetches independent businesses concurrently with at most two upstream requests in flight', async () => {
  let active = 0;
  let peak = 0;
  const result = await discoverMetaBusinesses('token', 'v26.0', async input => {
    const path = new URL(String(input)).pathname;
    if (path.endsWith('/me/businesses')) return Response.json({ data: ['1', '2', '3', '4'].map(id => ({ id })) });
    active++;
    peak = Math.max(peak, active);
    await new Promise(resolve => setTimeout(resolve, 5));
    active--;
    const businessId = path.split('/')[2];
    return Response.json({ data: [{ account_id: businessId + '0', name: 'FBC ' + businessId }] });
  });
  assert.equal(peak, 2);
  assert.equal(active, 0);
  assert.equal(result.accounts.length, 4);
  assert.deepEqual(result.accounts.map(a => a.business_id), ['1', '2', '3', '4']);
  assert.ok(result.accounts.every(a => a.relationship === 'owned'));
});
