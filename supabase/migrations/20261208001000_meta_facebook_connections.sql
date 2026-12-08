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
