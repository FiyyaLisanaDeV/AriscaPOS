import type { Store, Transaction } from '../types/pos';
import { formatDateId, formatRp, formatTimeId, formatTxStatusLabel } from '../utils/format';

interface ReceiptPreviewCardProps {
  store?: Store;
  tx: Transaction;
  compact?: boolean;
}

export function ReceiptPreviewCard({ store, tx, compact = false }: ReceiptPreviewCardProps) {
  const storeName = (store?.name?.trim() || 'TOKO PLASTIK ARISCA').toUpperCase();
  const remainingDue = Math.max(0, tx.total_amount - tx.paid_amount);
  const statusLabel = formatTxStatusLabel(tx.status).toUpperCase();
  const statusBadgeClass =
    tx.status === 'COMPLETED'
      ? 'bg-emerald-100 text-emerald-800'
      : tx.status === 'CANCELLED'
        ? 'bg-red-100 text-red-700'
        : 'bg-amber-100 text-amber-800';

  return (
    <div
      className={`overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-sm ${
        compact ? 'text-xs' : 'text-sm'
      }`}
    >
      {/* Emerald Store Header */}
      <div className="bg-gradient-to-br from-[#0E3B2F] to-[#1A624B] px-4 py-3.5 text-center text-white">
        <span className="inline-block rounded-full bg-white/15 px-2.5 py-0.5 text-[10px] font-extrabold tracking-wider text-emerald-200">
          STRUK BELANJA RESMI
        </span>
        <p className="mt-1.5 text-base font-black tracking-wide">{storeName}</p>
        {store?.address && <p className="mt-0.5 text-[11px] text-white/85">{store.address}</p>}
        {store?.phone && <p className="text-[11px] font-semibold text-emerald-200">Telp / WA: {store.phone}</p>}
        {store?.receipt_header && (
          <p className="mt-0.5 text-[11px] italic text-white/80">{store.receipt_header}</p>
        )}
      </div>

      {/* Queue + Status Strip */}
      <div className="flex items-center justify-between border-b border-gray-100 bg-[#F7FAF9] px-4 py-2.5">
        <div>
          <p className="text-[10px] font-bold uppercase tracking-wider text-gray-500">Nomor Antrian</p>
          <p className="font-mono text-lg font-black tabular-nums text-[#134E3E]">#{tx.queue_number}</p>
        </div>
        <span className={`rounded-full px-3 py-1 text-[11px] font-extrabold ${statusBadgeClass}`}>
          {statusLabel}
        </span>
      </div>

      {/* Metadata */}
      <div className="space-y-1.5 border-b border-dashed border-gray-200 px-4 py-3 text-xs">
        <div className="flex items-center justify-between gap-2">
          <span className="text-gray-500">No. Nota</span>
          <span className="font-mono font-extrabold text-gray-900">{tx.receipt_no}</span>
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="text-gray-500">Tanggal</span>
          <span className="font-semibold tabular-nums text-gray-800">
            {formatDateId(tx.transacted_at)} • {formatTimeId(tx.transacted_at)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="text-gray-500">Kasir</span>
          <span className="font-semibold text-gray-800">{tx.cashier_name}</span>
        </div>
        {tx.customer_name && (
          <div className="flex items-center justify-between gap-2">
            <span className="text-gray-500">Pelanggan</span>
            <span className="font-bold text-gray-900">{tx.customer_name}</span>
          </div>
        )}
      </div>

      {/* Itemized List */}
      <div className="px-4 py-3">
        <div className="mb-2 flex items-center justify-between text-[10px] font-extrabold uppercase tracking-wider text-[#134E3E]">
          <span>Rincian Belanja ({tx.total_items} item)</span>
          <span>Subtotal</span>
        </div>
        <div className="divide-y divide-gray-100">
          {tx.items.map((item) => {
            const qtyClean = Number.isInteger(item.qty)
              ? String(item.qty)
              : item.qty.toFixed(2).replace(/\.?0+$/, '');
            return (
              <div key={item.id} className="py-2 first:pt-0 last:pb-0">
                <p className="text-xs font-bold text-gray-900">{item.product_name}</p>
                <div className="mt-0.5 flex items-baseline justify-between gap-2 text-xs">
                  <span className="tabular-nums text-gray-500">
                    {qtyClean} {item.unit} &times; {formatRp(item.unit_price)}
                    {item.is_wholesale && (
                      <span className="ml-1.5 rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold text-[#134E3E]">
                        Grosir
                      </span>
                    )}
                  </span>
                  <span className="shrink-0 font-extrabold tabular-nums text-gray-900">
                    {formatRp(item.subtotal)}
                  </span>
                </div>
                {item.discount_amount > 0 && (
                  <p className="text-[11px] font-semibold tabular-nums text-[#E5484D]">
                    Diskon item: -{formatRp(item.discount_amount)}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Totals Box */}
      <div className="mx-3.5 mb-3 rounded-xl border border-[#CBE7DB] bg-[#F2F9F6] p-3 text-xs space-y-1.5">
        <div className="flex justify-between text-gray-600">
          <span>Subtotal</span>
          <span className="font-bold tabular-nums text-gray-900">{formatRp(tx.subtotal)}</span>
        </div>
        {tx.discount_amount > 0 && (
          <div className="flex justify-between text-[#E5484D]">
            <span>Diskon</span>
            <span className="font-bold tabular-nums">-{formatRp(tx.discount_amount)}</span>
          </div>
        )}
        {tx.tax_amount > 0 && (
          <div className="flex justify-between text-gray-600">
            <span>Pajak / PPN</span>
            <span className="font-bold tabular-nums text-gray-900">{formatRp(tx.tax_amount)}</span>
          </div>
        )}

        <div className="flex items-baseline justify-between border-t border-dashed border-[#A7D7C5] pt-2 text-[#134E3E]">
          <span className="text-sm font-black">TOTAL</span>
          <span className="text-lg font-black tabular-nums">{formatRp(tx.total_amount)}</span>
        </div>

        <div className="space-y-1 pt-0.5">
          {tx.payments.length > 1 ? (
            tx.payments.map((p) => (
              <div key={p.id} className="flex justify-between text-gray-700">
                <span>Bayar ({p.payment_method_name})</span>
                <span className="font-bold tabular-nums">{formatRp(p.amount)}</span>
              </div>
            ))
          ) : (
            <div className="flex justify-between text-gray-700">
              <span>Bayar ({tx.primary_payment})</span>
              <span className="font-bold tabular-nums">{formatRp(tx.paid_amount)}</span>
            </div>
          )}

          {remainingDue > 0 && tx.status !== 'CANCELLED' ? (
            <div className="flex justify-between font-extrabold text-[#E5484D]">
              <span>Sisa Tagihan</span>
              <span className="tabular-nums">{formatRp(remainingDue)}</span>
            </div>
          ) : (
            <div className="flex justify-between font-extrabold text-[#1F7A5A]">
              <span>Kembalian</span>
              <span className="tabular-nums">{formatRp(tx.change_amount)}</span>
            </div>
          )}
        </div>
      </div>

      {/* Footer */}
      <div className="border-t border-dashed border-gray-200 px-4 py-3 text-center">
        <p className="text-xs font-extrabold text-[#134E3E]">
          {store?.receipt_footer?.trim() || 'Terima kasih telah berbelanja di Toko Plastik Arisca'}
        </p>
        <p className="mt-0.5 text-[10px] text-gray-500">
          Mohon periksa kembali barang belanjaan Anda • Arisca POS
        </p>
      </div>
    </div>
  );
}
