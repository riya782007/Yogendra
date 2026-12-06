import { revalidateTag } from "next/cache";

/**
 * Refresh the shop's cached catalogue after a SALE-type stock change — at most once every
 * SALE_BUST_MIN_MS per server instance.
 *
 * Why (Dec 2026 cost review): every POS sale, hold, fulfilment and COD confirmation called
 * revalidateTag("storefront"). Each call empties ~10 catalogue caches, and the next visitor to each one
 * re-downloads the WHOLE catalogue (~5.6k products + ~13.8k variants) from Supabase. With hundreds of
 * stock movements a day this was ~3 GB/day of database egress and much of the Netlify function time.
 *
 * Safe because a sale only makes stock go DOWN:
 *  - POS billing and the estimate counter look stock up live, never from this cache.
 *  - Website checkout checks stock live (check_cart_stock) and every web order is HELD for the owner
 *    to accept, so a design that sold out a few minutes ago cannot be oversold.
 *  - The worst case is a just-sold-out design staying visible on the shop until the next refresh
 *    (normally within 10 minutes, at most the cache TTL).
 *
 * Restocks, returns, cancellations, manual adjustments and every catalogue edit still call
 * revalidateTag("storefront") directly, so new stock and edits appear on the shop at once.
 */
export const SALE_BUST_MIN_MS = 10 * 60 * 1000;

let lastSaleBust = 0;

export function revalidateStorefrontAfterSale(now: number = Date.now()): boolean {
  if (now - lastSaleBust < SALE_BUST_MIN_MS) return false;
  lastSaleBust = now;
  revalidateTag("storefront");
  return true;
}

/** Test hook. */
export function __resetSaleBustForTests() {
  lastSaleBust = 0;
}
