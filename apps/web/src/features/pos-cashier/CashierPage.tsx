import {
  CheckCircle2,
  Clock,
  Keyboard,
  Lock,
  Minus,
  PauseCircle,
  PlayCircle,
  Plus,
  Printer,
  RotateCcw,
  ScanBarcode,
  Search,
  Share2,
  ShieldAlert,
  ShoppingBag,
  Ticket,
  Trash2,
  User,
  UserPlus,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BarcodeScannerModal } from '../../components/BarcodeScannerModal';
import { CurrencyInput } from '../../components/CurrencyInput';
import { ModalDialog } from '../../components/ModalDialog';
import { PageHeader } from '../../components/PageHeader';
import { ReceiptPreviewCard } from '../../components/ReceiptPreviewCard';
import { enterpriseApi } from '../../services/enterprise/enterpriseApi';
import { playScanBeep, triggerHaptic } from '../../services/hardware/haptics';
import {
  printThermalText,
  printTransactionReceipt,
  shareReceiptImageWhatsApp,
} from '../../services/hardware/printer';
import { useHidBarcodeScanner } from '../../services/hardware/scanner';
import { posApi } from '../../services/transport';
import { usePosStore, type CartEntry } from '../../stores/usePosStore';
import type {
  ApprovalRequest,
  Customer,
  PaymentMethod,
  Product,
  ShiftReconciliation,
  Transaction,
} from '../../types/pos';
import { formatRp, formatShiftStatusLabel, formatTxStatusLabel } from '../../utils/format';

function resolveDefaultCashMethodId(methods: PaymentMethod[]): string {
  const cashByKind = methods.find((m) => m.kind === 'CASH');
  if (cashByKind) return cashByKind.id;
  const cashByName = methods.find(
    (m) => m.name.toLowerCase() === 'cash' || m.name.toLowerCase().includes('tunai'),
  );
  if (cashByName) return cashByName.id;
  return methods[0]?.id ?? 'pm-cash';
}

