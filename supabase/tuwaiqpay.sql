-- =====================================================================
-- FSN | فضاء الشبكات — TuwaiqPay card payments (mada, Visa, Mastercard, Amex, Apple Pay)
--
-- Run this whole file once in Supabase: Dashboard → SQL Editor → New query → Run.
-- Needs supabase/tamara.sql to have been run first (it creates public.payments). Safe to run again.
--
-- A payment (public.payments) is an amount a customer owes. They can pay it in instalments with
-- Tamara or by card with TuwaiqPay. Every TuwaiqPay payment link we create for it is one bill below.
-- =====================================================================

-- Which provider actually took the money
alter table public.payments add column if not exists paid_via text;
alter table public.payments drop constraint if exists payments_paid_via_check;
alter table public.payments add constraint payments_paid_via_check
  check (paid_via is null or paid_via in ('tamara', 'tuwaiqpay'));
-- Payments paid before TuwaiqPay existed all went through Tamara
update public.payments set paid_via = 'tamara' where status = 'paid' and paid_via is null;

create table if not exists public.tuwaiqpay_bills (
  bill_id bigint primary key,
  created_at timestamptz not null default now(),
  payment_id uuid not null references public.payments (id) on delete cascade,
  -- Matches the webhook TuwaiqPay sends when the bill is paid
  transaction_id text not null unique,
  merchant_transaction_id text,
  amount numeric(10, 2) not null,
  link text not null,
  expires_at timestamptz,
  -- Filled in by the webhook
  transaction_status text,
  paid_at timestamptz,
  webhook jsonb
);

create index if not exists tuwaiqpay_bills_payment_id_idx on public.tuwaiqpay_bills (payment_id);

alter table public.tuwaiqpay_bills enable row level security;

-- Only the edge functions (service role) write bills. Admins can read them; visitors can't.
drop policy if exists "admins read tuwaiqpay bills" on public.tuwaiqpay_bills;
create policy "admins read tuwaiqpay bills" on public.tuwaiqpay_bills
  for select using (public.is_admin());
