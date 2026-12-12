import {
  AlertTriangle,
  Box,
  Camera,
  CheckCircle2,
  ClipboardCheck,
  Edit3,
  EyeOff,
  FileSpreadsheet,
  History,
  Minus,
  PackagePlus,
  Plus,
  RotateCcw,
  ScanBarcode,
  Search,
  SearchX,
  Settings2,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { BarcodeScannerModal } from '../../components/BarcodeScannerModal';
import { CurrencyInput } from '../../components/CurrencyInput';
import { ModalDialog } from '../../components/ModalDialog';
import { PageHeader } from '../../components/PageHeader';
import { enterpriseApi } from '../../services/enterprise/enterpriseApi';
import { posApi } from '../../services/transport';
import { usePosStore } from '../../stores/usePosStore';
import type {
  Category,
  Product,
  StockMovement,
  StockMovementType,
  StockOpnameLine,
  StockOpnameRecord,
  StockReasonCode,
} from '../../types/pos';
import {
  canUser,
  formatDateId,
  formatMovementLabel,
  formatRp,
  formatTimeId,
  localDateIso,
  localDaysAgoIso,
} from '../../utils/format';

type StockTab = 'items' | 'opname' | 'history';

const OPNAME_DRAFT_KEY = 'kasmini_stock_opname_draft_v1';

const REASON_OPTIONS: Array<{ code: StockReasonCode; label: string }> = [
  { code: 'SUPPLIER_IN', label: 'Barang Datang dari Supplier / Belanja' },
  { code: 'DAMAGED', label: 'Barang Rusak / Pecah / Sobek' },
  { code: 'EXPIRED', label: 'Barang Kedaluwarsa / Tidak Layak Jual' },
  { code: 'RETURN_VENDOR', label: 'Diretur Kembali ke Supplier' },
  { code: 'OPNAME_SURPLUS', label: 'Kelebihan Stok Hasil Cek Rak' },
  { code: 'OPNAME_MISSING', label: 'Kekurangan / Selisih Stok di Rak' },
];

export function StockPage() {
  const { user, showToast } = usePosStore();
  const canManageProducts = canUser(user?.role, user?.permissions, 'manage_products');
  const canDeleteProducts = canUser(user?.role, user?.permissions, 'delete_products');
  const canManagePricing =
    canUser(user?.role, user?.permissions, 'manage_pricing') ||
    canUser(user?.role, user?.permissions, 'manage_costing');
  const canViewPrices = canManagePricing || user?.role !== 'ADMIN_STOK';

  const [tab, setTab] = useState<StockTab>('items');
  const [search, setSearch] = useState('');
  const [stockFilter, setStockFilter] = useState<'all' | 'low' | 'tracked' | 'untracked'>('all');
  const [catFilter, setCatFilter] = useState<string>('ALL');
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scannerTarget, setScannerTarget] = useState<'search' | 'form'>('search');

  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [selectedProduct, setSelectedProduct] = useState<Product | null>(null);

  // Input cepat tambah/kurang stok per baris
  const [quickQtys, setQuickQtys] = useState<Record<string, string>>({});

  // Modal CRUD Barang Baru / Edit Barang langsung di halaman Stok
  const [itemModalOpen, setItemModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<Product | null>(null);
  const [itemSku, setItemSku] = useState('');
  const [itemName, setItemName] = useState('');
  const [itemCatId, setItemCatId] = useState('');
  const [newCatInline, setNewCatInline] = useState('');
  const [itemUnit, setItemUnit] = useState('pcs');
  const [itemBarcode, setItemBarcode] = useState('');
  const [itemTrackStock, setItemTrackStock] = useState(true);
  const [itemStockQty, setItemStockQty] = useState('0');
  const [itemMinAlert, setItemMinAlert] = useState('5');
  const [itemCostPrice, setItemCostPrice] = useState(0);
  const [itemSellPrice, setItemSellPrice] = useState(0);
  const [itemSaving, setItemSaving] = useState(false);

  // Blind Stock Opname (Tanpa menampilkan Stok Sistem selama penghitungan!)
  const [opnameDraft, setOpnameDraft] = useState<Record<string, { phys: string; note: string }>>(() => {
    try {
      const raw = localStorage.getItem(OPNAME_DRAFT_KEY);
      return raw ? (JSON.parse(raw) as Record<string, { phys: string; note: string }>) : {};
    } catch {
      return {};
    }
  });
  const [opnameSessionNote, setOpnameSessionNote] = useState('');
  const [opnameSaving, setOpnameSaving] = useState(false);
  const [completedOpnameSummary, setCompletedOpnameSummary] = useState<{
    record: StockOpnameRecord;
    countedLines: Array<{
      product_name: string;
      unit: string;
      physical_qty: number;
      system_qty: number;
      diff: number;
    }>;
  } | null>(null);
  const [opnameRecords, setOpnameRecords] = useState<StockOpnameRecord[]>(() =>
    enterpriseApi.listOpnameRecords(),
  );

  // Riwayat Keluar-Masuk Stok
  const [movements, setMovements] = useState<StockMovement[]>([]);
  const [allMovements, setAllMovements] = useState<StockMovement[]>([]);
  const [filterType, setFilterType] = useState<string>('ALL');
  const [dateFrom, setDateFrom] = useState(() => localDaysAgoIso(30));
  const [dateTo, setDateTo] = useState(() => localDateIso());

  const [adjustModal, setAdjustModal] = useState<StockMovementType | null>(null);
  const [adjustVariantId, setAdjustVariantId] = useState<string | null>(null);
  const [adjustQty, setAdjustQty] = useState('');
  const [adjustReason, setAdjustReason] = useState<StockReasonCode>('SUPPLIER_IN');
  const [adjustNote, setAdjustNote] = useState('');

  const loadProducts = useCallback(async () => {
    const [list, cats] = await Promise.all([
      posApi.listProducts({ search }),
      posApi.listCategories(),
    ]);
    setProducts(list);
    setCategories(cats);
    if (selectedProduct) {
      const refreshed = list.find((p) => p.id === selectedProduct.id);
      if (refreshed) setSelectedProduct(refreshed);
    }
  }, [search, selectedProduct]);

  const loadMovements = useCallback(async () => {
    if (!selectedProduct) return;
    const list = await posApi.listStockMovements({
      product_id: selectedProduct.id,
      movement_type: filterType === 'ALL' ? null : filterType,
      date_from: dateFrom,
      date_to: dateTo,
    });
    setMovements(list);
  }, [selectedProduct, filterType, dateFrom, dateTo]);

  const loadAllHistory = useCallback(async () => {
    const list = await posApi.listStockMovements({
      movement_type: filterType === 'ALL' ? null : filterType,
      date_from: dateFrom,
      date_to: dateTo,
    });
    setAllMovements(list);
    setOpnameRecords(enterpriseApi.listOpnameRecords());
  }, [filterType, dateFrom, dateTo]);

  useEffect(() => {
    void loadProducts();
  }, [search]);

  useEffect(() => {
    void loadMovements();
  }, [loadMovements]);

  useEffect(() => {
    if (tab === 'history') void loadAllHistory();
  }, [tab, loadAllHistory]);

  const saveOpnameDraft = (next: Record<string, { phys: string; note: string }>) => {
    setOpnameDraft(next);
    try {
      localStorage.setItem(OPNAME_DRAFT_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
  };

  const lowStockCount = useMemo(
    () => products.filter((p) => p.track_stock && p.stock_qty <= p.min_stock_alert).length,
    [products],
  );

  const filteredProducts = useMemo(() => {
    return products.filter((p) => {
      if (stockFilter === 'low' && (!p.track_stock || p.stock_qty > p.min_stock_alert)) return false;
      if (stockFilter === 'tracked' && !p.track_stock) return false;
      if (stockFilter === 'untracked' && p.track_stock) return false;
      if (catFilter !== 'ALL' && p.category_id !== catFilter) return false;
      return true;
    });
  }, [products, stockFilter, catFilter]);

  const stockTargets = useMemo(() => {
    const rows: Array<{
      key: string;
      product_id: string;
      variant_id: string | null;
      sku_code: string | null;
      product_name: string;
      category_id: string | null;
      category_name: string | null;
      unit: string;
      stock_qty: number;
      min_stock_alert: number;
      track_stock: boolean;
    }> = [];
    for (const p of products) {
      if (catFilter !== 'ALL' && p.category_id !== catFilter) continue;
      if (p.has_variants && p.variants.length > 0) {
        for (const v of p.variants) {
          rows.push({
            key: `${p.id}::${v.id}`,
            product_id: p.id,
            variant_id: v.id,
            sku_code: p.sku_code ?? null,
            product_name: `${p.name} — ${v.variant_name}`,
            category_id: p.category_id,
            category_name: p.category_name,
            unit: v.unit,
            stock_qty: v.stock_qty,
            min_stock_alert: p.min_stock_alert,
            track_stock: p.track_stock,
          });
        }
      } else {
        rows.push({
          key: p.id,
          product_id: p.id,
          variant_id: null,
          sku_code: p.sku_code ?? null,
          product_name: p.name,
          category_id: p.category_id,
          category_name: p.category_name,
          unit: p.unit,
          stock_qty: p.stock_qty,
          min_stock_alert: p.min_stock_alert,
          track_stock: p.track_stock,
        });
      }
    }
    return rows;
  }, [products, catFilter]);

  // Buka Modal Tambah / Ubah Barang langsung di halaman Stok
  const openItemCrudModal = (prod?: Product) => {
    if (prod) {
      setEditingItem(prod);
      setItemSku(prod.sku_code ?? '');
      setItemName(prod.name);
      setItemCatId(prod.category_id ?? '');
      setItemUnit(prod.unit);
      setItemBarcode(prod.barcode ?? '');
      setItemTrackStock(prod.track_stock);
      setItemStockQty(String(prod.stock_qty));
      setItemMinAlert(String(prod.min_stock_alert ?? 5));
      setItemCostPrice(prod.cost_price ?? 0);
      setItemSellPrice(prod.sell_price ?? 0);
    } else {
      const nextNum = products.length + 1;
      setEditingItem(null);
      setItemSku(`BRG-${String(nextNum).padStart(3, '0')}`);
      setItemName('');
      setItemCatId(categories[0]?.id ?? '');
      setItemUnit('pcs');
      setItemBarcode('');
      setItemTrackStock(true);
      setItemStockQty('0');
      setItemMinAlert('5');
      setItemCostPrice(0);
      setItemSellPrice(0);
    }
    setNewCatInline('');
    setItemModalOpen(true);
  };

  const handleSaveStockItem = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !itemName.trim()) return;
    setItemSaving(true);
    try {
      let resolvedCategoryId = itemCatId || null;
      if (newCatInline.trim()) {
        const createdCat = await posApi.createCategory(newCatInline.trim());
        resolvedCategoryId = createdCat.id;
      }

      const saved = await posApi.upsertProduct({
        id: editingItem?.id ?? null,
        category_id: resolvedCategoryId,
        sku_code: itemSku.trim() || null,
        name: itemName.trim(),
        barcode: itemBarcode.trim() || null,
        photo_path: editingItem?.photo_path ?? null,
        unit: itemUnit.trim() || 'pcs',
        has_variants: editingItem?.has_variants ?? false,
        track_stock: itemTrackStock,
        stock_qty: itemTrackStock ? Math.max(0, Number.isFinite(Number(itemStockQty)) ? Number(itemStockQty) : 0) : 0,
        min_stock_alert: Number.isFinite(Number(itemMinAlert)) && Number(itemMinAlert) >= 0 ? Number(itemMinAlert) : 5,
        cost_price: canManagePricing ? itemCostPrice : (editingItem?.cost_price ?? 0),
        sell_price: canManagePricing ? itemSellPrice : (editingItem?.sell_price ?? 0),
        is_favorite: editingItem?.is_favorite ?? false,
        variants: editingItem?.variants.map((v) => ({
          id: v.id,
          variant_name: v.variant_name,
          barcode: v.barcode,
          unit: v.unit,
          stock_qty: v.stock_qty,
          cost_price: v.cost_price ?? 0,
          sell_price: v.sell_price,
        })),
      });

      await enterpriseApi.appendAudit(
        user,
        user.role === 'OWNER' ? 'OWNER' : 'STOCK',
        editingItem ? 'PRODUCT_UPDATED' : 'PRODUCT_CREATED',
        'PRODUCT',
        saved.id,
        'STOCK_CRUD',
        editingItem ? { name: editingItem.name, stock_qty: editingItem.stock_qty } : null,
        { name: saved.name, sku_code: saved.sku_code, stock_qty: saved.stock_qty },
      );

      setItemModalOpen(false);
      showToast(
        editingItem
          ? `Data barang "${saved.name}" diperbarui`
          : canManagePricing
            ? `Barang baru "${saved.name}" berhasil ditambahkan`
            : `Barang baru "${saved.name}" ditambahkan (menunggu penetapan harga Pemilik Toko)`,
      );
      await loadProducts();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal menyimpan data barang', 'error');
    } finally {
      setItemSaving(false);
    }
  };

  const handleDeleteStockItem = async (prod: Product) => {
    if (!canDeleteProducts) return;
    if (!window.confirm(`Hapus barang "${prod.name}"?`)) return;
    try {
      await posApi.deleteProduct(prod.id);
      if (selectedProduct?.id === prod.id) setSelectedProduct(null);
      showToast(`Barang "${prod.name}" telah dihapus`);
      await loadProducts();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Tidak dapat menghapus barang', 'error');
    }
  };

  const handleEnableStockTracking = async (prod: Product) => {
    if (!user) return;
    await posApi.adjustStock({
      product_id: prod.id,
      movement_type: 'REVISION',
      quantity: Math.max(0, prod.stock_qty),
      note: '[SUPPLIER_IN] Mulai mengaktifkan hitung stok barang',
    });
    showToast(`Hitung stok untuk "${prod.name}" diaktifkan`);
    await loadProducts();
  };

  const handleQuickAdjust = async (
    productId: string,
    variantId: string | null,
    key: string,
    dir: 'RESTOCK' | 'WASTE',
    labelName: string,
  ) => {
    if (!user) return;
    const qty = Number(quickQtys[key] ?? 0);
    if (!qty || qty <= 0) {
      showToast('Ketik angka jumlah barang (> 0) terlebih dahulu', 'info');
      return;
    }
    const reason: StockReasonCode = dir === 'RESTOCK' ? 'SUPPLIER_IN' : 'DAMAGED';
    const prod = products.find((p) => p.id === productId);
    const oldQty = variantId
      ? prod?.variants.find((v) => v.id === variantId)?.stock_qty ?? 0
      : prod?.stock_qty ?? 0;
    const noteText = dir === 'RESTOCK' ? 'Barang masuk ke stok toko' : 'Pengurangan barang rusak/keluar';

    const mov = await posApi.adjustStock({
      product_id: productId,
      variant_id: variantId,
      movement_type: dir,
      quantity: qty,
      note: `[${reason}] ${noteText}`,
    });
    await enterpriseApi.logStockAdjustmentAudit(
      user,
      productId,
      dir,
      oldQty,
      mov.stock_after,
      reason,
      `${labelName}: ${noteText}`,
    );
    setQuickQtys((prev) => ({ ...prev, [key]: '' }));
    showToast(`${labelName}: stok ${dir === 'RESTOCK' ? '+' : '-'}${qty} (sekarang ${mov.stock_after})`);
    await loadProducts();
  };

  const opnameLines: StockOpnameLine[] = useMemo(() => {
    return stockTargets
      .filter((t) => t.track_stock)
      .map((t) => {
        const d = opnameDraft[t.key];
        const phys = d && d.phys !== '' ? Number(d.phys) : null;
        return {
          key: t.key,
          product_id: t.product_id,
          variant_id: t.variant_id,
          product_name: t.sku_code ? `[${t.sku_code}] ${t.product_name}` : t.product_name,
          category_name: t.category_name,
          unit: t.unit,
          system_qty: t.stock_qty,
          physical_qty: phys !== null && !Number.isNaN(phys) ? phys : null,
          note: d?.note ?? '',
        };
      });
  }, [stockTargets, opnameDraft]);

  const countedItemCount = useMemo(
    () => opnameLines.filter((l) => l.physical_qty !== null).length,
    [opnameLines],
  );

  const handleFinalizeBlindOpname = async () => {
    if (!user) return;
    setOpnameSaving(true);
    try {
      // Build opname lines across ALL tracked products/variants (ignoring active category/search filter)
      // so physical counts entered in other categories are never dropped or wiped!
      const allProducts = await posApi.listProducts({});
      const allLines: StockOpnameLine[] = [];
      for (const p of allProducts) {
        if (!p.track_stock) continue;
        if (p.has_variants && p.variants.length > 0) {
          for (const v of p.variants) {
            const k = `${p.id}::${v.id}`;
            const d = opnameDraft[k];
            const phys = d && d.phys !== '' ? Number(d.phys) : null;
            allLines.push({
              key: k,
              product_id: p.id,
              variant_id: v.id,
              product_name: p.sku_code ? `[${p.sku_code}] ${p.name} — ${v.variant_name}` : `${p.name} — ${v.variant_name}`,
              category_name: p.category_name,
              unit: v.unit,
              system_qty: v.stock_qty,
              physical_qty: phys !== null && !Number.isNaN(phys) ? phys : null,
              note: d?.note ?? '',
            });
          }
        } else {
          const k = `${p.id}::BASE`;
          const d = opnameDraft[k];
          const phys = d && d.phys !== '' ? Number(d.phys) : null;
          allLines.push({
            key: k,
            product_id: p.id,
            variant_id: null,
            product_name: p.sku_code ? `[${p.sku_code}] ${p.name}` : p.name,
            category_name: p.category_name,
            unit: p.unit,
            system_qty: p.stock_qty,
            physical_qty: phys !== null && !Number.isNaN(phys) ? phys : null,
            note: d?.note ?? '',
          });
        }
      }
      const filledLines = allLines.filter((l) => l.physical_qty !== null);
      if (filledLines.length === 0) {
        showToast('Isi minimal 1 jumlah fisik barang di rak sebelum menyimpan opname', 'info');
        return;
      }
      const summaryRows = filledLines.map((l) => ({
        product_name: l.product_name,
        unit: l.unit,
        physical_qty: l.physical_qty ?? 0,
        system_qty: l.system_qty,
        diff: (l.physical_qty ?? 0) - l.system_qty,
      }));
      const rec = await enterpriseApi.finalizeStockOpname(user, allLines, opnameSessionNote);
      saveOpnameDraft({});
      setOpnameSessionNote('');
      setOpnameRecords(enterpriseApi.listOpnameRecords());
      setCompletedOpnameSummary({ record: rec, countedLines: summaryRows });
      showToast(`Stock Opname ${rec.opname_code} berhasil disimpan`);
      await loadProducts();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal menyimpan Stock Opname', 'error');
    } finally {
      setOpnameSaving(false);
    }
  };

  const handleAdjustSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedProduct || !adjustModal || !user) return;
    if (adjustNote.trim().length < 3) {
      showToast('Isi keterangan perubahan stok minimal 3 huruf', 'error');
      return;
    }
    const targetVar = adjustVariantId
      ? selectedProduct.variants.find((v) => v.id === adjustVariantId)
      : null;
    const oldStock = targetVar ? targetVar.stock_qty : selectedProduct.stock_qty;
    const mov = await posApi.adjustStock({
      product_id: selectedProduct.id,
      variant_id: adjustVariantId,
      movement_type: adjustModal,
      quantity: Number(adjustQty) || 0,
      note: `[${adjustReason}] ${adjustNote.trim()}`,
    });
    await enterpriseApi.logStockAdjustmentAudit(
      user,
      selectedProduct.id,
      adjustModal,
      oldStock,
      mov.stock_after,
      adjustReason,
      adjustNote.trim(),
    );
    setAdjustModal(null);
    setAdjustVariantId(null);
    setAdjustQty('');
    setAdjustNote('');
    showToast('Jumlah stok berhasil diperbarui & tercatat rapi');
    await Promise.all([loadProducts(), loadMovements()]);
  };

  /* ── SUB-HALAMAN: DETAIL KARTU STOK SATU BARANG ─────────────────────────── */
  if (selectedProduct) {
    return (
      <div className="flex min-h-dvh flex-col bg-[#F4F6F8] pb-10">
        <PageHeader
          title="Kartu Stok Barang"
          curved={false}
          onBack={() => setSelectedProduct(null)}
          rightAction={
            <button
              type="button"
              onClick={async () => {
                const res = await posApi.exportStockExcel(selectedProduct.id);
                showToast(`Catatan stok diunduh (${res.rows} baris -> ${res.pathOrFilename})`);
              }}
              className="flex flex-col items-center text-[11px] font-bold hover:opacity-80"
            >
              <FileSpreadsheet className="h-5 w-5" />
              <span>Unduh</span>
            </button>
          }
        />

        <main className="mx-auto w-full max-w-4xl space-y-4 p-4">
          <div className="kasmini-card flex flex-wrap items-center justify-between gap-3 p-4">
            <div className="flex items-center gap-3.5">
              {selectedProduct.photo_path ? (
                <img
                  src={selectedProduct.photo_path}
                  alt={selectedProduct.name}
                  className="h-16 w-16 shrink-0 rounded-2xl border border-gray-200 object-cover"
                />
              ) : (
                <div className="flex h-16 w-16 shrink-0 flex-col items-center justify-center rounded-2xl bg-[#134E3E] text-white">
                  <Camera className="h-5 w-5" />
                  <span className="mt-0.5 rounded-full bg-white px-2 text-[9px] font-bold text-[#134E3E]">
                    {selectedProduct.unit}
                  </span>
                </div>
              )}
              <div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {selectedProduct.sku_code && (
                    <span className="rounded bg-[#134E3E] px-2 py-0.5 font-mono text-[10px] font-bold text-white">
                      {selectedProduct.sku_code}
                    </span>
                  )}
                  <h2 className="text-base font-extrabold text-gray-900">{selectedProduct.name}</h2>
                </div>
                {canViewPrices ? (
                  <p className="text-sm font-bold text-[#1F7A5A]">{formatRp(selectedProduct.sell_price)}</p>
                ) : (
                  <p className="text-xs font-bold text-gray-500">Harga jual diatur Pemilik Toko</p>
                )}
                <p className="mt-0.5 text-xs text-gray-500">
                  Sisa Stok Saat Ini: <strong className="text-[#134E3E]">{selectedProduct.stock_qty} {selectedProduct.unit}</strong>
                </p>
              </div>
            </div>

            {canManageProducts && (
              <button
                type="button"
                onClick={() => openItemCrudModal(selectedProduct)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#E6F4EF] px-3.5 py-2 text-xs font-bold text-[#134E3E] hover:bg-[#134E3E] hover:text-white transition"
              >
                <Edit3 className="h-4 w-4" /> Ubah Info Barang
              </button>
            )}
          </div>

          <div className="grid grid-cols-3 gap-2.5">
            <button
              type="button"
              onClick={() => {
                setAdjustVariantId(selectedProduct.variants[0]?.id ?? null);
                setAdjustReason('SUPPLIER_IN');
                setAdjustModal('RESTOCK');
              }}
              className="flex flex-col items-center justify-center gap-1 rounded-2xl bg-[#2B8A78] py-3.5 text-sm font-bold text-white shadow hover:opacity-95"
            >
              <Plus className="h-5 w-5" />
              <span>Barang Masuk</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setAdjustVariantId(selectedProduct.variants[0]?.id ?? null);
                setAdjustReason('OPNAME_SURPLUS');
                setAdjustModal('REVISION');
              }}
              className="flex flex-col items-center justify-center gap-1 rounded-2xl bg-[#E5A93C] py-3.5 text-sm font-bold text-white shadow hover:opacity-95"
            >
              <RotateCcw className="h-5 w-5" />
              <span>Sesuaikan Stok</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setAdjustVariantId(selectedProduct.variants[0]?.id ?? null);
                setAdjustReason('DAMAGED');
                setAdjustModal('WASTE');
              }}
              className="flex flex-col items-center justify-center gap-1 rounded-2xl bg-[#E05A5A] py-3.5 text-sm font-bold text-white shadow hover:opacity-95"
            >
              <Trash2 className="h-5 w-5" />
              <span>Rusak / Keluar</span>
            </button>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="kasmini-card px-3.5 py-2.5">
              <label htmlFor="stok-from" className="block text-[10px] font-semibold text-gray-500">
                Dari Tanggal
              </label>
              <div><label className="mb-1 block text-[11px] font-bold text-gray-600">Dari Tanggal</label><input
                id="stok-from"
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                className="w-full bg-transparent text-xs font-bold text-gray-900"
              /></div>
            </div>
            <div className="kasmini-card px-3.5 py-2.5">
              <label htmlFor="stok-to" className="block text-[10px] font-semibold text-gray-500">
                Sampai Tanggal
              </label>
              <div><label className="mb-1 block text-[11px] font-bold text-gray-600">Sampai Tanggal</label><input
                id="stok-to"
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                className="w-full bg-transparent text-xs font-bold text-gray-900"
              /></div>
            </div>
          </div>

          {movements.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-14 text-center">
              <SearchX className="mb-3 h-14 w-14 text-[#134E3E]/70" strokeWidth={1.6} />
              <p className="text-base font-bold text-gray-800">Belum ada catatan keluar-masuk</p>
              <p className="text-xs text-gray-400">Belum ada perubahan stok pada tanggal yang dipilih.</p>
            </div>
          ) : (
            <div className="space-y-2">
              {movements.map((m) => (
                <div key={m.id} className="kasmini-card flex items-center justify-between px-4 py-3">
                  <div>
                    <p className="text-sm font-bold text-gray-900">
                      {formatMovementLabel(m.movement_type)} • {m.note || 'Perubahan stok'}
                    </p>
                    <p className="text-xs text-gray-500">
                      {formatDateId(m.created_at)} {formatTimeId(m.created_at)} • Dicatat oleh {m.user_name ?? 'Sistem'}
                    </p>
                  </div>
                  <div className="text-right">
                    <p
                      className={`text-sm font-extrabold ${
                        m.qty_delta >= 0 ? 'text-[#1F7A5A]' : 'text-[#E5484D]'
                      }`}
                    >
                      {m.qty_delta >= 0 ? `+${m.qty_delta}` : m.qty_delta}
                    </p>
                    <p className="text-[11px] text-gray-500">Sisa: {m.stock_after}</p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </main>

        <ModalDialog
          open={!!adjustModal}
          onClose={() => setAdjustModal(null)}
          title={
            adjustModal === 'RESTOCK'
              ? 'Catat Barang Masuk'
              : adjustModal === 'REVISION'
                ? 'Sesuaikan Jumlah Stok'
                : 'Catat Barang Rusak / Keluar'
          }
        >
          <form onSubmit={handleAdjustSubmit} className="space-y-4">
            {selectedProduct.has_variants && selectedProduct.variants.length > 0 && (
              <div>
                <label htmlFor="adj-var" className="mb-1 block text-xs font-bold text-gray-700">
                  Pilih Ukuran / Varian
                </label>
                <select
                  id="adj-var"
                  value={adjustVariantId ?? ''}
                  onChange={(e) => setAdjustVariantId(e.target.value || null)}
                  className="kasmini-input text-xs font-bold"
                >
                  {selectedProduct.variants.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.variant_name} (Stok saat ini: {v.stock_qty} {v.unit})
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div>
              <label htmlFor="adj-qty" className="mb-1.5 block text-xs font-bold text-gray-700">
                {adjustModal === 'REVISION' ? 'Jumlah Stok Baru yang Benar' : 'Jumlah Barang'}
              </label>
              <input
                id="adj-qty"
                type="number"
                step="1"
                min="0"
                required
                value={adjustQty}
                onChange={(e) => setAdjustQty(e.target.value)}
                className="kasmini-input text-lg font-extrabold"
                autoFocus
              />
            </div>
            <div>
              <label htmlFor="adj-reason" className="mb-1.5 block text-xs font-bold text-[#134E3E]">
                Alasan Perubahan Stok
              </label>
              <select
                id="adj-reason"
                required
                value={adjustReason}
                onChange={(e) => setAdjustReason(e.target.value as StockReasonCode)}
                className="kasmini-input text-xs font-bold"
              >
                {REASON_OPTIONS.map((opt) => (
                  <option key={opt.code} value={opt.code}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="adj-note" className="mb-1.5 block text-xs font-bold text-gray-700">
                Keterangan Singkat (Wajib diisi)
              </label>
              <input
                id="adj-note"
                required
                minLength={3}
                value={adjustNote}
                onChange={(e) => setAdjustNote(e.target.value)}
                placeholder="Contoh: Nota belanja PT Plastik Jaya / 2 bungkus sobek"
                className="kasmini-input"
              />
            </div>
            <button type="submit" className="w-full rounded-full bg-[#134E3E] py-3 text-sm font-bold text-white">
              Simpan Perubahan Stok
            </button>
          </form>
        </ModalDialog>
      </div>
    );
  }

  /* ── HALAMAN UTAMA MANAJEMEN STOK (3 TAB BERSIH: DAFTAR & CRUD, BLIND OPNAME, RIWAYAT) ── */
  return (
    <div className="flex min-h-dvh flex-col pb-24">
      <PageHeader
        title="Stok & Barang"
        rightAction={
          <div className="flex items-center gap-1.5">
            {canManageProducts && (
              <button
                type="button"
                onClick={() => openItemCrudModal()}
                className="inline-flex h-8 items-center gap-1 rounded-full bg-[#5CC98D] px-3 text-xs font-extrabold text-[#0E3B2F] shadow-xs hover:opacity-95"
              >
                <PackagePlus className="h-3.5 w-3.5" />
                <span>Barang</span>
                <span className="hidden sm:inline">Baru</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setScannerTarget('search');
                setScannerOpen(true);
              }}
              aria-label="Scan barcode stok"
              className="inline-flex h-8 items-center gap-1 rounded-full bg-white/15 px-2.5 text-xs font-bold hover:bg-white/25 sm:px-3"
            >
              <ScanBarcode className="h-4 w-4" />
              <span className="hidden sm:inline">Scan</span>
            </button>
          </div>
        }
        bottomSlot={
          <div className="grid grid-cols-3 gap-1 rounded-full bg-[#0E3B2F] p-1">
            {(
              [
                ['items', 'Daftar & Stok', Box],
                ['opname', 'Opname', ClipboardCheck],
                ['history', 'Riwayat', History],
              ] as const
            ).map(([k, lbl, Icon]) => (
              <button
                key={k}
                type="button"
                onClick={() => setTab(k)}
                className={`flex items-center justify-center gap-1 rounded-full px-2 py-2 text-[11px] font-bold transition sm:gap-1.5 sm:text-xs ${
                  tab === k ? 'bg-white text-[#134E3E] shadow-xs' : 'text-white/85 hover:text-white'
                }`}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">{lbl}</span>
              </button>
            ))}
          </div>
        }
      />

      <main className="mx-auto w-full max-w-6xl space-y-3 p-3.5 sm:p-4">
        {/* Bar Pencarian + Filter Kategori */}
        {tab !== 'history' && (
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <search className="relative flex-1">
              <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Cari nama, kode (BRG-001), atau barcode..."
                className="w-full rounded-2xl bg-white py-2.5 pl-10 pr-4 text-sm shadow-xs"
              />
            </search>
            <select
              aria-label="Filter kategori barang"
              value={catFilter}
              onChange={(e) => setCatFilter(e.target.value)}
              className="w-full rounded-2xl bg-white px-3.5 py-2.5 text-xs font-bold shadow-xs sm:w-48"
            >
              <option value="ALL">Semua Kategori</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
        )}

        {/* ── TAB 1: DAFTAR BARANG & STOK (DENGAN CRUD BARANG BARU / EDIT / HAPUS) ── */}
        {tab === 'items' && (
          <div className="space-y-3">
            <div className="flex gap-2 overflow-x-auto pb-1">
              {(
                [
                  ['all', `Semua (${products.length})`],
                  ['low', `Menipis (${lowStockCount})`],
                  ['tracked', 'Stok Aktif'],
                  ['untracked', 'Tanpa Stok'],
                ] as const
              ).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setStockFilter(k)}
                  className={`shrink-0 rounded-full px-3.5 py-1.5 text-xs font-bold transition ${
                    stockFilter === k
                      ? k === 'low'
                        ? 'bg-[#E5484D] text-white'
                        : 'bg-[#134E3E] text-white'
                      : 'bg-white text-gray-600 shadow-2xs'
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>

            {filteredProducts.length === 0 ? (
              <div className="kasmini-card p-10 text-center text-sm text-gray-500">
                Tidak ada barang pada pilihan ini. Klik <strong>+ Tambah Stok Barang Baru</strong> untuk mendaftarkan barang baru.
              </div>
            ) : (
              <div className="space-y-2.5">
                {filteredProducts.map((prod) => {
                  const isLow = prod.track_stock && prod.stock_qty <= prod.min_stock_alert;
                  return (
                    <div
                      key={prod.id}
                      className={`kasmini-card p-3.5 space-y-3 ${
                        isLow ? 'border-l-4 border-[#E5484D]' : ''
                      }`}
                    >
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                        <button
                          type="button"
                          onClick={() => setSelectedProduct(prod)}
                          className="flex w-full min-w-0 items-start gap-3 text-left sm:flex-1 sm:items-center"
                        >
                          {prod.photo_path ? (
                            <img
                              src={prod.photo_path}
                              alt={prod.name}
                              className="h-12 w-12 shrink-0 rounded-xl border border-gray-100 object-cover"
                            />
                          ) : (
                            <div className="flex h-12 w-12 shrink-0 flex-col items-center justify-center rounded-xl bg-[#134E3E] text-white">
                              <Camera className="h-4 w-4" />
                              <span className="mt-0.5 rounded-full bg-white px-1.5 text-[8px] font-bold text-[#134E3E]">
                                {prod.unit}
                              </span>
                            </div>
                          )}
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {prod.sku_code && (
                                <span className="shrink-0 whitespace-nowrap rounded bg-[#E6F4EF] px-1.5 py-0.5 font-mono text-[10px] font-extrabold text-[#134E3E]">
                                  {prod.sku_code}
                                </span>
                              )}
                              <p className="text-sm font-extrabold leading-snug text-gray-900">
                                {prod.name}
                              </p>
                              {isLow && (
                                <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-red-100 px-2 py-0.5 text-[10px] font-extrabold text-[#E5484D]">
                                  <AlertTriangle className="h-3 w-3" /> Stok Menipis
                                </span>
                              )}
                            </div>
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-gray-500">
                              {prod.track_stock ? (
                                <span className="whitespace-nowrap">
                                  Sisa Stok:{' '}
                                  <strong className={isLow ? 'text-[#E5484D]' : 'text-[#1F7A5A]'}>
                                    {prod.stock_qty} {prod.unit}
                                  </strong>
                                </span>
                              ) : (
                                <span className="whitespace-nowrap font-semibold text-amber-700">
                                  Tanpa Hitung Stok
                                </span>
                              )}
                              {canViewPrices && prod.sell_price > 0 && (
                                <span className="whitespace-nowrap text-gray-500">
                                  • <strong className="text-gray-800">{formatRp(prod.sell_price)}</strong>
                                </span>
                              )}
                              {prod.sell_price <= 0 && (
                                <span className="whitespace-nowrap font-bold text-amber-700">
                                  • Menunggu Harga Pemilik
                                </span>
                              )}
                            </div>
                          </div>
                        </button>

                        <div className="flex items-center justify-between gap-2 border-t border-gray-100 pt-2.5 sm:shrink-0 sm:justify-end sm:border-t-0 sm:pt-0">
                          <div className="flex items-center gap-1.5">
                            {!prod.track_stock ? (
                              <button
                                type="button"
                                onClick={() => void handleEnableStockTracking(prod)}
                                className="whitespace-nowrap rounded-xl bg-[#E6F4EF] px-3 py-2 text-xs font-extrabold text-[#134E3E] hover:bg-[#134E3E] hover:text-white transition"
                              >
                                Aktifkan Hitung Stok
                              </button>
                            ) : !prod.has_variants || prod.variants.length === 0 ? (
                              <>
                                <input
                                  type="number"
                                  min="1"
                                  step="1"
                                  aria-label={`Jumlah tambah/kurang ${prod.name}`}
                                  placeholder="Jml"
                                  value={quickQtys[prod.id] ?? ''}
                                  onChange={(e) =>
                                    setQuickQtys((prev) => ({ ...prev, [prod.id]: e.target.value }))
                                  }
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.preventDefault();
                                      void handleQuickAdjust(prod.id, null, prod.id, 'RESTOCK', prod.name);
                                    }
                                  }}
                                  className="h-9 w-16 rounded-xl border border-gray-200 bg-[#F4F6F8] px-2 text-center text-xs font-extrabold"
                                />
                                <button
                                  type="button"
                                  title="Tambah barang masuk"
                                  onClick={() =>
                                    void handleQuickAdjust(prod.id, null, prod.id, 'RESTOCK', prod.name)
                                  }
                                  className="inline-flex h-9 items-center gap-1 rounded-xl bg-[#2B8A78] px-3 text-xs font-bold text-white hover:opacity-90"
                                >
                                  <Plus className="h-3.5 w-3.5" /> Masuk
                                </button>
                                <button
                                  type="button"
                                  title="Kurangi barang rusak/keluar"
                                  onClick={() =>
                                    void handleQuickAdjust(prod.id, null, prod.id, 'WASTE', prod.name)
                                  }
                                  className="inline-flex h-9 items-center justify-center rounded-xl bg-[#E05A5A] px-2.5 text-xs font-bold text-white hover:opacity-90"
                                >
                                  <Minus className="h-3.5 w-3.5" />
                                </button>
                              </>
                            ) : null}
                          </div>

                          <div className="flex shrink-0 items-center gap-1.5">
                            <button
                              type="button"
                              title="Lihat Kartu Stok"
                              onClick={() => setSelectedProduct(prod)}
                              className="flex h-9 w-9 items-center justify-center rounded-xl bg-gray-100 text-gray-600 hover:bg-[#E6F4EF] hover:text-[#134E3E]"
                            >
                              <Settings2 className="h-4 w-4" />
                            </button>

                            {canManageProducts && (
                              <button
                                type="button"
                                aria-label={`Ubah barang ${prod.name}`}
                                title="Ubah info barang"
                                onClick={() => openItemCrudModal(prod)}
                                className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#E6F4EF] text-[#134E3E] hover:bg-[#134E3E] hover:text-white transition"
                              >
                                <Edit3 className="h-4 w-4" />
                              </button>
                            )}

                            {canDeleteProducts && (
                              <button
                                type="button"
                                aria-label={`Hapus barang ${prod.name}`}
                                title="Hapus barang"
                                onClick={() => void handleDeleteStockItem(prod)}
                                className="flex h-9 w-9 items-center justify-center rounded-xl bg-red-50 text-[#E5484D] hover:bg-red-100"
                              >
                                <Trash2 className="h-4 w-4" />
                              </button>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* Baris Varian jika punya ukuran/varian */}
                      {prod.track_stock && prod.has_variants && prod.variants.length > 0 && (
                        <div className="space-y-1.5 rounded-xl bg-[#F4F6F8] p-2.5">
                          {prod.variants.map((v) => {
                            const key = `${prod.id}::${v.id}`;
                            return (
                              <div
                                key={v.id}
                                className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white px-3 py-2 text-xs"
                              >
                                <span className="font-bold text-gray-800">
                                  Ukuran {v.variant_name} • Sisa:{' '}
                                  <strong className="text-[#134E3E]">
                                    {v.stock_qty} {v.unit}
                                  </strong>
                                </span>
                                <div className="flex items-center gap-1.5">
                                  <input
                                    type="number"
                                    min="1"
                                    placeholder="Jml"
                                    value={quickQtys[key] ?? ''}
                                    onChange={(e) =>
                                      setQuickQtys((prev) => ({ ...prev, [key]: e.target.value }))
                                    }
                                    className="w-16 rounded-lg border border-gray-200 px-2 py-1 text-center text-xs font-bold"
                                  />
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void handleQuickAdjust(
                                        prod.id,
                                        v.id,
                                        key,
                                        'RESTOCK',
                                        `${prod.name} (${v.variant_name})`,
                                      )
                                    }
                                    className="rounded-lg bg-[#2B8A78] px-2.5 py-1 font-bold text-white"
                                  >
                                    + Masuk
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void handleQuickAdjust(
                                        prod.id,
                                        v.id,
                                        key,
                                        'WASTE',
                                        `${prod.name} (${v.variant_name})`,
                                      )
                                    }
                                    className="rounded-lg bg-[#E05A5A] px-2 py-1 font-bold text-white"
                                  >
                                    -
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* ── TAB 2: HITUNG FISIK (BLIND STOCK OPNAME — TANPA MENAMPILKAN STOK SISTEM!) ── */}
        {tab === 'opname' && (
          <div className="space-y-3">
            <div className="kasmini-card flex flex-wrap items-center justify-between gap-3 border-l-4 border-[#134E3E] p-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <EyeOff className="h-4 w-4 text-[#134E3E]" />
                  <p className="text-sm font-extrabold text-[#134E3E]">
                    Hitung Fisik Barang Nyata di Rak (Stock Opname Jujur)
                  </p>
                </div>
                <p className="text-xs text-gray-600">
                  Stok di komputer sengaja disembunyikan selama penghitungan agar jumlah yang diisi benar-benar sesuai barang fisik di rak/gudang. Sudah dihitung:{' '}
                  <strong className="text-[#134E3E]">
                    {countedItemCount} dari {opnameLines.length} barang
                  </strong>
                  .
                </p>
              </div>
              <button
                type="button"
                disabled={opnameSaving || countedItemCount === 0}
                onClick={() => void handleFinalizeBlindOpname()}
                className="inline-flex items-center gap-1.5 rounded-full bg-[#134E3E] px-5 py-2.5 text-xs font-extrabold text-white shadow hover:bg-[#0E3B2F] disabled:opacity-40"
              >
                <CheckCircle2 className="h-4 w-4" />
                {opnameSaving ? 'Menyimpan...' : 'Selesai & Simpan Hasil Opname'}
              </button>
            </div>

            <div className="kasmini-card p-3.5">
              <div><label className="mb-1 block text-[11px] font-bold text-gray-600">Keterangan Opname</label><input
                value={opnameSessionNote}
                onChange={(e) => setOpnameSessionNote(e.target.value)}
                placeholder="Keterangan opname (contoh: Cek Stok Rutin Akhir Minggu Rak Depan)..."
                className="kasmini-input text-xs font-semibold"
              /></div>
            </div>

            {/* Kartu Mobile Stock Opname (Nyaman Diisi 1 Tangan Tanpa Geser Samping) */}
            <div className="space-y-2.5 sm:hidden">
              {opnameLines.map((line) => (
                <div key={line.key} className="kasmini-card space-y-2.5 p-3.5">
                  <div>
                    <p className="text-sm font-extrabold text-gray-900">{line.product_name}</p>
                    <p className="text-[11px] text-gray-500">
                      {line.category_name ?? 'Umum'} • Satuan: <strong>{line.unit}</strong>
                    </p>
                  </div>
                  <div className="grid grid-cols-[1fr_auto] items-center gap-2">
                    <input
                      type="number"
                      min="0"
                      step="1"
                      aria-label={`Jumlah fisik nyata ${line.product_name}`}
                      placeholder="Jumlah fisik di rak..."
                      value={opnameDraft[line.key]?.phys ?? ''}
                      onChange={(e) =>
                        saveOpnameDraft({
                          ...opnameDraft,
                          [line.key]: {
                            phys: e.target.value,
                            note: opnameDraft[line.key]?.note ?? '',
                          },
                        })
                      }
                      className="kasmini-input py-2 text-sm font-extrabold text-[#134E3E]"
                    />
                    <span className="rounded-xl bg-[#E6F4EF] px-3 py-2 text-xs font-extrabold text-[#134E3E]">
                      {line.unit}
                    </span>
                  </div>
                  <input
                    placeholder="Catatan kondisi (opsional: bagus / sobek)..."
                    value={opnameDraft[line.key]?.note ?? ''}
                    onChange={(e) =>
                      saveOpnameDraft({
                        ...opnameDraft,
                        [line.key]: {
                          phys: opnameDraft[line.key]?.phys ?? '',
                          note: e.target.value,
                        },
                      })
                    }
                    className="w-full rounded-xl border border-gray-200 bg-white px-3 py-2 text-xs"
                  />
                </div>
              ))}
            </div>

            <div className="kasmini-card hidden overflow-x-auto sm:block">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-gray-100 bg-[#F4F6F8] text-[11px] font-extrabold uppercase text-gray-600">
                  <tr>
                    <th className="px-4 py-3">Kode &amp; Nama Barang</th>
                    <th className="px-4 py-3">Kategori</th>
                    <th className="px-4 py-3 text-right">Jumlah Fisik Nyata di Rak</th>
                    <th className="px-4 py-3">Catatan Kondisi Barang</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {opnameLines.map((line) => (
                    <tr key={line.key} className="hover:bg-gray-50">
                      <td className="px-4 py-2.5">
                        <p className="font-bold text-gray-900">{line.product_name}</p>
                        <p className="text-[11px] text-gray-400">Satuan: {line.unit}</p>
                      </td>
                      <td className="px-4 py-2.5 text-gray-600">{line.category_name ?? '-'}</td>
                      <td className="px-4 py-2.5 text-right">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <input
                            type="number"
                            min="0"
                            step="1"
                            aria-label={`Jumlah fisik nyata ${line.product_name}`}
                            placeholder="Ketik hasil hitung..."
                            value={opnameDraft[line.key]?.phys ?? ''}
                            onChange={(e) =>
                              saveOpnameDraft({
                                ...opnameDraft,
                                [line.key]: {
                                  phys: e.target.value,
                                  note: opnameDraft[line.key]?.note ?? '',
                                },
                              })
                            }
                            className="w-36 rounded-xl border border-gray-200 bg-white px-3 py-1.5 text-right text-xs font-extrabold text-[#134E3E]"
                          />
                          <span className="w-8 text-left text-[11px] font-semibold text-gray-500">
                            {line.unit}
                          </span>
                        </div>
                      </td>
                      <td className="px-4 py-2.5">
                        <input
                          placeholder="Contoh: Semua bagus / 1 kemasan penyok..."
                          value={opnameDraft[line.key]?.note ?? ''}
                          onChange={(e) =>
                            saveOpnameDraft({
                              ...opnameDraft,
                              [line.key]: {
                                phys: opnameDraft[line.key]?.phys ?? '',
                                note: e.target.value,
                              },
                            })
                          }
                          className="w-full min-w-[160px] rounded-lg border border-gray-200 px-2.5 py-1.5 text-xs"
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* ── TAB 3: RIWAYAT KELUAR-MASUK & HASIL OPNAME ──────────────────── */}
        {tab === 'history' && (
          <div className="space-y-4">
            {opnameRecords.length > 0 && (
              <div className="kasmini-card p-4 space-y-2.5">
                <h2 className="text-xs font-extrabold uppercase text-[#134E3E]">
                  Rekap Hasil Stock Opname Sebelumnya ({opnameRecords.length})
                </h2>
                <div className="divide-y divide-gray-100">
                  {opnameRecords.map((rec) => (
                    <div key={rec.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs">
                      <div>
                        <p className="font-extrabold text-gray-900">
                          {rec.opname_code} • {rec.notes || 'Pengecekan Stok Rutin'}
                        </p>
                        <p className="text-[11px] text-gray-500">
                          {formatDateId(rec.created_at)} {formatTimeId(rec.created_at)} • Dihitung oleh: {rec.performed_by}
                        </p>
                      </div>
                      <span className="rounded-full bg-[#E6F4EF] px-3 py-1 font-bold text-[#134E3E]">
                        {rec.adjusted_count} barang disesuaikan (+{rec.surplus_count} lebih / -{rec.missing_count} kurang)
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="kasmini-card flex flex-wrap items-center justify-between gap-2 p-3.5">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="date"
                  value={dateFrom}
                  onChange={(e) => setDateFrom(e.target.value)}
                  className="rounded-xl border border-gray-200 px-2.5 py-1.5 text-xs font-bold"
                />
                <span className="text-xs text-gray-400">s/d</span>
                <input
                  type="date"
                  value={dateTo}
                  onChange={(e) => setDateTo(e.target.value)}
                  className="rounded-xl border border-gray-200 px-2.5 py-1.5 text-xs font-bold"
                />
              </div>
              <button
                type="button"
                onClick={async () => {
                  const res = await posApi.exportStockExcel(null);
                  showToast(`Laporan stok berhasil diunduh (${res.rows} baris)`);
                }}
                className="inline-flex items-center gap-1.5 rounded-full bg-[#134E3E] px-4 py-2 text-xs font-bold text-white"
              >
                <FileSpreadsheet className="h-3.5 w-3.5" /> Unduh Excel / CSV
              </button>
            </div>

            <div className="space-y-2">
              {allMovements.length === 0 ? (
                <div className="kasmini-card p-8 text-center text-xs text-gray-400">
                  Belum ada catatan keluar-masuk barang pada rentang tanggal ini.
                </div>
              ) : (
                allMovements.map((m) => (
                  <div key={m.id} className="kasmini-card flex items-center justify-between px-4 py-3 text-xs">
                    <div>
                      <p className="font-extrabold text-gray-900">
                        {m.product_name ?? m.product_id} • {formatMovementLabel(m.movement_type)}
                      </p>
                      <p className="text-gray-600">{m.note}</p>
                      <p className="text-[11px] text-gray-400">
                        {formatDateId(m.created_at)} {formatTimeId(m.created_at)} • Oleh {m.user_name ?? 'Sistem'}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className={`text-sm font-black ${m.qty_delta >= 0 ? 'text-[#1F7A5A]' : 'text-[#E5484D]'}`}>
                        {m.qty_delta >= 0 ? `+${m.qty_delta}` : m.qty_delta}
                      </p>
                      <p className="text-[11px] text-gray-500">Sisa: {m.stock_after}</p>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </main>

      {/* Modal CRUD Barang Baru / Ubah Barang Langsung di Manajemen Stok */}
      <ModalDialog
        open={itemModalOpen}
        onClose={() => setItemModalOpen(false)}
        title={editingItem ? `Ubah Barang — ${editingItem.name}` : 'Tambah Stok Barang Baru'}
        size="lg"
      >
        <form onSubmit={handleSaveStockItem} className="space-y-3.5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor="st-item-sku" className="mb-1 block text-xs font-bold text-gray-700">
                Kode Barang
              </label>
              <input
                id="st-item-sku"
                value={itemSku}
                onChange={(e) => setItemSku(e.target.value.toUpperCase())}
                placeholder="BRG-013"
                className="kasmini-input font-mono text-xs font-bold"
              />
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="st-item-name" className="mb-1 block text-xs font-bold text-gray-700">
                Nama Barang
              </label>
              <input
                id="st-item-name"
                required
                value={itemName}
                onChange={(e) => setItemName(e.target.value)}
                placeholder="Contoh: Plastik Kresek Hitam Uk 28"
                className="kasmini-input font-semibold"
                autoFocus
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="st-item-cat" className="mb-1 block text-xs font-bold text-gray-700">
                Kategori Barang
              </label>
              <select
                id="st-item-cat"
                value={itemCatId}
                onChange={(e) => setItemCatId(e.target.value)}
                className="kasmini-input text-xs font-semibold"
              >
                <option value="">-- Pilih Kategori --</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="st-new-cat" className="mb-1 block text-xs font-bold text-gray-500">
                Atau Buat Kategori Baru (Opsional)
              </label>
              <input
                id="st-new-cat"
                value={newCatInline}
                onChange={(e) => setNewCatInline(e.target.value)}
                placeholder="Ketik jika kategori belum ada..."
                className="kasmini-input text-xs"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor="st-item-unit" className="mb-1 block text-xs font-bold text-gray-700">
                Satuan Jual
              </label>
              <input
                id="st-item-unit"
                required
                value={itemUnit}
                onChange={(e) => setItemUnit(e.target.value)}
                placeholder="pcs / bks / dos / krg"
                className="kasmini-input text-xs font-bold"
              />
            </div>
            <div className="col-span-2">
              <label htmlFor="st-item-bc" className="mb-1 block text-xs font-bold text-gray-700">
                Nomor Barcode (Opsional)
              </label>
              <div className="flex gap-1.5">
                <input
                  id="st-item-bc"
                  value={itemBarcode}
                  onChange={(e) => setItemBarcode(e.target.value)}
                  placeholder="Scan atau buat otomatis"
                  className="kasmini-input flex-1 font-mono text-xs"
                />
                <button
                  type="button"
                  onClick={async () => setItemBarcode(await posApi.generateBarcode())}
                  className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-[#E6F4EF] px-2.5 text-[11px] font-bold text-[#134E3E]"
                >
                  <Sparkles className="h-3.5 w-3.5" /> Buat
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setScannerTarget('form');
                    setScannerOpen(true);
                  }}
                  aria-label="Scan barcode barang"
                  className="flex w-10 shrink-0 items-center justify-center rounded-xl bg-[#134E3E] text-white"
                >
                  <ScanBarcode className="h-4 w-4" />
                </button>
              </div>
            </div>
          </div>

          <div className="rounded-2xl bg-[#F4F6F8] p-3.5 space-y-3">
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-bold text-gray-800">
              <input
                type="checkbox"
                checked={itemTrackStock}
                onChange={(e) => setItemTrackStock(e.target.checked)}
                className="h-4 w-4 rounded accent-[#134E3E]"
              />
              Hitung &amp; pantau sisa stok barang ini
            </label>
            {itemTrackStock && (
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="st-item-qty" className="mb-1 block text-xs font-bold text-gray-700">
                    {editingItem ? 'Jumlah Stok Saat Ini' : 'Jumlah Stok Awal'}
                  </label>
                  <input
                    id="st-item-qty"
                    type="number"
                    min="0"
                    step="1"
                    value={itemStockQty}
                    onChange={(e) => setItemStockQty(e.target.value)}
                    className="kasmini-input font-extrabold text-[#134E3E]"
                  />
                </div>
                <div>
                  <label htmlFor="st-item-min" className="mb-1 block text-xs font-bold text-gray-700">
                    Ingatkan Jika Sisa &le;
                  </label>
                  <input
                    id="st-item-min"
                    type="number"
                    min="0"
                    step="1"
                    value={itemMinAlert}
                    onChange={(e) => setItemMinAlert(e.target.value)}
                    className="kasmini-input font-bold"
                  />
                </div>
              </div>
            )}
          </div>

          {canManagePricing ? (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="st-item-cost" className="mb-1 block text-xs font-bold text-gray-700">
                  Harga Modal Beli
                </label>
                <CurrencyInput
                  id="st-item-cost"
                  value={itemCostPrice}
                  onValueChange={setItemCostPrice}
                  className="kasmini-input text-xs font-bold"
                />
              </div>
              <div>
                <label htmlFor="st-item-sell" className="mb-1 block text-xs font-bold text-gray-700">
                  Harga Jual Toko
                </label>
                <CurrencyInput
                  id="st-item-sell"
                  value={itemSellPrice}
                  onValueChange={setItemSellPrice}
                  className="kasmini-input text-xs font-extrabold text-[#1F7A5A]"
                />
              </div>
            </div>
          ) : (
            <div className="rounded-xl bg-amber-50 p-3 text-xs font-semibold text-amber-800">
              Harga Modal &amp; Harga Jual akan diisi oleh <strong>Pemilik Toko</strong> melalui menu <em>Modal &amp; Harga Jual</em>.
            </div>
          )}

          <button
            type="submit"
            disabled={itemSaving}
            className="w-full rounded-full bg-[#134E3E] py-3 text-sm font-extrabold text-white shadow hover:bg-[#0E3B2F] disabled:opacity-50"
          >
            {itemSaving ? 'Menyimpan...' : editingItem ? 'Simpan Perubahan Barang' : 'Simpan Barang Baru'}
          </button>
        </form>
      </ModalDialog>

      {/* Ringkasan Hasil Opname (HANYA tampil SETELAH opname selesai disimpan!) */}
      <ModalDialog
        open={!!completedOpnameSummary}
        onClose={() => setCompletedOpnameSummary(null)}
        title={`Hasil Stock Opname — ${completedOpnameSummary?.record.opname_code ?? ''}`}
        size="lg"
      >
        {completedOpnameSummary && (
          <div className="space-y-4">
            <div className="rounded-2xl bg-[#E6F4EF] p-3.5 text-xs text-[#134E3E]">
              <p className="font-extrabold">
                Penghitungan selesai! {completedOpnameSummary.record.adjusted_count} barang telah disesuaikan dengan stok nyata di rak.
              </p>
              <p className="mt-0.5">
                Kelebihan stok: <strong>+{completedOpnameSummary.record.surplus_count}</strong> • Kekurangan stok:{' '}
                <strong>-{completedOpnameSummary.record.missing_count}</strong>
              </p>
            </div>
            <div className="max-h-64 overflow-y-auto divide-y divide-gray-100 rounded-xl border border-gray-100 px-3">
              {completedOpnameSummary.countedLines.map((row, idx) => (
                <div key={idx} className="flex items-center justify-between py-2.5 text-xs">
                  <div>
                    <p className="font-bold text-gray-900">{row.product_name}</p>
                    <p className="text-[11px] text-gray-500">
                      Catatan awal: {row.system_qty} {row.unit} &rarr; Fisik nyata: <strong>{row.physical_qty} {row.unit}</strong>
                    </p>
                  </div>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-extrabold ${
                      row.diff === 0
                        ? 'bg-[#E6F4EF] text-[#134E3E]'
                        : row.diff > 0
                          ? 'bg-emerald-100 text-emerald-800'
                          : 'bg-red-100 text-[#E5484D]'
                    }`}
                  >
                    {row.diff === 0 ? 'Pas (0)' : row.diff > 0 ? `Lebih +${row.diff}` : `Kurang ${row.diff}`}
                  </span>
                </div>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setCompletedOpnameSummary(null)}
              className="w-full rounded-full bg-[#134E3E] py-3 text-sm font-bold text-white"
            >
              Tutup Ringkasan
            </button>
          </div>
        )}
      </ModalDialog>

      <BarcodeScannerModal
        open={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onDetected={(code) => {
          if (scannerTarget === 'form') setItemBarcode(code);
          else setSearch(code);
        }}
      />
    </div>
  );
}
