import { describe, it, expect, vi, beforeEach } from "vitest";

const revalidateTag = vi.fn();
vi.mock("next/cache", () => ({ revalidateTag: (t: string) => revalidateTag(t) }));

import { revalidateStorefrontAfterSale, SALE_BUST_MIN_MS, __resetSaleBustForTests } from "../lib/storefrontBust";

describe("revalidateStorefrontAfterSale", () => {
  beforeEach(() => { revalidateTag.mockClear(); __resetSaleBustForTests(); });

  it("refreshes the shop on the first sale", () => {
    expect(revalidateStorefrontAfterSale(1_000_000)).toBe(true);
    expect(revalidateTag).toHaveBeenCalledWith("storefront");
  });

  it("skips further sales inside the window, so a busy counter doesn't re-download the catalogue", () => {
    const t0 = 1_000_000;
    revalidateStorefrontAfterSale(t0);
    for (let i = 1; i <= 50; i++) revalidateStorefrontAfterSale(t0 + i * 1000);
    expect(revalidateTag).toHaveBeenCalledTimes(1);
  });

  it("refreshes again once the window has passed", () => {
    const t0 = 1_000_000;
    revalidateStorefrontAfterSale(t0);
    expect(revalidateStorefrontAfterSale(t0 + SALE_BUST_MIN_MS)).toBe(true);
    expect(revalidateTag).toHaveBeenCalledTimes(2);
  });
});
