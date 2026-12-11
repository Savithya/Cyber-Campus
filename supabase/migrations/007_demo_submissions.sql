-- Migration 007: Persist demo/local mode submissions in Supabase so serverless deployments
-- (e.g., Vercel) share submissions across lambda instances and cold starts.
begin;

create table if not exists public.demo_submissions (
  id text primary key,
  code text,
  status text,
  mode text not null default 'demo',
  payload jsonb not null,
  updated_at timestamptz not null default now()
);

create index if not exists idx_demo_submissions_updated_at
  on public.demo_submissions (updated_at desc);

grant all on public.demo_submissions to anon, authenticated, service_role;

commit;
