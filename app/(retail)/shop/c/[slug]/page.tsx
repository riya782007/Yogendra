export const revalidate = 900;
import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getCategories, getActivePromotions } from "@/lib/supabase/queries";
import { getShopSlice } from "@/lib/catalogSlice";
import { unstable_cache } from "next/cache";

// The full published catalogue is the same for every visitor, so cache it (3 min) instead of re-running
// the heavy all-products query on every category view. Product edits refresh within the window / via the
// "storefront" tag. Category-specific filter queries below stay live (they're light + scoped).
//
// Sept 2026 — that caching was described here but never actually applied, so the heavy read ran live on
// every category view and, like /shop, pushed the render past Netlify's 10s function limit.
// The cache is keyed by slug only (NOT by searchParams), so filtering and pagination below stay live.
async function loadCatalogueBaseUncached(slug: string) {
  const [slice, allCats, allPromos] = await Promise.all([
    getShopSlice({ categorySlug: slug, order: "sku" }),
    getCategories().catch(() => [] as any[]),
    getActivePromotions("retail").catch(() => [] as any[]),
  ]);
  return { products: slice.products, formula: slice.formula, allCats, allPromos };
}

async function loadCatalogueBaseSafe(slug: string) {
  const cached = await unstable_cache(
    async () => {
      const base = await loadCatalogueBaseUncached(slug);
      // Never pin an empty category for the whole window — fall through to a live read instead.
      return base.products.length ? base : null;
    },
    ["category-base-v1", slug],
    { tags: ["storefront"], revalidate: 3600 },
  )().catch(() => null);
  return cached ?? (await loadCatalogueBaseUncached(slug));
}
import { supabaseServer } from "@/lib/supabase/server";
import { ProductCard } from "@/components/site/ProductCard";
import { PromoHero } from "@/components/site/PromoHero";
import { Reveal } from "@/components/site/Reveal";
import { Back } from "@/components/site/Back";
import { FiltersPanel } from "@/components/site/FiltersPanel";
import { liveOffer } from "@/lib/offers";
import { matchesCategorySlug, categoryRef } from "@/lib/shopCatalog";

export async function generateMetadata(props: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const params = await props.params;
  const name = params.slug.charAt(0).toUpperCase() + params.slug.slice(1);
  return {
    title: `${name} — Artificial Jewellery`,
    description: `Shop ${name.toLowerCase()} from Blythe Diva. Premium artificial ${name.toLowerCase()} with COD and ₹80 flat shipping across India.`,
    keywords: [name, "artificial jewellery", "imitation jewellery", "online"],
  };
}

type SP = { sort?: string; min?: string; max?: string; stock?: string; sub?: string; style?: string; color?: string; disc?: string; rating?: string; label?: string; page?: string };

// PERFORMANCE: render products a page at a time. Rendering an entire category at once (could be hundreds
// or thousands of designs, each an image + two interactive islands) built a huge DOM that hydrated slowly
// and made scrolling stutter. 48 per page keeps the DOM small and scrolling smooth.
const PAGE_SIZE = 48;

