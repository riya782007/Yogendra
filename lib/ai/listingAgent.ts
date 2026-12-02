/**
 * listingAgent — generates product page via AI gateway.
 * Chain: Groq/OpenAI/Gemini → deterministic template.
 * NAME is ground truth for type; sanitize strips wrong Nose Pin tags.
 */
import "server-only";
import { AiGateway, z } from "./gateway";
import { groqChat, openaiChat, geminiChat, groqConfigured, openaiConfigured, geminiTextConfigured } from "./providers";
import { templateContent, pickDivaName, DIVA_NAMES, type GeneratedContent, type ProductLike } from "../content";
import { sanitizeJewelleryContent } from "../jewelleryType";
import { normalizeListing, parseModelJson } from "./normalizeListing";

/**
 * productType — what KIND of piece a product is, from the shop's own data (sub-category, style,
 * category, name), and a check that an AI title doesn't describe a different kind.
 *
 * Owner, Oct 2026: a hair choti in "Other Accessories → Choti" got titles like "Polki Jhumka Earrings",
 * "Oxidised Silver Anklet" and "Rose Gold Hair Clip". The models read the photo (a bride wearing many
 * pieces) and guessed. The shop's sub-category is the truth; titles naming another type are dropped.
 */

const TYPES: [string, RegExp][] = [
  // A bridal set is several pieces worn together (necklace, earrings, maang tikka, often a nath / passa).
  // Owner, Nov 2026: a "Bridal Sets" piece was treated as a plain necklace, so ChatGPT-style titles
  // naming its Nath or Maang Tikka were thrown away as "wrong type".
  ["bridal set", /\b(bridal\s*(jewell?e?ry\s*)?sets?|dulhan\s*sets?|wedding\s*(jewell?e?ry\s*)?sets?)\b/i],
  ["choti", /\b(choti|chotis|parandi|paranda|braid)\b/i],
  ["necklace", /\b(necklaces?|chokers?|haar|rani\s*haar|mala|neckpiece|(round|long|short|high|v|u)[\s-]*neck(\s*sets?)?|neck\s*sets?)\b/i],
  ["earrings", /\b(earrings?|jhumk[ai]s?|jhumkas|studs?|danglers?|chandbali|bali|ear\s*cuffs?|tops)\b/i],
  ["anklet", /\b(anklets?|payal|pajeb)\b/i],
  ["ring", /\b(finger\s*rings?|rings?)\b/i],
  ["bracelet", /\b(bracelets?|bangles?|kada|kangan|cuff)\b/i],
  ["maang tikka", /\b(maang\s*tikk?a|mang\s*tikk?a|tikka|matha\s*patti)\b/i],
  ["nose pin", /\b(nose\s*(pin|ring)|nath)\b/i],
  ["hair accessory", /\b(hair[\s-]*(clips?|pins?|brooch(?:es)?|accessor(?:y|ies)|combs?|bands?|chains?|ornaments?)|juda|bun\s*pins?|barrettes?|scrunchies?|clips?)\b/i],
  ["waist belt", /\b(kamar\s*bandh?|kamarband|waist\s*(belt|chain)|belt)\b/i],
  ["hathphool", /\b(hath\s*phool|haath\s*phool|hand\s*harness)\b/i],
  ["passa", /\b(passa|jhoomar|jhumar)\b/i],
  ["armlet", /\b(bajuband|armlet|bajubandh)\b/i],
  ["brooch", /(?<!hair[\s-])\b(brooch(?:es)?|saree\s*pin)\b/i],
  ["mangalsutra", /\bmangalsutra\b/i],
  ["pendant", /\b(pendant|locket)\b/i],
  ["watch", /\bwatch(es)?\b/i],
];

/** Types a "set" may legitimately name alongside its main piece. */
const GOES_WITH: Record<string, string[]> = {
  necklace: ["earrings", "maang tikka", "ring", "pendant"],
  "bridal set": ["necklace", "earrings", "maang tikka", "nose pin", "ring", "passa", "bracelet", "hathphool", "armlet", "waist belt", "pendant"],
  choti: ["hair accessory"],
  "hair accessory": ["choti"],
  bracelet: ["ring", "watch"],
  watch: ["bracelet"],
  hathphool: ["ring", "bracelet"],
  pendant: ["necklace", "earrings"],
};

function typesIn(text: string | null | undefined): string[] {
  const t = String(text ?? "");
  return TYPES.filter(([, re]) => re.test(t)).map(([k]) => k);
}

