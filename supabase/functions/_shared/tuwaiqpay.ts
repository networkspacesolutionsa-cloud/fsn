// Shared TuwaiqPay helpers for the edge functions (Deno). API: "TuwaiqPay API Integration Documentation" v1.2.
// Secrets (set with `supabase secrets set`, never in the website code):
//   TUWAIQPAY_API_URL         https://onboarding-prod.tuwaiqpay.com.sa (UAT: https://onboarding-uat.tuwaiqpay.com.sa)
//   TUWAIQPAY_USERNAME        The merchant account's mobile (+9665XXXXXXXX) or email
//   TUWAIQPAY_PASSWORD        The merchant account's password
//   TUWAIQPAY_WEBHOOK_SECRET  The value TuwaiqPay sends in the webhook header (we give it to them)
//   TUWAIQPAY_WEBHOOK_HEADER  Optional, the header that carries it. Default: x-signature
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.49.4';
import { siteUrl, type Payment } from './tamara.ts';

const env = (name: string) => {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Missing secret ${name}`);
  return value;
};

const apiUrl = () => (Deno.env.get('TUWAIQPAY_API_URL') || 'https://onboarding-prod.tuwaiqpay.com.sa').replace(/\/+$/, '');

/** TuwaiqPay refuses a bill outside this range; mirrored in src/lib/tamara.ts for the website */
export const TUWAIQPAY_MIN = 5;
export const TUWAIQPAY_MAX = 20000;

export class TuwaiqPayError extends Error {
  constructor(message: string, readonly status: number, readonly body: unknown) {
    super(message);
  }
}

const send = async (path: string, body: unknown, token?: string) => {
  const res = await fetch(`${apiUrl()}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Language': 'ar',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: unknown = text;
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    /* keep the raw text */
  }
  return { res, body: parsed };
};

// The access token lives as long as this function instance; TuwaiqPay answers 401 once it expires
let cachedToken: string | null = null;

const authenticate = async () => {
  const username = env('TUWAIQPAY_USERNAME').trim();
  const { res, body } = await send('/api/v1/auth/authenticate', {
    username,
    userNameType: username.includes('@') ? 'EMAIL' : 'MOBILE',
    password: env('TUWAIQPAY_PASSWORD'),
  });
  const token = (body as { data?: { access_token?: string } })?.data?.access_token;
  if (!res.ok || !token) throw new TuwaiqPayError(`TuwaiqPay authenticate → HTTP ${res.status}`, res.status, body);
  cachedToken = token;
  return token;
};

const call = async <T>(path: string, body: unknown): Promise<T> => {
  let result = await send(path, body, cachedToken ?? (await authenticate()));
  if (result.res.status === 401) result = await send(path, body, await authenticate());
  if (!result.res.ok) throw new TuwaiqPayError(`TuwaiqPay POST ${path} → HTTP ${result.res.status}`, result.res.status, result.body);
  return result.body as T;
};

interface Bill {
  transactionId: string;
  merchantTransactionId?: string;
  link: string;
  expireDate?: string;
  billId: number;
  amount: number;
}

/** TuwaiqPay dates have no time zone; they are Saudi time (UTC+3) */
const riyadhTime = (value?: string) => {
  if (!value) return null;
  const date = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value}+03:00`);
  return Number.isNaN(date.getTime()) ? null : date;
};

/**
 * Returns a TuwaiqPay payment link for a pending payment: the last one if the customer can still
 * use it, otherwise a new bill. Every bill is stored so the webhook can find its payment.
 */
export const startTuwaiqPayCheckout = async (db: SupabaseClient, payment: Payment) => {
  const amount = Number(payment.amount);
  if (!(amount >= TUWAIQPAY_MIN && amount <= TUWAIQPAY_MAX)) {
    // The website hides the card option outside this range; a stale page or a direct call can still ask
    throw new TuwaiqPayError(`TuwaiqPay takes ${TUWAIQPAY_MIN}–${TUWAIQPAY_MAX} SAR, not ${amount}`, 400, null);
  }

  const { data: last } = await db
    .from('tuwaiqpay_bills')
    .select('link, expires_at, amount')
    .eq('payment_id', payment.id)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  // Keep a few minutes' margin so the customer doesn't land on a link that expires while paying
  if (
    last?.expires_at &&
    Number(last.amount) === Number(payment.amount) &&
    new Date(last.expires_at).getTime() > Date.now() + 5 * 60 * 1000
  ) {
    return last.link as string;
  }

  const { data: booking } = payment.booking_id
    ? await db.from('bookings').select('name, phone').eq('id', payment.booking_id).maybeSingle<{ name: string; phone: string }>()
    : { data: null };
  const reference = payment.booking_ref ? `طلب ${payment.booking_ref}` : `دفعة ${payment.id.slice(0, 8)}`;

  const { data: bill } = await call<{ data: Bill }>('/api/v1/integration/bills', {
    amount: Number(payment.amount),
    supportedPaymentMethods: ['MADA', 'VISA', 'MASTER', 'AMEX'],
    description: `${reference} — ${payment.description}`.slice(0, 255),
    customerName: (booking?.name || 'عميل فضاء الشبكات').slice(0, 100),
    customerMobilePhone: booking?.phone ? `+${booking.phone.replace(/^\+/, '')}` : '+966500000000',
    includeVat: false,
    english: false,
    // Only brings the customer back; the payment counts once the webhook confirms it
    redirectUrl: `${siteUrl()}/pay/?id=${payment.id}&result=success&via=tuwaiqpay`,
  });
  if (!bill?.link || !bill.transactionId) throw new TuwaiqPayError('TuwaiqPay bill without a link', 200, bill);

  const { error } = await db.from('tuwaiqpay_bills').insert({
    bill_id: bill.billId,
    payment_id: payment.id,
    transaction_id: bill.transactionId,
    merchant_transaction_id: bill.merchantTransactionId ?? null,
    amount: bill.amount ?? payment.amount,
    link: bill.link,
    expires_at: riyadhTime(bill.expireDate)?.toISOString() ?? null,
  });
  if (error) throw error;
  return bill.link;
};

/* ---------------- Webhook ---------------- */

/** TuwaiqPay sends our shared secret in a header (x-signature unless we asked for another name) */
export const verifyWebhookSecret = (req: Request) => {
  const expected = env('TUWAIQPAY_WEBHOOK_SECRET');
  const received = req.headers.get(Deno.env.get('TUWAIQPAY_WEBHOOK_HEADER') || 'x-signature') ?? '';
  if (received.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ received.charCodeAt(i);
  return diff === 0;
};

/** transactionStatus values that mean the customer's money was taken */
export const PAID_STATUSES = ['PENDING_SETTLEMENT', 'SETTLED'];
