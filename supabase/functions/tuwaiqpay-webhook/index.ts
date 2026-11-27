// TuwaiqPay calls this when a bill we created is paid (it only notifies successful payments).
// Deployed with --no-verify-jwt: TuwaiqPay can't send a Supabase key, so the request is checked with
// the shared secret it sends in the x-signature header instead.
// Must answer 2xx within 5 seconds; otherwise TuwaiqPay retries 3 times and then gives up.
import { adminDb, json, type Payment } from '../_shared/tamara.ts';
import { PAID_STATUSES, verifyWebhookSecret } from '../_shared/tuwaiqpay.ts';

interface Notification {
  transactionDetails?: {
    transactionId?: string;
    merchantTransactionId?: string;
    transactionStatus?: string;
    paymentDate?: string;
    bill?: { id?: number; status?: string; amount?: number; currency?: { code?: string } };
  };
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  if (!verifyWebhookSecret(req)) {
    console.warn('tuwaiqpay webhook: bad secret');
    return json({ error: 'unauthorized' }, 401);
  }

  let event: Notification;
  try {
    event = await req.json();
  } catch {
    return json({ error: 'bad_request' }, 400);
  }
  const tx = event.transactionDetails;
  // Logged in full for audit (Supabase → Edge Functions → tuwaiqpay-webhook → Logs)
  console.log('tuwaiqpay webhook', JSON.stringify(event));
  if (!tx?.transactionId) return json({ ok: true, ignored: 'no transactionId' });

  try {
    const db = adminDb();
    const { data: bill } = await db
      .from('tuwaiqpay_bills')
      .select('bill_id, payment_id, amount, paid_at')
      .eq('transaction_id', tx.transactionId)
      .maybeSingle();
    // Not one of ours (e.g. a bill made from the TuwaiqPay app): nothing to update, don't make them retry
    if (!bill) return json({ ok: true, ignored: 'unknown transaction' });

    const paid =
      PAID_STATUSES.includes(String(tx.transactionStatus)) || String(tx.bill?.status).toUpperCase() === 'PAID';
    const amountMatches = Number(tx.bill?.amount) === Number(bill.amount) && (!tx.bill?.currency?.code || tx.bill.currency.code === 'SAR');
    const billMatches = tx.bill?.id === undefined || Number(tx.bill.id) === Number(bill.bill_id);
    if (!amountMatches || !billMatches) {
      console.error(`tuwaiqpay ${tx.transactionId}: bill/amount mismatch`, tx.bill?.id, tx.bill?.amount, 'expected', bill.bill_id, bill.amount);
      return json({ ok: true, ignored: 'mismatch' });
    }

    // Same payment notified again (retries, or SETTLED after PENDING_SETTLEMENT): keep the first paid_at
    const paidAt = bill.paid_at ?? (paid ? new Date().toISOString() : null);
    await db
      .from('tuwaiqpay_bills')
      .update({ transaction_status: tx.transactionStatus ?? null, paid_at: paidAt, webhook: event })
      .eq('bill_id', bill.bill_id);
    if (!paid) return json({ ok: true });

    const { data: payment } = await db.from('payments').select('*').eq('id', bill.payment_id).maybeSingle<Payment & { paid_via: string | null }>();
    if (!payment) return json({ ok: true });
    if (payment.status === 'paid') {
      if (payment.paid_via !== 'tuwaiqpay') {
        // Paid twice (Tamara first): the second amount needs a refund from the TuwaiqPay dashboard
        console.error(`tuwaiqpay ${tx.transactionId}: payment ${payment.id} was already paid via ${payment.paid_via} — refund needed`);
      }
      return json({ ok: true });
    }

    // A link the admin cancelled can still be paid before it expires: the money was taken, so it counts
    await db
      .from('payments')
      .update({ status: 'paid', paid_via: 'tuwaiqpay', paid_at: paidAt, updated_at: new Date().toISOString() })
      .eq('id', payment.id);
    console.log(`tuwaiqpay ${tx.transactionId} → payment ${payment.id} paid`);
    return json({ ok: true });
  } catch (err) {
    console.error('tuwaiqpay webhook failed', tx.transactionId, err);
    // Non-2xx so TuwaiqPay retries
    return json({ error: 'processing_failed' }, 500);
  }
});
