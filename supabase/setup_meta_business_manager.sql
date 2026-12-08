create table if not exists public.meta_ad_accounts (
  account_id text primary key,
  business_id text not null,
  name text not null default '',
  currency text not null default '',
  account_status integer,
  relationship text not null check (relationship in ('owned', 'client')),
  synced_at timestamptz not null default now()
);

create index if not exists meta_ad_accounts_business_name_idx
  on public.meta_ad_accounts (business_id, name);

alter table public.meta_ad_accounts enable row level security;

comment on table public.meta_ad_accounts is
  'Meta Business Manager ad accounts synchronized server-side for the admin account manager.';


create table if not exists public.meta_connections (
  business_id text primary key,
  facebook_user_id text not null,
  facebook_user_name text not null default '',
  encrypted_access_token text not null,
  expires_at timestamptz not null,
  connected_at timestamptz not null default now()
);

alter table public.meta_connections enable row level security;

comment on table public.meta_connections is
  'Encrypted Meta OAuth credentials managed by the server; service-role access only.';


begin;

-- A single Facebook login is shared by this app, independent of Business IDs.
do $$
begin
  if (select count(*) from public.meta_connections) > 1 then
    raise exception 'Disconnect extra Facebook connections before applying this migration.';
  end if;
end $$;
alter table public.meta_connections drop constraint if exists meta_connections_single_login;
update public.meta_connections set business_id = 'default';
alter table public.meta_connections add constraint meta_connections_single_login check (business_id = 'default');

create table if not exists public.meta_businesses (
  id text not null,
  facebook_user_id text not null,
  name text not null default '',
  synced_at timestamptz not null,
  primary key (id, facebook_user_id)
);
alter table public.meta_businesses enable row level security;

alter table public.meta_ad_accounts add column if not exists facebook_user_id text;
update public.meta_ad_accounts set facebook_user_id = (select facebook_user_id from public.meta_connections limit 1)
  where facebook_user_id is null;
-- Preserve unassigned legacy data, without displaying it for a new login.
update public.meta_ad_accounts set facebook_user_id = 'legacy' where facebook_user_id is null;
alter table public.meta_ad_accounts alter column facebook_user_id set not null;
alter table public.meta_ad_accounts drop constraint meta_ad_accounts_pkey;
alter table public.meta_ad_accounts add primary key (account_id, business_id, facebook_user_id);

create or replace function public.replace_meta_business_snapshot(
  p_user_id text, p_businesses jsonb, p_accounts jsonb
) returns void language plpgsql security invoker set search_path = public as $$
begin
  -- Lock the login row so a disconnect/reconnect cannot race a snapshot write.
  perform 1 from public.meta_connections where business_id = 'default' and facebook_user_id = p_user_id for update;
  if not found then raise exception 'Facebook connection changed during synchronization'; end if;
  delete from public.meta_ad_accounts where facebook_user_id = p_user_id;
  delete from public.meta_businesses where facebook_user_id = p_user_id;
  insert into public.meta_businesses (id, facebook_user_id, name, synced_at)
    select id, p_user_id, name, synced_at from jsonb_to_recordset(p_businesses)
      as b(id text, name text, synced_at timestamptz);
  insert into public.meta_ad_accounts (account_id, business_id, facebook_user_id, name, currency, account_status, relationship, synced_at)
    select account_id, business_id, p_user_id, name, currency, account_status, relationship, synced_at
    from jsonb_to_recordset(p_accounts) as a(account_id text, business_id text, name text, currency text,
      account_status integer, relationship text, synced_at timestamptz);
end $$;
revoke all on function public.replace_meta_business_snapshot(text, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.replace_meta_business_snapshot(text, jsonb, jsonb) to service_role;
commit;
