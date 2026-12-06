export const dynamic = "force-dynamic";
import Link from "next/link";
import { storeUrl } from "@/lib/siteUrl";
import { getInventoryClassified } from "@/lib/supabase/queries";
import { Pager } from "@/components/admin/Pager";
import { StockAdjust } from "@/components/admin/StockAdjust";
import { BulkStockImport } from "@/components/admin/BulkStockImport";
import { StockExportButton } from "@/components/admin/StockExportButton";
import { getSession, can } from "@/lib/auth";
import { getAdjustmentRecord, getAdjustmentValueSummary, valuePaise, ratePaise } from "@/lib/stockRecord";
import { setProductVisibilityAction } from "@/app/actions/catalog";
import { DeleteProductButton } from "@/components/admin/DeleteProductButton";

const BADGE: Record<string, string> = {
  dead: "bg-rose/15 text-rose", low: "bg-gold/15 text-gold-dark",
  inactive: "bg-cream text-muted", healthy: "bg-emerald-mist text-emerald-dark",
};
const PAGE_SIZE = 25;

function daysSince(iso: string | null) {
  if (!iso) return "never";
  return Math.floor((Date.now() - new Date(iso).getTime()) / 86400000) + "d ago";
}

export default async function Inventory(
  props: { searchParams: Promise<{ deadDays?: string; lowQty?: string; cls?: string; q?: string; page?: string }> }
) {
  const searchParams = await props.searchParams;
  const deadDays = Math.max(1, parseInt(searchParams.deadDays ?? "30", 10) || 30);
  const lowQty = Math.max(0, parseInt(searchParams.lowQty ?? "2", 10) || 2);
  const cls = searchParams.cls ?? "";
  const q = (searchParams.q ?? "").toLowerCase().trim();
  const page = Math.max(1, parseInt(searchParams.page ?? "1", 10) || 1);

  const [rows, adjRecord, adjValue] = await Promise.all([getInventoryClassified({ deadDays, lowQty }), getAdjustmentRecord(12), getAdjustmentValueSummary()]);
  const inr = (paise: number) => `₹${Math.round(Math.abs(paise) / 100).toLocaleString("en-IN")}`;
  const session = getSession();
  const canAdjust = can(session, "inventory.add") || can(session, "inventory.remove");
  const canMove = can(session, "inventory.move") || (can(session, "inventory.add") && can(session, "inventory.remove"));
  const counts = rows.reduce((a, r) => { a[r.cls] = (a[r.cls] ?? 0) + 1; return a; }, {} as Record<string, number>);
  const filtered = rows.filter((r) => (!cls || r.cls === cls) && (!q || (r.name + r.sku).toLowerCase().includes(q)));
  const total = filtered.length;
  const shown = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  return (
    <main className="p-4 sm:p-8 bg-cream/40 min-h-screen">
      <div className="flex items-start justify-between gap-4 mb-1">
        <h1 className="font-display text-4xl text-ink">Inventory Intelligence</h1>
        <StockExportButton />
      </div>
      <p className="text-sm text-muted mb-5">Rule: <b>Dead</b> = no movement in <b>{deadDays}</b> days · <b>Low</b> = ≤ <b>{lowQty}</b> pcs · <b>Inactive</b> = never sold or moved even once (checked first — an item can only be Dead or Low once it's had at least one movement). Change the numbers below and the classification updates live.</p>

      <StockAdjust canAdjust={canAdjust} canMove={canMove} />
      {/* Owner: "Adjust stock ka record" — the last hand-made changes, right where they are made. */}
      <details className="mb-4 bg-white rounded-2xl shadow-card border border-sand" open={adjRecord.length > 0}>
        <summary className="cursor-pointer px-4 py-3 text-sm font-medium text-ink flex items-center justify-between gap-2">
          <span>🧾 Adjustment record — last {adjRecord.length} changes made by hand</span>
          <Link href="/admin/stock-movements?kind=adjustment" className="text-xs text-emerald nav-link font-normal">Full record →</Link>
        </summary>
        {/* Owner, Oct 2026: the record in RUPEES — what was lost, what was found, and the net, for the
            year-end tally. Valued at each piece's cost (base rate). Financial year runs 1 Apr – 31 Mar. */}
        <div className="border-t border-sand px-4 py-3 grid grid-cols-3 gap-3 text-sm bg-cream/40">
          <div><p className="text-[11px] uppercase tracking-wide text-muted">Added this year</p><p className="font-semibold text-emerald-dark tabular-nums">+{inr(adjValue.addedPaise)}</p><p className="text-[11px] text-muted">{adjValue.addedPcs} pcs</p></div>
          <div><p className="text-[11px] uppercase tracking-wide text-muted">Removed this year</p><p className="font-semibold text-rose tabular-nums">−{inr(adjValue.removedPaise)}</p><p className="text-[11px] text-muted">{adjValue.removedPcs} pcs</p></div>
          <div><p className="text-[11px] uppercase tracking-wide text-muted">Net effect</p><p className={`font-semibold tabular-nums ${adjValue.netPaise < 0 ? "text-rose" : "text-emerald-dark"}`}>{adjValue.netPaise < 0 ? "−" : "+"}{inr(adjValue.netPaise)} {adjValue.netPaise < 0 ? "loss" : adjValue.netPaise > 0 ? "gain" : ""}</p><p className="text-[11px] text-muted">since {new Date(adjValue.from).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" })}{adjValue.unpriced ? ` · ${adjValue.unpriced} without a rate` : ""}</p></div>
        </div>
        <div className="overflow-x-auto border-t border-sand">
          <table className="w-full text-sm">
            <thead className="bg-cream text-muted text-left"><tr><th className="p-2.5">When</th><th className="p-2.5">Item</th><th className="p-2.5 text-right">Change</th><th className="p-2.5 text-right">Amount</th><th className="p-2.5">Reason</th><th className="p-2.5">By</th></tr></thead>
            <tbody>
              {adjRecord.length === 0 && <tr><td colSpan={6} className="p-3 text-muted">No stock has been adjusted or moved by hand yet.</td></tr>}
              {adjRecord.map((a) => (
                <tr key={a.id} className="border-t border-sand/60">
                  <td className="p-2.5 text-muted whitespace-nowrap">{new Date(a.created_at).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" })}</td>
                  <td className="p-2.5"><span className="text-ink">{a.product?.name ?? "—"}</span><span className="block text-xs text-muted font-mono">{a.sku ?? a.product?.sku}{a.variant?.color ? ` · ${a.variant.color}` : ""}</span></td>
                  <td className={`p-2.5 text-right font-semibold tabular-nums ${a.delta > 0 ? "text-emerald-dark" : "text-rose"}`}>{a.delta > 0 ? "+" : ""}{a.delta}</td>
                  <td className="p-2.5 text-right tabular-nums whitespace-nowrap">{(() => { const v = valuePaise(a); const r = ratePaise(a); return v == null ? <span className="text-muted">—</span> : <><span className={v < 0 ? "text-rose" : "text-emerald-dark"}>{v < 0 ? "−" : "+"}{inr(v)}</span><span className="block text-[11px] text-muted">{Math.abs(a.delta)} × {inr(r!)}</span></>; })()}</td>
                  <td className="p-2.5 text-muted">{a.kind === "move" ? <span className="px-1.5 py-0.5 rounded bg-violet-100 text-violet-700 text-[11px] mr-1">move</span> : null}{a.source ?? ""}{a.reason ? ` — ${a.reason}` : ""}</td>
                  <td className="p-2.5 text-muted">{a.created_by ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
      <BulkStockImport />

      <form className="flex flex-wrap items-end gap-3 mb-4 bg-white rounded-2xl p-4 shadow-card border border-sand">
        <label className="text-sm text-muted">Dead after (days)
          <input name="deadDays" defaultValue={deadDays} type="number" className="mt-1 block w-28 rounded-xl border border-sand px-3 py-2 text-ink" />
        </label>
        <label className="text-sm text-muted">Low at or below (pcs)
          <input name="lowQty" defaultValue={lowQty} type="number" className="mt-1 block w-28 rounded-xl border border-sand px-3 py-2 text-ink" />
        </label>
        <input name="q" defaultValue={searchParams.q ?? ""} placeholder="Search name or SKU…" className="flex-1 min-w-[160px] rounded-xl border border-sand px-4 py-2 text-sm outline-none focus:border-emerald" />
        <button className="px-4 py-2 rounded-xl bg-ink text-white text-sm">Apply</button>
      </form>

      <div className="flex flex-wrap gap-2 mb-4">
        {["dead", "low", "inactive", "healthy"].map((c) => (
          <Link key={c} href={`/admin/inventory?deadDays=${deadDays}&lowQty=${lowQty}&cls=${c}`}
            className={`px-3 py-1.5 rounded-full text-sm capitalize ${BADGE[c]} ${cls === c ? "ring-2 ring-ink/20" : ""}`}>{c} · {counts[c] ?? 0}</Link>
        ))}
        <Link href={`/admin/inventory?deadDays=${deadDays}&lowQty=${lowQty}`} className="px-3 py-1.5 rounded-full text-sm bg-white border border-sand text-muted">All · {rows.length}</Link>
      </div>

      <div className="overflow-x-auto rounded-2xl border border-sand bg-white shadow-card">
        <table className="w-full text-sm">
          <thead className="bg-cream text-muted text-left">
            <tr><th className="p-3">Product</th><th className="p-3">Category</th><th className="p-3">Qty</th><th className="p-3">Last movement</th><th className="p-3">Health</th><th className="p-3">Visibility</th><th className="p-3 text-right">Actions</th></tr>
          </thead>
          <tbody>
            {shown.length === 0 && <tr><td colSpan={7} className="p-4 text-muted">No items match.</td></tr>}
            {shown.map((r) => (
              <tr key={r.sku} className="border-t border-sand/60 hover:bg-cream/40 align-middle">
                <td className="p-3 text-ink"><Link href={`/admin/products/${r.id}`} className="hover:text-emerald font-medium" title="Open product management">{r.name}</Link> <span className="text-muted">· {r.sku}</span></td>
                <td className="p-3 text-muted">{r.category}</td>
                <td className="p-3"><span className={r.qty <= lowQty ? "text-rose font-medium" : ""}>{r.qty}</span></td>
                <td className="p-3 text-muted">{daysSince(r.lastMovementAt)}</td>
                <td className="p-3"><span className={`px-2 py-0.5 rounded-full text-xs capitalize ${BADGE[r.cls]}`}>{r.cls}</span></td>
                <td className="p-3"><span className={`text-xs ${r.status === "published" ? "text-emerald-dark" : "text-gold-dark"}`}>{r.status === "published" ? "Visible" : "Hidden"}</span></td>
                <td className="p-3">
                  <div className="flex flex-wrap gap-1.5 justify-end items-center">
                    <Link href={`/admin/products/${r.id}`} className="px-2.5 py-1 rounded-full bg-ink text-white text-xs hover:bg-ink/90">Manage</Link>
                    <Link href={`/admin/product/${r.sku}`} className="px-2.5 py-1 rounded-full bg-ink/5 text-ink text-xs hover:bg-ink/10">360°</Link>
                    <Link href={storeUrl(`/shop/${r.categorySlug}/${r.sku}`)} target="_blank" className="text-xs text-emerald nav-link">view ↗</Link>
                    {can(session, "catalog.publish") && (
                      <form action={setProductVisibilityAction}>
                        <input type="hidden" name="sku" value={r.sku} />
                        <input type="hidden" name="status" value={r.status === "published" ? "draft" : "published"} />
                        <button className="px-2.5 py-1 rounded-full bg-gold/15 text-gold-dark text-xs hover:bg-gold/25">{r.status === "published" ? "Hide" : "Show"}</button>
                      </form>
                    )}
                    {can(session, "catalog.delete") && <DeleteProductButton sku={r.sku} className="px-2.5 py-1 rounded-full bg-rose/10 text-rose text-xs hover:bg-rose/20" label="🗑" />}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pager basePath="/admin/inventory" params={{ deadDays: String(deadDays), lowQty: String(lowQty), cls, q: searchParams.q }} page={page} pageSize={PAGE_SIZE} total={total} />
    </main>
  );
}