export function CashierPage() {
  const {
    user,
    cart,
    addToCart,
    updateCartQty,
    updateLineDiscount,
    restoreCartState,
    removeFromCart,
    clearCart,
    selectedCustomerId,
    setSelectedCustomerId,
    orderDiscount,
    setOrderDiscount,
    dashboard,
    refreshDashboard,
    printerName,
    paperWidth,
    showToast,
  } = usePosStore();

  const searchInputRef = useRef<HTMLInputElement>(null);
  const customerSelectRef = useRef<HTMLSelectElement>(null);
  const orderDiscountRef = useRef<HTMLInputElement>(null);
  const paidInputRef = useRef<HTMLInputElement>(null);
  const lastQtyInputRef = useRef<HTMLInputElement>(null);

  // Tunda Nota (Parked Orders)
  interface LocalParkedOrder {
    id: string;
    label: string;
    customer_id: string | null;
    order_discount: number;
    items: CartEntry[];
    parked_at: string;
  }
  const PARK_KEY = 'kasmini_parked_carts_v1';
  const [parkedOrders, setParkedOrders] = useState<LocalParkedOrder[]>(() => {
    try {
      const raw = localStorage.getItem(PARK_KEY);
      return raw ? (JSON.parse(raw) as LocalParkedOrder[]) : [];
    } catch {
      return [];
    }
  });
  const [parkedModalOpen, setParkedModalOpen] = useState(false);

  // Tambah Pembeli Cepat
  const [quickCustOpen, setQuickCustOpen] = useState(false);
  const [quickCustName, setQuickCustName] = useState('');
  const [quickCustPhone, setQuickCustPhone] = useState('');

  // Bayar Campuran (Split Payment)
  const [splitEnabled, setSplitEnabled] = useState(false);
  const [splitMethodId, setSplitMethodId] = useState('');
  const [splitAmount, setSplitAmount] = useState(0);

  // Buka / Tutup Kasir & Persetujuan Diskon Besar
  const [activeShift, setActiveShift] = useState<ShiftReconciliation | null>(null);
  const [openShiftModal, setOpenShiftModal] = useState(false);
  const [openingCash, setOpeningCash] = useState(500000);
  const [blindCloseModal, setBlindCloseModal] = useState(false);
  const [actualCash, setActualCash] = useState(0);
  const [closeNotes, setCloseNotes] = useState('');
  const [closedShiftResult, setClosedShiftResult] = useState<ShiftReconciliation | null>(null);

  const [heldApproval, setHeldApproval] = useState<{ approval: ApprovalRequest; message: string } | null>(null);
  const [approvedRemoteDiscount, setApprovedRemoteDiscount] = useState<ApprovalRequest | null>(null);
  const [ownerPinInput, setOwnerPinInput] = useState('');

  // Data Master untuk Pencarian Cepat (tanpa menampilkan katalog penuh)
  const [allProducts, setAllProducts] = useState<Product[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [paymentMethods, setPaymentMethods] = useState<PaymentMethod[]>([]);

  const [searchQuery, setSearchQuery] = useState('');
  const [highlightedSearchIdx, setHighlightedSearchIdx] = useState(0);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [variantProduct, setVariantProduct] = useState<Product | null>(null);

  // Pembayaran Modal
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [paymentMethodId, setPaymentMethodId] = useState('');
  const [paidAmount, setPaidAmount] = useState(0);
  const [paymentRef, setPaymentRef] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const [activeDiscountPin, setActiveDiscountPin] = useState<string | null>(null);
  const [activeDiscountApprovalId, setActiveDiscountApprovalId] = useState<string | null>(null);

  const [completedTx, setCompletedTx] = useState<Transaction | null>(null);
  const [receiptText, setReceiptText] = useState('');

  const focusSearchBar = useCallback(() => {
    requestAnimationFrame(() => {
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
    });
  }, []);

  // Auto-fokus kolom cari hanya di Desktop/Laptop (pointer: fine), agar keyboard HP tidak otomatis menutupi layar kasir
  useEffect(() => {
    if (typeof window !== 'undefined' && window.matchMedia?.('(pointer: fine)').matches) {
      focusSearchBar();
    }
  }, [focusSearchBar]);

  const saveParkedOrders = (next: LocalParkedOrder[]) => {
    setParkedOrders(next);
    try {
      localStorage.setItem(PARK_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
  };

  const handleParkCurrentCart = useCallback(() => {
    if (cart.length === 0) return;
    const cust = customers.find((c) => c.id === selectedCustomerId);
    const label = cust ? cust.name : `Nota Ditunda #${parkedOrders.length + 1}`;
    const next: LocalParkedOrder[] = [
      {
        id: `PK-${Date.now()}`,
        label,
        customer_id: selectedCustomerId,
        order_discount: orderDiscount,
        items: cart,
        parked_at: new Date().toISOString(),
      },
      ...parkedOrders,
    ];
    saveParkedOrders(next);
    clearCart();
    setSearchQuery('');
    showToast(`Belanjaan "${label}" disimpan sementara`);
    focusSearchBar();
  }, [cart, customers, selectedCustomerId, parkedOrders, orderDiscount, clearCart, showToast, focusSearchBar]);

  const handleResumeParkedCart = (entry: LocalParkedOrder) => {
    restoreCartState(entry.items, entry.customer_id, entry.order_discount);
    saveParkedOrders(parkedOrders.filter((p) => p.id !== entry.id));
    setParkedModalOpen(false);
    showToast(`Belanjaan "${entry.label}" dibuka kembali`);
    focusSearchBar();
  };

  const loadMasterData = useCallback(async () => {
    const [prods, custs, pms] = await Promise.all([
      posApi.listProducts({}),
      posApi.listCustomers(),
      posApi.listPaymentMethods(),
    ]);
    setAllProducts(prods);
    setCustomers(custs);
    const activePms = pms.filter((m) => m.is_active);
    setPaymentMethods(activePms);
    if (activePms.length > 0) {
      const cashDefault = resolveDefaultCashMethodId(activePms);
      setPaymentMethodId((prev) =>
        prev && activePms.some((m) => m.id === prev) ? prev : cashDefault,
      );
    }
  }, []);

  useEffect(() => {
    void loadMasterData();
  }, [loadMasterData]);

  useEffect(() => {
    if (user) {
      void enterpriseApi.getOpenShift(user).then(setActiveShift);
      void enterpriseApi.listApprovals().then((list) => {
        const ready = list.find(
          (a) =>
            a.requester_id === user.id &&
            a.action_type === 'DISCOUNT_OVERRIDE' &&
            a.status === 'APPROVED' &&
            a.approval_channel === 'REMOTE_OWNER',
        );
        if (ready) setApprovedRemoteDiscount(ready);
      });
    }
  }, [user]);

  // Hasil pencarian hanya muncul saat kasir mengetik kata kunci
  const searchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    return allProducts
      .filter((p) => {
        const matchName = p.name.toLowerCase().includes(q);
        const matchSku = (p.sku_code ?? '').toLowerCase().includes(q);
        const matchBarcode = (p.barcode ?? '').toLowerCase().includes(q);
        const matchVariant = p.variants.some(
          (v) =>
            v.variant_name.toLowerCase().includes(q) ||
            (v.barcode ?? '').toLowerCase().includes(q),
        );
        return matchName || matchSku || matchBarcode || matchVariant;
      })
      .slice(0, 10);
  }, [allProducts, searchQuery]);

  useEffect(() => {
    setHighlightedSearchIdx(0);
  }, [searchQuery]);

  const selectProductForCart = useCallback(
    (product: Product, exactCode?: string) => {
      if (product.has_variants && product.variants.length > 0) {
        if (exactCode) {
          const matchedVariant = product.variants.find(
            (v) => (v.barcode ?? '').toLowerCase() === exactCode.toLowerCase(),
          );
          if (matchedVariant) {
            if (matchedVariant.sell_price <= 0) {
              showToast(
                `"${product.name} (${matchedVariant.variant_name})" belum diberi harga jual oleh Pemilik Toko`,
                'error',
              );
              return;
            }
            addToCart(product, matchedVariant, 1);
            triggerHaptic('scan');
            playScanBeep();
            setSearchQuery('');
            showToast(`+1 ${product.name} (${matchedVariant.variant_name})`);
            focusSearchBar();
            return;
          }
        }
        triggerHaptic('tap');
        setVariantProduct(product);
        setSearchQuery('');
        return;
      }

      if (product.sell_price <= 0) {
        triggerHaptic('warning');
        showToast(`"${product.name}" belum diberi harga jual oleh Pemilik Toko`, 'error');
        return;
      }
      addToCart(product, null, 1);
      triggerHaptic('scan');
      playScanBeep();
      setSearchQuery('');
      showToast(`+1 ${product.name}`);
      focusSearchBar();
    },
    [addToCart, showToast, focusSearchBar],
  );

  const grossSubtotal = useMemo(
    () => cart.reduce((sum, item) => sum + Math.round(item.unit_price * item.qty), 0),
    [cart],
  );
  const totalLineDiscount = useMemo(
    () =>
      cart.reduce((sum, item) => {
        const lineGross = Math.round(item.unit_price * item.qty);
        return sum + Math.min(Math.max(0, item.line_discount), lineGross);
      }, 0),
    [cart],
  );
  const subtotal = Math.max(0, grossSubtotal - totalLineDiscount);
  const taxRateBps = dashboard?.store.tax_rate_bps ?? 0;
  const taxable = Math.max(0, subtotal - orderDiscount);
  const taxAmount = taxRateBps > 0 ? Math.round((taxable * taxRateBps) / 10000) : 0;
  const grandTotal = taxable + taxAmount;
  const totalItems = useMemo(() => cart.reduce((s, c) => s + Math.ceil(c.qty), 0), [cart]);

  // Mulai Transaksi Baru secara bersih & fokus langsung ke pencarian barang
  const startNewTransaction = useCallback(() => {
    setCompletedTx(null);
    setReceiptText('');
    setCheckoutOpen(false);
    setSplitEnabled(false);
    setSplitAmount(0);
    setPaymentRef('');
    setSearchQuery('');
    clearCart();
    setPaymentMethodId(resolveDefaultCashMethodId(paymentMethods));
    focusSearchBar();
  }, [clearCart, paymentMethods, focusSearchBar]);

  const openCheckoutModal = useCallback(async () => {
    if (cart.length === 0) {
      showToast('Cari atau scan barang terlebih dahulu ke keranjang', 'info');
      focusSearchBar();
      return;
    }
    if (user?.role === 'KASIR' && !activeShift) {
      setOpenShiftModal(true);
      showToast('Silakan Buka Kasir (isi uang modal laci) terlebih dahulu', 'info');
      return;
    }
    if (user) {
      const combinedDiscount = totalLineDiscount + orderDiscount;
      const check = await enterpriseApi.checkDiscountInterception(user, grossSubtotal, combinedDiscount, {
        items: cart,
        orderDiscount,
        totalLineDiscount,
        grandTotal,
      });
      if (check.held) {
        setHeldApproval({
          approval: check.approval,
          message:
            'Potongan harga melebihi batas kasir (5%). Masukkan PIN Pemilik Toko untuk menyetujui langsung, atau kirim permintaan izin ke Pemilik Toko.',
        });
        setOwnerPinInput('');
        return;
      }
    }
    const defaultCashId = resolveDefaultCashMethodId(paymentMethods);
    setPaymentMethodId(defaultCashId);
    setSplitEnabled(false);
    setSplitAmount(0);
    setPaymentRef('');
    if (paymentMethods.length > 1) {
      const second = paymentMethods.find((p) => p.id !== defaultCashId) ?? paymentMethods[0];
      setSplitMethodId(second.id);
    }
    setPaidAmount(grandTotal);
    setCheckoutOpen(true);
  }, [
    cart,
    user,
    activeShift,
    totalLineDiscount,
    orderDiscount,
    grossSubtotal,
    grandTotal,
    paymentMethods,
    showToast,
    focusSearchBar,
  ]);

  const handleBarcodeOrCodeLookup = useCallback(
    async (rawCode: string) => {
      const code = rawCode.trim();
      // Jika kotak pencarian kosong dan kasir menekan Enter saat keranjang sudah terisi -> langsung buka Pembayaran!
      if (!code) {
        if (cart.length > 0) {
          void openCheckoutModal();
        }
        return;
      }
      const found = await posApi.findProductByBarcode(code);
      if (found) {
        selectProductForCart(found, code);
        return;
      }
      showToast(`Kode atau barcode "${code}" tidak ditemukan`, 'error');
    },
    [cart.length, openCheckoutModal, selectProductForCart, showToast],
  );

  // Scanner USB otomatis
  useHidBarcodeScanner((code) => {
    void handleBarcodeOrCodeLookup(code);
  }, !checkoutOpen && !scannerOpen && !completedTx);

  const executeCheckout = useCallback(
    async (overridePaid?: number) => {
      if (submittingRef.current || submitting || cart.length === 0) return;
      submittingRef.current = true;
      setSubmitting(true);
      try {
        const splitAmt = splitEnabled && overridePaid === undefined ? Math.max(0, splitAmount) : 0;
        const primaryPaid = overridePaid !== undefined ? Math.max(0, overridePaid) : Math.max(0, paidAmount);
        const totalAttemptedPay = primaryPaid + splitAmt;
        if (totalAttemptedPay < grandTotal && !selectedCustomerId) {
          showToast('Pilih pembeli terlebih dahulu untuk mencatat Bon / Piutang', 'error');
          return;
        }
        const chosenMethodId =
          paymentMethodId || resolveDefaultCashMethodId(paymentMethods);

        const paymentLegs: Array<{ payment_method_id: string; amount: number; reference_no?: string }> = [];
        if (primaryPaid > 0) {
          paymentLegs.push({
            payment_method_id: chosenMethodId,
            amount: primaryPaid,
            reference_no: paymentRef || undefined,
          });
        }
        if (splitAmt > 0 && splitMethodId) {
          paymentLegs.push({
            payment_method_id: splitMethodId,
            amount: splitAmt,
            reference_no: paymentRef ? `${paymentRef} (Campuran)` : 'CAMPURAN',
          });
        }

        const tx = await posApi.createTransaction({
          customer_id: selectedCustomerId,
          shift_id: activeShift?.id ?? dashboard?.active_shift?.id ?? null,
          items: cart.map((c) => {
            const lineGross = Math.round(c.unit_price * c.qty);
            return {
              product_id: c.product_id,
              variant_id: c.variant_id,
              qty: c.qty,
              line_discount: Math.min(Math.max(0, c.line_discount), lineGross),
            };
          }),
          order_discount: orderDiscount,
          payment_method_id: chosenMethodId,
          paid_amount: primaryPaid + splitAmt,
          payment_reference: paymentRef,
          payments: paymentLegs.length > 0 ? paymentLegs : undefined,
          discount_override_pin: activeDiscountPin ?? undefined,
          discount_approval_id: activeDiscountApprovalId ?? undefined,
        });

        if (activeDiscountApprovalId) {
          await enterpriseApi.markApprovalConsumed(activeDiscountApprovalId);
        }
        setActiveDiscountPin(null);
        setActiveDiscountApprovalId(null);

        const payload = await posApi.getReceiptPayload(tx.id, paperWidth);
        setReceiptText(payload.text);
        setCompletedTx(tx);
        setCheckoutOpen(false);
        setSplitEnabled(false);
        setSplitAmount(0);
        setPaymentRef('');
        clearCart();
        setPaymentMethodId(resolveDefaultCashMethodId(paymentMethods));
        await Promise.all([refreshDashboard(), loadMasterData()]);
        triggerHaptic('success');
        showToast(`Transaksi ${tx.receipt_no} berhasil disimpan!`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Gagal menyimpan transaksi', 'error');
      } finally {
        submittingRef.current = false;
        setSubmitting(false);
      }
    },
    [
      submitting,
      cart,
      splitEnabled,
      splitAmount,
      splitMethodId,
      paidAmount,
      paymentMethodId,
      paymentMethods,
      selectedCustomerId,
      activeShift?.id,
      dashboard?.active_shift?.id,
      orderDiscount,
      paymentRef,
      activeDiscountPin,
      activeDiscountApprovalId,
      paperWidth,
      clearCart,
      refreshDashboard,
      loadMasterData,
      showToast,
    ],
  );

  // Global Keyboard Shortcuts F1 - F10 untuk Kecepatan Operasi Kasir
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      // Saat Modal Transaksi Selesai terbuka: F2 / N langsung Transaksi Baru, F4 langsung Cetak & Transaksi Baru
      if (completedTx) {
        if (e.key === 'F2' || (e.key.toLowerCase() === 'n' && (e.target as HTMLElement)?.tagName !== 'INPUT')) {
          e.preventDefault();
          startNewTransaction();
          return;
        }
        if (e.key === 'F4') {
          e.preventDefault();
          void printTransactionReceipt(dashboard?.store, completedTx, receiptText, printerName, paperWidth).then(() => {
            showToast('Struk dikirim ke printer — siap transaksi baru');
            startNewTransaction();
          });
          return;
        }
        return;
      }

      // Saat Modal Pembayaran terbuka: F2 = Selesaikan Bayar, F3 = Uang Pas
      if (checkoutOpen) {
        if (e.key === 'F2') {
          e.preventDefault();
          void executeCheckout();
          return;
        }
        if (e.key === 'F3') {
          e.preventDefault();
          setSplitEnabled(false);
          setSplitAmount(0);
          setPaidAmount(grandTotal);
          requestAnimationFrame(() => {
            paidInputRef.current?.focus();
            paidInputRef.current?.select();
          });
          return;
        }
        return;
      }

      // Saat ada modal lain terbuka (Buka/Tutup Kasir, Varian, Pembeli Baru, Izin PIN), biarkan dialog menanganinya
      if (openShiftModal || blindCloseModal || quickCustOpen || parkedModalOpen || !!variantProduct || !!heldApproval) {
        return;
      }

      switch (e.key) {
        case 'F1':
          e.preventDefault();
          focusSearchBar();
          break;
        case 'F2':
          e.preventDefault();
          void openCheckoutModal();
          break;
        case 'F3':
          e.preventDefault();
          if (lastQtyInputRef.current) {
            lastQtyInputRef.current.focus();
            lastQtyInputRef.current.select();
          } else {
            focusSearchBar();
          }
          break;
        case 'F4':
          e.preventDefault();
          customerSelectRef.current?.focus();
          break;
        case 'F6':
          e.preventDefault();
          if (cart.length > 0) handleParkCurrentCart();
          else if (parkedOrders.length > 0) setParkedModalOpen(true);
          break;
        case 'F7':
          e.preventDefault();
          orderDiscountRef.current?.focus();
          orderDiscountRef.current?.select();
          break;
        case 'F8':
          e.preventDefault();
          setScannerOpen(true);
          break;
        case 'F9':
          e.preventDefault();
          if (cart.length > 0) {
            clearCart();
            showToast('Keranjang dikosongkan — siap transaksi baru', 'info');
          }
          focusSearchBar();
          break;
        case 'F10':
          e.preventDefault();
          if (!activeShift) {
            setOpenShiftModal(true);
          } else {
            setActualCash(0);
            setCloseNotes('');
            setClosedShiftResult(null);
            setBlindCloseModal(true);
          }
          break;
        default:
          break;
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    completedTx,
    checkoutOpen,
    openShiftModal,
    blindCloseModal,
    quickCustOpen,
    parkedModalOpen,
    variantProduct,
    heldApproval,
    grandTotal,
    cart.length,
    parkedOrders.length,
    activeShift,
    receiptText,
    printerName,
    startNewTransaction,
    executeCheckout,
    openCheckoutModal,
    focusSearchBar,
    handleParkCurrentCart,
    clearCart,
    showToast,
  ]);

  const totalPaidCombined = Math.max(0, paidAmount) + (splitEnabled ? Math.max(0, splitAmount) : 0);
  const changePreview = totalPaidCombined - grandTotal;

  return (
    <div className="flex min-h-dvh flex-col bg-[#F4F6F8] pb-16">
      <PageHeader
        title="Transaksi Kasir"
        rightAction={
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={startNewTransaction}
              title="Reset & mulai transaksi baru (F9)"
              className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-2 text-xs font-bold hover:bg-white/25 transition"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Transaksi Baru</span>
              <kbd className="hidden rounded bg-white/20 px-1.5 py-0.5 font-mono text-[10px] sm:inline">F9</kbd>
            </button>
            <button
              type="button"
              onClick={() => setScannerOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3.5 py-2 text-xs font-bold hover:bg-white/25 transition"
            >
              <ScanBarcode className="h-4 w-4" />
              <span>Scan</span>
              <kbd className="hidden rounded bg-white/20 px-1.5 py-0.5 font-mono text-[10px] sm:inline">F8</kbd>
            </button>
          </div>
        }
      />

      {/* Alur Adaptif M3:
          - HP / Tablet (< xl): 1 Kolom — Checkout Besar Paling Atas -> Cari/Scan -> Shift & Pembeli -> Daftar Belanja
          - Desktop (>= xl): 2-Pane Split View — Kiri: Cari/Scan + Daftar Belanja; Kanan Sticky: Checkout + Shift/Pembeli */}
      <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-3 p-3.5 sm:p-4 xl:grid xl:grid-cols-[1fr_370px] xl:items-start xl:gap-5">
        {/* Notifikasi Diskon Disetujui Jarak Jauh oleh Pemilik */}
        {approvedRemoteDiscount && (
          <div className="kasmini-card flex flex-wrap items-center justify-between gap-2 border-l-4 border-[#1F7A5A] bg-emerald-50 px-4 py-3 text-xs xl:col-span-2">
            <span className="font-extrabold text-[#134E3E]">
              Potongan harga telah disetujui oleh Pemilik Toko ({approvedRemoteDiscount.reason_note})
            </span>
            <button
              type="button"
              onClick={() => {
                let restoredTotal = grandTotal;
                try {
                  const parsed = JSON.parse(approvedRemoteDiscount.requested_payload) as {
                    items?: CartEntry[];
                    orderDiscount?: number;
                    grandTotal?: number;
                  };
                  if (parsed.items && parsed.items.length > 0) {
                    restoreCartState(parsed.items, selectedCustomerId, parsed.orderDiscount ?? 0);
                    if (typeof parsed.grandTotal === 'number' && parsed.grandTotal >= 0) {
                      restoredTotal = parsed.grandTotal;
                    }
                  }
                } catch {
                  // ignore
                }
                setActiveDiscountApprovalId(approvedRemoteDiscount.id);
                setApprovedRemoteDiscount(null);
                setPaymentMethodId(resolveDefaultCashMethodId(paymentMethods));
                setPaidAmount(restoredTotal);
                setCheckoutOpen(true);
              }}
              className="rounded-full bg-[#1F7A5A] px-4 py-1.5 font-extrabold text-white"
            >
              Lanjutkan Bayar
            </button>
          </div>
        )}

        {/* PANEL CHECKOUT & SHIFT (Paling Atas di HP, Kolom Kanan Sticky di Desktop xl) */}
        <div className="flex flex-col gap-3 xl:col-start-2 xl:row-start-1 xl:sticky xl:top-20">
          {/* 1. KARTU CHECKOUT UTAMA — PALING ATAS & TOMBOL BESAR MUDAH DIJANGKAU */}
          <section
            aria-label="Ringkasan dan Tombol Checkout"
            className="kasmini-card border border-[#134E3E]/20 bg-white p-3.5 sm:p-4"
          >
            <div className="flex items-end justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[11px] font-bold uppercase tracking-wider text-gray-500">
                  Total Tagihan ({totalItems} barang)
                </p>
                <p className="mt-0.5 text-2xl font-black tabular-nums tracking-tight text-[#134E3E] sm:text-3xl">
                  {formatRp(grandTotal)}
                </p>
              </div>
              {cart.length > 0 && (
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleParkCurrentCart}
                    className="inline-flex h-9 items-center gap-1 rounded-xl bg-[#E6F4EF] px-2.5 text-xs font-bold text-[#134E3E] hover:bg-[#134E3E] hover:text-white transition"
                  >
                    <PauseCircle className="h-3.5 w-3.5" />
                    <span>Tunda</span>
                    <kbd className="hidden rounded bg-white/70 px-1 font-mono text-[10px] text-[#134E3E] sm:inline">F6</kbd>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      clearCart();
                      if (window.matchMedia?.('(pointer: fine)').matches) focusSearchBar();
                    }}
                    aria-label="Kosongkan keranjang"
                    className="inline-flex h-9 items-center gap-1 rounded-xl bg-red-50 px-2.5 text-xs font-bold text-[#E5484D] hover:bg-red-100 transition"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">Kosongkan</span>
                  </button>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => {
                triggerHaptic('tap');
                void openCheckoutModal();
              }}
              disabled={cart.length === 0}
              className="mt-3 flex h-13 w-full items-center justify-center gap-2 rounded-2xl bg-[#134E3E] px-4 text-base font-extrabold text-white shadow-md shadow-[#134E3E]/25 transition hover:bg-[#0E3B2F] active:scale-[0.99] disabled:bg-gray-200 disabled:text-gray-500 disabled:shadow-none"
            >
              <ShoppingBag className="h-5 w-5 shrink-0" />
              <span className="tabular-nums">
                {cart.length === 0
                  ? 'Tambah Barang untuk Checkout'
                  : `Checkout / Bayar • ${formatRp(grandTotal)}`}
              </span>
              {cart.length > 0 && (
                <kbd className="hidden rounded-md bg-white/20 px-2 py-0.5 font-mono text-xs sm:inline">F2</kbd>
              )}
            </button>
          </section>

          {/* Kartu Ringkas Status Laci Kasir & Pembeli (di HP muncul di bawah Search; di Desktop sticky di bawah Checkout) */}
          <div className="kasmini-card hidden divide-y divide-gray-100 text-xs xl:block">
            <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
              <div className="flex min-w-0 items-center gap-2">
                <Clock className="h-4 w-4 shrink-0 text-[#134E3E]" />
                {activeShift ? (
                  <span className="truncate font-bold text-[#134E3E]">
                    Kasir Aktif • Modal: {formatRp(activeShift.opening_cash)}
                  </span>
                ) : (
                  <span className="font-bold text-amber-700">Kasir Belum Dibuka</span>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {parkedOrders.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setParkedModalOpen(true)}
                    className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-1 text-[11px] font-extrabold text-amber-800 hover:bg-amber-200"
                  >
                    <PlayCircle className="h-3.5 w-3.5" /> ({parkedOrders.length})
                  </button>
                )}
                {!activeShift ? (
                  <button
                    type="button"
                    onClick={() => setOpenShiftModal(true)}
                    className="inline-flex items-center gap-1 rounded-full bg-[#134E3E] px-3 py-1.5 text-[11px] font-bold text-white hover:bg-[#0E3B2F]"
                  >
                    <span>Buka Kasir</span>
                    <kbd className="rounded bg-white/20 px-1 font-mono text-[10px]">F10</kbd>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setActualCash(0);
                      setCloseNotes('');
                      setClosedShiftResult(null);
                      setBlindCloseModal(true);
                    }}
                    className="inline-flex items-center gap-1 rounded-full bg-amber-500 px-3 py-1.5 text-[11px] font-bold text-gray-900 hover:bg-amber-400"
                  >
                    <span>Tutup Kasir</span>
                    <kbd className="rounded bg-black/15 px-1 font-mono text-[10px]">F10</kbd>
                  </button>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2 px-3.5 py-2.5">
              <User className="h-4 w-4 shrink-0 text-[#134E3E]" />
              <select
                aria-label="Pilih pembeli desktop"
                value={selectedCustomerId ?? ''}
                onChange={(e) => {
                  setSelectedCustomerId(e.target.value || null);
                  focusSearchBar();
                }}
                className="min-w-0 flex-1 truncate rounded-xl bg-[#F2F4F5] px-3 py-2 text-xs font-semibold text-gray-800"
              >
                <option value="">Pembeli Umum (Langsung)</option>
                {customers.map((c) => (
                  <option key={c.id} value={c.id}>
                    [{c.customer_code}] {c.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                aria-label="Tambah pembeli baru"
                onClick={() => setQuickCustOpen(true)}
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#E6F4EF] text-[#134E3E] hover:bg-[#134E3E] hover:text-white transition"
              >
                <UserPlus className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>

        {/* PANEL UTAMA KIRI (Cari/Scan + Shift Mobile + Daftar Belanja) */}
        <div className="flex flex-col gap-3 xl:col-start-1 xl:row-start-1">

        {/* 2. BAR PENCARIAN BARANG / KODE BARANG / SCAN KAMERA */}
        <div className="relative z-30">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleBarcodeOrCodeLookup(searchQuery);
            }}
            className="flex items-center gap-2"
          >
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-[#134E3E]" />
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (searchResults.length > 0) {
                    if (e.key === 'ArrowDown') {
                      e.preventDefault();
                      setHighlightedSearchIdx((i) => Math.min(searchResults.length - 1, i + 1));
                    } else if (e.key === 'ArrowUp') {
                      e.preventDefault();
                      setHighlightedSearchIdx((i) => Math.max(0, i - 1));
                    }
                  }
                  if (e.key === 'Escape' && searchQuery) {
                    e.preventDefault();
                    setSearchQuery('');
                  }
                }}
                placeholder="Cari nama / kode (BRG-001) / barcode..."
                aria-label="Cari barang, kode barang, atau scan barcode"
                className="h-12 w-full rounded-2xl border-2 border-[#134E3E]/25 bg-white pl-11 pr-10 text-sm font-semibold text-gray-900 shadow-xs focus:border-[#134E3E] focus:outline-none sm:pr-14"
              />
              {searchQuery ? (
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={() => {
                    setSearchQuery('');
                    focusSearchBar();
                  }}
                  aria-label="Bersihkan pencarian"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-full p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-700"
                >
                  <X className="h-4 w-4" />
                </button>
              ) : (
                <kbd className="pointer-events-none absolute right-3 top-1/2 hidden -translate-y-1/2 rounded-md bg-[#E6F4EF] px-2 py-0.5 font-mono text-[10px] font-extrabold text-[#134E3E] sm:inline-block">
                  F1
                </kbd>
              )}
            </div>
            <button
              type="button"
              tabIndex={-1}
              onClick={() => setScannerOpen(true)}
              aria-label="Buka kamera pemindai barcode"
              className="flex h-12 shrink-0 items-center gap-1.5 rounded-2xl bg-[#134E3E] px-4 text-xs font-extrabold text-white shadow-xs hover:bg-[#0E3B2F] active:scale-[0.98] transition"
            >
              <ScanBarcode className="h-5 w-5" />
              <span>Scan</span>
            </button>
          </form>

          {/* Panel Hasil Pencarian Melayang (Navigasi Panah Atas/Bawah + Enter) */}
          {searchQuery.trim() !== '' && (
            <div className="absolute left-0 right-0 top-[calc(100%+0.4rem)] max-h-80 overflow-y-auto rounded-2xl border border-[#134E3E]/20 bg-white p-2 shadow-2xl">
              {searchResults.length === 0 ? (
                <div className="px-4 py-6 text-center text-xs text-gray-500">
                  Barang dengan kata kunci atau kode <strong>&ldquo;{searchQuery}&rdquo;</strong> tidak ditemukan.
                </div>
              ) : (
                <div className="divide-y divide-gray-100">
                  {searchResults.map((prod, idx) => {
                    const isUnpriced = prod.sell_price <= 0 && !prod.has_variants;
                    const isSelected = idx === highlightedSearchIdx;
                    return (
                      <button
                        key={prod.id}
                        type="button"
                        onMouseEnter={() => setHighlightedSearchIdx(idx)}
                        onClick={() => selectProductForCart(prod)}
                        className={`flex w-full items-center justify-between gap-3 rounded-xl px-3.5 py-2.5 text-left transition ${
                          isSelected ? 'bg-[#E6F4EF] ring-1 ring-[#134E3E]/30' : 'hover:bg-[#E6F4EF]/50'
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {prod.sku_code && (
                              <span className="rounded bg-[#134E3E] px-1.5 py-0.5 font-mono text-[10px] font-bold text-white">
                                {prod.sku_code}
                              </span>
                            )}
                            <span className="truncate text-sm font-extrabold text-gray-900">{prod.name}</span>
                            {prod.has_variants && (
                              <span className="rounded-full bg-white px-2 py-0.5 text-[10px] font-bold text-[#134E3E]">
                                Pilih Ukuran/Varian
                              </span>
                            )}
                            {prod.wholesale_tiers.length > 0 && (
                              <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800">
                                Ada Harga Grosir
                              </span>
                            )}
                          </div>
                          <p className="mt-0.5 text-xs text-gray-500">
                            {prod.barcode ? `Barcode: ${prod.barcode} • ` : ''}
                            {prod.track_stock
                              ? `Sisa Stok: ${prod.stock_qty} ${prod.unit}`
                              : `Satuan: ${prod.unit}`}
                          </p>
                        </div>

                        <div className="shrink-0 text-right">
                          {isUnpriced ? (
                            <span className="rounded-full bg-amber-100 px-2.5 py-1 text-[10px] font-extrabold text-amber-800">
                              Belum Ada Harga
                            </span>
                          ) : (
                            <span className="block text-sm font-extrabold text-[#1F7A5A]">
                              {formatRp(prod.sell_price)}
                            </span>
                          )}
                          <span className="text-[10px] font-bold text-[#134E3E]">
                            {isSelected ? 'Tekan Enter ↵' : 'Ketuk + Keranjang'}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        {/* 3. KARTU RINGKAS: STATUS LACI KASIR + PILIH PEMBELI (HP/Tablet; di Desktop sudah sticky di panel kanan) */}
        <div className="kasmini-card divide-y divide-gray-100 text-xs xl:hidden">
          {/* Baris Status Shift Laci */}
          <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5">
            <div className="flex min-w-0 items-center gap-2">
              <Clock className="h-4 w-4 shrink-0 text-[#134E3E]" />
              {activeShift ? (
                <span className="truncate font-bold text-[#134E3E]">
                  Kasir Aktif • Modal: {formatRp(activeShift.opening_cash)}
                </span>
              ) : (
                <span className="font-bold text-amber-700">
                  Kasir Belum Dibuka
                </span>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {parkedOrders.length > 0 && (
                <button
                  type="button"
                  onClick={() => setParkedModalOpen(true)}
                  className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-1 text-[11px] font-extrabold text-amber-800 hover:bg-amber-200"
                >
                  <PlayCircle className="h-3.5 w-3.5" /> Ditunda ({parkedOrders.length})
                </button>
              )}
              {!activeShift ? (
                <button
                  type="button"
                  onClick={() => setOpenShiftModal(true)}
                  className="inline-flex items-center gap-1 rounded-full bg-[#134E3E] px-3 py-1.5 text-[11px] font-bold text-white hover:bg-[#0E3B2F]"
                >
                  <span>Buka Kasir</span>
                  <kbd className="hidden rounded bg-white/20 px-1 font-mono text-[10px] sm:inline">F10</kbd>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setActualCash(0);
                    setCloseNotes('');
                    setClosedShiftResult(null);
                    setBlindCloseModal(true);
                  }}
                  className="inline-flex items-center gap-1 rounded-full bg-amber-500 px-3 py-1.5 text-[11px] font-bold text-gray-900 hover:bg-amber-400"
                >
                  <span>Tutup Kasir</span>
                  <kbd className="hidden rounded bg-black/15 px-1 font-mono text-[10px] sm:inline">F10</kbd>
                </button>
              )}
            </div>
          </div>

          {/* Baris Pilih Pembeli */}
          <div className="flex items-center gap-2 px-3.5 py-2.5">
            <User className="h-4 w-4 shrink-0 text-[#134E3E]" />
            <label htmlFor="cashier-customer" className="shrink-0 text-xs font-bold text-gray-600">
              Pembeli <kbd className="hidden rounded bg-gray-100 px-1 font-mono text-[10px] sm:inline">F4</kbd>:
            </label>
            <select
              ref={customerSelectRef}
              id="cashier-customer"
              value={selectedCustomerId ?? ''}
              onChange={(e) => {
                setSelectedCustomerId(e.target.value || null);
                if (window.matchMedia?.('(pointer: fine)').matches) {
                  focusSearchBar();
                }
              }}
              className="min-w-0 flex-1 truncate rounded-xl bg-[#F2F4F5] px-3 py-2 text-xs font-semibold text-gray-800"
            >
              <option value="">Pembeli Umum (Langsung)</option>
              {customers.map((c) => (
                <option key={c.id} value={c.id}>
                  [{c.customer_code}] {c.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              aria-label="Tambah pembeli baru"
              title="Tambah pembeli baru"
              onClick={() => setQuickCustOpen(true)}
              className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-[#E6F4EF] px-3 py-2 text-xs font-bold text-[#134E3E] hover:bg-[#134E3E] hover:text-white transition"
            >
              <UserPlus className="h-4 w-4" />
              <span className="hidden sm:inline">Pembeli Baru</span>
            </button>
          </div>

          {/* Panduan Pintasan Keyboard (Hanya Desktop/Laptop) */}
          <div className="hidden flex-wrap items-center gap-1.5 px-3.5 py-2 text-[11px] text-gray-600 sm:flex">
            <span className="inline-flex items-center gap-1 font-bold text-[#134E3E]">
              <Keyboard className="h-3.5 w-3.5" /> Pintasan:
            </span>
            {[
              { key: 'F1', label: 'Cari/Scan', onClick: focusSearchBar },
              { key: 'F2', label: 'Checkout', onClick: () => void openCheckoutModal() },
              {
                key: 'F3',
                label: 'Ubah Qty',
                onClick: () => {
                  lastQtyInputRef.current?.focus();
                  lastQtyInputRef.current?.select();
                },
              },
              { key: 'F4', label: 'Pembeli', onClick: () => customerSelectRef.current?.focus() },
              {
                key: 'F6',
                label: 'Tunda',
                onClick: () =>
                  cart.length > 0 ? handleParkCurrentCart() : setParkedModalOpen(true),
              },
              {
                key: 'F7',
                label: 'Potongan',
                onClick: () => {
                  orderDiscountRef.current?.focus();
                  orderDiscountRef.current?.select();
                },
              },
              { key: 'F9', label: 'Reset', onClick: startNewTransaction },
            ].map((sc) => (
              <button
                key={sc.key}
                type="button"
                tabIndex={-1}
                onClick={sc.onClick}
                className="inline-flex items-center gap-1 rounded-lg bg-[#F4F6F8] px-2 py-0.5 font-semibold text-gray-700 hover:bg-[#E6F4EF] hover:text-[#134E3E] transition"
              >
                <kbd className="rounded bg-white px-1.5 py-0.2 font-mono text-[10px] font-extrabold text-[#134E3E] shadow-2xs">
                  {sc.key}
                </kbd>
                <span>{sc.label}</span>
              </button>
            ))}
          </div>
        </div>

        {/* 4. DAFTAR BARANG DI KERANJANG & RINCIAN POTONGAN */}
        <section
          aria-label="Keranjang Transaksi"
          className="kasmini-card flex flex-col overflow-hidden border border-gray-100"
        >
          <div className="flex items-center justify-between gap-2 border-b border-gray-100 bg-[#F9FAFB] px-4 py-2.5">
            <div className="flex items-center gap-2">
              <ShoppingBag className="h-4 w-4 text-[#134E3E]" />
              <h2 className="text-xs font-extrabold uppercase tracking-wide text-gray-700">
                Daftar Belanja ({totalItems} barang)
              </h2>
            </div>
            {cart.length > 0 && (
              <span className="text-xs font-extrabold text-[#1F7A5A]">{formatRp(subtotal)}</span>
            )}
          </div>

          {/* Daftar Barang di Keranjang */}
          <div className="divide-y divide-gray-100 px-4">
            {cart.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-10 text-center text-gray-400">
                <ShoppingBag className="mb-2 h-10 w-10 opacity-35" />
                <p className="text-sm font-bold text-gray-600">Keranjang belanja masih kosong</p>
                <p className="mt-0.5 text-xs text-gray-400">
                  Ketik nama/kode barang pada kolom pencarian di atas (<strong>F1</strong>) atau scan barcode untuk memulai transaksi.
                </p>
              </div>
            ) : (
              cart.map((item, idx) => {
                const lineNet = Math.max(0, Math.round(item.unit_price * item.qty) - item.line_discount);
                const isLast = idx === cart.length - 1;
                return (
                  <div key={item.key} className="space-y-2.5 py-3.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-extrabold text-gray-900">{item.product_name}</p>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-gray-500">
                          <span>
                            Harga: <strong className="text-gray-700">{formatRp(item.unit_price)}</strong> /{' '}
                            {item.unit}
                          </span>
                          {item.is_wholesale && (
                            <span className="rounded-full bg-[#E6F4EF] px-2 py-0.5 text-[10px] font-extrabold text-[#1F7A5A]">
                              Harga Grosir Aktif
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-3">
                        <span className="text-sm font-black text-[#1F7A5A]">{formatRp(lineNet)}</span>
                        <button
                          type="button"
                          tabIndex={-1}
                          aria-label={`Hapus ${item.product_name}`}
                          onClick={() => {
                            removeFromCart(item.key);
                            focusSearchBar();
                          }}
                          className="rounded-lg p-1.5 text-gray-400 hover:bg-red-50 hover:text-[#E5484D]"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          tabIndex={-1}
                          aria-label={`Kurangi jumlah ${item.product_name}`}
                          onClick={() => {
                            triggerHaptic('tap');
                            updateCartQty(item.key, item.qty - 1);
                          }}
                          className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#F2F4F5] font-bold hover:bg-gray-200 active:scale-95 transition"
                        >
                          <Minus className="h-4 w-4" />
                        </button>
                        <input
                          ref={isLast ? lastQtyInputRef : undefined}
                          type="number"
                          min="0.01"
                          step="any"
                          aria-label={`Jumlah ${item.product_name}`}
                          value={item.qty}
                          onChange={(e) => {
                            const parsed = Number(e.target.value);
                            if (parsed > 0) updateCartQty(item.key, parsed);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              focusSearchBar();
                            }
                          }}
                          className="h-10 w-14 rounded-xl bg-[#F2F4F5] text-center text-sm font-extrabold tabular-nums text-gray-900"
                        />
                        <button
                          type="button"
                          tabIndex={-1}
                          aria-label={`Tambah jumlah ${item.product_name}`}
                          onClick={() => {
                            triggerHaptic('tap');
                            updateCartQty(item.key, item.qty + 1);
                          }}
                          className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#134E3E] text-white hover:bg-[#0E3B2F] active:scale-95 transition"
                        >
                          <Plus className="h-4 w-4" />
                        </button>
                        <span className="text-xs font-semibold text-gray-500">{item.unit}</span>
                      </div>

                      <div className="flex items-center gap-2 text-xs text-gray-600">
                        <span>Potongan harga:</span>
                        <CurrencyInput
                          aria-label={`Potongan harga ${item.product_name}`}
                          value={item.line_discount}
                          allowEmptyZero
                          placeholder="Rp. 0"
                          onValueChange={(val) => updateLineDiscount(item.key, val)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              focusSearchBar();
                            }
                          }}
                          className="w-36 rounded-xl border border-gray-200 bg-white px-2.5 py-1 text-right text-xs font-bold text-gray-800"
                        />
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {/* Ringkasan Tagihan & Tombol Bayar */}
          <div className="space-y-2.5 border-t border-gray-200 bg-[#F9FAFB] p-4">
            <div className="flex items-center justify-between text-xs text-gray-600">
              <span>Subtotal Belanja</span>
              <span className="font-bold text-gray-900">{formatRp(subtotal)}</span>
            </div>
            <div className="flex items-center justify-between gap-2 text-xs text-gray-600">
              <label htmlFor="order-discount">
                Potongan Nota <kbd className="hidden rounded bg-gray-200 px-1 font-mono text-[10px] sm:inline">F7</kbd>
              </label>
              <CurrencyInput
                ref={orderDiscountRef}
                id="order-discount"
                value={orderDiscount}
                allowEmptyZero
                placeholder="Rp. 0"
                onValueChange={setOrderDiscount}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void openCheckoutModal();
                  }
                }}
                className="w-40 rounded-xl border border-gray-200 bg-white px-3 py-1.5 text-right text-xs font-bold text-gray-800"
              />
            </div>
            {taxAmount > 0 && (
              <div className="flex items-center justify-between text-xs text-gray-600">
                <span>PPN ({(taxRateBps / 100).toFixed(1)}%)</span>
                <span className="font-bold text-gray-900">{formatRp(taxAmount)}</span>
              </div>
            )}
            <div className="flex items-center justify-between border-t border-gray-200 pt-2.5 text-lg font-black text-gray-900">
              <span>Total Tagihan</span>
              <span className="text-[#1F7A5A]">{formatRp(grandTotal)}</span>
            </div>

            <button
              type="button"
              onClick={() => {
                triggerHaptic('tap');
                void openCheckoutModal();
              }}
              disabled={cart.length === 0}
              className="flex w-full items-center justify-center gap-2 rounded-full bg-[#134E3E] py-4 text-base font-extrabold text-white shadow-md hover:bg-[#0E3B2F] disabled:opacity-40 transition"
            >
              <span className="tabular-nums">Bayar Sekarang • {formatRp(grandTotal)}</span>
              <kbd className="hidden rounded-md bg-white/20 px-2 py-0.5 font-mono text-xs sm:inline">F2</kbd>
            </button>
          </div>
        </section>
        </div>
      </main>

      {/* Pilih Varian Ukuran */}
      <ModalDialog
        open={!!variantProduct}
        onClose={() => {
          setVariantProduct(null);
          focusSearchBar();
        }}
        title={`Pilih Ukuran / Varian: ${variantProduct?.name ?? ''}`}
      >
        <div className="space-y-2">
          {variantProduct?.variants.map((v, idx) => {
            const vUnpriced = v.sell_price <= 0;
            return (
              <button
                key={v.id}
                type="button"
                autoFocus={idx === 0 && !vUnpriced}
                data-autofocus={idx === 0 && !vUnpriced ? 'true' : undefined}
                disabled={vUnpriced}
                onClick={() => {
                  addToCart(variantProduct, v, 1);
                  setVariantProduct(null);
                  focusSearchBar();
                }}
                className="flex w-full items-center justify-between rounded-xl border border-gray-200 p-3.5 text-left hover:border-[#134E3E] hover:bg-[#E6F4EF]/40 focus:border-[#134E3E] focus:bg-[#E6F4EF]/60 focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
              >
                <div>
                  <p className="font-bold text-gray-900">{v.variant_name}</p>
                  <p className="text-xs text-gray-500">
                    Sisa Stok: {v.stock_qty} {v.unit}
                  </p>
                </div>
                {vUnpriced ? (
                  <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-[10px] font-extrabold text-amber-800">
                    Belum Diberi Harga
                  </span>
                ) : (
                  <span className="font-extrabold text-[#1F7A5A]">{formatRp(v.sell_price)}</span>
                )}
              </button>
            );
          })}
        </div>
      </ModalDialog>

      {/* MODAL PEMBAYARAN BELANJA:
          - Dropdown Cara Pembayaran (Default: Cash)
          - Input Uang Dibayarkan Pembeli (AutoFocus + SelectOnFocus + Format Rp. 1,000,000)
          - Kotak Besar UANG KEMBALIAN TEPAT DI BAWAH Uang Dibayarkan
          - Tab & Enter langsung menyelesaikan transaksi! */}
      <ModalDialog
        open={checkoutOpen}
        onClose={() => setCheckoutOpen(false)}
        title="Pembayaran Belanja"
        size="lg"
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void executeCheckout();
          }}
          className="space-y-4"
        >
          {/* Peringatan Pemeriksaan Barang & Anti-Batal Tanpa Otorisasi Owner */}
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-2xl border border-amber-300 bg-amber-50 px-3.5 py-3 text-xs text-amber-950"
          >
            <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
            <div className="space-y-0.5">
              <p className="font-extrabold text-amber-900">
                Periksa kembali barang yang dibeli sebelum checkout!
              </p>
              <p className="leading-snug text-amber-900/90">
                Pastikan nama barang, jumlah, dan total belanja sudah sesuai.{' '}
                <strong>
                  Transaksi yang sudah di-checkout tidak bisa dibatalkan sembarangan tanpa otorisasi / PIN Pemilik Toko (Owner).
                </strong>
              </p>
            </div>
          </div>

          {/* Ringkasan Daftar Barang untuk Diperiksa Ulang Kasir */}
          <div className="overflow-hidden rounded-xl border border-gray-200 bg-gray-50/80">
            <div className="flex items-center justify-between border-b border-gray-200 bg-gray-100/80 px-3.5 py-2 text-[11px] font-extrabold uppercase tracking-wide text-gray-600">
              <span>Daftar Barang Dibeli ({totalItems} item)</span>
              <span>Subtotal</span>
            </div>
            <div className="max-h-36 divide-y divide-gray-200/70 overflow-y-auto px-3.5 text-xs">
              {cart.map((item, idx) => {
                const lineNet = Math.max(0, Math.round(item.unit_price * item.qty) - item.line_discount);
                return (
                  <div key={item.key} className="flex items-center justify-between gap-2 py-2">
                    <div className="min-w-0">
                      <p className="truncate font-bold text-gray-900">
                        {idx + 1}. {item.product_name}
                      </p>
                      <p className="text-[11px] text-gray-500">
                        {item.qty} {item.unit} × {formatRp(item.unit_price)}
                        {item.line_discount > 0 ? ` (−${formatRp(item.line_discount)})` : ''}
                      </p>
                    </div>
                    <span className="shrink-0 font-extrabold text-gray-900">{formatRp(lineNet)}</span>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Total Tagihan */}
          <div className="flex items-center justify-between rounded-2xl bg-[#E6F4EF] px-4 py-3 sm:px-5 sm:py-3.5">
            <span className="text-sm font-bold text-[#134E3E]">Total Tagihan Pembeli</span>
            <span className="text-xl font-black text-[#134E3E] sm:text-2xl">{formatRp(grandTotal)}</span>
          </div>

          {/* 1. Uang Dibayarkan Pembeli + 2. Kotak Besar Uang Kembalian Tepat di Bawahnya */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="paid-amount-input" className="text-sm font-bold text-gray-800">
                Uang Dibayarkan Pembeli
              </label>
              <span className="text-xs font-medium text-gray-500">
                Tekan <kbd className="rounded bg-gray-100 px-1.5 py-0.5 font-mono text-[11px] font-bold">Enter</kbd> untuk selesai
              </span>
            </div>
            <CurrencyInput
              ref={paidInputRef}
              id="paid-amount-input"
              value={paidAmount}
              onValueChange={setPaidAmount}
              autoFocus
              selectOnFocus
              className="kasmini-input py-3 text-xl font-black text-[#134E3E]"
            />

            {/* INFORMASI UANG KEMBALIAN TEPAT DI BAWAH KOLOM UANG DIBAYARKAN PELANGGAN */}
            <div
              role="status"
              aria-live="polite"
              className={`flex items-center justify-between gap-4 rounded-2xl border-2 px-4 py-3 ${
                changePreview >= 0
                  ? 'border-[#1F7A5A]/30 bg-[#E6F4EF]'
                  : 'border-amber-300 bg-amber-50'
              }`}
            >
              <div className="min-w-0">
                <p
                  className={`text-sm font-extrabold ${
                    changePreview >= 0 ? 'text-[#134E3E]' : 'text-amber-900'
                  }`}
                >
                  {changePreview >= 0 ? 'Uang Kembalian Pelanggan' : 'Kurang Bayar (Cicilan / Bon)'}
                </p>
                <p className="text-xs text-gray-600">
                  {changePreview > 0
                    ? 'Periksa kembali jumlah uang kembalian sebelum diserahkan'
                    : changePreview === 0
                      ? 'Uang pas — tidak ada kembalian'
                      : 'Sisa tagihan otomatis tercatat sebagai belum lunas'}
                </p>
              </div>
              <span
                className={`shrink-0 text-2xl font-black ${
                  changePreview >= 0 ? 'text-[#1F7A5A]' : 'text-amber-700'
                }`}
              >
                {formatRp(Math.abs(changePreview))}
              </span>
            </div>

            {/* Pecahan Cepat (tabIndex=-1 agar Tab mulus ke dropdown & tombol simpan) */}
            <div className="flex flex-wrap gap-1.5 pt-0.5">
              {[grandTotal, 50000, 100000, 200000, 500000, 1000000].map((amt, i) => (
                <button
                  key={`${amt}-${i}`}
                  type="button"
                  tabIndex={-1}
                  onClick={() => {
                    if (i === 0) {
                      setSplitEnabled(false);
                      setSplitAmount(0);
                    }
                    setPaidAmount(amt);
                    paidInputRef.current?.focus();
                  }}
                  className="rounded-xl bg-[#F2F4F5] px-3 py-1.5 text-xs font-bold text-gray-700 hover:bg-[#E6F4EF] hover:text-[#134E3E] transition"
                >
                  {i === 0 ? `Uang Pas [F3]` : formatRp(amt)}
                </button>
              ))}
            </div>
          </div>

          {/* 3. Dropdown Cara Pembayaran (Default Cash) & Catatan dalam 2 Kolom Proporsional */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="payment-method-select" className="mb-1.5 block text-xs font-bold text-gray-700">
                Cara Pembayaran
              </label>
              <select
                id="payment-method-select"
                value={paymentMethodId}
                onChange={(e) => setPaymentMethodId(e.target.value)}
                className="kasmini-input text-sm font-bold text-[#134E3E]"
              >
                {paymentMethods.map((pm) => (
                  <option key={pm.id} value={pm.id}>
                    {pm.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="payment-ref-input" className="mb-1.5 block text-xs font-bold text-gray-700">
                Catatan / No. Bukti (Opsional)
              </label>
              <input
                id="payment-ref-input"
                type="text"
                value={paymentRef}
                onChange={(e) => setPaymentRef(e.target.value)}
                placeholder="Contoh: Bukti QRIS / Transfer BRI"
                className="kasmini-input text-sm"
              />
            </div>
          </div>

          {/* Opsi Bayar Campuran */}
          {paymentMethods.length > 1 && (
            <div className="space-y-2.5 rounded-xl border border-gray-200 px-3.5 py-2.5">
              <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-bold text-[#134E3E]">
                <input
                  type="checkbox"
                  checked={splitEnabled}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setSplitEnabled(checked);
                    if (checked) {
                      const half = Math.floor(grandTotal / 2);
                      setPaidAmount(half);
                      setSplitAmount(grandTotal - half);
                      if (!splitMethodId) {
                        const alt = paymentMethods.find((p) => p.id !== paymentMethodId) ?? paymentMethods[0];
                        setSplitMethodId(alt.id);
                      }
                    } else {
                      setPaidAmount(grandTotal);
                      setSplitAmount(0);
                    }
                  }}
                  className="h-4 w-4 rounded accent-[#134E3E]"
                />
                Bayar Campuran (Sebagian Cash + Sebagian QRIS/Transfer)
              </label>
              {splitEnabled && (
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <select
                    aria-label="Cara bayar kedua"
                    value={splitMethodId}
                    onChange={(e) => setSplitMethodId(e.target.value)}
                    className="kasmini-input text-sm font-bold"
                  >
                    {paymentMethods
                      .filter((pm) => pm.id !== paymentMethodId)
                      .map((pm) => (
                        <option key={pm.id} value={pm.id}>
                          {pm.name}
                        </option>
                      ))}
                  </select>
                  <CurrencyInput
                    aria-label="Nominal pembayaran kedua"
                    value={splitAmount}
                    onValueChange={setSplitAmount}
                    className="kasmini-input text-sm font-extrabold text-[#134E3E]"
                  />
                </div>
              )}
            </div>
          )}

          <div className="grid grid-cols-1 gap-2.5 pt-1 sm:grid-cols-2">
            <button
              type="button"
              disabled={submitting}
              onClick={() => void executeCheckout(0)}
              className="rounded-full border-2 border-[#134E3E] py-3 text-sm font-bold text-[#134E3E] hover:bg-[#E6F4EF] transition"
            >
              Catat Bon (Belum Bayar)
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="flex items-center justify-center gap-2 rounded-full bg-[#134E3E] py-3 text-sm font-extrabold text-white shadow hover:bg-[#0E3B2F] transition"
            >
              <span>
                {submitting
                  ? 'Menyimpan...'
                  : totalPaidCombined < grandTotal
                    ? 'Simpan Cicilan / DP'
                    : 'Konfirmasi & Selesaikan Bayar'}
              </span>
              <kbd className="hidden rounded bg-white/20 px-1.5 py-0.5 font-mono text-[11px] sm:inline">Enter</kbd>
            </button>
          </div>
        </form>
      </ModalDialog>

      {/* MODAL SETELAH TRANSAKSI SELESAI — Dilengkapi Tombol Utama "Transaksi Baru" (Enter / F2)! */}
      <ModalDialog
        open={!!completedTx}
        onClose={startNewTransaction}
        title={`Transaksi Berhasil — ${completedTx?.receipt_no ?? ''}`}
        size="lg"
      >
        {completedTx && (
          <div className="space-y-4">
            {/* Ringkasan Besar Kembalian agar Kasir Tetap Bisa Memastikan Saat Menyerahkan Uang */}
            <div className="rounded-2xl border border-[#1F7A5A]/25 bg-[#E6F4EF] p-4 space-y-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2.5 text-[#134E3E]">
                  <CheckCircle2 className="h-7 w-7 shrink-0 text-[#1F7A5A]" />
                  <div>
                    <p className="text-sm font-extrabold">NOMOR ANTRIAN #{completedTx.queue_number}</p>
                    <p className="text-xs">
                      Status: <strong>{formatTxStatusLabel(completedTx.status)}</strong> • Metode:{' '}
                      <strong>{completedTx.primary_payment}</strong>
                    </p>
                  </div>
                </div>
                <div className="text-right">
                  <p className="text-[11px] font-bold uppercase text-[#134E3E]">Uang Kembalian</p>
                  <p className="text-xl font-black text-[#1F7A5A]">
                    {formatRp(completedTx.change_amount)}
                  </p>
                </div>
              </div>
            </div>

            {/* TOMBOL UTAMA: TRANSAKSI BARU (AutoFocus -> Tekan Enter / F2 langsung siap melayani pembeli berikutnya!) */}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <button
                type="button"
                autoFocus
                data-autofocus="true"
                onClick={startNewTransaction}
                className="flex items-center justify-center gap-2 rounded-full bg-[#134E3E] py-3.5 text-sm font-extrabold text-white shadow-md hover:bg-[#0E3B2F] focus:ring-4 focus:ring-[#5CC98D]/50 focus:outline-none"
              >
                <Plus className="h-4 w-4" />
                <span>Transaksi Baru</span>
                <kbd className="rounded bg-white/20 px-1.5 py-0.5 font-mono text-[10px]">Enter / F2</kbd>
              </button>

              <button
                type="button"
                onClick={async () => {
                  triggerHaptic('tap');
                  try {
                    const res = await printTransactionReceipt(
                      dashboard?.store,
                      completedTx,
                      receiptText,
                      printerName,
                      paperWidth,
                    );
                    showToast(
                      res.mode === 'android-print'
                        ? 'Dialog cetak Android dibuka'
                        : 'Struk dicetak — siap transaksi berikutnya',
                    );
                    startNewTransaction();
                  } catch {
                    showToast('Gagal mencetak struk', 'error');
                  }
                }}
                className="flex items-center justify-center gap-2 rounded-full border-2 border-[#134E3E] bg-[#E6F4EF] py-3 text-xs font-extrabold text-[#134E3E] hover:bg-[#134E3E] hover:text-white transition active:scale-[0.98]"
              >
                <Printer className="h-4 w-4" />
                <span>Cetak &amp; Transaksi Baru</span>
                <kbd className="hidden rounded bg-white/80 px-1.5 py-0.5 font-mono text-[10px] text-[#134E3E] sm:inline">F4</kbd>
              </button>
            </div>

            {/* Redesigned Visual Receipt Preview */}
            <div className="max-h-72 overflow-y-auto rounded-2xl">
              <ReceiptPreviewCard store={dashboard?.store} tx={completedTx} compact />
            </div>

            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={async () => {
                  triggerHaptic('tap');
                  try {
                    const res = await printTransactionReceipt(
                      dashboard?.store,
                      completedTx,
                      receiptText,
                      printerName,
                      paperWidth,
                    );
                    showToast(
                      res.mode === 'thermal'
                        ? 'Struk dikirim ke printer thermal'
                        : res.mode === 'android-print'
                          ? 'Membuka dialog cetak / PDF Android'
                          : 'Struk dikirim ke printer',
                    );
                  } catch {
                    showToast('Gagal mencetak struk', 'error');
                  }
                }}
                className="flex flex-col items-center justify-center gap-1 rounded-xl border border-gray-200 bg-white px-2 py-3 text-[11px] font-extrabold text-[#134E3E] shadow-2xs transition hover:bg-[#E6F4EF] active:scale-95"
              >
                <Printer className="h-4 w-4" />
                <span>CETAK STRUK</span>
              </button>
              <button
                type="button"
                onClick={async () => {
                  triggerHaptic('tap');
                  try {
                    const res = await printThermalText(
                      `${dashboard?.store.name ?? 'TOKO PLASTIK ARISCA'}\n================================\n        NOMOR ANTRIAN\n              #${completedTx.queue_number}\n================================\nNota: ${completedTx.receipt_no}\nTerima kasih telah berbelanja!`,
                      printerName,
                      paperWidth,
                      `Antrian #${completedTx.queue_number}`,
                    );
                    showToast(
                      res.mode === 'thermal'
                        ? `Tiket ANTRIAN #${completedTx.queue_number} dicetak`
                        : `Membuka cetak tiket ANTRIAN #${completedTx.queue_number}`,
                    );
                  } catch {
                    showToast('Gagal mencetak tiket antrian', 'error');
                  }
                }}
                className="flex flex-col items-center justify-center gap-1 rounded-xl border border-gray-200 bg-white px-2 py-3 text-[11px] font-extrabold text-[#134E3E] shadow-2xs transition hover:bg-[#E6F4EF] active:scale-95"
              >
                <Ticket className="h-4 w-4" />
                <span>ANTRIAN</span>
              </button>
              <button
                type="button"
                onClick={async () => {
                  triggerHaptic('tap');
                  try {
                    const res = await shareReceiptImageWhatsApp(dashboard?.store, completedTx);
                    showToast(
                      res === 'shared_image'
                        ? 'Membuka WhatsApp dengan gambar struk'
                        : 'Gambar struk diunduh & pesan disalin',
                    );
                  } catch {
                    showToast('Gagal membagikan gambar struk', 'error');
                  }
                }}
                className="flex flex-col items-center justify-center gap-1 rounded-xl border border-emerald-200 bg-emerald-50/70 px-2 py-3 text-[11px] font-extrabold text-emerald-800 shadow-2xs transition hover:bg-emerald-100 active:scale-95"
              >
                <Share2 className="h-4 w-4" />
                <span>BAGIKAN WA</span>
              </button>
            </div>
          </div>
        )}
      </ModalDialog>

      <BarcodeScannerModal
        open={scannerOpen}
        onClose={() => {
          setScannerOpen(false);
          focusSearchBar();
        }}
        onDetected={(code) => void handleBarcodeOrCodeLookup(code)}
      />

      {/* Buka Kasir Modal */}
      <ModalDialog
        open={openShiftModal}
        onClose={() => {
          setOpenShiftModal(false);
          focusSearchBar();
        }}
        title="Buka Kasir (Uang Modal Laci)"
      >
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!user) return;
            const sh = await enterpriseApi.openShift(user, Math.max(0, openingCash));
            setActiveShift(sh);
            setOpenShiftModal(false);
            showToast(`Kasir dibuka dengan uang modal awal ${formatRp(sh.opening_cash)}`);
            focusSearchBar();
          }}
          className="space-y-4"
        >
          <div>
            <label htmlFor="open-shift-cash" className="mb-1.5 block text-xs font-bold text-gray-700">
              Uang Tunai Modal Awal di Laci
            </label>
            <CurrencyInput
              id="open-shift-cash"
              value={openingCash}
              onValueChange={setOpeningCash}
              autoFocus
              className="kasmini-input text-lg font-extrabold text-[#134E3E]"
            />
          </div>
          <button type="submit" className="w-full rounded-full bg-[#134E3E] py-3 text-sm font-bold text-white">
            Mulai Buka Kasir (Enter)
          </button>
        </form>
      </ModalDialog>

      {/* Tutup Kasir & Hitung Uang Laci */}
      <ModalDialog
        open={blindCloseModal}
        onClose={() => {
          setBlindCloseModal(false);
          focusSearchBar();
        }}
        title="Tutup Kasir & Hitung Uang Laci"
      >
        {closedShiftResult ? (
          <div className="space-y-4">
            <div
              className={`rounded-2xl p-4 text-center ${
                closedShiftResult.discrepancy_status === 'SHORTAGE'
                  ? 'bg-red-50 text-[#E5484D]'
                  : 'bg-[#E6F4EF] text-[#134E3E]'
              }`}
            >
              <p className="text-xs font-extrabold uppercase">Hasil Hitung Kas Laci</p>
              <p className="mt-1 text-2xl font-black">
                {formatShiftStatusLabel(closedShiftResult.discrepancy_status)}
              </p>
              <p className="mt-1 text-sm font-bold">
                Selisih: {formatRp(closedShiftResult.discrepancy_amount ?? 0)}
              </p>
            </div>
            <div className="space-y-1.5 rounded-xl bg-[#F4F6F8] p-3.5 text-xs">
              <div className="flex justify-between">
                <span>Modal Awal Laci</span>
                <strong>{formatRp(closedShiftResult.opening_cash)}</strong>
              </div>
              <div className="flex justify-between">
                <span>Uang Tunai Dihitung di Laci</span>
                <strong>{formatRp(closedShiftResult.actual_physical_cash ?? 0)}</strong>
              </div>
              <div className="flex justify-between">
                <span>Seharusnya Menurut Nota Penjualan</span>
                <strong>{formatRp(closedShiftResult.expected_system_cash ?? 0)}</strong>
              </div>
            </div>
            {closedShiftResult.discrepancy_status === 'SHORTAGE' && (
              <p className="rounded-xl bg-red-50 p-3 text-xs font-bold text-[#E5484D]">
                Catatan: Terdapat kekurangan uang tunai di laci dan sudah dilaporkan ke menu Pengawasan Pemilik Toko.
              </p>
            )}
            <button
              type="button"
              autoFocus
              data-autofocus="true"
              onClick={() => {
                setBlindCloseModal(false);
                focusSearchBar();
              }}
              className="w-full rounded-full bg-[#134E3E] py-3 text-sm font-bold text-white"
            >
              Selesai
            </button>
          </div>
        ) : (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!user || !activeShift) return;
              const res = await enterpriseApi.blindCloseShift(
                user,
                activeShift.id,
                Math.max(0, actualCash),
                closeNotes,
              );
              setClosedShiftResult(res);
              setActiveShift(null);
            }}
            className="space-y-4"
          >
            <div className="flex items-start gap-2.5 rounded-xl bg-amber-50 p-3 text-xs font-semibold text-amber-800">
              <Lock className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                Hitung seluruh uang tunai yang ada di laci saat ini lalu ketik jumlahnya di bawah. Perbandingan dengan catatan nota baru ditampilkan setelah disimpan.
              </span>
            </div>
            <div>
              <label htmlFor="blind-actual-cash" className="mb-1.5 block text-xs font-bold text-gray-700">
                Total Uang Tunai Aktual di Laci
              </label>
              <CurrencyInput
                id="blind-actual-cash"
                value={actualCash}
                onValueChange={setActualCash}
                allowEmptyZero
                placeholder="Rp. 0"
                required
                autoFocus
                className="kasmini-input text-lg font-extrabold text-[#134E3E]"
              />
            </div>
            <div>
              <label htmlFor="blind-notes" className="mb-1 block text-xs font-bold text-gray-700">
                Catatan Setoran Kasir (Opsional)
              </label>
              <input
                id="blind-notes"
                value={closeNotes}
                onChange={(e) => setCloseNotes(e.target.value)}
                placeholder="Contoh: Setoran kasir sore kepada Ibu Owner"
                className="kasmini-input"
              />
            </div>
            <button type="submit" className="w-full rounded-full bg-[#134E3E] py-3 text-sm font-extrabold text-white">
              Simpan Setoran &amp; Tutup Kasir
            </button>
          </form>
        )}
      </ModalDialog>

      {/* Daftar Nota Ditunda */}
      <ModalDialog
        open={parkedModalOpen}
        onClose={() => {
          setParkedModalOpen(false);
          focusSearchBar();
        }}
        title={`Nota Ditunda (${parkedOrders.length})`}
      >
        <div className="space-y-2.5">
          {parkedOrders.length === 0 ? (
            <p className="py-6 text-center text-xs text-gray-400">Tidak ada nota yang ditunda.</p>
          ) : (
            parkedOrders.map((p, idx) => {
              const est =
                p.items.reduce((s, i) => s + Math.round(i.unit_price * i.qty) - i.line_discount, 0) -
                p.order_discount;
              return (
                <div key={p.id} className="flex items-center justify-between gap-2 rounded-xl border border-gray-200 p-3">
                  <div>
                    <p className="text-sm font-extrabold text-gray-900">{p.label}</p>
                    <p className="text-xs text-gray-500">
                      {p.items.length} jenis barang • Perkiraan {formatRp(Math.max(0, est))}
                    </p>
                  </div>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      autoFocus={idx === 0}
                      data-autofocus={idx === 0 ? 'true' : undefined}
                      onClick={() => handleResumeParkedCart(p)}
                      className="rounded-lg bg-[#134E3E] px-3 py-1.5 text-xs font-bold text-white"
                    >
                      Buka Kembali
                    </button>
                    <button
                      type="button"
                      onClick={() => saveParkedOrders(parkedOrders.filter((x) => x.id !== p.id))}
                      className="rounded-lg bg-red-50 px-2.5 py-1.5 text-xs font-bold text-[#E5484D]"
                    >
                      Hapus
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </ModalDialog>

      {/* Tambah Pembeli Baru */}
      <ModalDialog
        open={quickCustOpen}
        onClose={() => {
          setQuickCustOpen(false);
          focusSearchBar();
        }}
        title="Tambah Pembeli Baru"
      >
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!quickCustName.trim()) return;
            const created = await posApi.upsertCustomer({
              name: quickCustName.trim(),
              phone: quickCustPhone.trim(),
            });
            setCustomers((prev) => [...prev, created]);
            setSelectedCustomerId(created.id);
            setQuickCustName('');
            setQuickCustPhone('');
            setQuickCustOpen(false);
            showToast(`Pembeli "${created.name}" dipilih`);
            focusSearchBar();
          }}
          className="space-y-3"
        >
          <div><label className="mb-1 block text-[11px] font-bold text-gray-600">Nama Pembeli / Nama Kios</label><input
            required
            placeholder="Nama Pembeli / Nama Kios"
            value={quickCustName}
            onChange={(e) => setQuickCustName(e.target.value)}
            className="kasmini-input"
            autoFocus
            data-autofocus="true"
          /></div>
          <div><label className="mb-1 block text-[11px] font-bold text-gray-600">Nomor HP / WhatsApp (Opsional)</label><input
            placeholder="Nomor HP / WhatsApp (Opsional)"
            value={quickCustPhone}
            onChange={(e) => setQuickCustPhone(e.target.value)}
            className="kasmini-input"
          /></div>
          <button type="submit" className="w-full rounded-full bg-[#134E3E] py-3 text-sm font-bold text-white">
            Simpan &amp; Pilih Pembeli
          </button>
        </form>
      </ModalDialog>

      {/* Izin Pemilik Toko untuk Potongan Harga > 5% */}
      <ModalDialog
        open={!!heldApproval}
        onClose={() => {
          setHeldApproval(null);
          focusSearchBar();
        }}
        title="Perlu Izin Pemilik Toko (Potongan Besar)"
      >
        {heldApproval && (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!user) return;
              try {
                await enterpriseApi.approveWithOwnerPin(user, heldApproval.approval.id, ownerPinInput);
                setActiveDiscountPin(ownerPinInput.trim());
                setActiveDiscountApprovalId(heldApproval.approval.id);
                setHeldApproval(null);
                setPaymentMethodId(resolveDefaultCashMethodId(paymentMethods));
                setPaidAmount(grandTotal);
                setCheckoutOpen(true);
                showToast('Potongan harga disetujui Pemilik Toko — silakan lanjutkan pembayaran');
              } catch (err) {
                showToast(err instanceof Error ? err.message : 'PIN Pemilik Toko salah', 'error');
              }
            }}
            className="space-y-4"
          >
            <div className="flex items-start gap-3 rounded-2xl bg-amber-50 p-3.5 text-xs font-bold text-amber-900">
              <ShieldAlert className="h-6 w-6 shrink-0 text-amber-600" />
              <p>{heldApproval.message}</p>
            </div>
            <div>
              <label htmlFor="fraud-owner-pin" className="mb-1.5 block text-xs font-bold text-gray-700">
                Masukkan 6 Angka PIN Pemilik Toko (Owner)
              </label>
              <input
                id="fraud-owner-pin"
                type="password"
                inputMode="numeric"
                required
                value={ownerPinInput}
                onChange={(e) => setOwnerPinInput(e.target.value)}
                placeholder="6 angka PIN Pemilik"
                className="kasmini-input text-center text-lg font-extrabold tracking-widest"
                autoFocus
                data-autofocus="true"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  setHeldApproval(null);
                  showToast('Permintaan izin dikirim ke menu Pengawasan Pemilik Toko', 'info');
                  focusSearchBar();
                }}
                className="rounded-full border border-gray-300 py-2.5 text-xs font-bold text-gray-700"
              >
                Minta Izin Jarak Jauh
              </button>
              <button
                type="submit"
                className="rounded-full bg-[#134E3E] py-2.5 text-xs font-extrabold text-white"
              >
                Setujui dengan PIN
              </button>
            </div>
          </form>
        )}
      </ModalDialog>
    </div>
  );
}
