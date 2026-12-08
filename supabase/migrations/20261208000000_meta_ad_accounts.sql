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