export default async function CategoryPage(props: { params: Promise<{ slug: string }>; searchParams: Promise<SP> }) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  const sb = supabaseServer();
  const { products, formula, allCats, allPromos } = await loadCatalogueBaseSafe(params.slug);
  const cat = allCats.find((c) => c.slug === params.slug)
    || allCats.find((c) => c.slug.replace(/s$/, "") === params.slug.replace(/s$/, ""))
    || allCats.find((c) => (c.name || "").toLowerCase().replace(/\s+/g, "-") === params.slug);
  const catPromos = (allPromos ?? []).filter((p) => p.category?.slug === params.slug || (cat && p.category?.slug === cat.slug));
  let items = products.filter((p) => matchesCategorySlug(p, params.slug, cat));
  if (!cat && items.length === 0) notFound();
  const catName = items[0]?.category.name ?? cat?.name ?? params.slug;
  const noneAtAll = items.length === 0;

  const catItems = items;                                   // before filters — for accurate chip counts
  const catProductIds = (catItems as any[]).map((p) => p.id);

  // ---- Filter dimensions, all wired from the catalogue/inventory data ----
  // Type (subcategory), Style, Colour (from variants), Quick filters (labels).
  const [subsRes, stylesRes, varsRes, labelsRes] = await Promise.all([
    cat ? sb.from("subcategories").select("id,name,slug,sort").eq("category_id", cat.id).order("sort").order("name") : Promise.resolve({ data: [] as any[] }),
    cat ? sb.from("styles").select("id,name,slug,sort").eq("category_id", cat.id).order("sort").order("name") : Promise.resolve({ data: [] as any[] }),
    catProductIds.length ? sb.from("variants").select("product_id,color,qty").in("product_id", catProductIds) : Promise.resolve({ data: [] as any[] }),
    catProductIds.length ? sb.from("product_labels").select("product_id, labels(name,storefront)").in("product_id", catProductIds) : Promise.resolve({ data: [] as any[] }),
  ]);
  const subs = (subsRes.data as any[]) ?? [];
  const styles = (stylesRes.data as any[]) ?? [];

  // product → its subcategory ids (primary + many-to-many map)
  const prodSubs = new Map<string, Set<string>>();
  if (subs.length) {
    const { data: maps } = await sb.from("product_subcategory_map").select("product_id,subcategory_id").in("subcategory_id", subs.map((s) => s.id));
    for (const m of ((maps as any[]) ?? [])) { let set = prodSubs.get(m.product_id); if (!set) { set = new Set(); prodSubs.set(m.product_id, set); } set.add(m.subcategory_id); }
    for (const p of catItems as any[]) if (p.subcategory_id) { let set = prodSubs.get(p.id); if (!set) { set = new Set(); prodSubs.set(p.id, set); } set.add(p.subcategory_id); }
  }
  const inSub = (p: any, subId: string) => prodSubs.get(p.id)?.has(subId);
  const subBySlug = new Map(subs.map((s) => [s.slug, s.id]));
  const styleBySlug = new Map(styles.map((s) => [s.slug, s.id]));

  // product → colours (from variants); + the distinct colour list for chips
  const colourByProduct = new Map<string, Set<string>>();
  for (const v of ((varsRes.data as any[]) ?? [])) {
    const c = String(v.color ?? "").trim(); if (!c) continue;
    if ((v.qty ?? 0) <= 0) continue; // only show colours that are actually in stock (owner's note)
    let set = colourByProduct.get(v.product_id); if (!set) { set = new Set(); colourByProduct.set(v.product_id, set); } set.add(c);
  }
  const colourCounts = new Map<string, number>();
  for (const [, set] of colourByProduct) for (const c of set) colourCounts.set(c, (colourCounts.get(c) ?? 0) + 1);
  const colours = [...colourCounts.keys()].sort();

  // product → labels (quick filters)
  const labelByProduct = new Map<string, Set<string>>();
  const labelSet = new Set<string>();
  for (const r of ((labelsRes.data as any[]) ?? [])) {
    const nm = (r as any).labels?.name; if (!nm) continue;
    // Only customer-facing labels appear as storefront Quick filters — internal admin notes
    // (e.g. "inventory updated") are flagged storefront=false and skipped.
    if ((r as any).labels?.storefront === false) continue;
    let set = labelByProduct.get(r.product_id); if (!set) { set = new Set(); labelByProduct.set(r.product_id, set); } set.add(nm);
    labelSet.add(nm);
  }
  const labels = [...labelSet].sort();

  // ---- apply the active filters ----
  const activeSub = searchParams.sub && subBySlug.has(searchParams.sub) ? searchParams.sub : undefined;
  if (activeSub) { const sid = subBySlug.get(activeSub); items = items.filter((p) => inSub(p, sid)); }
  const activeStyle = searchParams.style && styleBySlug.has(searchParams.style) ? searchParams.style : undefined;
  if (activeStyle) { const stid = styleBySlug.get(activeStyle); items = items.filter((p: any) => p.style_id === stid); }
  const activeColor = searchParams.color && colourCounts.has(searchParams.color) ? searchParams.color : undefined;
  if (activeColor) items = items.filter((p: any) => colourByProduct.get(p.id)?.has(activeColor));
  const activeLabel = searchParams.label && labelSet.has(searchParams.label) ? searchParams.label : undefined;
  if (activeLabel) items = items.filter((p: any) => labelByProduct.get(p.id)?.has(activeLabel));

  const min = searchParams.min ? Number(searchParams.min) * 100 : 0;
  const max = searchParams.max ? Number(searchParams.max) * 100 : Infinity;
  const inStockOnly = searchParams.stock === "1";
  const minDisc = Number(searchParams.disc) || 0;
  const minRating = Number(searchParams.rating) || 0;
  items = items.filter((p) => {
    const o = liveOffer(p.base_wholesale, formula);
    return o.price >= min && o.price <= max
      && (!inStockOnly || p.qty > 0)
      && (minDisc <= 0 || o.offerPct >= minDisc)
      && (minRating <= 0 || (p.rating ?? 0) >= minRating);
  });
  if (searchParams.sort === "price") items = [...items].sort((a, b) => a.base_wholesale - b.base_wholesale);
  else if (searchParams.sort === "price-desc") items = [...items].sort((a, b) => b.base_wholesale - a.base_wholesale);
  else if (searchParams.sort === "rating") items = [...items].sort((a, b) => b.rating - a.rating);

  // ---- paginate the (filtered, sorted) list so we only render one page of cards ----
  const totalItems = items.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / PAGE_SIZE));
  const page = Math.min(Math.max(1, Number(searchParams.page) || 1), totalPages);
  const pageItems = items.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const qs = (extra: Partial<SP>) => {
    const m = { ...searchParams, ...extra } as Record<string, string | undefined>;
    // Any filter/sort change returns to page 1 (only explicit page links carry a page number).
    if (!("page" in extra)) delete m.page;
    const p = new URLSearchParams();
    Object.entries(m).forEach(([k, v]) => { if (v) p.set(k, String(v)); });
    const s = p.toString();
    return `/shop/c/${params.slug}${s ? `?${s}` : ""}`;
  };
  // Windowed page numbers: first, last, and a couple either side of the current page.
  const pageNums = (() => {
    const set = new Set<number>([1, totalPages, page, page - 1, page + 1, page - 2, page + 2]);
    return [...set].filter((n) => n >= 1 && n <= totalPages).sort((a, b) => a - b);
  })();
  const inp = "rounded-lg border border-sand px-3 py-1.5 text-sm bg-white outline-none focus:border-emerald w-24";
  const chip = (active: boolean, tone: "type" | "style" | "color" | "quick" = "type") => {
    const on = { type: "border-emerald bg-emerald-mist text-emerald", style: "border-gold bg-gold/15 text-gold-dark", color: "border-ink bg-ink text-white", quick: "border-wine bg-wine/10 text-wine" }[tone];
    return `px-3.5 py-1.5 rounded-full text-sm border transition-colors ${active ? on : "border-sand text-muted hover:border-emerald"}`;
  };
  const anyFilter = !!(activeSub || activeStyle || activeColor || activeLabel || searchParams.min || searchParams.max || inStockOnly || minDisc || minRating || searchParams.sort);
  // Active filters shown as removable chips beside the Filters button (visible even when collapsed).
  const activeChips: { label: string; href: string }[] = [];
  if (activeSub) activeChips.push({ label: subs.find((s) => s.slug === activeSub)?.name ?? "Type", href: qs({ sub: undefined }) });
  if (activeStyle) activeChips.push({ label: styles.find((s) => s.slug === activeStyle)?.name ?? "Style", href: qs({ style: undefined }) });
  if (activeColor) activeChips.push({ label: activeColor, href: qs({ color: undefined }) });
  if (activeLabel) activeChips.push({ label: activeLabel, href: qs({ label: undefined }) });
  if (minDisc) activeChips.push({ label: `${minDisc}%+ off`, href: qs({ disc: undefined }) });
  if (minRating) activeChips.push({ label: `${minRating}★ & up`, href: qs({ rating: undefined }) });
  if (inStockOnly) activeChips.push({ label: "In stock", href: qs({ stock: undefined }) });
  if (searchParams.min || searchParams.max) activeChips.push({ label: `₹${searchParams.min || 0}–${searchParams.max || "∞"}`, href: qs({ min: undefined, max: undefined }) });
  if (searchParams.sort) activeChips.push({ label: "Sorted", href: qs({ sort: undefined }) });
  const Row = ({ label, children }: { label: string; children: ReactNode }) => (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-[11px] uppercase tracking-wide text-muted w-16 shrink-0">{label}</span>
      {children}
    </div>
  );

  return (
    <div className="max-w-7xl mx-auto px-5 py-8">
      <div className="flex items-center justify-between gap-4 mb-2">
        <Back label="Back" />
        <div className="text-xs text-muted"><Link href="/shop" className="hover:text-emerald">Home</Link> / <span className="text-ink">{catName}</span></div>
      </div>
      {catPromos.length > 0 && <div className="rounded-2xl overflow-hidden mb-6 shadow-card"><PromoHero promos={catPromos} /></div>}
      <Reveal>
        <header className="text-center my-8">
          <p className="text-gold-dark tracking-[0.25em] uppercase text-xs">Collection</p>
          <h1 className="font-display text-5xl text-ink mt-1">{catName}</h1>
          <p className="text-muted mt-2">{items.length} designs · live pricing &amp; stock</p>
        </header>
      </Reveal>

      {/* ================= FILTERS (collapsed behind one button — Type/Style/Colour tucked inside) ===== */}
      <FiltersPanel activeCount={activeChips.length} activeChips={activeChips} clearHref={`/shop/c/${params.slug}`}>
        {/* Quick filters (labels) */}
        {labels.length > 0 && (
          <Row label="Quick">
            {labels.map((l) => <Link key={l} href={qs({ label: activeLabel === l ? undefined : l })} className={chip(activeLabel === l, "quick")}>{l}</Link>)}
          </Row>
        )}

        {/* Type (subcategory) */}
        {subs.length > 0 && (
          <Row label="Type">
            <Link href={qs({ sub: undefined })} className={chip(!activeSub, "type")}>All ({catItems.length})</Link>
            {subs.map((s) => { const n = (catItems as any[]).filter((p) => inSub(p, s.id)).length; if (n === 0) return null;
              return <Link key={s.id} href={qs({ sub: activeSub === s.slug ? undefined : s.slug })} className={chip(activeSub === s.slug, "type")}>{s.name} ({n})</Link>; })}
          </Row>
        )}

        {/* Style */}
        {styles.length > 0 && (
          <Row label="Style">
            {styles.map((s) => <Link key={s.id} href={qs({ style: activeStyle === s.slug ? undefined : s.slug })} className={chip(activeStyle === s.slug, "style")}>{s.name}</Link>)}
          </Row>
        )}

        {/* Colour */}
        {colours.length > 0 && (
          <Row label="Colour">
            {colours.map((c) => <Link key={c} href={qs({ color: activeColor === c ? undefined : c })} className={`text-xs ${chip(activeColor === c, "color")}`}>{c} ({colourCounts.get(c)})</Link>)}
          </Row>
        )}

        {/* Discount + Rating */}
        <Row label="Discount">
          {[["", "Any"], ["10", "10%+"], ["20", "20%+"], ["30", "30%+"]].map(([k, lbl]) => (
            <Link key={k} href={qs({ disc: k || undefined })} className={`text-xs ${chip((searchParams.disc ?? "") === k, "type")}`}>{lbl}</Link>
          ))}
        </Row>
        <Row label="Rating">
          {[["", "Any"], ["4", "4★ & up"], ["4.5", "4.5★ & up"]].map(([k, lbl]) => (
            <Link key={k} href={qs({ rating: k || undefined })} className={`text-xs ${chip((searchParams.rating ?? "") === k, "type")}`}>{lbl}</Link>
          ))}
        </Row>

        {/* Price + in stock + sort */}
        <div className="flex flex-wrap items-end gap-3 pt-1 border-t border-sand/60">
          <form className="flex items-end gap-2" action={`/shop/c/${params.slug}`}>
            {(["sort", "stock", "sub", "style", "color", "disc", "rating", "label"] as const).map((k) => searchParams[k] ? <input key={k} type="hidden" name={k} value={searchParams[k]} /> : null)}
            <label className="text-xs text-muted">Min ₹<input name="min" defaultValue={searchParams.min} inputMode="numeric" className={`${inp} block mt-1`} /></label>
            <label className="text-xs text-muted">Max ₹<input name="max" defaultValue={searchParams.max} inputMode="numeric" className={`${inp} block mt-1`} /></label>
            <button className="px-4 py-1.5 rounded-full bg-ink text-white text-sm">Apply</button>
          </form>
          <Link href={qs({ stock: inStockOnly ? undefined : "1" })} className={chip(inStockOnly, "type")}>In stock only</Link>
          <div className="flex items-center gap-1.5 ml-auto text-sm">
            <span className="text-muted">Sort:</span>
            {[["", "Featured"], ["price", "Price ↑"], ["price-desc", "Price ↓"], ["rating", "Top rated"]].map(([k, label]) => (
              <Link key={k} href={qs({ sort: k || undefined })} className={`px-2.5 py-1 rounded-full border text-xs transition-colors ${(searchParams.sort ?? "") === k ? "border-emerald text-emerald bg-emerald-mist" : "border-sand text-muted hover:border-emerald"}`}>{label}</Link>
            ))}
          </div>
        </div>
      </FiltersPanel>

      {items.length === 0 ? (
        noneAtAll ? (
          <div className="text-center py-16">
            <p className="text-ink font-medium">New designs are on their way to this collection.</p>
            <p className="text-muted text-sm mt-1">Browse the <Link href="/shop" className="text-emerald nav-link">full collection</Link> in the meantime.</p>
          </div>
        ) : (
          <p className="text-center text-muted py-12">No designs match these filters. <Link href={`/shop/c/${params.slug}`} className="text-emerald nav-link">Clear filters</Link></p>
        )
      ) : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-5">
            {pageItems.map((p, i) => (<Reveal key={p.sku} delay={(i % 4) * 70}><ProductCard p={{ ...(p as any), category: categoryRef(p), colors: [...(colourByProduct.get((p as any).id) ?? [])] }} formula={formula} /></Reveal>))}
          </div>

          {totalPages > 1 && (
            <nav className="mt-10 flex flex-wrap items-center justify-center gap-2" aria-label="Pagination">
              {page > 1 && <Link href={qs({ page: String(page - 1) })} className="px-3.5 py-2 rounded-full border border-sand text-sm text-ink hover:border-emerald transition-colors">← Prev</Link>}
              {pageNums.map((n, idx) => {
                const gap = idx > 0 && n - pageNums[idx - 1] > 1;
                return (
                  <span key={n} className="flex items-center gap-2">
                    {gap && <span className="text-muted px-1">…</span>}
                    <Link href={qs({ page: n === 1 ? undefined : String(n) })} aria-current={n === page ? "page" : undefined}
                      className={`min-w-[2.4rem] text-center px-3 py-2 rounded-full text-sm border transition-colors ${n === page ? "border-emerald bg-emerald-mist text-emerald font-semibold" : "border-sand text-muted hover:border-emerald"}`}>{n}</Link>
                  </span>
                );
              })}
              {page < totalPages && <Link href={qs({ page: String(page + 1) })} className="px-3.5 py-2 rounded-full border border-sand text-sm text-ink hover:border-emerald transition-colors">Next →</Link>}
            </nav>
          )}
          <p className="mt-3 text-center text-xs text-muted">Showing {(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, totalItems)} of {totalItems} designs</p>
        </>
      )}
    </div>
  );
}
