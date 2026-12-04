import {
  ArrowLeft,
  ArrowUpDown,
  Calendar,
  Camera,
  Clock,
  CreditCard,
  Eye,
  Printer,
  Search,
  Send,
  Share2,
  ShieldAlert,
  ShoppingBasket,
  Ticket,
  Trash2,
  User,
  Wallet,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CurrencyInput } from '../../components/CurrencyInput';
import { ModalDialog } from '../../components/ModalDialog';
import { PageHeader } from '../../components/PageHeader';
import { enterpriseApi } from '../../services/enterprise/enterpriseApi';
import {
  printThermalText,
  printTransactionReceipt,
  shareReceiptImageWhatsApp,
} from '../../services/hardware/printer';
import { posApi } from '../../services/transport';
import { usePosStore } from '../../stores/usePosStore';
import type { PaymentMethod, Transaction, TransactionStatus, TransactionStatusCounts } from '../../types/pos';
import { canUser, formatDateId, formatRp, formatTimeId, formatTxStatusLabel } from '../../utils/format';

export function TransactionsPage() {
  const { user, addToCart, clearCart, dashboard, refreshDashboard, printerName, paperWidth, showToast } =
    usePosStore();
  const navigate = useNavigate();

  const [statusTab, setStatusTab] = useState<TransactionStatus>('COMPLETED');
  const [search, setSearch] = useState('');
  const [sortAsc, setSortAsc] = useState(false);
  const [counts, setCounts] = useState<TransactionStatusCounts>({
    completed: 0,
    partial: 0,
    unpaid: 0,
    cancelled: 0,
  });
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [selectedTx, setSelectedTx] = useState<Transaction | null>(null);
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethod[]>([]);

  // Cancel / Void Modal
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReasonCode, setCancelReasonCode] = useState('CUSTOMER_CANCEL');
  const [cancelReason, setCancelReason] = useState('Permintaan pelanggan');
  const [ownerPin, setOwnerPin] = useState('');

  // Settle Partial / Unpaid Payment Modal
  const [settleOpen, setSettleOpen] = useState(false);
  const [settleAmount, setSettleAmount] = useState('');
  const [settlePmId, setSettlePmId] = useState('');
  const [deleteTargetId, setDeleteTargetId] = useState<string | null>(null);
  const busyRef = useRef(false);

  const isFinanceReadOnly = user?.role === 'ADMIN_KEUANGAN';
  const canCheckout = canUser(user?.role, user?.permissions, 'checkout');
  const canDelete = !isFinanceReadOnly && canUser(user?.role, user?.permissions, 'delete_transaction');
  const canVoidDirect = !isFinanceReadOnly && canUser(user?.role, user?.permissions, 'void_transaction');

  const load = useCallback(async () => {
    const [cnt, list, pms] = await Promise.all([
      posApi.getTransactionCounts(),
      posApi.listTransactions({ status: statusTab, search, sort_asc: sortAsc }),
      posApi.listPaymentMethods(),
    ]);
    const activePms = pms.filter((m) => m.is_active);
    setCounts(cnt);
    setTransactions(list);
    setPaymentMethods(activePms);
    setSettlePmId((prev) => prev || (activePms[0]?.id ?? ''));
  }, [statusTab, search, sortAsc]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleReorder = async (tx: Transaction) => {
    clearCart();
    const prods = await posApi.listProducts({});
    for (const item of tx.items) {
      const prod = prods.find((p) => p.id === item.product_id);
      if (prod) {
        const variant = item.variant_id
          ? prod.variants.find((v) => v.id === item.variant_id) ?? null
          : null;
        addToCart(prod, variant, item.qty);
      }
    }
    showToast('Item dimuat ulang ke keranjang Kasir');
    navigate('/cashier');
  };

  const handlePrint = async (tx: Transaction) => {
    const payload = await posApi.getReceiptPayload(tx.id, paperWidth);
    const res = await printTransactionReceipt(
      dashboard?.store,
      tx,
      payload.text,
      printerName,
      paperWidth,
    );
    showToast(
      res.mode === 'android-print'
        ? `Membuka dialog cetak struk ${tx.receipt_no}`
        : `Struk ${tx.receipt_no} dicetak`,
    );
  };

  const handlePrintQueue = async (tx: Transaction) => {
    const res = await printThermalText(
      `${dashboard?.store.name ?? 'TOKO PLASTIK ARISCA'}\n================================\n        NOMOR ANTRIAN\n              #${tx.queue_number}\n================================\nNota: ${tx.receipt_no}\nTerima kasih telah berbelanja!`,
      printerName,
      paperWidth,
      `Antrian #${tx.queue_number}`,
    );
    showToast(
      res.mode === 'android-print'
        ? `Membuka cetak tiket ANTRIAN #${tx.queue_number}`
        : `Tiket ANTRIAN #${tx.queue_number} dicetak`,
    );
  };

  const handleShare = async (tx: Transaction) => {
    const res = await shareReceiptImageWhatsApp(dashboard?.store, tx);
    showToast(
      res === 'shared_image'
        ? 'Membuka WhatsApp dengan gambar struk'
        : 'Gambar struk diunduh & pesan disalin',
    );
  };

  const handleCancelSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTx || isFinanceReadOnly || busyRef.current) return;
    busyRef.current = true;
    try {
      const formattedReason = `[${cancelReasonCode}] ${cancelReason.trim()}`;
      if (!canVoidDirect && user && posApi.verifyOwnerPin) {
        const pinOk = await posApi.verifyOwnerPin(ownerPin);
        if (!pinOk) {
          showToast('PIN Pemilik Toko tidak valid', 'error');
          return;
        }
      }
      const updated = await posApi.cancelTransaction(
        selectedTx.id,
        formattedReason,
        canVoidDirect ? undefined : ownerPin,
      );
      if (user) {
        await enterpriseApi.appendAudit(
          user,
          'SALES',
          'TRANSACTION_VOIDED',
          'TRANSACTION',
          selectedTx.id,
          cancelReasonCode,
          { status: selectedTx.status, total_amount: selectedTx.total_amount },
          { status: 'CANCELLED', reason: formattedReason },
        );
      }
      setSelectedTx(updated);
      setCancelOpen(false);
      setOwnerPin('');
      showToast(`Transaksi ${updated.receipt_no} dibatalkan & stok dikembalikan`);
      await Promise.all([load(), refreshDashboard()]);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal membatalkan', 'error');
    } finally {
      busyRef.current = false;
    }
  };

  const handleSendVoidToOwnerInbox = async () => {
    if (!selectedTx || !user || isFinanceReadOnly) return;
    if (cancelReason.trim().length < 3) {
      showToast('Isi alasan pembatalan minimal 3 karakter', 'error');
      return;
    }
    try {
      await enterpriseApi.createVoidApprovalRequest(
        user,
        selectedTx.id,
        cancelReasonCode,
        cancelReason.trim(),
      );
      setCancelOpen(false);
      setOwnerPin('');
      showToast(`Permintaan Void ${selectedTx.receipt_no} dikirim ke Inbox Approval Owner`, 'info');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal mengirim permintaan approval', 'error');
    }
  };

  const handleSettleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTx || busyRef.current) return;
    const amt = Math.round(Number(settleAmount) || 0);
    if (!Number.isFinite(amt) || amt <= 0) {
      showToast('Masukkan nominal pembayaran lebih dari Rp 0', 'error');
      return;
    }
    busyRef.current = true;
    try {
      const prevRemaining = Math.max(0, selectedTx.total_amount - selectedTx.paid_amount);
      const updated = await posApi.addPartialPayment(selectedTx.id, settlePmId, amt, '');
      setSelectedTx(updated);
      setSettleOpen(false);
      const changeGiven = Math.max(0, amt - prevRemaining);
      showToast(
        changeGiven > 0
          ? `Pelunasan dicatat! Kembalian: ${formatRp(changeGiven)}`
          : 'Pembayaran cicilan/pelunasan dicatat',
      );
      await Promise.all([load(), refreshDashboard()]);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal mencatat pembayaran', 'error');
    } finally {
      busyRef.current = false;
    }
  };

  const handleDeleteTx = async (txId: string) => {
    setDeleteTargetId(txId);
  };

  const confirmDeleteTx = async () => {
    if (!deleteTargetId || busyRef.current) return;
    busyRef.current = true;
    try {
      await posApi.deleteTransaction(deleteTargetId);
      if (selectedTx?.id === deleteTargetId) setSelectedTx(null);
      setDeleteTargetId(null);
      showToast('Transaksi dihapus permanen');
      await Promise.all([load(), refreshDashboard()]);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Hanya Owner yang dapat menghapus', 'error');
    } finally {
      busyRef.current = false;
    }
  };

  /* DETAIL TRANSAKSI View matching 1000018836.jpg */
  if (selectedTx) {
    const remainingDue = Math.max(0, selectedTx.total_amount - selectedTx.paid_amount);
    return (
      <div className="flex min-h-dvh flex-col bg-white pb-6">
        <header className="sticky top-0 z-20 flex items-center justify-between border-b border-gray-100 bg-white px-4 py-3.5">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setSelectedTx(null)}
              aria-label="Kembali ke riwayat"
              className="flex h-10 w-10 items-center justify-center rounded-full hover:bg-gray-100"
            >
              <ArrowLeft className="h-5 w-5" />
            </button>
            <h1 className="text-lg font-extrabold text-gray-900">Detail Transaksi</h1>
          </div>
          <div className="text-right">
            <p className="text-[10px] font-bold uppercase text-gray-400">ANTRIAN</p>
            <p className="text-lg font-black text-[#134E3E]">#{selectedTx.queue_number}</p>
          </div>
        </header>

        <main className="mx-auto w-full max-w-3xl flex-1 space-y-5 p-4">
          <div className="flex items-start justify-between">
            <div className="space-y-1">
              <p className="text-sm font-bold text-gray-500">ID: {selectedTx.receipt_no}</p>
              <p className="text-base font-extrabold text-gray-900">{selectedTx.customer_name ?? '-'}</p>
              <p className="flex items-center gap-3 text-xs text-gray-500">
                <span className="inline-flex items-center gap-1">
                  <Calendar className="h-3.5 w-3.5" /> {formatDateId(selectedTx.transacted_at)}
                </span>
                <span className="inline-flex items-center gap-1">
                  <Clock className="h-3.5 w-3.5" /> {formatTimeId(selectedTx.transacted_at)}
                </span>
              </p>
            </div>
            <span className="inline-flex items-center gap-1.5 rounded-xl bg-[#FFF5DF] px-3 py-1.5 text-xs font-bold text-[#D99100]">
              <Wallet className="h-3.5 w-3.5" /> {selectedTx.primary_payment}
            </span>
          </div>

          <div className="space-y-2 border-y border-gray-100 py-4 text-sm">
            <div className="flex justify-between">
              <span className="text-gray-500">Status Pembayaran</span>
              <span className="font-extrabold text-[#134E3E]">{formatTxStatusLabel(selectedTx.status)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-gray-500">Jumlah Barang</span>
              <span className="font-bold text-gray-900">{selectedTx.total_items}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-gray-500">Total Tagihan</span>
              <span className="text-base font-extrabold text-[#1F7A5A]">{formatRp(selectedTx.total_amount)}</span>
            </div>
            {selectedTx.profit !== null && (
              <div className="flex justify-between">
                <span className="text-gray-500">Keuntungan Nota Ini</span>
                <span className="font-bold text-[#1F7A5A]">{formatRp(selectedTx.profit)}</span>
              </div>
            )}
          </div>

          <div>
            <p className="text-xs text-gray-500">Kasir</p>
            <p className="mt-1 flex items-center gap-1.5 text-sm font-bold text-gray-900">
              <User className="h-4 w-4 text-[#134E3E]" /> {selectedTx.cashier_name}
            </p>
          </div>

          {/* Gray Payment Box matching 1000018836.jpg */}
          <div className="rounded-2xl bg-[#F4F6F8] p-4 space-y-2 text-sm">
            <div className="flex justify-between">
              <span className="text-gray-500">Total Bayar</span>
              <span className="font-bold text-gray-900">{formatRp(selectedTx.paid_amount)}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-gray-500">Kembalian</span>
              <span className="font-bold text-gray-900">{formatRp(selectedTx.change_amount)}</span>
            </div>
            {selectedTx.payments.length > 1 && (
              <div className="border-t border-gray-200 pt-2 space-y-1 text-xs">
                <p className="font-bold text-gray-600">Rincian Pembayaran ({selectedTx.payments.length} kali):</p>
                {selectedTx.payments.map((p) => (
                  <div key={p.id} className="flex justify-between text-gray-700">
                    <span>
                      {p.payment_method_name} ({formatDateId(p.paid_at)} {formatTimeId(p.paid_at)})
                    </span>
                    <span className="font-bold">{formatRp(p.amount)}</span>
                  </div>
                ))}
              </div>
            )}
            {remainingDue > 0 && selectedTx.status !== 'CANCELLED' && !isFinanceReadOnly && (
              <div className="flex items-center justify-between border-t border-gray-200 pt-2">
                <span className="font-bold text-amber-700">Sisa Piutang</span>
                <button
                  type="button"
                  onClick={() => {
                    setSettleAmount(String(remainingDue));
                    setSettleOpen(true);
                  }}
                  className="inline-flex items-center gap-1 rounded-full bg-[#134E3E] px-3.5 py-1.5 text-xs font-bold text-white"
                >
                  <CreditCard className="h-3.5 w-3.5" /> Bayar {formatRp(remainingDue)}
                </button>
              </div>
            )}
          </div>

          {/* Detail Belanjaan */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-extrabold text-gray-900">Rincian Belanjaan</h2>
              {canCheckout && !isFinanceReadOnly && (
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => void handleReorder(selectedTx)}
                    className="rounded-xl border border-[#134E3E] px-3.5 py-1.5 text-xs font-bold text-[#134E3E] hover:bg-[#E6F4EF]"
                  >
                    Beli Lagi (Masukkan ke Kasir)
                  </button>
                </div>
              )}
            </div>

            <div className="divide-y divide-gray-100">
              {selectedTx.items.map((item) => (
                <div key={item.id} className="flex items-center justify-between py-3">
                  <div>
                    <p className="text-sm font-bold text-gray-900">{item.product_name}</p>
                    <p className="text-xs text-gray-500">
                      {item.qty} {item.unit} &times; {formatRp(item.unit_price)}
                      {item.is_wholesale && ' (Harga Grosir)'}
                    </p>
                    <p className="mt-1 text-sm font-extrabold text-[#1F7A5A]">{formatRp(item.subtotal)}</p>
                  </div>
                  <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-[#134E3E] text-white">
                    <Camera className="h-4 w-4" />
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Bottom Print / Queue / Share + Void / Delete */}
          <div className="space-y-3 border-t border-gray-100 pt-4">
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => void handlePrint(selectedTx)}
                className="flex flex-col items-center gap-1 rounded-xl py-2.5 text-xs font-extrabold text-[#134E3E] hover:bg-[#E6F4EF]"
              >
                <Printer className="h-5 w-5" /> CETAK
              </button>
              <button
                type="button"
                onClick={() => void handlePrintQueue(selectedTx)}
                className="flex flex-col items-center gap-1 rounded-xl py-2.5 text-xs font-extrabold text-[#134E3E] hover:bg-[#E6F4EF]"
              >
                <Ticket className="h-5 w-5" /> ANTRIAN
              </button>
              <button
                type="button"
                onClick={() => void handleShare(selectedTx)}
                className="flex flex-col items-center gap-1 rounded-xl bg-emerald-50/70 py-2.5 text-xs font-extrabold text-emerald-800 hover:bg-emerald-100"
              >
                <Share2 className="h-5 w-5" /> BAGIKAN WA
              </button>
            </div>

            {selectedTx.status !== 'CANCELLED' && !isFinanceReadOnly && (canVoidDirect || canCheckout) && (
              <button
                type="button"
                onClick={() => setCancelOpen(true)}
                className="flex w-full items-center justify-center gap-2 rounded-2xl bg-[#E5484D] py-3.5 text-sm font-extrabold text-white hover:bg-red-600"
              >
                <XCircle className="h-4 w-4" /> Batalkan Pesanan
              </button>
            )}

            {isFinanceReadOnly && (
              <div className="flex items-center gap-2 rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-xs font-bold text-blue-800">
                <Eye className="h-4 w-4 shrink-0" />
                Mode Read-Only Keuangan: Anda hanya dapat melihat detail item &amp; mencetak ulang struk tanpa mengubah transaksi.
              </div>
            )}

            {canDelete && (
              <button
                type="button"
                onClick={() => void handleDeleteTx(selectedTx.id)}
                className="flex w-full items-center justify-center gap-2 py-2.5 text-xs font-bold text-[#E5484D] hover:underline"
              >
                <Trash2 className="h-4 w-4" /> Hapus Pesanan
              </button>
            )}
          </div>
        </main>

        {/* Modal Pembatalan Nota */}
        <ModalDialog open={cancelOpen} onClose={() => setCancelOpen(false)} title="Batalkan Nota Transaksi">
          <form onSubmit={handleCancelSubmit} className="space-y-4">
            {!canVoidDirect && (
              <div className="flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                <span>
                  Pembatalan nota oleh Kasir memerlukan <strong>izin Pemilik Toko</strong>. Masukkan PIN Pemilik untuk membatalkan sekarang, atau kirim permintaan izin ke Pemilik Toko.
                </span>
              </div>
            )}
            <div>
              <label htmlFor="cancel-reason-code" className="mb-1.5 block text-xs font-bold text-gray-700">
                Alasan Pembatalan Nota
              </label>
              <select
                id="cancel-reason-code"
                value={cancelReasonCode}
                onChange={(e) => setCancelReasonCode(e.target.value)}
                className="kasmini-input font-semibold"
              >
                <option value="CUSTOMER_CANCEL">Pembeli Membatalkan Pesanan</option>
                <option value="INPUT_ERROR">Salah Ketik Barang / Nominal</option>
                <option value="ITEM_UNAVAILABLE">Barang Kosong / Rusak</option>
                <option value="DUPLICATE_ORDER">Nota Tercatat Ganda</option>
              </select>
            </div>
            <div>
              <label htmlFor="cancel-reason" className="mb-1.5 block text-xs font-bold text-gray-700">
                Catatan Singkat
              </label>
              <input
                id="cancel-reason"
                required
                minLength={3}
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                className="kasmini-input"
              />
            </div>
            {!canVoidDirect && (
              <div>
                <label htmlFor="owner-pin-override" className="mb-1.5 block text-xs font-bold text-[#134E3E]">
                  PIN Pemilik Toko (Owner)
                </label>
                <input
                  id="owner-pin-override"
                  type="password"
                  inputMode="numeric"
                  required
                  value={ownerPin}
                  onChange={(e) => setOwnerPin(e.target.value)}
                  placeholder="Masukkan 6 angka PIN Pemilik"
                  className="kasmini-input"
                />
              </div>
            )}
            <button type="submit" className="w-full rounded-full bg-[#E5484D] py-3 text-sm font-bold text-white">
              {canVoidDirect ? 'Batalkan Nota & Kembalikan Stok' : 'Setujui dengan PIN & Batalkan'}
            </button>
            {!canVoidDirect && (
              <button
                type="button"
                onClick={() => void handleSendVoidToOwnerInbox()}
                className="flex w-full items-center justify-center gap-2 rounded-full border-2 border-[#134E3E] bg-[#E6F4EF] py-2.5 text-xs font-extrabold text-[#134E3E] hover:bg-[#134E3E] hover:text-white transition"
              >
                <Send className="h-3.5 w-3.5" /> Minta Izin ke Pemilik Toko (Tanpa PIN Sekarang)
              </button>
            )}
          </form>
        </ModalDialog>

        {/* Modal Bayar Cicilan / Pelunasan Bon */}
        <ModalDialog open={settleOpen} onClose={() => setSettleOpen(false)} title="Catat Pelunasan / Cicilan Bon">
          <form onSubmit={handleSettleSubmit} className="space-y-4">
            <div>
              <label htmlFor="settle-pm" className="mb-1 block text-xs font-bold text-gray-700">
                Cara Pembayaran
              </label>
              <select
                id="settle-pm"
                value={settlePmId}
                onChange={(e) => setSettlePmId(e.target.value)}
                className="kasmini-input"
              >
                {paymentMethods.map((pm) => (
                  <option key={pm.id} value={pm.id}>
                    {pm.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="settle-amt" className="mb-1 block text-xs font-bold text-gray-700">
                Jumlah Uang Diterima
              </label>
              <CurrencyInput
                id="settle-amt"
                required
                value={settleAmount}
                onValueChange={(val) => setSettleAmount(String(val))}
                className="kasmini-input text-base font-extrabold text-[#134E3E]"
              />
              {selectedTx && Number(settleAmount) > Math.max(0, selectedTx.total_amount - selectedTx.paid_amount) && (
                <p className="mt-1.5 text-xs font-bold text-[#1F7A5A]">
                  Kembalian ke Pembeli: {formatRp(Number(settleAmount) - Math.max(0, selectedTx.total_amount - selectedTx.paid_amount))}
                </p>
              )}
            </div>
            <button type="submit" className="w-full rounded-full bg-[#134E3E] py-3 text-sm font-bold text-white">
              Simpan Pembayaran
            </button>
          </form>
        </ModalDialog>
      </div>
    );
  }

  /* RIWAYAT TRANSAKSI LIST matching 1000018834.jpg */
  return (
    <div className="flex min-h-dvh flex-col pb-12">
      <PageHeader
        title="Riwayat Transaksi"
        bottomSlot={
          <div className="flex gap-2 overflow-x-auto pb-1">
            {(
              [
                ['COMPLETED', 'Selesai', counts.completed],
                ['PARTIAL', 'Belum Lunas', counts.partial],
                ['UNPAID', 'Belum Bayar', counts.unpaid],
                ['CANCELLED', 'Dibatalkan', counts.cancelled],
              ] as const
            ).map(([st, label, count]) => {
              const active = statusTab === st;
              return (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusTab(st)}
                  className={`flex shrink-0 items-center gap-2 rounded-full px-4 py-2 text-xs font-bold transition ${
                    active ? 'bg-white text-[#134E3E] shadow' : 'text-white/90 hover:bg-white/10'
                  }`}
                >
                  <span>{label}</span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-extrabold ${
                      active ? 'bg-[#E6F4EF] text-[#134E3E]' : 'bg-white/15 text-white'
                    }`}
                  >
                    {count}
                  </span>
                </button>
              );
            })}
          </div>
        }
      />

      <main className="mx-auto w-full max-w-5xl space-y-3 p-4">
        {isFinanceReadOnly && (
          <div className="flex items-center gap-2 rounded-2xl border border-blue-200 bg-blue-50 px-4 py-2.5 text-xs font-bold text-blue-800">
            <Eye className="h-4 w-4 shrink-0" />
            Modul Keuangan (Read-Only) — Akses hanya baca untuk audit riwayat &amp; detail item per transaksi.
          </div>
        )}
        <search className="flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cari ID nota, pelanggan, atau metode bayar"
              className="w-full rounded-2xl bg-white py-3 pl-10 pr-4 text-sm shadow-xs"
            />
          </div>
          <button
            type="button"
            onClick={() => setSortAsc((v) => !v)}
            className="flex flex-col items-center px-3 py-1.5 text-[11px] font-bold text-[#134E3E]"
          >
            <ArrowUpDown className="h-5 w-5" />
            <span>Sort</span>
          </button>
        </search>

        <div className="space-y-3">
          {transactions.map((tx) => (
            <div key={tx.id} className="kasmini-card flex items-stretch gap-3 p-4">
              {/* Left ANTRIAN column matching 1000018834.jpg */}
              <button
                type="button"
                onClick={() => setSelectedTx(tx)}
                className="flex w-14 shrink-0 flex-col items-center justify-center border-r border-gray-100 pr-2.5 sm:w-16 sm:pr-3"
              >
                <div className="flex h-10 w-10 items-center justify-center rounded-full bg-[#134E3E] text-white sm:h-11 sm:w-11">
                  <ShoppingBasket className="h-4 w-4 sm:h-5 sm:w-5" />
                </div>
                <span className="mt-1.5 text-[9px] font-bold uppercase tracking-wider text-gray-400">
                  ANTRIAN
                </span>
                <span className="text-sm font-black tabular-nums text-gray-900">{tx.queue_number}</span>
              </button>

              {/* Middle Details */}
              <button
                type="button"
                onClick={() => setSelectedTx(tx)}
                className="flex-1 min-w-0 text-left space-y-1"
              >
                <p className="truncate font-mono text-xs font-extrabold text-gray-900">ID: {tx.receipt_no}</p>
                <p className="truncate text-sm font-bold text-gray-800">{tx.customer_name ?? '-'}</p>
                <p className="flex flex-wrap items-center gap-2 text-[11px] tabular-nums text-gray-500">
                  <span className="inline-flex items-center gap-1">
                    <Calendar className="h-3 w-3" /> {formatDateId(tx.transacted_at)}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <Clock className="h-3 w-3" /> {formatTimeId(tx.transacted_at)}
                  </span>
                </p>
                <p className="text-xs font-bold tabular-nums text-gray-800">Items : {tx.total_items}</p>
                <p className="text-[11px] text-gray-400">Total Harga</p>
                <p className="text-base font-extrabold tabular-nums text-[#1F7A5A]">{formatRp(tx.total_amount)}</p>
              </button>

              {/* Right column: Delete (Owner only) + Cash Badge */}
              <div className="flex flex-col items-end justify-between shrink-0">
                {canDelete ? (
                  <button
                    type="button"
                    aria-label={`Hapus transaksi ${tx.receipt_no}`}
                    onClick={() => void handleDeleteTx(tx.id)}
                    className="flex h-8 w-8 items-center justify-center rounded-full text-[#E5484D] hover:bg-red-50"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                ) : (
                  <span />
                )}
                <span className="inline-flex items-center gap-1 rounded-xl bg-[#FFF5DF] px-3 py-1 text-xs font-bold text-[#D99100]">
                  <Wallet className="h-3.5 w-3.5" /> {tx.primary_payment}
                </span>
              </div>
            </div>
          ))}
        </div>
      </main>

      <ModalDialog
        open={!!deleteTargetId}
        onClose={() => setDeleteTargetId(null)}
        title="Hapus Transaksi Permanen?"
      >
        <div className="space-y-4">
          <p className="rounded-xl bg-red-50 p-3 text-xs font-semibold text-red-800">
            Transaksi yang dihapus permanen tidak bisa dikembalikan. Pastikan nota sudah berstatus DIBATALKAN (Void) agar stok tetap akurat.
          </p>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setDeleteTargetId(null)}
              className="rounded-full border border-gray-300 py-2.5 text-xs font-bold text-gray-700"
            >
              Batal
            </button>
            <button
              type="button"
              onClick={() => void confirmDeleteTx()}
              className="rounded-full bg-[#E5484D] py-2.5 text-xs font-extrabold text-white"
            >
              Ya, Hapus Permanen
            </button>
          </div>
        </div>
      </ModalDialog>
    </div>
  );
}
