import React, { useEffect, useRef } from 'react';
import { TABBY_PAYMENTS } from '../lib/tamara';

// Tabby's on-site messaging snippet ("4 payments of …, learn more") for a priced service.
// Docs: https://docs.tabby.ai/pay-in-4-custom-integration/on-site-messaging
// Shown when Tabby payments are switched on (VITE_TABBY_ENABLED), or on its own with
// VITE_TABBY_PROMO=true, and only if the public key and merchant code are set:
// VITE_TABBY_PUBLIC_KEY (pk_..., safe in the browser; never the secret key) and VITE_TABBY_MERCHANT_CODE.

const PUBLIC_KEY = import.meta.env.VITE_TABBY_PUBLIC_KEY ?? '';
const MERCHANT_CODE = import.meta.env.VITE_TABBY_MERCHANT_CODE ?? '';
const SCRIPT_URL = 'https://checkout.tabby.ai/tabby-promo.js';

export const TABBY_PROMO_ON =
  (TABBY_PAYMENTS || import.meta.env.VITE_TABBY_PROMO === 'true') && Boolean(PUBLIC_KEY && MERCHANT_CODE);

declare global {
  interface Window {
    TabbyPromo?: new (options: Record<string, unknown>) => unknown;
  }
}

// One script tag for the whole page, however many snippets it shows
let scriptLoading: Promise<void> | null = null;
const loadScript = () => {
  if (window.TabbyPromo) return Promise.resolve();
  scriptLoading ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = SCRIPT_URL;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      scriptLoading = null;
      reject(new Error('tabby-promo.js failed to load'));
    };
    document.head.appendChild(script);
  });
  return scriptLoading;
};

/** Tabby snippet for one price; renders nothing when Tabby is switched off */
export const TabbyPromo: React.FC<{ id: string; price: number; className?: string }> = ({ id, price, className }) => {
  const ref = useRef<HTMLDivElement>(null);
  // Tabby's docs: the container id must not be "TabbyPromo" (it would shadow the constructor)
  const elementId = `tabby-promo-${id.replace(/[^A-Za-z0-9_-]/g, '')}`;

  useEffect(() => {
    if (!TABBY_PROMO_ON || !(price > 0)) return;
    let cancelled = false;
    loadScript()
      .then(() => {
        if (cancelled || !ref.current || !window.TabbyPromo) return;
        // Re-initialise on every price change, as Tabby's docs ask
        ref.current.innerHTML = '';
        new window.TabbyPromo({
          selector: `#${elementId}`,
          currency: 'SAR',
          price: price.toFixed(2),
          lang: 'ar',
          source: 'product',
          shouldInheritBg: false,
          publicKey: PUBLIC_KEY,
          merchantCode: MERCHANT_CODE,
        });
      })
      .catch((err) => console.warn(err));
    return () => {
      cancelled = true;
    };
  }, [elementId, price]);

  if (!TABBY_PROMO_ON || !(price > 0)) return null;
  return <div id={elementId} ref={ref} className={className} />;
};
