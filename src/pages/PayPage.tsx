import React, { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle, CreditCard, Loader2, MessageCircle, XCircle } from 'lucide-react';
import { Navbar } from '../components/Navbar';
import { Footer } from '../components/Footer';
import { useContent, whatsappUrl } from '../content/ContentContext';
import {
  CARD_PAYMENTS,
  cardPaymentsFor,
  PayProvider,
  PaymentError,
  PROVIDER_LABEL,
  PublicPayment,
  TABBY_CANCELLED,
  TABBY_PAYMENTS,
  callTamara,
  cardRangeHint,
  formatSar,
  tabbyRejection,
} from '../lib/tamara';
import { normalizeSaudiPhone, SAUDI_PHONE_ERROR } from '../lib/phone';

const openBooking = () => window.location.assign('/#booking');
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * /pay/ — the online payment page: by card with TuwaiqPay, or in instalments with Tamara. Without an id
 * it is a form where the customer enters the amount they were quoted (optionally prefilled with
 * ?ref=&amount=&note=). With ?id=<payment id> it shows that payment: a link from the control panel, or
 * where the provider sends the customer back (&result=success|failure|cancel, &via=tuwaiqpay for card
 * payments). Rendered in the browser only, never indexed.
 */
export const PayPage: React.FC = () => {
  const { contact } = useContent();
  const params = new URLSearchParams(window.location.search);
  const id = params.get('id') ?? '';
  const result = params.get('result');
  const via = params.get('via');
  // Card payments are confirmed by TuwaiqPay's webhook; Tamara and Tabby payments can be re-checked from here
  const sync = Boolean(result) && via !== 'tuwaiqpay';
  // Tabby declined when this payment was created from the amount form
  const tabbyRejectedAtStart = params.get('tabby_rejected');

  const [payment, setPayment] = useState<PublicPayment | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'not-found' | 'error'>('loading');
  const [confirming, setConfirming] = useState(false);
  const [redirecting, setRedirecting] = useState<PayProvider | null>(null);
  const [startError, setStartError] = useState('');
  const [tabbyOpen, setTabbyOpen] = useState(false);
  const [tabbyEmail, setTabbyEmail] = useState('');

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    (async () => {
      try {
        let p = await callTamara<PublicPayment>({ action: 'info', id, sync, via });
        if (cancelled) return;
        setPayment(p);
        setState('ready');
        // Back from the payment page: the confirmation can take a few seconds to land
        if (result === 'success' && p.status === 'pending') {
          setConfirming(true);
          for (let i = 0; i < 5 && p.status === 'pending' && !cancelled; i++) {
            await wait(2500);
            p = await callTamara<PublicPayment>({ action: 'info', id, sync, via });
            if (!cancelled) setPayment(p);
          }
          if (!cancelled) setConfirming(false);
        }
      } catch (err) {
        if (cancelled) return;
        setState((err as Error).message === 'not_found' ? 'not-found' : 'error');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [id, result, sync, via]);

  const pay = async (provider: PayProvider) => {
    setStartError('');
    if (provider === 'tabby' && !EMAIL.test(tabbyEmail.trim())) {
      setStartError(ERRORS.bad_email);
      return;
    }
    setRedirecting(provider);
    try {
      const { url } = await callTamara<{ url: string }>({
        action: 'start',
        id,
        provider,
        ...(provider === 'tabby' ? { email: tabbyEmail.trim() } : {}),
      });
      window.location.href = url;
    } catch (err) {
      setRedirecting(null);
      setStartError(
        err instanceof PaymentError && err.message === 'tabby_rejected'
          ? tabbyRejection(err.details.reason)
          : ERRORS[(err as Error).message] ??
              'تعذر فتح صفحة الدفع الآن. حاول مرة أخرى بعد قليل، أو جرّب طريقة الدفع الأخرى، أو تواصل معنا عبر واتساب.'
      );
    }
  };

  const help = whatsappUrl(
    contact,
    payment?.ref ? `السلام عليكم، لدي استفسار عن الدفع لطلب رقم ${payment.ref}` : 'السلام عليكم، لدي استفسار عن رابط الدفع'
  );

  let body: React.ReactNode;
  if (!id) {
    body = <PayForm params={params} />;
  } else if (state === 'loading') {
    body = (
      <div className="py-12 flex justify-center text-slate-400">
        <Loader2 className="w-8 h-8 animate-spin" />
      </div>
    );
  } else if (state !== 'ready' || !payment) {
    body = (
      <Status
        icon={<XCircle className="w-10 h-10" />}
        tone="red"
        title={state === 'not-found' ? 'رابط الدفع غير صالح' : 'تعذر تحميل بيانات الدفع'}
        text={state === 'not-found' ? 'تأكد من فتح الرابط كاملًا كما وصلك، أو تواصل معنا لإرسال رابط جديد.' : 'حدّث الصفحة بعد قليل، أو تواصل معنا عبر واتساب.'}
      />
    );
  } else if (payment.status === 'paid') {
    body = (
      <Status
        icon={<CheckCircle className="w-10 h-10" />}
        tone="green"
        title="تم الدفع بنجاح"
        text={`شكرًا لك! وصلنا دفع ${formatSar(payment.amount)}${payment.paidVia ? ` عبر ${PROVIDER_LABEL[payment.paidVia]}` : ''}${payment.ref ? ` لطلب ${payment.ref}` : ''}، وسيتواصل معك فريق فضاء الشبكات لتأكيد الموعد.`}
      />
    );
  } else if (payment.status !== 'pending') {
    body = (
      <Status
        icon={<XCircle className="w-10 h-10" />}
        tone="slate"
        title={payment.status === 'refunded' ? 'تم استرداد هذا المبلغ' : 'تم إلغاء رابط الدفع'}
        text="إذا كنت تحتاج إلى رابط جديد تواصل معنا عبر واتساب."
      />
    );
  } else {
    const cardOk = cardPaymentsFor(payment.amount);
    const notice = confirming
      ? null
      : tabbyRejectedAtStart
        ? tabbyRejection(tabbyRejectedAtStart)
        : via === 'tabby' && result === 'cancel'
          ? TABBY_CANCELLED
          : via === 'tabby' && result === 'failure'
            ? tabbyRejection('not_available')
            : result === 'cancel'
        ? 'ألغيت عملية الدفع. يمكنك المحاولة مرة أخرى متى شئت.'
        : result === 'failure' || payment.lastAttempt === 'declined'
          ? `لم تكتمل عملية الدفع عبر تمارا. يمكنك المحاولة مرة أخرى${cardOk ? '، أو الدفع بالبطاقة' : '، أو التواصل معنا لطريقة دفع أخرى'}.`
          : result === 'success'
            ? 'لم يصلنا تأكيد الدفع بعد. إذا أكملت الدفع فسيظهر التأكيد خلال دقائق، ولا داعي للدفع مرة أخرى.'
            : null;
    body = (
      <>
        <div className="text-center mb-6">
          <span className="text-xs font-bold text-blue-600 dark:text-blue-400">
            {payment.ref ? `طلب رقم ${payment.ref}` : 'رابط دفع'}
          </span>
          <h1 className="text-xl sm:text-2xl font-black text-slate-900 dark:text-white mt-1">{payment.description}</h1>
          <p className="text-4xl font-black text-slate-900 dark:text-white mt-4" dir="rtl">
            {formatSar(payment.amount)}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-2">
            {cardOk
              ? 'ادفع بمدى أو البطاقة الائتمانية أو Apple Pay، أو قسّمها على دفعات عبر تمارا'
              : 'قسّمها على دفعات بدون فوائد عبر تمارا'}
          </p>
        </div>

        {confirming && (
          <div className="mb-4 p-3 rounded-xl bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800/60 text-blue-800 dark:text-blue-200 text-xs flex items-center gap-2">
            <Loader2 className="w-4 h-4 animate-spin flex-shrink-0" />
            <span>جارٍ تأكيد الدفع...</span>
          </div>
        )}
        {(notice || startError) && (
          <div className="mb-4 p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/60 text-amber-800 dark:text-amber-200 text-xs flex items-start gap-2">
            <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
            <span>{startError || notice}</span>
          </div>
        )}

        <div className="space-y-3">
          {cardOk && (
          <button
            type="button"
            onClick={() => pay('tuwaiqpay')}
            disabled={Boolean(redirecting) || confirming}
            className="w-full py-3.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold shadow-lg shadow-blue-600/30 transition flex items-center justify-center gap-2 cursor-pointer disabled:opacity-70 disabled:cursor-not-allowed"
          >
            {redirecting === 'tuwaiqpay' ? <Loader2 className="w-5 h-5 animate-spin" /> : <CreditCard className="w-5 h-5" />}
            <span>{redirecting === 'tuwaiqpay' ? 'جاري تحويلك لصفحة الدفع...' : 'ادفع بمدى أو البطاقة أو Apple Pay'}</span>
          </button>
          )}
          <button
            type="button"
            onClick={() => pay('tamara')}
            disabled={Boolean(redirecting) || confirming}
            className="w-full py-3.5 rounded-xl border-2 border-blue-600 text-blue-700 dark:text-blue-300 hover:bg-blue-50 dark:hover:bg-blue-950/40 font-bold transition flex items-center justify-center gap-2 cursor-pointer disabled:opacity-70 disabled:cursor-not-allowed"
          >
            {redirecting === 'tamara' && <Loader2 className="w-5 h-5 animate-spin" />}
            <span>{redirecting === 'tamara' ? 'جاري تحويلك إلى تمارا...' : 'قسّمها على دفعات عبر تمارا'}</span>
          </button>
          {TABBY_PAYMENTS &&
            (tabbyOpen ? (
              <div className="rounded-xl border-2 border-emerald-500 p-3 space-y-2">
                <Label text="بريدك الإلكتروني (تطلبه تابي)" required>
                  <input
                    type="email"
                    dir="ltr"
                    autoComplete="email"
                    value={tabbyEmail}
                    onChange={(e) => setTabbyEmail(e.target.value)}
                    placeholder="name@example.com"
                    className={inputClass}
                  />
                </Label>
                <button
                  type="button"
                  onClick={() => pay('tabby')}
                  disabled={Boolean(redirecting) || confirming}
                  className="w-full py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold transition flex items-center justify-center gap-2 cursor-pointer disabled:opacity-70 disabled:cursor-not-allowed"
                >
                  {redirecting === 'tabby' && <Loader2 className="w-5 h-5 animate-spin" />}
                  <span>{redirecting === 'tabby' ? 'جاري تحويلك إلى تابي...' : 'متابعة إلى تابي'}</span>
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setTabbyOpen(true)}
                disabled={Boolean(redirecting) || confirming}
                className="w-full py-3.5 rounded-xl border-2 border-emerald-500 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 font-bold transition flex flex-col items-center justify-center cursor-pointer disabled:opacity-70 disabled:cursor-not-allowed"
              >
                <span>ادفع لاحقًا مع تابي</span>
                <span className="text-[11px] font-semibold opacity-80">
                  4 دفعات بقيمة {formatSar(Math.round(((payment.amount * 1.015) / 4) * 100) / 100)} شهريًا أو حتى 12 شهرًا
                </span>
              </button>
            ))}
        </div>
      </>
    );
  }

  return (
    <div dir="rtl" className="min-h-screen flex flex-col bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-100 font-sans">
      <Navbar activeTab="home" onTabChange={() => {}} onOpenBooking={openBooking} />
      <main className="flex-grow py-16 sm:py-24 px-4">
        <div className="max-w-md mx-auto bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-xl p-6 sm:p-8">
          {body}
          <a
            href={help}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-4 w-full py-3 rounded-xl border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 font-semibold text-sm flex items-center justify-center gap-2 transition"
          >
            <MessageCircle className="w-4 h-4 text-emerald-600" />
            <span>تواصل معنا عبر واتساب</span>
          </a>
        </div>
      </main>
      <Footer onTabChange={() => {}} onOpenBooking={openBooking} />
    </div>
  );
};

const TONES = {
  green: 'bg-emerald-100 dark:bg-emerald-900/40 text-emerald-600 dark:text-emerald-400',
  red: 'bg-red-100 dark:bg-red-900/40 text-red-600 dark:text-red-400',
  slate: 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400',
};

const Status: React.FC<{ icon: React.ReactNode; tone: keyof typeof TONES; title: string; text: string }> = ({ icon, tone, title, text }) => (
  <div className="text-center py-4">
    <div className={`w-16 h-16 mx-auto rounded-full flex items-center justify-center mb-4 ${TONES[tone]}`}>{icon}</div>
    <h1 className="text-xl sm:text-2xl font-black text-slate-900 dark:text-white mb-2">{title}</h1>
    <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">{text}</p>
  </div>
);

export default PayPage;

const ERRORS: Record<string, string> = {
  bad_name: 'يرجى إدخال الاسم.',
  bad_phone: SAUDI_PHONE_ERROR,
  bad_amount: 'المبلغ يجب أن يكون بين 1 و 100,000 ريال.',
  bad_email: 'يرجى إدخال بريد إلكتروني صحيح، تطلبه تابي لإتمام الدفع.',
};

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** TuwaiqPay only takes 5–20,000 ريال, so the card option appears once the amount is in range */
const providerOptions = (amount: number): { value: PayProvider; title: string; note: string }[] => [
  ...(cardPaymentsFor(amount)
    ? [{ value: 'tuwaiqpay' as const, title: 'مدى / البطاقة / Apple Pay', note: 'ادفع المبلغ كاملًا بأمان عبر طويق باي.' }]
    : []),
  { value: 'tamara', title: 'قسّمها عبر تمارا', note: 'على دفعات بدون فوائد.' },
  ...(TABBY_PAYMENTS ? [{ value: 'tabby' as const, title: 'ادفع لاحقًا مع تابي', note: '4 دفعات بدون فوائد أو حتى 12 شهرًا.' }] : []),
];

const inputClass =
  'w-full px-4 py-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white text-sm focus:border-blue-600 focus:ring-2 focus:ring-blue-600/20 outline-none transition text-right';

const Label: React.FC<{ text: string; required?: boolean; children: React.ReactNode; hint?: string }> = ({ text, required, children, hint }) => (
  <label className="block">
    <span className="block text-xs sm:text-sm font-bold text-slate-800 dark:text-slate-100 mb-1.5">
      {text} {required && <span className="text-red-500">*</span>}
    </span>
    {children}
    {hint && <span className="block mt-1 text-[11px] text-slate-400 dark:text-slate-500">{hint}</span>}
  </label>
);

/** The customer enters who they are and the amount they were quoted, then goes to TuwaiqPay, Tamara or Tabby */
const PayForm: React.FC<{ params: URLSearchParams }> = ({ params }) => {
  const [name, setName] = useState(params.get('name') ?? '');
  const [phone, setPhone] = useState(params.get('phone') ?? '');
  const [amount, setAmount] = useState(params.get('amount') ?? '');
  const [ref, setRef] = useState(params.get('ref') ?? '');
  const [note, setNote] = useState(params.get('note') ?? '');
  const [provider, setProvider] = useState<PayProvider>(CARD_PAYMENTS ? 'tuwaiqpay' : 'tamara');
  const [email, setEmail] = useState(params.get('email') ?? '');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const value = Number(amount.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)).replace(',', '.'));
  const valid = Number.isFinite(value) && value >= 1 && value <= 100000;
  const options = providerOptions(value);
  const cardHint = cardRangeHint(value);
  // The amount can move out of TuwaiqPay's range after the customer picked the card
  const chosen: PayProvider = options.some((o) => o.value === provider) ? provider : 'tamara';

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (!name.trim()) return setError(ERRORS.bad_name);
    if (!normalizeSaudiPhone(phone)) return setError(ERRORS.bad_phone);
    if (!valid) return setError(ERRORS.bad_amount);
    if (chosen === 'tabby' && !EMAIL.test(email.trim())) return setError(ERRORS.bad_email);
    setLoading(true);
    try {
      const { url } = await callTamara<{ url: string }>({
        action: 'custom',
        name: name.trim(),
        phone,
        amount: Math.round(value * 100) / 100,
        ref: ref.trim(),
        note: note.trim(),
        provider: chosen,
        ...(chosen === 'tabby' ? { email: email.trim() } : {}),
      });
      window.location.href = url;
    } catch (err) {
      // Tabby declined: the payment exists, so continue on its page where another method can be picked
      if (err instanceof PaymentError && err.message === 'tabby_rejected' && err.details.id) {
        window.location.href = `/pay/?id=${err.details.id}&tabby_rejected=${encodeURIComponent(String(err.details.reason ?? 'not_available'))}`;
        return;
      }
      setLoading(false);
      setError(ERRORS[(err as Error).message] ?? 'تعذر فتح صفحة الدفع الآن. حاول مرة أخرى بعد قليل، أو جرّب طريقة الدفع الأخرى، أو تواصل معنا عبر واتساب.');
    }
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="text-center mb-2">
        <div className="w-14 h-14 mx-auto rounded-2xl bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-400 flex items-center justify-center mb-3">
          <CreditCard className="w-7 h-7" />
        </div>
        <h1 className="text-xl sm:text-2xl font-black text-slate-900 dark:text-white">الدفع الإلكتروني</h1>
        <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-1">
          {CARD_PAYMENTS
            ? 'ادفع قيمة خدمتك بمدى أو البطاقة أو Apple Pay، أو قسّمها على دفعات عبر تمارا'
            : 'ادفع قيمة خدمتك وقسّمها على دفعات بدون فوائد عبر تمارا'}
        </p>
      </div>

      <Label text="الاسم" required>
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} autoComplete="name" placeholder="مثال: محمد أحمد" className={inputClass} />
      </Label>
      <Label text="رقم الجوال" required>
        <input
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          dir="ltr"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          placeholder="05xxxxxxxx"
          className={inputClass}
        />
      </Label>
      <Label text="المبلغ (ريال)" required hint="المبلغ المتفق عليه مع فريق فضاء الشبكات">
        <input
          inputMode="decimal"
          dir="ltr"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          placeholder="0"
          className={`${inputClass} text-lg font-bold`}
        />
      </Label>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Label text="رقم الطلب (اختياري)">
          <input dir="ltr" value={ref} onChange={(e) => setRef(e.target.value)} maxLength={20} placeholder="FSN-123456" className={inputClass} />
        </Label>
        <Label text="مقابل (اختياري)">
          <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} placeholder="مثال: تركيب 4 كاميرات" className={inputClass} />
        </Label>
      </div>

      {options.length > 1 && (
      <fieldset>
        <legend className="block text-xs sm:text-sm font-bold text-slate-800 dark:text-slate-100 mb-1.5">طريقة الدفع</legend>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {options.map((option) => (
            <label
              key={option.value}
              className={`flex items-start gap-2 p-3 rounded-xl border cursor-pointer transition ${
                chosen === option.value
                  ? 'border-blue-600 bg-blue-50/70 dark:bg-blue-950/40 ring-2 ring-blue-600/20'
                  : 'border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800/60'
              }`}
            >
              <input
                type="radio"
                name="provider"
                checked={chosen === option.value}
                onChange={() => setProvider(option.value)}
                className="mt-1 accent-blue-600"
              />
              <span>
                <span className="block text-sm font-bold text-slate-900 dark:text-white">{option.title}</span>
                <span className="block text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">{option.note}</span>
              </span>
            </label>
          ))}
        </div>
        {cardHint && <p className="mt-2 text-[11px] text-slate-500 dark:text-slate-400">{cardHint}</p>}
      </fieldset>
      )}

      {chosen === 'tabby' && (
        <Label text="البريد الإلكتروني" required hint="تطلبه تابي لإتمام الدفع">
          <input type="email" dir="ltr" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.com" className={inputClass} />
        </Label>
      )}

      {error && (
        <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800/60 text-red-700 dark:text-red-300 text-xs flex items-start gap-2">
          <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      <button
        type="submit"
        disabled={loading}
        className="w-full py-3.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold shadow-lg shadow-blue-600/30 transition flex items-center justify-center gap-2 cursor-pointer disabled:opacity-70 disabled:cursor-not-allowed"
      >
        {loading ? <Loader2 className="w-5 h-5 animate-spin" /> : <CreditCard className="w-5 h-5" />}
        <span>
          {loading
            ? 'جاري تحويلك لصفحة الدفع...'
            : `ادفع${valid ? ` ${formatSar(value)}` : ''} ${provider === 'tamara' ? 'عبر تمارا' : provider === 'tabby' ? 'مع تابي' : 'بالبطاقة'}`}
        </span>
      </button>
    </form>
  );
};
