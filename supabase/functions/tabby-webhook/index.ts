// Tabby calls this when a payment changes (authorized, closed, rejected, expired, refunded...).
// Deployed with --no-verify-jwt: Tabby can't send a Supabase key, so the request is checked with the
// secret header we registered with the webhook instead. Tabby webhooks aren't signed, so the status
// is always re-read from Tabby's API, never taken from the notification body.
import { adminDb, json } from '../_shared/tamara.ts';
import { TabbyError, syncTabbyPayment, verifyTabbyWebhook } from '../_shared/tabby.ts';

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  if (!verifyTabbyWebhook(req)) {
    console.warn('tabby webhook: bad secret');
    return json({ error: 'unauthorized' }, 401);
  }

  let event: { id?: string; status?: string };
  try {
    event = await req.json();
  } catch {
    return json({ error: 'bad_request' }, 400);
  }
  if (!event.id) return json({ ok: true, ignored: 'no id' });

  try {
    const payment = await syncTabbyPayment(adminDb(), event.id);
    console.log(`tabby ${event.status} ${event.id} → ${payment ? `payment ${payment.id} ${payment.status}` : 'not a website payment'}`);
    return json({ ok: true });
  } catch (err) {
    console.error('tabby webhook failed', event.status, event.id, err instanceof TabbyError ? JSON.stringify(err.body) : err);
    // Non-200 so Tabby retries (up to 4 more times); the /pay page also re-checks when the customer returns
    return json({ error: 'processing_failed' }, 500);
  }
});