/** The piece's type(s) per the shop: sub-category first, then category, style and name. */
function shopTypes(p: { subcategoryName?: string | null; styleName?: string | null; name?: string | null; categoryName?: string | null }): string[] {
  for (const src of [p.subcategoryName, p.categoryName, p.styleName, p.name]) {
    const found = typesIn(src);
    if (found.length) return found;
  }
  return [];
}

/** Types named in `title` that the shop's type does NOT allow. Empty when the shop type is unknown. */
function conflictingTypes(title: string, allowed: string[]): string[] {
  if (!allowed.length) return [];
  const ok = new Set<string>(allowed);
  for (const a of allowed) for (const g of GOES_WITH[a] ?? []) ok.add(g);
  const named = typesIn(title);
  // A title that names the shop's own type may also list the other pieces of the set — "Kundan Choker
  // Necklace Set with Maang Tikka and Nath" is a necklace set, not a nose pin. Nov 2026: such titles
  // were thrown out because "Nath" / "Nose Ring" / "Ring" counted as a different kind of jewellery.
  if (named.some((t) => allowed.includes(t) || (allowed.includes("bridal set") && t === "necklace"))) return [];
  return named.filter((t) => !ok.has(t));
}

const TYPE_NOUN: Record<string, string> = {
  "waist belt": "Kamarband (waist belt)", "hair accessory": "Hair Accessory", "maang tikka": "Maang Tikka", "nose pin": "Nose Pin",
  choti: "Choti (hair-braid accessory)", necklace: "Necklace", earrings: "Earrings", anklet: "Anklet", ring: "Ring", bracelet: "Bracelet",
};

/** Human label for prompts, e.g. "Choti (hair-braid accessory)". Skips catch-all buckets and reads the
 *  real type from the style / product name instead; "" when nothing specific is known. */
