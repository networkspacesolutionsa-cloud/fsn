import { supabase } from './supabase';

/** Payment row as stored in Supabase (public.payments, supabase/tamara.sql) */
export interface Payment {
  id: string;
  created_at: string;
  booking_id: string | null;
  booking_ref: string | null;
  source: 'online' | 'link';
  amount: number;
  currency: string;
  description: string;
  status: 'pending' | 'paid' | 'cancelled' | 'refunded';
  tamara_order_id: string | null;
  tamara_status: string | null;
  paid_at: string | null;
  paid_via: PayProvider | null;
}

/** tamara: instalments · tuwaiqpay: mada, Visa, Mastercard, Amex, Apple Pay · tabby: pay later in 4 */
export type PayProvider = 'tamara' | 'tuwaiqpay' | 'tabby';

/**
 * Card payments (TuwaiqPay) are offered only when VITE_TUWAIQPAY_ENABLED=true at build time
 * (.env.production). Keep it off until TuwaiqPay has enabled the account for API integration.
 */
export const CARD_PAYMENTS = import.meta.env.VITE_TUWAIQPAY_ENABLED === 'true';

/** TuwaiqPay refuses a bill outside this range ("يجب أن يكون مبلغ الفاتورة بين 5 ريال سعودي و20,000 ريال سعودي") */
export const TUWAIQPAY_MIN = 5;
export const TUWAIQPAY_MAX = 20000;

/** Card payments are offered only when they are switched on AND the amount is one TuwaiqPay accepts */
export const cardPaymentsFor = (amount: number) =>
  CARD_PAYMENTS && Number.isFinite(amount) && amount >= TUWAIQPAY_MIN && amount <= TUWAIQPAY_MAX;

/** Why the card option is missing for this amount, for the customer. null when it is offered. */
export const cardRangeHint = (amount: number) => {
  if (!CARD_PAYMENTS || !Number.isFinite(amount) || amount <= 0 || cardPaymentsFor(amount)) return null;
  return amount < TUWAIQPAY_MIN
    ? `الدفع بالبطاقة متاح للمبالغ من ${TUWAIQPAY_MIN} ريال فأكثر.`
    : `الدفع بالبطاقة متاح للمبالغ حتى ${TUWAIQPAY_MAX.toLocaleString('ar-SA-u-nu-latn')} ريال. تواصل معنا عبر واتساب لمبلغ أكبر.`;
};

/**
 * Tabby is offered only when VITE_TABBY_ENABLED=true at build time. Keep it off on the live site
 * while the edge functions use Tabby's test (sandbox) keys: those only accept Tabby's test customers.
 */
export const TABBY_PAYMENTS = import.meta.env.VITE_TABBY_ENABLED === 'true';

/** Tabby's own wording for a declined checkout (docs.tabby.ai, background pre-scoring) */
export const TABBY_REJECTION: Record<string, string> = {
  not_available: 'نأسف، تابي غير قادرة على الموافقة على هذه العملية. الرجاء استخدام طريقة دفع أخرى.',
  order_amount_too_high: 'قيمة الطلب تفوق الحد الأقصى المسموح به حاليًا مع تابي. يُرجى تخفيض قيمة السلة أو استخدام وسيلة دفع أخرى.',
  order_amount_too_low: 'قيمة الطلب أقل من الحد الأدنى المطلوب لاستخدام خدمة تابي. يُرجى زيادة قيمة الطلب أو استخدام وسيلة دفع أخرى.',
};
export const tabbyRejection = (reason?: unknown) => TABBY_REJECTION[String(reason)] ?? TABBY_REJECTION.not_available;

/** Tabby's wording when the customer cancels on the Tabby page */
export const TABBY_CANCELLED = 'لقد ألغيت الدفعة. فضلاً حاول مجددًا أو اختر طريقة دفع أخرى.';

export const PROVIDER_LABEL: Record<PayProvider, string> = {
  tamara: 'تمارا',
  tuwaiqpay: 'البطاقة (طويق باي)',
  tabby: 'تابي',
};

/** What the /pay page is allowed to see about a payment */
export interface PublicPayment {
  id: string;
  status: Payment['status'];
  amount: number;
  description: string;
  ref: string | null;
  lastAttempt: string | null;
  paidVia: PayProvider | null;
  error?: string;
}

/** A failed call: message is the function's error code; details is its whole JSON answer */
export class PaymentError extends Error {
  constructor(code: string, readonly details: Record<string, unknown> = {}) {
    super(code);
  }
}

/**
 * Calls the tamara-checkout edge function, which handles Tamara, TuwaiqPay and Tabby. The merchant
 * keys live only there, so the browser never talks to the payment providers' APIs directly.
 */
export const callTamara = async <T>(body: Record<string, unknown>): Promise<T> => {
  if (!supabase) throw new Error('Supabase is not configured');
  const { data, error } = await supabase.functions.invoke('tamara-checkout', { body });
  if (error) {
    // Non-2xx: the function's JSON body ({ error: '...' }) is on error.context
    let code = error.message;
    let details: Record<string, unknown> = {};
    try {
      const res = (error as { context?: Response }).context;
      if (res) {
        details = await res.json();
        code = String(details.error ?? code);
      }
    } catch {
      /* keep the generic message */
    }
    throw new PaymentError(code, details);
  }
  return data as T;
};

export const formatSar = (amount: number) =>
  `${amount.toLocaleString('ar-SA-u-nu-latn', { maximumFractionDigits: 2 })} ريال`;
