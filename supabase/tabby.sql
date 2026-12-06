-- =====================================================================
-- FSN | فضاء الشبكات — Tabby payments (pay later in 4)
--
-- Run this whole file once in Supabase: Dashboard → SQL Editor → New query → Run.
-- Needs supabase/tamara.sql and supabase/tuwaiqpay.sql to have been run first. Safe to run again.
--
-- A payment (public.payments) can now also be paid with Tabby. Every Tabby checkout session we open
-- for it is one row below, so the webhook and the customer's return can find their payment.
-- =====================================================================

alter table public.payments drop constraint if exists payments_paid_via_check;
alter table public.payments add constraint payments_paid_via_check
  check (paid_via is null or paid_via in ('tamara', 'tuwaiqpay', 'tabby'));

create table if not exists public.tabby_sessions (
  tabby_payment_id text primary key,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  payment_id uuid not null references public.payments (id) on delete cascade,
  amount numeric(10, 2) not null,
  -- Tabby's payment status: CREATED, AUTHORIZED, CLOSED, REJECTED, EXPIRED
  status text not null default 'CREATED',
  is_test boolean,
  captured_at timestamptz
);

create index if not exists tabby_sessions_payment_id_idx on public.tabby_sessions (payment_id);

alter table public.tabby_sessions enable row level security;

-- Only the edge functions (service role) write sessions. Admins can read them; visitors can't.
drop policy if exists "admins read tabby sessions" on public.tabby_sessions;
create policy "admins read tabby sessions" on public.tabby_sessions
  for select using (public.is_admin());
