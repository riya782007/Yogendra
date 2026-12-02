"use client";
import { useState, useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/ui/Toast";
import { updateProductAction, persistProductNameAction } from "@/app/actions/updateProduct";
import { repriceFromFormulaAction } from "@/app/actions/catalog";
import { alignContentToTitleAction, suggestProductTitlesAction } from "@/app/actions/aiContent";
import { computePrices, type PricingFormula } from "@/lib/pricing";
import { isGenericPimName } from "@/lib/content";

type Cat = { id: string; name: string; slug: string };
export type EditorProduct = {
  sku: string;
  name: string;
  categoryId: string;
  categorySlug: string;
  type: string;
  status: string;
  /** "all" | "wholesale" — backed by `products.wholesale_only` boolean in the DB. */
  visibility?: string;
  /** Newline / comma-joined list of label names. Resolved against the `labels` table on save. */
  labels?: string;
  basePriceRupees: number;
  qty: number;
  title: string;
  description: string;
  tags: string;        // newline-joined
  metaTitle: string;
  metaDescription: string;
  keywords: string;    // newline-joined
  specs: string;       // "Key: Value" lines
};

const label = "block text-xs font-medium text-muted mb-1.5";
const field =
  "w-full rounded-xl border border-sand bg-white px-3.5 py-2.5 text-sm text-ink focus:border-emerald focus:ring-2 focus:ring-emerald/20 outline-none transition";

export function ProductEditor({
  product,
  categories,
  formula,
  effective,
}: {
  product: EditorProduct;
  categories: Cat[];
  formula: PricingFormula;
  /** Override-aware effective prices (rupees). `custom` = explicit prices are pinned, so the
   *  formula below is NOT what the product actually sells for. */
  effective?: { retail: number; mrp: number; wholesale: number; custom: boolean };
}) {
  const router = useRouter();
  const { toast } = useToast();
  const [base, setBase] = useState(product.basePriceRupees);
  const [saving, setSaving] = useState(false);
  const [title, setTitle] = useState(product.title);
  const [name, setName] = useState(product.name);
  const [description, setDescription] = useState(product.description);
  const [titleAuto, setTitleAuto] = useState(!product.title || product.title.trim() === product.name.trim());
  useEffect(() => { if (titleAuto && !isGenericPimName(name)) setTitle(name); }, [name, titleAuto]);
  useEffect(() => {
    window.dispatchEvent(new CustomEvent("bd-product-name", { detail: name }));
  }, [name]);
  // SEO meta title should track the product name (owner: "title change ke baad SEO khud update ho, copy-
  // paste na karna pade"). It auto-fills as "<name> | BlytheDIVA" and keeps following the name UNTIL the
  // owner hand-edits it — then we respect their custom text and stop overwriting.
  const SEO_SUFFIX = " | BlytheDIVA";
  const deriveMeta = (n: string) => (n.trim() + SEO_SUFFIX).slice(0, 70);
  // Always start by following the product name — the owner's expectation is that the SEO title mirrors
  // the title he sets above. (Earlier this only kicked in when the saved meta was empty/matching, so
  // products with an older saved meta title "didn't take" the new name.) It keeps following the name
  // until the owner hand-edits the meta field in this session, at which point his custom text is kept.
  const [metaTitle, setMetaTitle] = useState(deriveMeta(product.name));
  const [metaAuto, setMetaAuto] = useState(true);
  useEffect(() => { if (metaAuto) setMetaTitle(deriveMeta(name)); }, [name, metaAuto]);
  // Meta description + keywords follow the product name too (owner: "description aur keywords bhi title
  // se update ho"). Built from the actual product name + its category, so they describe THIS piece — not
  // the old generic "gold hand accessory" text. Each keeps following the name until hand-edited here.
  const [categoryId, setCategoryId] = useState(product.categoryId);
  const catName = categories.find((c) => c.id === categoryId)?.name || "artificial jewellery";
  const catLc = catName.toLowerCase();
  const deriveDesc = (n: string) =>
    `Buy ${n.trim()} online at BlytheDIVA — ${catLc} for daily & festive wear at retail & wholesale prices from Sadar Bazar, Delhi. COD available, easy returns.`.slice(0, 180);
  const deriveKeywords = (n: string) => [
    n.trim(), `${n.trim()} online`, `${catLc} for women`, `${catLc} for wedding`,
    "artificial jewellery online India", `BlytheDIVA ${catLc}`,
  ].join("\n");
  const [metaDesc, setMetaDesc] = useState(deriveDesc(product.name));
  const [metaDescAuto, setMetaDescAuto] = useState(true);
  useEffect(() => { if (metaDescAuto) setMetaDesc(deriveDesc(name)); }, [name, metaDescAuto]);
  const [keywords, setKeywords] = useState(deriveKeywords(product.name));
  const [keywordsAuto, setKeywordsAuto] = useState(true);
  useEffect(() => { if (keywordsAuto) setKeywords(deriveKeywords(name)); }, [name, keywordsAuto]);
  // Owner's spec keywords (e.g. "necklace set, earrings, maang tikka, uncut kundan") → the AI uses
  // these to build a BlytheDIVA-style title + description.
  const [titleProductType, setTitleProductType] = useState("");
  const [specKeywords, setSpecKeywords] = useState("");
  const [suggesting, setSuggesting] = useState(false);
  // Image-scanned title OPTIONS the owner picks from (ChatGPT-style). Picking one aligns name+title+desc.
  const [titleOptions, setTitleOptions] = useState<string[]>([]);
  const [suggestingTitles, setSuggestingTitles] = useState(false);
  // Was the last title suggestion actually built from a PHOTO? null = not run yet. When false we show a
  // clear "add a photo" banner — because without an image the model can only echo the category (that's
  // what produced vague "Gold Hand Accessorie" titles; a photo yields ChatGPT-level "…Bracelet Watch…").
  const [titlesUsedPhoto, setTitlesUsedPhoto] = useState<boolean | null>(null);
  // Which AI wrote the titles, and why any other one failed (e.g. OpenAI out of credit).
  const [titleEngine, setTitleEngine] = useState<{ provider: string; notes: string[] } | null>(null);

  async function suggestTitles() {
    setSuggestingTitles(true); setTitleOptions([]);
    const keywords = specKeywords.split(/[,\n]/).map((k) => k.trim()).filter(Boolean);
    try {
      const res = await suggestProductTitlesAction({ name, categoryId, titleProductType, keywords, sku: product.sku, count: 4 });
      if (res.ok && res.titles?.length) {
        setTitleOptions(res.titles);
        setTitlesUsedPhoto(!!res.usedImage);
        setTitleEngine({ provider: res.provider ?? "", notes: res.notes ?? [] });
        if (res.usedImage) toast(`${res.titles.length} titles suggested — from the photo 📸. Pick the best one.`);
        else toast("Titles suggested from the product type and catalogue details.", "info");
      } else toast(res.error ?? "Couldn't suggest titles", "error");
    } catch {
      toast("Title suggestion timed out. Try again — the page is still usable.", "error");
    } finally {
      setSuggestingTitles(false);
    }
  }

  /** Apply the chosen title immediately. Do NOT await a vision server action — Next.js holds
   *  tabs, Back, and field edits until a pending action returns, and Netlify often never
   *  responds. Persist the name in the background; description stays until Save / Auto. */
  function pickTitle(t: string) {
    const next = t.trim();
    if (!next) return;
    setTitle(next);
    setName(next);
    setTitleAuto(true);
    setTitleOptions([]);
    persistProductNameAction(product.sku, next, next).then((r) => {
      if (!r.ok) toast(r.error ?? "Could not save the new name yet — press Save changes.", "error");
    }).catch(() => {});
    toast("Title applied. Edit anything else, then save.");
  }

  async function suggestTitle() {
    setSuggesting(true);
    const keywords = specKeywords.split(/[,\n]/).map((k) => k.trim()).filter(Boolean);
    try {
      const res = await suggestProductTitlesAction({ name, categoryId, titleProductType, keywords, sku: product.sku, count: 1 });
      const next = res.titles?.[0];
      if (!res.ok || !next) {
        toast(res.error ?? "Couldn't suggest a title", "error");
        return;
      }
      setName(next);
      setTitle(next);
      setTitleAuto(true);
      const copy = await alignContentToTitleAction({ name: next, category: catName, title: next, keywords, sku: product.sku });
      if (copy.ok && copy.description) setDescription(copy.description);
      toast(copy.ok ? "Title and description ready. Save changes to apply them." : copy.error ?? "Title ready. Enter a description and save.", copy.ok ? undefined : "error");
    } catch {
      toast("Auto title timed out. The page is still usable — try again.", "error");
    } finally {
      setSuggesting(false);
    }
  }

  const inr = (n: number) => "₹" + Math.round(n).toLocaleString("en-IN");
  // Use the SINGLE shared pricing engine (honours the build-up chain / overrides), so this preview
  // always matches the Pricing tab, catalogue and storefront — never the old flat multipliers.
  const ps = computePrices(Math.round((Number(base) || 0) * 100), formula);
  const retail = ps.retailPrice / 100;
  const mrp = ps.mrp / 100;
  const wholesale = ps.wholesaleRate / 100;

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    setSaving(true);
    // Do NOT wait for the AI description. On Netlify the rewrite can be killed at 10s and
    // never return — that is what left Save stuck on "Saving…". The name/title are already
    // in the fields; persist those now. If a description lands later, he can Save again.
    const fd = new FormData(form);
    fd.set("name", name);
    fd.set("title", title);
    fd.set("description", description);
    fd.set("meta_title", metaTitle);
    fd.set("meta_description", metaDesc);
    fd.set("keywords", keywords);
    try {
      const res = await updateProductAction(fd);
      if (res.ok) toast("Product saved ✓");
      else toast(res.error ?? "Could not save", "error");
    } catch {
      toast("Save timed out — check the name is stored, then try again.", "error");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-6 max-w-3xl">
      <input type="hidden" name="sku" value={product.sku} />

      {/* CORE DETAILS */}
      <section className="rounded-2xl border border-sand bg-white p-5 shadow-card">
        <h2 className="font-display text-xl text-ink mb-4">Core details</h2>
        <div className="grid sm:grid-cols-2 gap-4">
          <div className="sm:col-span-2">
            <label className={label}>Product name</label>
            <input name="name" value={name} onChange={(e) => setName(e.target.value)} className={field} required />
          </div>
          <div>
            <label className={label}>SKU <span className="text-muted/70">(editable — must be unique &amp; is scannable)</span></label>
            <input name="new_sku" defaultValue={product.sku} className={`${field} uppercase`} pattern="[A-Za-z0-9\-]+" title="Letters, numbers and hyphens only" />
          </div>
          <div>
            <label className={label}>Category</label>
            <select name="category_id" value={categoryId} onChange={(e) => setCategoryId(e.target.value)} className={field}>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </div>
          <div>
            <label className={label}>Type</label>
            <select name="type" defaultValue={product.type} className={field}>
              <option value="simple">Simple</option>
              <option value="configurable">Configurable (colours)</option>
            </select>
          </div>
          <div>
            <label className={label}>Status</label>
            <select name="status" defaultValue={product.status} className={field}>
              <option value="published">Published (visible on shop)</option>
              <option value="draft">Draft (hidden)</option>
              <option value="flagged">Flagged</option>
            </select>
          </div>
          <div>
            <label className={label}>Visibility</label>
            <select name="visibility" defaultValue={product.visibility} className={field}>
              <option value="all">Both storefronts (retail + wholesale)</option>
              <option value="retail">Retail only (hidden from wholesale)</option>
              <option value="wholesale">Wholesale only (hidden from retail shop)</option>
            </select>
          </div>
          <div className="sm:col-span-2">
            <label className={label}>Labels <span className="text-muted/70">(comma or newline — e.g. Bridal, Bestseller, New)</span></label>
            <input name="labels" defaultValue={product.labels} className={field} placeholder="Bridal, Bestseller" />
          </div>
          <div>
            <label className={label}>Base wholesale cost (₹)</label>
            <input
              name="base_price_rupees"
              type="number"
              min={1}
              step="1"
              value={base}
              onChange={(e) => setBase(Number(e.target.value))}
              className={field}
              required
            />
          </div>
          <div>
            <label className={label}>Stock quantity</label>
            {product.type === "configurable" ? (
              <>
                <input name="qty" type="number" value={product.qty} readOnly tabIndex={-1}
                  className={`${field} bg-cream/60 text-muted cursor-not-allowed`} />
                <p className="text-[11px] text-muted mt-1">Total across all colours. Edit each colour&apos;s stock on the <b>Variants</b> tab — this updates automatically.</p>
              </>
            ) : (
              <input name="qty" type="number" min={0} step="1" defaultValue={product.qty} className={field} />
            )}
          </div>
        </div>

        {/* price preview — show the REAL selling price. If custom prices are pinned (e.g. from
            import or the Pricing tab) we show those, not the formula, so it never misinforms. */}
        {effective?.custom ? (
          <div className="mt-4 rounded-xl bg-gold/10 border border-gold/30 px-4 py-3 text-sm flex flex-wrap gap-x-6 gap-y-1">
            <span className="text-gold-dark font-medium">Selling at (custom prices):</span>
            <span>Retail <b className="text-ink">{inr(effective.retail)}</b></span>
            <span>MRP <b className="text-ink">{inr(effective.mrp)}</b></span>
            <span>Wholesale <b className="text-ink">{inr(effective.wholesale)}</b></span>
            <span className="w-full text-xs text-muted/80">These are fixed custom prices, so changing the base cost above won&apos;t move them. To make every price follow the base + formula again, use the button below.</span>
            <div className="w-full mt-1.5">
              <button type="button"
                onClick={async () => {
                  if (!confirm("Reset this product to formula pricing?\n\nAll custom Retail / MRP / Wholesale prices — for this product AND every colour — will be cleared and recalculated from the Base wholesale cost using your pricing formula. Any special price set for a single colour will be lost.")) return;
                  const fd = new FormData(); fd.set("sku", product.sku);
                  await repriceFromFormulaAction(fd);
                  router.refresh();
                }}
                className="text-xs px-3.5 py-1.5 rounded-full bg-emerald text-white hover:opacity-90 transition-opacity">
                ↻ Follow pricing formula (clear custom prices)
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-4 rounded-xl bg-cream/60 px-4 py-3 text-sm flex flex-wrap gap-x-6 gap-y-1">
            <span className="text-muted">From your pricing formula:</span>
            <span>Retail <b className="text-ink">{inr(retail)}</b></span>
            <span>MRP <b className="text-ink">{inr(mrp)}</b></span>
            <span>Wholesale rate <b className="text-ink">{inr(wholesale)}</b></span>
          </div>
        )}
      </section>

      {/* STOREFRONT CONTENT */}
      <section className="rounded-2xl border border-sand bg-white p-5 shadow-card">
        <h2 className="font-display text-xl text-ink mb-1">Storefront content</h2>
        <p className="text-xs text-muted mb-4">What the customer reads on the product page.</p>
        <div className="space-y-4">
          {/* Spec keywords → AI title + description in BlytheDIVA house style */}
          <div className="rounded-xl border border-emerald/30 bg-emerald-mist/20 p-3">
            <label className={label}>Product type for titles
              <input value={titleProductType} onChange={(e) => { setTitleProductType(e.target.value); setTitleOptions([]); }}
                placeholder="e.g. Hair Accessory, Choti, Necklace Set" maxLength={80} disabled={suggesting || suggestingTitles}
                className={`${field} mt-1`} />
            </label>
            <label className={`${label} mb-1`}>Jewellery specifications <span className="text-muted/70">— 3–4 keywords for the AI</span></label>
            <input value={specKeywords} onChange={(e) => setSpecKeywords(e.target.value)}
              placeholder="e.g. necklace set, uncut kundan, earrings, maang tikka"
              className={field} />
            <div className="flex flex-wrap items-center gap-2 mt-2">
              <button type="button" onClick={suggestTitles} disabled={suggestingTitles || suggesting}
                className="text-xs px-3 py-1.5 rounded-full bg-ink text-white hover:bg-ink/90 disabled:opacity-50">
                {suggestingTitles ? "Analysing photo…" : "✨ Suggest 3–4 titles"}
              </button>
              <button type="button" onClick={suggestTitle} disabled={suggesting || suggestingTitles}
                className="text-xs px-3 py-1.5 rounded-full bg-emerald text-white hover:bg-emerald-dark disabled:opacity-50">
                {suggesting ? "Writing…" : "Auto title + description"}
              </button>
              <span className="text-[11px] text-muted">Uses the product photo and catalogue details to suggest short SEO titles that work across colour variants.</span>
            </div>

            {/* Image-scanned title options — pick one; name + title + description align to it. */}
            {titleOptions.length > 0 && (
              <div className="mt-3 rounded-xl border border-ink/15 bg-white p-3">
                {titlesUsedPhoto === false && (
                  <div className="mb-2 rounded-lg border border-gold/50 bg-gold/10 px-3 py-2 text-xs text-gold-dark">
                    Based on catalogue details. Add a product photo in the <b>Photos</b> tab for image-based suggestions.
                  </div>
                )}
                {titlesUsedPhoto === true && (
                  <p className="mb-2 text-[11px] text-emerald-dark">Based on the product photo and catalogue details.</p>
                )}
                {titleEngine && (
                  <p className="mb-2 text-[11px] text-muted">Written by <b className="text-ink">{titleEngine.provider}</b>
                    {titleEngine.notes.length > 0 && <span className="block text-rose">{titleEngine.notes.join(" · ")}</span>}</p>
                )}
                <p className="text-xs font-medium text-ink mb-2">Pick the best title <span className="text-muted font-normal">— it becomes the product name &amp; display title right away. Description is unchanged until you edit it or use Auto title + description.</span></p>
                <div className="space-y-1.5">
                  {titleOptions.map((t) => (
                    <button key={t} type="button" onClick={() => pickTitle(t)}
                      className="w-full text-left px-3 py-2 rounded-lg border border-sand hover:border-emerald hover:bg-emerald-mist/40 text-sm text-ink transition-colors">
                      {t}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
          <div>
            <label className={label}>Display title</label>
            <input name="title" value={title} onChange={(e) => { setTitle(e.target.value); setTitleAuto(false); }} className={field} />
          </div>
          <div>
            <label className={label}>Description</label>
            <textarea name="description" value={description} onChange={(e) => setDescription(e.target.value)} rows={6} className={field} />
          </div>
          <div>
            <label className={label}>Tags <span className="text-muted/70">(one per line or comma-separated — shown as chips & used for filtering)</span></label>
            <textarea name="tags" defaultValue={product.tags} rows={4} className={field} placeholder={"Necklace\nKundan\nwedding"} />
          </div>
          <div>
            <label className={label}>Specifications <span className="text-muted/70">(one per line, format “Key: Value”)</span></label>
            <textarea name="specs" defaultValue={product.specs} rows={6} className={`${field} font-mono text-[13px]`} placeholder={"Material: Brass alloy\nPlating: Anti-tarnish gold-tone\nOccasion: Wedding, festive"} />
          </div>
        </div>
      </section>

      {/* SEO */}
      <section className="rounded-2xl border border-sand bg-white p-5 shadow-card">
        <h2 className="font-display text-xl text-ink mb-1">SEO &amp; Google</h2>
        <p className="text-xs text-muted mb-4">How this page appears in Google search and gets found.</p>
        <div className="space-y-4">
          <div>
            <label className={label}>Meta title <span className="text-muted/70">(~60 chars · follows the product name automatically — edit to customise)</span></label>
            <input name="meta_title" value={metaTitle} onChange={(e) => { setMetaTitle(e.target.value); setMetaAuto(false); }} maxLength={70} className={field} />
          </div>
          <div>
            <label className={label}>Meta description <span className="text-muted/70">(~155 chars · follows the product name — edit to customise)</span></label>
            <textarea name="meta_description" value={metaDesc} onChange={(e) => { setMetaDesc(e.target.value); setMetaDescAuto(false); }} rows={3} maxLength={180} className={field} />
          </div>
          <div>
            <label className={label}>Keywords <span className="text-muted/70">(one per line · follows the product name — edit to customise)</span></label>
            <textarea name="keywords" value={keywords} onChange={(e) => { setKeywords(e.target.value); setKeywordsAuto(false); }} rows={4} className={field} placeholder={"Kundan necklace\nartificial jewellery Delhi\nnecklace for wedding"} />
          </div>
        </div>
      </section>

      {/* ACTIONS */}
      <div className="flex items-center gap-3 sticky bottom-0 bg-cream/80 backdrop-blur py-3">
        <button type="submit" disabled={saving} className="btn-primary px-6 py-2.5 text-sm font-medium disabled:opacity-60">
          {saving ? "Saving…" : "Save changes"}
        </button>
        {/* This used to link straight to the customer URL, /shop/<category>/<sku>. That URL 404s by
            design for anything a shopper must not see — a DRAFT, or a design with every colour sold
            out — which is exactly what the owner is usually looking at when he is in this editor. So
            the button reliably showed him "404: This page could not be found" on his own product.

            It now opens the staff preview instead, which renders the identical storefront page with
            the visibility gate lifted, so a draft and a sold-out design both look like what the
            customer would see. The preview screen carries its own "Open public page ↗" link for the
            real customer URL, so nothing is lost — the working link simply comes first. */}
        <Link
          href={`/admin/preview/${encodeURIComponent(product.sku)}`}
          target="_blank"
          className="text-sm text-emerald nav-link"
          title="Opens this design's page as a customer would see it — works for drafts and sold-out designs too. The real customer link is on that page."
        >
          View page ↗
        </Link>
        <Link href="/admin/catalogue" className="text-sm text-muted hover:text-ink ml-auto">← Back to catalogue</Link>
      </div>
    </form>
  );
}
