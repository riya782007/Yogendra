"use server";
/** AI product-page content generation (Listing Agent). Explicit button only — never on render. */
import { revalidatePath, revalidateTag } from "next/cache";
import { preferredTitle } from "@/lib/content.base";
import { supabaseServer } from "@/lib/supabase/server";
import { getProductBySku, getPublishedProducts } from "@/lib/supabase/queries";
import { generateProductContent, generateTitleOptions, fallbackProductContent } from "@/lib/ai/listingAgent";
import { requirePerm } from "@/lib/auth";

export type ContentResult = { ok: boolean; sku: string; provider?: string; fallbackUsed?: boolean; title?: string; error?: string };

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function nameForAi(name: string | null | undefined, sku: string): string {
  let n = (name ?? "").replace(/\s*\([^)]*\)\s*$/, "");
  if (sku) n = n.replace(new RegExp(`\\b${esc(sku)}\\b`, "ig"), " ");
  n = n.replace(/\s+/g, " ").trim();
  return /^[A-Za-z]{1,4}[-\s]?\d{1,6}[A-Za-z]?$/.test(n) ? "" : n;
}
function stripCode(title: string | undefined, sku: string): string {
  let t = title ?? "";
  if (sku) t = t.replace(new RegExp(`\\b${esc(sku)}\\b`, "ig"), " ");
  t = t.replace(/\b[A-Za-z]{1,4}\d{1,6}[A-Za-z]?\b/g, " ");
  return t.replace(/\s{2,}/g, " ").replace(/\s+([,.])/g, "$1").replace(/^[\s\-–|]+|[\s\-–|]+$/g, "").trim();
}