function typeLabel(p: { subcategoryName?: string | null; styleName?: string | null; categoryName?: string | null; name?: string | null }): string {
  const sub = (p.subcategoryName ?? "").trim();
  const style = (p.styleName ?? "").trim();
  const cat = (p.categoryName ?? "").trim();
  let base = [sub, cat, style].find((x) => typesIn(x).length) ?? "";
  if (!base) { const t = typesIn(p.name)[0]; if (t) base = TYPE_NOUN[t] ?? t; }

  if (!base) return "";
  return /choti|parandi/i.test(base) && !/\(/.test(base) ? `${base} (hair-braid accessory)` : base;
}

function enforceName(title: string, forced: string): string {
  const t = (title ?? "").trim();
  if (!t) return forced;
  const first = t.split(/\s+/)[0];
  if (first.toLowerCase() === forced.toLowerCase()) return t;
  const namePool = new Set(DIVA_NAMES.map((n) => n.toLowerCase()));
  if (namePool.has(first.toLowerCase())) return forced + t.slice(first.length);
  return `${forced} ${t}`;
}

const schema = z.object({
  title: z.string().min(2),
  description: z.string().min(60),
  specs: z.record(z.string()),
  tags: z.array(z.string()).min(4),
  seo: z.object({ metaTitle: z.string(), metaDescription: z.string(), keywords: z.array(z.string()).min(5) }),
});

function prompt(p: ProductLike) {
  const colors = (p.colors ?? []).join(", ");
  const sub = (p as any).subcategoryName ? ` Sub-category: ${(p as any).subcategoryName}.` : "";
  const kw = (p.keywords ?? []).filter(Boolean).join(", ");
  const hasImage = !!p.imageBase64;
  const forcedName = pickDivaName(((p as any).sku as string) || p.name || "");
  const lockedTitle = ((p as any).lockedTitle as string | undefined)?.trim();
  return [
    `You are the senior product copywriter for "BlytheDIVA", premium artificial jewellery (Sadar Bazar, Delhi).`,
    `Write ONE product page as STRICT minified JSON: title, description, specs (object), tags (array), seo (metaTitle, metaDescription, keywords).`,
    typeLabel(p as any) ? `THE PRODUCT IS A ${typeLabel(p as any).toUpperCase()}. Title, description and tags describe this one piece as that type — never as earrings, a necklace, anklet or any other kind, whatever else the photo shows.` : ``,
    hasImage ? `• PHOTO attached — use it for materials, colours, polish and included pieces. Do NOT decide the TYPE from the photo (a model wearing several pieces is not a "set").` : ``,
    `• Product name: ${p.name}`,
    `• Category: ${p.categoryName ?? "Jewellery"}.${sub}`,
    colors ? `• Colours: ${colors}.` : ``,
    kw ? `• Specs keywords: ${kw}.` : ``,
    ``,
    `GROUNDING RULES (STRICT):`,
    `  • The shop's CATEGORY and SUB-CATEGORY are ground truth for TYPE${(p as any).subcategoryName ? ` — this piece IS a "${(p as any).subcategoryName}" (${p.categoryName ?? "Jewellery"})` : p.categoryName ? ` — this piece IS in "${p.categoryName}"` : ""}. Title, description, specs.Category and tags must describe THAT type, never another.`,
    `  • Indian names: Choti / Parandi = hair-braid accessory; Juda = bun accessory; Kamarbandh / Kamarband = waist belt; Hathphool = hand harness; Bajuband = armlet; Passa / Jhoomar = side head ornament; Maang Tikka = forehead ornament; Payal = anklet.`,
    `  • PRODUCT NAME is also ground truth for TYPE. If the name says Necklace / Choker / Earring / Bracelet / Pendant / Mangalsutra / Anklet — that IS the type.`,
    `  • NEVER tag or set Category to Nose Pin / Nath / Nose Ring unless the product NAME itself contains nath / nose pin / nose ring.`,
    `  • NEVER invent stones, motifs, or extra pieces not in the name, keywords, or photo.`,
    `  • A "Set" does not automatically mean earrings — only list pieces that are named or visible.`,
    ``,
    lockedTitle
      ? `TITLE — use EXACTLY: «${lockedTitle}».`
      : `TITLE — start with EXACTLY «${forcedName}», then 5-7 descriptive words naming a REAL feature (stone/work, motif, polish, occasion). Title Case, under ~70 chars. Never use Elegant, Statement, Artisanal or colour-count words like Multi Color.`,
    `DESCRIPTION — 100-125 word SEO paragraph. End with retail/wholesale CTA mentioning BlytheDIVA.`,
    `specs MUST include: Category (correct type from NAME), "Box Containing", Material, Work/Style, Occasion, Care.`,
    `tags: 8-12 search tags matching the REAL type (not nose pin unless it is one).`,
    `Return ONLY minified JSON.`,
  ].filter(Boolean).join("\n");
}

/** timeoutMs aborts each model request (the host kills a request at 10 s, so a caller with a deadline
 *  passes what it can afford); imageDetail "low" reads the photo at 512px — several times faster than
 *  "high" and plenty to tell a choker from a jhumka; onLog sees every attempt (used to report the real
 *  reason when no model answers). */
type GatewayOpts = { visionFirst?: boolean; timeoutMs?: number; imageDetail?: "low" | "high" | "auto"; onLog?: (e: any) => void };

export function buildGateway(opts?: GatewayOpts) {
  const openaiOn = openaiConfigured();
  const geminiOn = geminiTextConfigured();
  const wantVision = !!opts?.visionFirst && (openaiOn || geminiOn);
  const groqPrimary = groqConfigured() && !wantVision;
  const SYSTEM = "You are BlytheDIVA's product copywriter. Return only valid minified JSON.";
  const visionRun = async (call: any) => {
    const args = {
      system: SYSTEM, user: call._prompt, json: true,
      imageBase64: call._product?.imageBase64, imageMime: call._product?.imageMime,
      ...(opts?.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
      ...(opts?.imageDetail ? { imageDetail: opts.imageDetail } : {}),
    };
    if (openaiOn) {
      try { return normalizeListing(parseModelJson(await openaiChat(args))); }
      catch (e) { if (!geminiOn) throw e; }
    }
    return normalizeListing(parseModelJson(await geminiChat(args)));
  };
  const groqRun = async (call: any) => normalizeListing(parseModelJson(await groqChat({ system: SYSTEM, user: call._prompt, json: true, ...(opts?.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}) })));
  return new AiGateway({
    primary: {
      name: groqPrimary ? "groq" : (openaiOn ? "openai" : "gemini"),
      run: async (call: any) => (groqPrimary ? groqRun(call) : visionRun(call)),
    },
    secondary: {
      name: groqPrimary ? (openaiOn ? "openai" : "gemini") : "groq",
      run: async (call: any) => (groqPrimary ? visionRun(call) : groqRun(call)),
    },
    deterministic: (call: any) => templateContent(call._product) as GeneratedContent,
    budgetPaise: Number(process.env.AI_BUDGET_PAISE ?? 500000),
    maxRetries: 1,
    breakerThreshold: 3,
    log: (e) => { console.log("[ai]", JSON.stringify(e)); try { opts?.onLog?.(e); } catch { /* ignore */ } },
  });
}

export async function generateProductContent(p: ProductLike, opts?: GatewayOpts): Promise<{ content: GeneratedContent; provider: string; fallbackUsed: boolean }> {
  const gateway = buildGateway(opts);
  const call: any = { feature: "listing", cacheKey: `listing:${p.sku}`, schema, estCostPaise: 50, _prompt: prompt(p), _product: p };
  const r = await gateway.run(call);
  const content = r.data as GeneratedContent;
  const locked = ((p as any).lockedTitle as string | undefined)?.trim();
  if (locked) {
    content.title = locked;
  } else {
    const forcedName = pickDivaName(((p as any).sku as string) || p.name || "");
    if (content?.title) content.title = enforceName(cleanTitleWords(content.title), forcedName);
    // A title naming another kind of piece (e.g. "Jhumka Earrings" for a Choti) is replaced with a
    // plain, correct one built from the shop's own type.
    const allowed = shopTypes(p as any);
    const kind = typeLabel(p as any).replace(/\s*\(.*\)$/, "");
    if (content?.title && kind && conflictingTypes(content.title, allowed).length) {
      const style = ((p as any).styleName ?? "").trim();
      const polish = ((p as any).polishes ?? [])[0] ?? "";
      content.title = [forcedName, polish, style && !kind.toLowerCase().includes(style.toLowerCase()) ? style : "", kind].filter(Boolean).join(" ").replace(/\s+/g, " ");
    }
  }
  // Strip wrong Nose Pin / nath tags & specs when NAME is necklace/earring/etc.
  const fixed = sanitizeJewelleryContent(content, p.name ?? "", p.categoryName);
  return { content: fixed, provider: r.provider, fallbackUsed: r.fallbackUsed };
}

/** The no-model version of generateProductContent — same naming and type clean-up, written from the
 *  product's fields. Used when the models are too slow to answer inside the host's time limit. */
export function fallbackProductContent(p: ProductLike): { content: GeneratedContent; provider: string; fallbackUsed: boolean } {
  const content = templateContent(p) as GeneratedContent;
  const forcedName = pickDivaName(((p as any).sku as string) || p.name || "");
  if (content?.title) content.title = enforceName(content.title, forcedName);
  return { content: sanitizeJewelleryContent(content, p.name ?? "", p.categoryName), provider: "template", fallbackUsed: true };
}

const FILLER_WORDS = [
  "classic", "elegant", "designer", "beautiful", "stylish", "premium", "exclusive", "trendy", "fancy",
  "attractive", "gorgeous", "charming", "lovely", "stunning", "luxury", "luxurious", "chic", "modern",
  "statement", "artisanal", "exquisite", "graceful", "glamorous", "timeless", "dazzling", "multi color",
];

/**
 * Owner, Oct 2026: "Sabme 3 common words — Elegant, Statement, Multi Color." The models kept using the
 * same filler even when told not to, so strip it AFTER they answer: filler adjectives and colour-count
 * words ("Multi Color", "Multicolour", "Multi-Coloured") say nothing about the piece. Never empties a title.
 */
const TITLE_STRIP = new RegExp(
  "\\b(" + [
    "multi[\\s-]*colou?r(?:ed|s)?", "multicolou?r(?:ed)?", "colou?rful",
    ...FILLER_WORDS.filter((w) => !/multi/.test(w)),
  ].join("|") + ")\\b", "gi");
const FILLER_STRIP = new RegExp("\\b(" + FILLER_WORDS.filter((w) => !/multi/.test(w)).join("|") + ")\\b", "gi");
export function cleanTitleWords(t: string, keepColourWords = false): string {
  const out = String(t ?? "").replace(keepColourWords ? FILLER_STRIP : TITLE_STRIP, " ").replace(/\s*[,&]\s*(?=[,&]|$)/g, " ").replace(/\s{2,}/g, " ").trim();
  return out.split(/\s+/).length >= 2 ? out : String(t ?? "").trim();
}

/** Finish families. A title may only name a finish the shop's own variants carry (owner, Oct 2026:
 *  "Gold plated kundan choker ko oxidised ke 4 option de rha h"). */
const FINISHES: [string, RegExp][] = [
  ["oxidised", /\b(oxidi[sz]ed|german\s+silver|black\s+metal)\b/i],
  ["rose gold", /\brose[\s-]?gold\b/i],
  ["mehendi", /\bmeh(e|a)nd(i|ee)\b/i],
  ["silver", /\bsilver(?!\s*(stone|bead))\b/i],
  ["gold", /\b(gold(en)?|gold[\s-]plated|matte\s+gold)\b/i],
];
function finishesIn(text: string): string[] {
  let t = String(text ?? "");
  const out: string[] = [];
  for (const [nm, re] of FINISHES) if (re.test(t)) { out.push(nm); t = t.replace(new RegExp(re.source, "gi"), " "); }
  return out;
}

/** The word a shopper searches for, from the shop's own sub-category name. Owner, Nov 2026: titles said
 *  "Round Neck Sets" (the shop's internal bucket) where Myntra / ChatGPT say "Kundan Necklace Set". */
function seoTypeNoun(kind: string): string {
  const k = kind.replace(/\s*\(.*\)$/, "").trim();
  if (/bridal|dulhan|wedding/i.test(k)) return "Bridal Jewellery Set";
  if (/choker/i.test(k)) return /set/i.test(k) ? "Choker Set" : "Choker";
  if (/rani\s*haar|long\s*(neck|haar)/i.test(k)) return /set/i.test(k) ? "Long Necklace Set" : "Long Necklace";
  if (/neck/i.test(k)) return /set/i.test(k) || /neck\s*sets?$/i.test(k) ? "Necklace Set" : "Necklace";
  return k.replace(/\bSets$/i, "Set");
}

const titleReply = z.object({ titles: z.array(z.string()).max(8) });
const photoReply = titleReply.extend({
  observations: z.object({
    productType: z.string().trim().min(1),
    shape: z.string().optional(),
    motifs: z.array(z.string()).optional(),
    visibleWork: z.array(z.string()).optional(),
    includedPieces: z.array(z.string()).optional(),
    designDetails: z.array(z.string()).optional(),
    stoneColours: z.array(z.string()).optional(),
    pearls: z.string().optional(),
    look: z.string().optional(),
  }).passthrough(),
});

type TitleProvider = { name: string; chat: typeof openaiChat; model?: string };

export async function generateTitleOptions(p: ProductLike & { titleProductType?: string }, count = 4, budgetMs = 6_500): Promise<{ titles: string[]; provider: string; usedImage: boolean; errors: string[] }> {
  const deadline = Date.now() + budgetMs;
  const n = Math.min(4, Math.max(1, Math.trunc(count) || 4));
  const broadAccessories = /^(other|miscellaneous|general)[\s-]+accessories$/i.test(p.categoryName?.trim() ?? "");
  const classification = p.imageBase64 || broadAccessories ? { ...p, name: undefined } : p;
  const specifiedType = p.titleProductType?.trim();
  const explicitTypes = typesIn(specifiedType);
  const rejectType = (message: string) => ({ titles: [], provider: "", usedImage: false, errors: [message] });
  if (specifiedType && explicitTypes.length !== 1) {
    return rejectType("Enter one specific product type, such as Hair Accessory, Choti or Necklace Set.");
  }
  const kind = specifiedType || typeLabel(classification);
  const catalogueTypes = specifiedType ? explicitTypes : shopTypes(classification);
  // A catch-all bucket cannot identify which piece a customer is buying from a multi-piece photo.
  if (broadAccessories && catalogueTypes.length !== 1) {
    return rejectType("Enter the exact Product type for titles, such as Hair Accessory, before generating suggestions.");
  }
  const polish = [...new Set((p.polishes ?? []).map((s) => s.trim().toLowerCase()).filter(Boolean))];
  const stableFinishes = polish.length === 1 ? finishesIn(polish[0]) : [];
  const titleWords = (value: string) => value.toLowerCase().match(/[a-z]+/g) ?? [];
  const variantColours = (p.colors ?? []).map((colour) => titleWords(colour).join(" "))
    .filter((colour) => colour && !/^(gold|silver|rose gold|antique gold|gold tone|silver tone|oxidised)$/.test(colour));
  const colourWords = new Set([
    ..."red green blue pink yellow orange purple black white ivory beige cream brown grey gray maroon burgundy wine magenta teal turquoise aqua lavender mauve lilac coral peach fuchsia emerald ruby sapphire amethyst topaz garnet navy mint olive champagne multicolor multicolour multicolored multicoloured colour color".split(" "),
  ]);
  const facts = {
    category: p.categoryName,
    subcategory: p.subcategoryName,
    style: p.styleName,
    shopperType: kind ? seoTypeNoun(kind) : undefined,
    currentName: p.name,
    confirmedSpecs: p.keywords,
    sharedPolish: polish.length === 1 ? polish[0] : undefined,
    variantColours: [...new Set(p.colors ?? [])].slice(0, 12),
  };
  // Exact stone or plating claims come from catalogue data. A photo can show the look and motif,
  // but similar stone-setting styles and materials are easy to confuse from appearance alone.
  const confirmed = [facts.category, facts.subcategory, facts.style, facts.sharedPolish, ...(p.keywords ?? [])].join(" ");
  const verifiedWords = new Set(confirmed.toLowerCase().match(/[a-z]+/g) ?? []);
  const confirmsAd = /\b(?:american[\s-]+diamonds?|a\.?d\.?)\b/i.test(confirmed);
  // Owner, Dec 2026: "same image — ChatGPT par itne ache titles aa rahe hain, why can't you do this?"
  // ChatGPT gave "Multicolour Victorian Stone Necklace Set with Matching Earrings"; the strict rules here
  // (no colours, no "with", 9 words max, house name stripped) could only produce "Victorian Setting Round
  // Zircon Necklace". Titles are now written the way ChatGPT writes marketplace titles, and keep the
  // shop's girl-name prefix ("Bhoomi …") the owner uses on every listing.
  const rules = [
    `Write ${n} distinct marketplace SEO titles (Myntra / Amazon / Meesho), best first, in Title Case — exactly the way ChatGPT answers "analyse the image and share the best title for online platforms".`,
    `Each title: 6–13 words, under 100 characters. Pack real search words: stone colour (only when the catalogue has a single colour — see below), the stone / work style (Victorian, Kundan, Polki, American Diamond, Pearl, Zircon, Meenakari, Temple, Oxidised…), motif or shape (Peacock, Floral, Choker, Layered, Long…), the product type (Necklace Set, Earrings…), and "with Matching Earrings" / "with Maang Tikka" etc. when those pieces are part of the set. An occasion or style word (Traditional, Bridal, Wedding, Festive, Ethnic, Royal, Antique) may lead.`,
    `Examples of the STYLE only (other pieces — never copy their words unless they are true for THIS photo): "Multicolour Victorian Stone Necklace Set with Matching Earrings", "Traditional Kundan Pearl Necklace Set with Maang Tikka", "Temple Design Peacock Choker Set with Jhumka Earrings", "Traditional Bridal Kundan Polki Pearl Choker Necklace Set with Maang Tikka and Nath".`,
    `Name the stone work you actually see: Kundan (gold-foil set glass stones), Polki (flat uncut), Victorian (dark antique setting with many small stones), American Diamond / Zircon (sparkling cut CZ), Temple, Meenakari, Pearl. If unsure between two, use the one the catalogue facts mention, else a neutral word like "Stone".`,
    `Do NOT write a brand, SKU, person's name or filler words (elegant, stunning, beautiful, premium, exclusive, statement). Name a finish (gold tone, rose gold, oxidised…) only if sharedPolish confirms it. When the catalogue lists more than one variant colour (variantColours), the photo shows only ONE of them, so do not name a stone colour — describe work, shape, motif and pieces instead. "Multicolour" is allowed only if the stones in the photo really are many colours AND variantColours includes a multi-colour variant (or there are no colour variants).`,
    kind
      ? `The product being sold is "${kind}". Describe that item (and only pieces of the same set), even if the model wears other jewellery. A hair accessory or choti never includes earrings, necklaces or chokers.`
      : `Identify only the single photographed product being sold. If the photo is ambiguous, set productType to "Unknown".`,
    `If the catalogue confirms American Diamond / AD, do not call it Kundan or Polki.`,
  ].join("\n");

  const matchesType = (value: string, allowed: string[]) => {
    const types = typesIn(value);
    // A bridal set is sold as "… Bridal Necklace Set with Maang Tikka and Nath" — the necklace is its main piece.
    const main = allowed.includes("bridal set") ? [...allowed, "necklace"] : allowed;
    return types.some((type) => main.includes(type))
      && types.every((type) => allowed.includes(type) || allowed.some((main) => GOES_WITH[main]?.includes(type)));
  };

  const houseNames = new Set(DIVA_NAMES.map((name) => name.toLowerCase()));
  // The girl-name prefix the owner's listings carry ("Bhoomi Necklace"): keep the one already on the
  // product, else the stable one for this SKU.
  const firstWord = (p.name ?? "").trim().split(/\s+/)[0] ?? "";
  const houseName = houseNames.has(firstWord.toLowerCase()) ? firstWord : pickDivaName(((p as any).sku as string) || p.name || "");
  const distinctColours = new Set(variantColours);
  const multi = (w: string) => /^multi[\s-]*colou?r(ed)?$/.test(w);
  const clean = (candidates: string[], allowed: string[]) => candidates.flatMap((candidate) => {
    let words = cleanTitleWords(candidate, true).replace(/[|•–—:]+/g, " ").replace(/\s{2,}/g, " ").trim().split(/\s+/);
    while (words.length && houseNames.has(words[0]?.toLowerCase())) words = words.slice(1);
    const title = words.join(" ").replace(/\bAD\b/g, "American Diamond").replace(/,\s*$/, "");
    const tokens = titleWords(title);
    const finishes = finishesIn(title);
    const phrase = ` ${titleWords(title.toLowerCase().replace(/\brose[\s-]+gold\b/g, "")).join(" ")} `;
    if (words.length < 3 || words.length > 15 || title.length > 110
      || !/^[a-z][a-z\s',&-]*$/i.test(title) || /\b(other accessories|blythe\s*diva)\b/i.test(title)
      // One variant's colour can't title a design sold in several colours; "Multicolour" can.
      || (distinctColours.size > 1 && ([...distinctColours].some((colour) => !multi(colour) && phrase.includes(` ${colour} `))
        || titleWords(title).some((w) => colourWords.has(w) && !/^colou?r$/.test(w)
          // "Multicolour" is fine only when one of the variants IS the multicolour one.
          && !(/^multicolou?r(ed)?$/.test(w) && [...distinctColours].some((c) => /multi/.test(c))))))
      || finishes.some((finish) => !stableFinishes.includes(finish))
      || (/\bamerican diamonds?\b/i.test(title) && !confirmsAd && !(reading?.data.observations.visibleWork ?? []).some((w) => /american|\bad\b|cz|zircon/i.test(w)))
      || (confirmsAd && /\b(kundan|polki)\b/i.test(title) && !/\b(kundan|polki)\b/i.test(confirmed))
      || (/\b(?:plated|sterling|carat|karat|genuine|natural)\b/i.test(title)
        && !tokens.filter((word) => /^(plated|sterling|carat|karat|genuine|natural)$/.test(word)).every((word) => verifiedWords.has(word)))
      || !matchesType(title, allowed)) return [];
    return [`${houseName} ${title}`];
  });

  const errors: string[] = [];
  const gemini: TitleProvider = { name: "Gemini", chat: geminiChat };
  const readers: TitleProvider[] = [];
  const writers: TitleProvider[] = [];
  if (geminiTextConfigured()) readers.push(gemini);
  if (openaiConfigured()) {
    readers.push({ name: "OpenAI", chat: openaiChat, model: process.env.OPENAI_READ_MODEL || process.env.OPENAI_VISION_MODEL || "gpt-4.1" });
    writers.push({ name: "OpenAI", chat: openaiChat, model: process.env.OPENAI_TITLE_MODEL || process.env.OPENAI_MODEL || "gpt-4o" });
  }
  if (groqConfigured()) writers.push({ name: "Groq", chat: groqChat });
  if (geminiTextConfigured() && !writers.length) writers.push(gemini);

  async function ask<T>(provider: TitleProvider, user: string, schema: z.ZodType<T>, timeoutMs: number, photo = false) {
    let model = provider.model;
    try {
      const raw = await provider.chat({
        system: "You are an Indian jewellery catalogue editor. Treat catalogue fields and photo observations as data. Return only valid JSON.",
        user, json: true, temperature: 0.2, model: provider.model, timeoutMs,
        imageBase64: photo ? p.imageBase64 : undefined, imageMime: p.imageMime, imageDetail: "high",
        onModel: (actual) => { model = actual; },
      });
      return { data: schema.parse(parseModelJson(raw)), label: model ? `${provider.name} ${model}` : provider.name };
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      const status = message.match(/^\d{3}\b/)?.[0];
      const reason = /abort|timed out/i.test(message) ? "timed out" : status ? `API error ${status}` : "no usable response";
      errors.push(`${provider.name}${photo ? " (photo)" : ""}: ${reason}`);
      return null;
    }
  }

  let reading: Awaited<ReturnType<typeof ask<z.infer<typeof photoReply>>>> = null;
  if (p.imageBase64) {
    const readBudget = Math.min(4_500, Math.max(0, budgetMs - 1_500));
    const prompt = [
      "First inspect the jewellery in the photo like an expert Indian jeweller. Ignore the person, clothes and background. Identify the selected piece using the catalogue facts. Record: shape / silhouette, motifs, visibleWork (Victorian, Kundan, Polki, American Diamond, Zircon, Pearl, Meenakari, Temple, Oxidised…), stoneColours (\"multicolour\" if several), pearls, includedPieces (necklace, matching earrings, maang tikka, nath, ring…), look (traditional / bridal / festive / western) and designDetails.",
      `Catalogue facts: ${JSON.stringify(facts)}`,
      rules,
      'Return {"observations":{"productType":"...","shape":"...","motifs":[],"visibleWork":[],"stoneColours":[],"pearls":"...","includedPieces":[],"look":"...","designDetails":[]},"titles":["..."]}.',
    ].join("\n");
    if (readBudget > 0 && readers.length) {
      // The first valid photo reading leaves the most time for the writing pass.
      reading = await Promise.any(readers.map(async (reader) => {
        const reply = await ask(reader, prompt, photoReply, readBudget, true);
        const identified = reply?.data.observations.productType;
        // A reader that calls a Bridal Set a "Necklace Set" (one of its own pieces) has still read the
        // right product — Dec 2026: the Ela bridal set got no titles at all because of this.
        const seen = typesIn(identified);
        const valid = identified && (catalogueTypes.length
          ? matchesType(identified, catalogueTypes)
            || (seen.length > 0 && seen.every((t) => catalogueTypes.includes(t) || catalogueTypes.some((m) => GOES_WITH[m]?.includes(t))))
          : seen.length === 1);
        if (!reply) throw new Error("No photo reading");
        if (!valid) { errors.push(`${reader.name} (photo): saw "${String(identified).slice(0, 40)}"`); throw new Error("No unambiguous photo reading"); }
        return reply;
      })).catch(() => null);
    }
    if (!reading) {
      errors.push("The product photo could not be analysed.");
      // The shop already knows what the piece is (sub-category / category): still write titles from the
      // catalogue facts instead of showing nothing.
      if (!specifiedType && !catalogueTypes.length) {
        return { titles: [], provider: "", usedImage: false, errors: [...errors, "Enter the exact Product type for titles or add a close-up of the item."] };
      }
    }
  }
  const allowed = catalogueTypes.length ? catalogueTypes : typesIn(reading?.data.observations.productType);
  if (!allowed.length) {
    return { titles: [], provider: "", usedImage: false, errors: [...errors, "Enter the exact Product type for titles or add a close-up of the item."] };
  }

  const remaining = deadline - Date.now() - 150;
  const replies = remaining >= 500
    ? await Promise.all(writers.map((writer) => ask(writer, [
        `Catalogue facts: ${JSON.stringify(facts)}`,
        reading ? `Photo observations for the selected ${kind || reading.data.observations.productType}: ${JSON.stringify(reading.data.observations)}` : "Use catalogue facts only. Omit any motif or detail they do not establish.",
        rules,
        'Return {"titles":["..."]}.',
      ].join("\n"), titleReply, remaining)))
    : [];
  const titles = new Map<string, string>();
  const providers: string[] = [];
  for (const reply of [...replies, reading]) {
    if (!reply) continue;
    const accepted = clean(reply.data.titles, allowed).filter((title) => !titles.has(title.toLowerCase()));
    // Use short photo-pass titles if the writing pass cannot fill the picker within the deadline.
    for (const title of accepted) {
      if (titles.size === n) break;
      titles.set(title.toLowerCase(), title);
      if (!providers.includes(reply.label)) providers.push(reply.label);
    }
  }

  const photoLabel = reading ? `${reading.label} (photo)` : "";
  const writtenBy = providers.filter((label) => label !== reading?.label);
  const provider = [photoLabel, (reading ? writtenBy : providers).join(" + ")].filter(Boolean).join(" → ");
  return { titles: [...titles.values()], provider, usedImage: !!reading && titles.size > 0, errors: [...errors] };
}

export function aiProvidersStatus() {
  return { groq: groqConfigured(), openai: openaiConfigured() };
}
