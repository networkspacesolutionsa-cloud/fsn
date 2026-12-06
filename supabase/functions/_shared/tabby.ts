// Shared Tabby helpers for the edge functions (Deno). Docs: https://docs.tabby.ai/pay-in-4-custom-integration
// Secrets (set with `supabase secrets set`, never in the website code):
//   TABBY_SECRET_KEY      sk_test_... (sandbox) or sk_... (live). Test or live is decided by the key.
//   TABBY_MERCHANT_CODE   e.g. MFS12
//   TABBY_API_URL         Optional. Default https://api.tabby.sa (Saudi Arabia)
//   TABBY_WEBHOOK_SECRET  Value Tabby sends back in the webhook header we register (scripts/setup-tabby.sh)
//
// Flow: create a session → customer approves on Tabby → payment is AUTHORIZED → we capture the full
// amount straight away (a service booking counts as delivered once paid) → CLOSED. Only captured
// payments are settled to the merchant.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.49.4';
import { CURRENCY, siteUrl, type Payment } from './tamara.ts';

const env = (name: string) => {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Missing secret ${name}`);
  return value;
};

const apiUrl = () => (Deno.env.get('TABBY_API_URL') || 'https://api.tabby.sa').replace(/\/+$/, '');

export class TabbyError extends Error {
  constructor(message: string, readonly status: number, readonly body: unknown) {
    super(message);
  }
}

/** Tabby declined this customer or amount: a business outcome to show the customer, not an error */
export class TabbyRejected extends Error {
  constructor(readonly reason: string) {
    super(`Tabby rejected: ${reason}`);
  }
}

const tabby = async <T = Record<string, unknown>>(path: string, init: { method?: string; body?: unknown } = {}) => {
  const res = await fetch(`${apiUrl()}${path}`, {
    method: init.method ?? 'GET',
    headers: { Authorization: `Bearer ${env('TABBY_SECRET_KEY')}`, 'Content-Type': 'application/json' },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await res.text();
  let body: unknown = text;
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    /* keep the raw text */
  }
  if (!res.ok) throw new TabbyError(`Tabby ${init.method ?? 'GET'} ${path} → HTTP ${res.status}`, res.status, body);
  return body as T;
};

const money = (amount: number) => Number(amount).toFixed(2);

export const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

interface Session {
  status: 'created' | 'rejected' | 'expired' | 'approved';
  payment: { id: string; status: string; is_test?: boolean };
  configuration?: {
    available_products?: { installments?: { web_url?: string }[] };
    products?: { installments?: { rejection_reason?: string | null } };
  };
}

/**
 * Opens a fresh Tabby checkout for a pending payment and returns where to send the customer.
 * Throws TabbyRejected when Tabby won't offer this customer or amount (show their message instead).
 */
export const startTabbyCheckout = async (db: SupabaseClient, payment: Payment, email: string) => {
  const { data: booking } = payment.booking_id
    ? await db
        .from('bookings')
        .select('name, phone, city, location, created_at')
        .eq('id', payment.booking_id)
        .maybeSingle<{ name: string; phone: string; city: string | null; location: string | null; created_at: string }>()
    : { data: null };
  if (!booking?.phone) throw new Error(`Payment ${payment.id} has no booking phone for Tabby`);

  const amount = money(Number(payment.amount));
  const back = (result: string) => `${siteUrl()}/pay/?id=${payment.id}&via=tabby&result=${result}`;
  const city = booking.city || 'الرياض';

  const session = await tabby<Session>('/api/v2/checkout', {
    method: 'POST',
    body: {
      payment: {
        amount,
        currency: CURRENCY,
        description: payment.description,
        buyer: { name: booking.name || 'عميل فضاء الشبكات', email, phone: `+${booking.phone.replace(/^\+/, '')}` },
        // Required by Tabby. The site doesn't ask for a postcode, so a neutral one is sent
        shipping_address: { city, address: (booking.location || city).slice(0, 255), zip: '00000' },
        order: {
          reference_id: payment.id,
          items: [
            {
              reference_id: payment.source === 'online' ? 'SERVICE' : 'QUOTE',
              title: payment.description,
              quantity: 1,
              unit_price: amount,
              category: 'Services',
            },
          ],
        },
        buyer_history: { registered_since: new Date(booking.created_at).toISOString(), loyalty_level: 0 },
      },
      lang: 'ar',
      merchant_code: env('TABBY_MERCHANT_CODE'),
      merchant_urls: { success: back('success'), cancel: back('cancel'), failure: back('failure') },
    },
  });

  if (session.status !== 'created') {
    throw new TabbyRejected(session.configuration?.products?.installments?.rejection_reason ?? 'not_available');
  }
  const url = session.configuration?.available_products?.installments?.[0]?.web_url;
  if (!url || !session.payment?.id) throw new TabbyError('Tabby session without a checkout URL', 200, session);

  const { error } = await db.from('tabby_sessions').insert({
    tabby_payment_id: session.payment.id,
    payment_id: payment.id,
    amount: payment.amount,
    status: session.payment.status || 'CREATED',
    is_test: session.payment.is_test ?? null,
  });
  if (error) throw error;
  return url;
};

/* ---------------- Payment status ---------------- */

interface TabbyPayment {
  id: string;
  status: 'CREATED' | 'AUTHORIZED' | 'CLOSED' | 'REJECTED' | 'EXPIRED';
  amount: string;
  currency: string;
  is_test?: boolean;
  captures?: { amount: string }[];
  order?: { reference_id?: string };
}

const captured = (p: TabbyPayment) => (p.captures ?? []).reduce((sum, c) => sum + Number(c.amount), 0);

/**
 * Reads the payment from Tabby (never trusting what a redirect or webhook claims), captures it once
 * the customer is approved, and stores the result. Returns the website payment, or null when the
 * Tabby payment isn't one of ours.
 */
export const syncTabbyPayment = async (db: SupabaseClient, tabbyPaymentId: string) => {
  const { data: session } = await db
    .from('tabby_sessions')
    .select('tabby_payment_id, payment_id, amount, captured_at')
    .eq('tabby_payment_id', tabbyPaymentId)
    .maybeSingle();
  if (!session) return null;

  let remote = await tabby<TabbyPayment>(`/api/v2/payments/${encodeURIComponent(tabbyPaymentId)}`);
  const { data: payment } = await db.from('payments').select('*').eq('id', session.payment_id).maybeSingle<Payment>();
  if (!payment) return null;

  if (Number(remote.amount) !== Number(session.amount) || remote.currency !== CURRENCY) {
    throw new Error(`Amount mismatch on Tabby payment ${tabbyPaymentId}`);
  }

  if (remote.status === 'AUTHORIZED' && captured(remote) < Number(remote.amount)) {
    if (payment.status === 'paid' && payment.paid_via !== 'tabby') {
      // Paid another way first: don't take the money twice. Tabby would capture it on its own after
      // 21 days, so it has to be closed from the Tabby merchant dashboard.
      console.error(`tabby ${tabbyPaymentId}: payment ${payment.id} already paid via ${payment.paid_via} — close it in Tabby`);
    } else {
      // reference_id makes a repeated capture (webhook and return arriving together) a no-op
      remote = await tabby<TabbyPayment>(`/api/v2/payments/${encodeURIComponent(tabbyPaymentId)}/captures`, {
        method: 'POST',
        body: { amount: remote.amount, reference_id: `capture-${tabbyPaymentId}` },
      }).catch(async (err) => {
        if (!(err instanceof TabbyError) || (err.status !== 400 && err.status !== 409)) throw err;
        console.warn(err.message, JSON.stringify(err.body));
        return tabby<TabbyPayment>(`/api/v2/payments/${encodeURIComponent(tabbyPaymentId)}`);
      });
    }
  }

  const fullyCaptured = captured(remote) >= Number(remote.amount) || remote.status === 'CLOSED';
  const now = new Date().toISOString();
  await db
    .from('tabby_sessions')
    .update({
      status: remote.status,
      is_test: remote.is_test ?? null,
      updated_at: now,
      ...(fullyCaptured && !session.captured_at ? { captured_at: now } : {}),
    })
    .eq('tabby_payment_id', tabbyPaymentId);

  if (fullyCaptured && payment.status !== 'paid') {
    const { data: saved } = await db
      .from('payments')
      .update({ status: 'paid', paid_via: 'tabby', paid_at: now, updated_at: now })
      .eq('id', payment.id)
      .select('*')
      .single<Payment>();
    return saved ?? payment;
  }
  return payment;
};

/** Re-checks the payment's recent Tabby sessions (the customer just came back from Tabby) */
export const syncTabbySessions = async (db: SupabaseClient, paymentId: string) => {
  const since = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  const { data: sessions } = await db
    .from('tabby_sessions')
    .select('tabby_payment_id')
    .eq('payment_id', paymentId)
    .in('status', ['CREATED', 'AUTHORIZED'])
    .gte('created_at', since);
  for (const s of sessions ?? []) await syncTabbyPayment(db, s.tabby_payment_id);
};

/* ---------------- Webhook ---------------- */

/** Tabby sends back the header we registered with the webhook (scripts/setup-tabby.sh) */
export const TABBY_WEBHOOK_HEADER = 'x-fsn-webhook-secret';

export const verifyTabbyWebhook = (req: Request) => {
  const expected = env('TABBY_WEBHOOK_SECRET');
  const received = req.headers.get(TABBY_WEBHOOK_HEADER) ?? '';
  if (received.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ received.charCodeAt(i);
  return diff === 0;
};