async function fetchProductImage(p: any, budgetMs = 4_000): Promise<{ imageBase64?: string; imageMime?: string; hadPhoto?: boolean }> {
  try {
    const prodImgs = (p.images ?? []).filter((i: any) => typeof i?.path === "string" && /^https?:\/\//i.test(i.path));
    const originals = prodImgs.filter((i: any) => ["source", "flatlay"].includes(i.kind));
    const variants = (p.variants ?? []).flatMap((v: { image_paths?: string[] }) => v.image_paths ?? []);
    const images = [...new Set<string>([
      ...originals.map((i: any) => i.path), ...prodImgs.map((i: any) => i.path),
      ...variants, p.thumbnail_path,
    ].filter((path) => typeof path === "string" && /^https?:\/\//i.test(path)))];
    const deadline = Date.now() + budgetMs;
    for (const path of images) {
      const smaller = /res\.cloudinary\.com\/[^/]+\/image\/upload\//.test(path) && !/\/upload\/[a-z]_/.test(path)
        ? path.replace("/image/upload/", "/image/upload/w_1000,q_80,f_jpg/") : path;
      for (const url of new Set([smaller, path])) {
        const left = deadline - Date.now();
        if (left < 100) return { hadPhoto: true };
        try {
          const response = await fetch(url, { signal: AbortSignal.timeout(Math.min(left, 1_250)) });
          const imageMime = response.headers.get("content-type")?.split(";")[0];
          if (!response.ok || !imageMime || !/^image\/(jpeg|png|webp|gif)$/.test(imageMime)) continue;
          const bytes = await response.arrayBuffer();
          if (bytes.byteLength > 0 && bytes.byteLength <= 6 * 1024 * 1024) {
            return { imageBase64: Buffer.from(bytes).toString("base64"), imageMime, hadPhoto: true };
          }
        } catch { /* Try the next product image within the same deadline. */ }
      }
    }
    return { hadPhoto: images.length > 0 };
  } catch {
    return { hadPhoto: true };
  }
}

/**
 * "Generate AI page" — ROOT CAUSE OF "AI page generator is not working" (Oct 2026)
 * ============================================================================================
 * Same trap as alignContentToTitleAction below. Worst case for one product used to be:
 *     photo download 4 s  +  vision model 30 s (+1 retry 30 s)  +  second provider 30 s  +  groq 18 s
 * Netlify kills a server action at 10 s, so on any slow model the request died, nothing was saved and
 * the button just "did nothing". "Generate all AI pages" looped EVERY published product inside ONE
 * request, so it could never finish at all.
 *
 * Now every call fits a hard budget (GEN_BUDGET_MS, well under 10 s):
 *   1. read the photo (≤ 2.5 s) and ask the vision model, until ~5.5 s in;
 *   2. if that hasn't answered, a fast text-only model (from name, category, style, polish, colours);
 *   3. if even that is too slow: a product that has NO page yet gets the standard written-from-fields
 *      page (clearly marked as such in the result); a product that already HAS a page keeps it — a slow
 *      model must never overwrite good copy with a template.
 */
const GEN_BUDGET_MS = 8_000;
/** Admin note added to a product when the AI writes its page — remove it once the page is checked. */
const AI_NOTE = "AI page – check";
const within = <T,>(p: Promise<T>, ms: number): Promise<T | null> =>
  ms <= 0 ? Promise.resolve(null)
    : Promise.race([p.catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), ms))]);

export async function generateContentAction(sku: string, keywords?: string[]): Promise<ContentResult> {
  const t0 = Date.now();
  const left = () => GEN_BUDGET_MS - (Date.now() - t0);
  if (!(await requirePerm("catalog.ai"))) return { ok: false, sku, error: "not permitted" };
  const p = await getProductBySku(sku);
  if (!p) return { ok: false, sku, error: "not found" };
  const sb = supabaseServer();
  const colors = (p.variants ?? []).map((v) => v.color ?? "").filter(Boolean);
  const polishes = (p.variants ?? []).map((v: any) => v.polish ?? "").filter(Boolean);
  const { data: st } = (p as any).style_id ? await sb.from("styles").select("name").eq("id", (p as any).style_id).maybeSingle() : { data: null as any };
  const fields = {
    name: nameForAi(p.name, p.sku), sku: p.sku, categoryName: p.category?.name,
    subcategoryName: (p as any).subcategory?.name, styleName: (st as any)?.name, polishes, colors,
    keywords: (keywords ?? []).map((k) => k.trim()).filter(Boolean),
  };

  // Start the fast text-only model AT ONCE and, in parallel, read the photo and ask the vision model.
  // Use the vision answer if it lands in time (better: it has seen the piece), else the text one.
  // (Before: vision got ~5 s, then text only the ~2 s left — so on any slow minute both missed.)
  const errors: string[] = [];
  const onLog = (e: any) => { if (e && e.ok === false && e.error) errors.push(`${e.provider}: ${String(e.error).slice(0, 140)}`); };
  const isReal = (r: any) => r && r.provider !== "deterministic";
  const textP = generateProductContent(fields as any, { visionFirst: false, timeoutMs: Math.max(1_500, left() - 900), onLog }).catch(() => null);
  const img = (await within(fetchProductImage(p), Math.min(2_500, left() - 4_500))) ?? {};
  const visionP = img.imageBase64
    ? generateProductContent({ ...fields, imageBase64: img.imageBase64, imageMime: img.imageMime } as any,
        { visionFirst: true, imageDetail: "low", timeoutMs: Math.max(1_500, left() - 1_200), onLog }).catch(() => null)
    : null;
  let res: Awaited<ReturnType<typeof generateProductContent>> | null = null;
  if (visionP) { const v = await within(visionP, left() - 1_200); if (isReal(v)) res = v; }
  if (!res) { const t = await within(textP, left() - 500); if (isReal(t)) res = t; }
  if (!res) {
    if ((p as any).generated_content?.title) {
      // Keep good copy rather than overwrite it with a template — and say WHY nothing came back.
      const why = errors.length ? ` (${[...new Set(errors)].join("; ")})` : "";
      return { ok: false, sku, error: errors.length
        ? `The AI service returned an error, so the existing page was kept${why}.`
        : "The AI took too long — the existing page was kept. Try again in a minute." };
    }
    res = fallbackProductContent(fields as any);
  }
  const { content, provider, fallbackUsed } = res;
  content.title = stripCode(content.title, p.sku) || content.title;
  // The shop's own sub-category / category is the truth for "what is this" — the model sometimes
  // reads a photo of a hair choti on a bride as a "Necklace Set" (Oct 2026). Pin specs.Category to it.
  const shopType = ((p as any).subcategory?.name || p.category?.name || "").trim();
  if (shopType && !/^(jewell?ery|all|others?|misc\w*)$/i.test(shopType)) {
    content.specs = { ...(content.specs ?? {}), Category: shopType };
  }
  // Mark who wrote it, so the store can show the "written with AI" note on AI pages only.
  content.source = provider === "template" ? "template" : "ai";
  content.generatedAt = new Date().toISOString();
  // Owner, Oct 2026: flag AI-written pages with an admin NOTE (never shown to customers) so staff can
  // find them, check type/polish, and remove the note once the page is corrected.
  // Read the notes fresh (getProductBySku may not select them) so existing notes are never wiped.
  const { data: cur } = await sb.from("products").select("admin_tags").eq("id", p.id).maybeSingle();
  const tags: string[] = Array.isArray((cur as any)?.admin_tags) ? (cur as any).admin_tags : [];
  const admin_tags = content.source === "ai" && !tags.some((t) => /^ai page/i.test(t)) ? [...tags, AI_NOTE] : tags;
  // Owner, Oct 2026: "AI title generate krke publish kiya, storefront par name update nahi hua." The trade
  // portal, POS and product cards show products.name — so when the name is still only a code
  // ("RRE5327"), the AI title becomes the name too. A real name the owner typed is never replaced.
  const renamed = content.source === "ai" && !preferredTitle({ name: p.name, sku: p.sku }) && !!content.title?.trim();
  const patch: Record<string, any> = { generated_content: content, admin_tags };
  if (renamed) patch.name = content.title.trim().slice(0, 140);
  const { error } = await sb.from("products").update(patch).eq("id", p.id);
  if (error) return { ok: false, sku, error: error.message };
  revalidatePath(`/shop/${p.category.slug}/${sku}`);
  revalidatePath("/admin/catalogue");
  if (renamed) { revalidateTag("storefront"); revalidateTag("trade-catalog"); revalidatePath("/trade"); }
  return { ok: true, sku, provider, fallbackUsed, title: content.title };
}

/** SKUs of published products that have no AI page yet — the "write missing pages" button walks
 *  this list ONE product per request, so each request fits the host's 10-second limit. */
export async function listProductsMissingAiAction(): Promise<{ skus: string[]; total: number }> {
  if (!(await requirePerm("catalog.ai"))) return { skus: [], total: 0 };
  const products = await getPublishedProducts();
  const skus = products.map((p: any) => p.sku);
  if (!skus.length) return { skus: [], total: 0 };
  const sb = supabaseServer();
  const have = new Set<string>();
  for (let i = 0; i < skus.length; i += 300) {
    const { data } = await sb.from("products").select("sku,generated_content").in("sku", skus.slice(i, i + 300));
    for (const r of ((data as any[]) ?? [])) if (r.generated_content?.title) have.add(r.sku);
  }
  const missing = skus.filter((s: string) => !have.has(s));
  return { skus: missing, total: skus.length };
}

export async function suggestProductTitlesAction(input: {
  name: string; categoryId?: string; titleProductType?: string; keywords?: string[]; sku?: string; count?: number;
}): Promise<{ ok: boolean; titles?: string[]; provider?: string; usedImage?: boolean; notes?: string[]; error?: string }> {
  const deadline = Date.now() + 9_000;
  if (!(await requirePerm("catalog.edit"))) return { ok: false, error: "not permitted" };
  const sku = (input.sku ?? "").trim();
  try {
    const p = sku ? await getProductBySku(sku) : null;
    if (sku && !p) return { ok: false, error: "Product not found." };
    const sb = supabaseServer();
    const selectedCategory = input.categoryId && input.categoryId !== p?.category_id;
    const styleId = (p as { style_id?: string } | null)?.style_id;
    const sub = (p as { subcategory?: { name?: string }; subcategory_id?: string } | null);
    const [image, style, category, subcategory] = await Promise.all([
      p ? fetchProductImage(p, Math.max(0, Math.min(2_200, deadline - Date.now() - 5_000))) : Promise.resolve(null),
      styleId ? within(Promise.resolve(sb.from("styles").select("name").eq("id", styleId).maybeSingle()), 1_200) : null,
      selectedCategory ? within(Promise.resolve(sb.from("categories").select("name").eq("id", input.categoryId!).maybeSingle()), 1_200) : null,
      !selectedCategory && sub?.subcategory_id && !sub.subcategory?.name
        ? within(Promise.resolve(sb.from("subcategories").select("name").eq("id", sub.subcategory_id).maybeSingle()), 1_200) : null,
    ]);
    if (selectedCategory && !category?.data?.name) return { ok: false, error: "Could not read the selected category." };
    if (image?.hadPhoto && !image.imageBase64) return { ok: false, error: "The product photo could not be loaded. Check the Photos tab and try again." };

    const result = await generateTitleOptions({
      sku,
      name: nameForAi(input.name || p?.name, sku),
      titleProductType: input.titleProductType?.slice(0, 80),
      categoryName: category?.data?.name ?? p?.category?.name,
      subcategoryName: selectedCategory ? undefined : sub?.subcategory?.name ?? subcategory?.data?.name,
      styleName: style?.data?.name,
      polishes: p?.variants.map((v) => v.polish ?? "").filter(Boolean),
      colors: p?.variants.map((v) => v.color ?? "").filter(Boolean),
      keywords: (input.keywords ?? []).map((keyword) => keyword.trim()).filter(Boolean).slice(0, 20),
      imageBase64: image?.imageBase64,
      imageMime: image?.imageMime,
    }, input.count, Math.max(0, deadline - Date.now()));

    if (!result.titles.length) {
      const details = result.errors.length ? ` ${result.errors.join(" · ")}` : "";
      return { ok: false, error: `No usable titles were returned.${details} Try again or add confirmed jewellery specs.` };
    }
    return { ok: true, titles: result.titles, provider: result.provider, usedImage: result.usedImage, notes: result.errors };
  } catch {
    return { ok: false, error: "Could not suggest titles for this product." };
  }
}

/**
 * Rewrite the DESCRIPTION to match a title the owner just picked.
 *
 * ROOT CAUSE OF "title pick krne ke baad it too slow / Saving… struck" (Sept 2026)
 * ============================================================================================
 * This action used to re-read the product photo and run a VISION model on it. Count the budget it
 * was given, against the host it runs on:
 *
 *     fetchProductImage()                    up to 12,000 ms   (AbortSignal.timeout(12_000))
 *     vision model call                      up to 30,000 ms   (providers.ts: imageBase64 ? 30_000)
 *     ------------------------------------------------------------------
 *     worst case                             ~42 s
 *     Netlify kills a synchronous function at 10 s.
 *
 * So on a slow photo or a slow model this action COULD NOT finish — the function was killed
 * mid-flight, the server action never returned, and the owner sat watching "Saving…" forever. It
 * was never a UI bug; the work was configured for a long-running server and deployed onto a
 * 10-second one.
 *
 * TWO CHANGES, both about fitting the host:
 *
 * 1. NO VISION HERE. The photo is what "Suggest 3-4 titles" reads, and by this point the owner has
 *    ALREADY picked the title it produced — the title itself states what the piece is. Re-reading
 *    the image to write a matching paragraph buys almost nothing and costs the 12s download plus
 *    the vision premium. This is now a text-only call built from the title, category, sub-category,
 *    style and polishes.
 *
 * 2. A HARD BUDGET. Whatever happens, this returns inside BUDGET_MS — comfortably under the host's
 *    limit — so the owner always gets an answer instead of a dead request. If the model is slow he
 *    gets his title with a clear note to write the description himself, which is a normal minute of
 *    work; before, he got a stuck page and an unsaved product.
 */
const ALIGN_BUDGET_MS = 4_000;

export async function alignContentToTitleAction(input: { sku?: string; name?: string; category?: string; title: string; keywords?: string[] }): Promise<{ ok: boolean; title?: string; description?: string; provider?: string; error?: string }> {
  if (!(await requirePerm("catalog.edit"))) return { ok: false, error: "not permitted" };
  const chosen = (input.title ?? "").trim();
  if (!chosen) return { ok: false, error: "No title chosen" };
  const skuStr = (input.sku ?? "").trim();

  const work = (async () => {
    let subcategoryName: string | undefined, styleName: string | undefined, polishes: string[] = [];
    if (input.sku) {
      const p = await getProductBySku(input.sku);
      if (p) {
        subcategoryName = !input.category || input.category === p.category?.name ? (p as any).subcategory?.name : undefined;
        polishes = (p.variants ?? []).map((v: any) => v.polish ?? "").filter(Boolean);
        if ((p as any).style_id) {
          const { data: st } = await supabaseServer().from("styles").select("name").eq("id", (p as any).style_id).maybeSingle();
          styleName = (st as any)?.name;
        }
      }
    }
    // No imageBase64 and no visionFirst — see note above.
    const { content, provider } = await generateProductContent({
      name: nameForAi(input.name ?? chosen, skuStr), sku: input.sku || chosen, categoryName: input.category,
      subcategoryName, styleName, polishes, colors: [],
      keywords: (input.keywords ?? []).map((k) => k.trim()).filter(Boolean),
      lockedTitle: chosen,
    } as any);
    return { ok: true as const, title: chosen, description: content.description, provider };
  })();

  const timeout = new Promise<{ ok: false; title: string; error: string }>((resolve) =>
    setTimeout(() => resolve({
      ok: false,
      title: chosen,
      error: "The title is set, but the description took too long to write — please type it yourself and Save.",
    }), ALIGN_BUDGET_MS),
  );

  try {
    return await Promise.race([work, timeout]);
  } catch (e) {
    return { ok: false, title: chosen, error: e instanceof Error ? e.message : "Could not write the description" };
  }
}

/** Kept for the old server form: now writes pages only for products that have none, and stops before
 *  the host's time limit (it used to loop every product in one request and was always killed). The
 *  catalogue button uses listProductsMissingAiAction + generateContentAction per product instead. */
export async function generateAllContentAction(): Promise<{ total: number; ok: number; results: ContentResult[] }> {
  const t0 = Date.now();
  const { skus } = await listProductsMissingAiAction();
  const results: ContentResult[] = [];
  for (const sku of skus) {
    if (Date.now() - t0 > 1_000) break; // one product per request keeps every call inside the limit
    results.push(await generateContentAction(sku));
  }
  revalidatePath("/admin/catalogue");
  return { total: skus.length, ok: results.filter((r) => r.ok).length, results };
}

/** Implementation moved to fixNath.ts (broader match). */
export async function fixNathListingsAction() {
  const { fixNathListingsAction: run } = await import("@/app/actions/fixNath");
  return run();
}
