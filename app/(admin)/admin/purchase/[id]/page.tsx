export const dynamic = "force-dynamic";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getPurchaseById } from "@/lib/supabase/queries";
import { formatPaise } from "@/lib/pricing";
import { requirePerm } from "@/lib/auth";
import { updatePurchaseAction, requestPurchaseDeletionAction, mapPurchaseLineAction } from "@/app/actions/purchases";
import { PurchaseReturnButton } from "@/components/admin/PurchaseReturnButton";
import { supabaseServer } from "@/lib/supabase/server";

export const metadata = { title: "Owner Console · Purchase" };

export default async function PurchaseDetail(
  props: { params: Promise<{ id: string }>; searchParams?: Promise<{ saved?: string; msg?: string }> }
) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  const data = await getPurchaseById(params.id);
  if (!data) notFound();
  const { purchase: p, items, deletionPending, suppliers, products } = data;
  // Returns already made to the supplier against this bill (debit notes).
  const { data: pRets } = await supabaseServer().from("returns").select("id,qty,amount,reason,created_at").eq("kind", "purchase").eq("ref_order_id", params.id).order("created_at", { ascending: false });
  const purchaseReturns = ((pRets as any[]) ?? []);
  // Charges/discount/GST the books recorded for this bill. Bills saved before the fix kept an items-only
  // total even though this ledger row has the real difference — use it so the bill reads correctly.
  const { data: chLed } = await supabaseServer().from("ledger").select("debit").eq("kind", "purchase").eq("ref_id", params.id).like("note", "Purchase charges/GST%");
  const ledgerExtra = ((chLed as any[]) ?? []).reduce((s, r) => s + (Number(r.debit) || 0), 0);
  // AUTHORITATIVE permission — the SAME check the save action enforces. Previously the form was shown
  // with the cookie-based `can()` while the action enforced DB-based `requirePerm()`; when those two
  // disagreed the form appeared but Save silently did nothing ("supplier save hone ke baad bhi change
  // nahi ho raha"). Gating the UI with requirePerm guarantees: if you can see the form, Save works.
  const canEdit = await requirePerm("purchases.create");
  const savedFlag = searchParams?.saved;
  const ref = p.bill_no || String(p.id).slice(0, 8).toUpperCase();
  const fld = "rounded-xl border border-sand bg-white px-3 py-2 text-sm outline-none focus:border-emerald";
  // Items → charges → bill total, the way the supplier's bill reads.
  const itemsTotal = items.reduce((s: number, it: any) => s + (it.unit_cost ?? 0) * (it.qty ?? 0), 0);
  const adj = Number(p.extra_adjustment) || 0;
  const named = [
    { label: "Packing", paise: Number(p.extra_packing) || 0 },
    { label: "Shipping / courier", paise: Number(p.extra_courier) || 0 },
    { label: adj < 0 ? "Discount" : "Adjustment", paise: adj },
    { label: "GST @3%", paise: Number(p.gst_amount) || 0 },
  ].filter((c) => c.paise !== 0);
  // Older bills saved before the breakdown columns existed: show the difference as one line, so the
  // printed total still adds up and the owner can see that a discount / charge was applied.
  const billTotal = (p.total ?? 0) === itemsTotal && ledgerExtra !== 0 ? itemsTotal + ledgerExtra : (p.total ?? 0);
  const unexplained = billTotal - itemsTotal - named.reduce((s, c) => s + c.paise, 0);
  const charges = unexplained !== 0
    ? [...named, { label: unexplained < 0 ? "Discount (net of charges)" : "Charges / GST (net)", paise: unexplained }]
    : named;

  return (
    <main className="p-4 sm:p-8 bg-cream/40 min-h-screen max-w-3xl">
      <Link href="/admin/purchases" className="text-sm text-muted hover:text-ink">← Purchases</Link>
      <div className="flex flex-wrap items-center justify-between gap-2 mt-1">
        <h1 className="font-display text-4xl text-ink">Purchase · {ref}</h1>
        {canEdit && <PurchaseReturnButton purchaseId={String(p.id)} billNo={p.bill_no} />}
      </div>
      <p className="text-sm text-muted mb-2">{p.supplier?.name}{p.supplier?.city ? ` · ${p.supplier.city}` : ""} · {new Date(p.created_at).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })}</p>
      {purchaseReturns.length > 0 && (
        <div className="rounded-2xl border border-gold/40 bg-gold/5 p-4 mb-4 text-sm">
          <p className="font-medium text-gold-dark mb-1">↩ Returns to supplier against this bill</p>
          <ul className="divide-y divide-gold/20">
            {purchaseReturns.map((r: any) => (
              <li key={r.id} className="py-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="text-muted whitespace-nowrap">{new Date(r.created_at).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "2-digit" })}</span>
                <span className="text-ink">{r.qty} pc{r.qty === 1 ? "" : "s"}</span>
                {(r.amount ?? 0) > 0 && <span className="text-ink font-medium tabular-nums">debit note {formatPaise(r.amount)}</span>}
                {r.reason && <span className="text-muted truncate">— {r.reason}</span>}
                <Link href={`/admin/returns/${r.id}`} className="text-emerald nav-link text-xs ml-auto">Print / share ↗</Link>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Items */}
      <div className="overflow-x-auto rounded-2xl border border-sand bg-white shadow-card mb-5">
        <table className="w-full text-sm">
          <thead className="bg-cream text-muted text-left"><tr><th className="p-3">Supplier item</th><th className="p-3">Mapped SKU</th><th className="p-3 text-right">Qty</th><th className="p-3 text-right">Unit cost</th><th className="p-3 text-right">Line</th></tr></thead>
          <tbody>
            {items.length === 0 && <tr><td colSpan={5} className="p-3 text-muted">No line items.</td></tr>}
            {items.map((it: any, i: number) => (
              <tr key={i} className="border-t border-sand/60">
                <td className="p-3 text-ink">{it.supplier_sku || "—"}</td>
                <td className="p-3 text-muted">
                  {it.product ? (
                    <>
                      {it.product.name}{it.variant?.color ? <span className="text-ink"> – {it.variant.color}</span> : ""}{" "}
                      <span className="font-mono text-xs text-ink/70">({it.variant?.sku ?? it.product.sku})</span>
                    </>
                  ) : canEdit ? (
                    <form action={mapPurchaseLineAction} className="flex items-center gap-1.5">
                      <input type="hidden" name="line_id" value={it.id} />
                      <input type="hidden" name="purchase_id" value={p.id} />
                      <select name="product_id" required defaultValue="" className="rounded-lg border border-rose/40 bg-white px-2 py-1 text-xs outline-none focus:border-emerald max-w-[180px]">
                        <option value="" disabled>Map to design…</option>
                        {(products as any[]).map((pr) => <option key={pr.id} value={pr.id}>{pr.name} ({pr.sku})</option>)}
                      </select>
                      <button className="text-xs px-2 py-1 rounded-full bg-emerald text-white hover:bg-emerald-dark whitespace-nowrap" title="Map this line and add its stock to inventory">Map</button>
                    </form>
                  ) : <span className="text-rose">unmapped</span>}
                </td>
                <td className="p-3 text-right">{it.qty}</td>
                <td className="p-3 text-right">{formatPaise(it.unit_cost)}</td>
                <td className="p-3 text-right font-medium">{formatPaise(it.unit_cost * it.qty)}</td>
              </tr>
            ))}
            <tr className="bg-cream/50 font-semibold">
              <td className="p-3" colSpan={2}>Items · {items.length} line{items.length === 1 ? "" : "s"}</td>
              <td className="p-3 text-right whitespace-nowrap">{items.reduce((s: number, it: any) => s + (it.qty ?? 0), 0)} pcs</td>
              <td className="p-3"></td>
              <td className="p-3 text-right">{formatPaise(itemsTotal)}</td>
            </tr>
            {/* Owner, Oct 2026: "Purchase me discount dala tha show nh kr rha. Shipping packing adjustment
                GST sab show krna chahiye." The bill used to show one total only. */}
            {charges.map((c) => (
              <tr key={c.label} className="border-t border-sand/60">
                <td className="p-3 text-muted" colSpan={4}>{c.label}</td>
                <td className={`p-3 text-right ${c.paise < 0 ? "text-emerald-dark" : "text-ink"}`}>{c.paise < 0 ? "− " : "+ "}{formatPaise(Math.abs(c.paise))}</td>
              </tr>
            ))}
            <tr className="bg-cream font-semibold border-t-2 border-sand">
              <td className="p-3" colSpan={4}>Bill total</td>
              <td className="p-3 text-right">{formatPaise(billTotal)}</td>
            </tr>
          </tbody>
        </table>
      </div>

      {canEdit && (
        <div className="grid md:grid-cols-2 gap-4">
          {/* Edit metadata (low-risk, direct) */}
          <div className="bg-white rounded-2xl p-5 shadow-card">
            <h2 className="font-medium text-ink mb-3">Edit bill details</h2>
            {savedFlag === "1" && <p className="mb-3 text-sm text-emerald-dark bg-emerald-mist/50 rounded-lg px-3 py-2">✓ Saved — bill &amp; supplier updated.</p>}
            {savedFlag === "err" && <p className="mb-3 text-sm text-rose bg-rose/10 rounded-lg px-3 py-2">Couldn’t save{searchParams?.msg ? `: ${searchParams.msg}` : "."} Please try again.</p>}
            <form action={updatePurchaseAction} className="space-y-3">
              <input type="hidden" name="id" value={p.id} />
              <input name="bill_no" defaultValue={p.bill_no ?? ""} placeholder="Bill number" className={`${fld} w-full`} />
              <select name="supplier_id" defaultValue={p.supplier?.id ?? ""} className={`${fld} w-full`}>
                {suppliers.map((s: any) => <option key={s.id} value={s.id}>{s.name}{s.city ? ` · ${s.city}` : ""}</option>)}
              </select>
              <button className="btn-primary px-5 py-2.5 text-sm font-medium">Save</button>
            </form>
          </div>

          {/* Delete = sensitive → approval + OTP */}
          <div className="bg-white rounded-2xl p-5 shadow-card border border-rose/20">
            <h2 className="font-medium text-ink mb-1">Delete purchase</h2>
            <p className="text-xs text-muted mb-3">Deleting reverses the stock it added and the ledger entry. For safety this needs the <b>owner's OTP</b> on the Approvals page — it isn't applied instantly.</p>
            {deletionPending ? (
              <p className="text-sm text-gold-dark">⏳ Deletion requested — waiting for owner OTP on <Link href="/admin/approvals" className="nav-link text-emerald">Approvals</Link>.</p>
            ) : (
              <form action={requestPurchaseDeletionAction}>
                <input type="hidden" name="id" value={p.id} />
                <input type="hidden" name="bill_no" value={ref} />
                <button className="px-4 py-2 rounded-full bg-rose/10 text-rose text-sm hover:bg-rose/20">Request deletion (needs OTP)</button>
              </form>
            )}
          </div>
        </div>
      )}
    </main>
  );
}
