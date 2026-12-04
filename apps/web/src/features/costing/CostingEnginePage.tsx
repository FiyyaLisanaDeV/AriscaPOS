import {
  AlertCircle,
  AlertTriangle,
  Check,
  Layers,
  PackageCheck,
  Percent,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { CurrencyInput } from '../../components/CurrencyInput';
import { ModalDialog } from '../../components/ModalDialog';
import { PageHeader } from '../../components/PageHeader';
import {
  enterpriseApi,
  evaluateCostingLocal,
  evaluateMultiQtyTiersLocal,
} from '../../services/enterprise/enterpriseApi';
import { posApi } from '../../services/transport';
import { usePosStore } from '../../stores/usePosStore';
import type { Category, CostingRule, CostingScope, PricingModel, Product } from '../../types/pos';
import { formatRp } from '../../utils/format';

type CostingTab = 'catalog' | 'rules';

export function CostingEnginePage() {
  const { user, showToast } = usePosStore();
  const [tab, setTab] = useState<CostingTab>('catalog');
  const [rules, setRules] = useState<CostingRule[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [products, setProducts] = useState<Product[]>([]);

  const [catalogSearch, setCatalogSearch] = useState('');
  const [priceFilter, setPriceFilter] = useState<'all' | 'unpriced'>('all');
  const [catFilter, setCatFilter] = useState<string>('ALL');

  // Nilai ketikan sementara Modal & Harga Jual per barang / varian
  const [costDrafts, setCostDrafts] = useState<Record<string, number>>({});
  const [sellDrafts, setSellDrafts] = useState<Record<string, number>>({});

  // Modal Tambah/Ubah Patokan Untung Otomatis (4 Isian Sederhana)
  const [modalOpen, setModalOpen] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [scopeType, setScopeType] = useState<CostingScope>('CATEGORY');
  const [categoryId, setCategoryId] = useState('');
  const [unitName, setUnitName] = useState('');
  const [productId, setProductId] = useState('');
  const [variantPattern, setVariantPattern] = useState('');
  const [minQtyStr, setMinQtyStr] = useState('1');
  const [pricingModel, setPricingModel] = useState<PricingModel>('PERCENTAGE_MARKUP');
  const [pctInput, setPctInput] = useState('15');
  const [fixedRpInput, setFixedRpInput] = useState(3000);
  const [roundingStep, setRoundingStep] = useState('100');
  const [repricing, setRepricing] = useState(false);

  const load = useCallback(async () => {
    const [r, c, p] = await Promise.all([
      enterpriseApi.listCostingRules(),
      posApi.listCategories(),
      posApi.listProducts({}),
    ]);
    setRules(r);
    setCategories(c);
    setProducts(p);

    const cDraft: Record<string, number> = {};
    const sDraft: Record<string, number> = {};
    for (const prod of p) {
      cDraft[prod.id] = prod.cost_price ?? 0;
      sDraft[prod.id] = prod.sell_price ?? 0;
      for (const v of prod.variants) {
        const key = `${prod.id}::${v.id}`;
        cDraft[key] = v.cost_price ?? 0;
        sDraft[key] = v.sell_price ?? 0;
      }
    }
    setCostDrafts(cDraft);
    setSellDrafts(sDraft);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const unpricedCount = useMemo(
    () =>
      products.filter(
        (p) =>
          p.sell_price <= 0 ||
          (p.has_variants && p.variants.some((v) => v.sell_price <= 0)),
      ).length,
    [products],
  );

  const sortedCatalog = useMemo(() => {
    const q = catalogSearch.trim().toLowerCase();
    return [...products]
      .filter((p) => {
        const isUnpriced =
          p.sell_price <= 0 || (p.has_variants && p.variants.some((v) => v.sell_price <= 0));
        if (priceFilter === 'unpriced' && !isUnpriced) return false;
        if (catFilter !== 'ALL' && p.category_id !== catFilter) return false;
        if (!q) return true;
        return (
          p.name.toLowerCase().includes(q) ||
          (p.sku_code ?? '').toLowerCase().includes(q) ||
          (p.category_name ?? '').toLowerCase().includes(q) ||
          p.variants.some((v) => v.variant_name.toLowerCase().includes(q))
        );
      })
      .sort((a, b) => {
        const aUn = a.sell_price <= 0 || a.variants.some((v) => v.sell_price <= 0) ? 0 : 1;
        const bUn = b.sell_price <= 0 || b.variants.some((v) => v.sell_price <= 0) ? 0 : 1;
        return aUn - bUn || a.name.localeCompare(b.name);
      });
  }, [products, catalogSearch, priceFilter, catFilter]);

  const saveProductRow = async (prod: Product) => {
    if (!user) return;
    const costNum = Math.max(0, costDrafts[prod.id] ?? prod.cost_price ?? 0);
    let sellNum = Math.max(0, sellDrafts[prod.id] ?? prod.sell_price ?? 0);

    // Jika pemilik mengisi modal tetapi harga jual masih Rp. 0, bantu hitungkan otomatis dari patokan toko
    if (sellNum <= 0 && costNum > 0) {
      const ev = evaluateCostingLocal(rules, prod.id, prod.category_id, prod.unit, costNum, null, 1);
      if (ev && ev.sell_price > 0) sellNum = ev.sell_price;
    }

    const updatedVariants = prod.variants.map((v) => {
      const key = `${prod.id}::${v.id}`;
      const vc = Math.max(0, costDrafts[key] ?? v.cost_price ?? costNum);
      let vs = Math.max(0, sellDrafts[key] ?? v.sell_price ?? 0);
      if (vs <= 0 && vc > 0) {
        const vev = evaluateCostingLocal(
          rules,
          prod.id,
          prod.category_id,
          v.unit,
          vc,
          v.variant_name,
          1,
        );
        if (vev && vev.sell_price > 0) vs = vev.sell_price;
      }
      return {
        id: v.id,
        variant_name: v.variant_name,
        barcode: v.barcode,
        unit: v.unit,
        stock_qty: v.stock_qty,
        cost_price: vc,
        sell_price: vs,
      };
    });

    await posApi.upsertProduct({
      id: prod.id,
      category_id: prod.category_id,
      sku_code: prod.sku_code,
      name: prod.name,
      barcode: prod.barcode,
      photo_path: prod.photo_path,
      unit: prod.unit,
      has_variants: prod.has_variants,
      track_stock: prod.track_stock,
      stock_qty: prod.stock_qty,
      min_stock_alert: prod.min_stock_alert,
      cost_price: costNum,
      sell_price: sellNum,
      is_favorite: prod.is_favorite,
      variants: updatedVariants,
    });

    // Jika ada patokan harga grosir (pembelian minimal > 1), perbarui otomatis
    if (costNum > 0) {
      const tiers = evaluateMultiQtyTiersLocal(rules, prod.id, prod.category_id, prod.unit, costNum, null);
      if (tiers.length > 0) {
        await posApi.setWholesaleTiers(
          prod.id,
          null,
          tiers.map((t) => ({ min_qty: t.min_qty ?? 2, wholesale_price: t.sell_price })),
        );
      }
    }

    await enterpriseApi.appendAudit(
      user,
      'OWNER',
      'OWNER_PRICING_UPDATED',
      'PRODUCT',
      prod.id,
      'MANUAL_OWNER',
      { cost_price: prod.cost_price, sell_price: prod.sell_price },
      { cost_price: costNum, sell_price: sellNum },
    );
    showToast(`Harga "${prod.name}" berhasil disimpan`);
    await load();
  };

  const openRuleModal = (rule?: CostingRule) => {
    if (rule) {
      setEditId(rule.id);
      setName(rule.name);
      setScopeType(rule.scope_type);
      setCategoryId(rule.category_id ?? '');
      setUnitName(rule.unit_name ?? '');
      setProductId(rule.product_id ?? '');
      setVariantPattern(rule.variant_name ?? '');
      setMinQtyStr(String(rule.min_qty ?? 1));
      if (rule.pricing_model === 'FIXED_MARGIN_RP') {
        setPricingModel('FIXED_MARGIN_RP');
        setFixedRpInput(rule.value_num);
      } else {
        setPricingModel(rule.pricing_model);
        setPctInput(String(rule.value_num / 100));
      }
      setRoundingStep(String(rule.rounding_step_rp || 100));
    } else {
      setEditId(null);
      setName('');
      setScopeType('CATEGORY');
      setCategoryId(categories[0]?.id ?? '');
      setUnitName('');
      setProductId(products[0]?.id ?? '');
      setVariantPattern('');
      setMinQtyStr('1');
      setPricingModel('PERCENTAGE_MARKUP');
      setPctInput('15');
      setFixedRpInput(3000);
      setRoundingStep('100');
    }
    setModalOpen(true);
  };

  // Urutan prioritas diatur otomatis di belakang layar (Barang/Varian > Kategori > Satuan > Semua)
  const autoPriorityForScope = (scope: CostingScope): number => {
    switch (scope) {
      case 'VARIANT':
        return 600;
      case 'PRODUCT':
        return 500;
      case 'CATEGORY_UNIT':
        return 400;
      case 'CATEGORY':
        return 300;
      case 'UNIT':
        return 200;
      default:
        return 100;
    }
  };

  const handleSaveRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    const modelToSave: PricingModel = pricingModel;
    const valueNum =
      pricingModel === 'FIXED_MARGIN_RP'
        ? Math.max(0, Math.round(fixedRpInput))
        : Math.max(0, Math.round((Number(pctInput) || 0) * 100));

    const autoName =
      name.trim() ||
      (pricingModel === 'FIXED_MARGIN_RP'
        ? `Untung +${formatRp(fixedRpInput)}`
        : `Untung +${Number(pctInput) || 0}%`);

    const existingRule = editId ? rules.find((r) => r.id === editId) : null;
    await enterpriseApi.upsertCostingRule(user, {
      id: editId,
      name: autoName,
      scope_type: scopeType,
      category_id: scopeType === 'CATEGORY' || scopeType === 'CATEGORY_UNIT' ? categoryId || null : null,
      unit_name: scopeType === 'UNIT' || scopeType === 'CATEGORY_UNIT' ? unitName.trim() || null : null,
      product_id: scopeType === 'PRODUCT' || (scopeType === 'VARIANT' && productId) ? productId || null : null,
      variant_name: scopeType === 'VARIANT' ? variantPattern.trim() || null : null,
      min_qty: Math.max(1, Number(minQtyStr) || 1),
      pricing_model: modelToSave,
      value_num: valueNum,
      min_margin_floor_bps: existingRule?.min_margin_floor_bps ?? 500,
      rounding_step_rp: Math.max(1, Number(roundingStep) || 100),
      priority: autoPriorityForScope(scopeType),
      is_active: true,
    });
    setModalOpen(false);
    showToast('Patokan untung berhasil disimpan');
    void load();
  };

  const handleBulkReprice = async () => {
    if (!user) return;
    setRepricing(true);
    try {
      const res = await enterpriseApi.bulkRepriceAllProducts(user);
      showToast(
        `Selesai! Harga jual untuk ${res.repriced_count} barang telah disesuaikan mengikuti patokan untung toko.`,
      );
      await load();
    } finally {
      setRepricing(false);
    }
  };

  const describeScopeFriendly = (r: CostingRule) => {
    const catName = categories.find((c) => c.id === r.category_id)?.name;
    const prodName = products.find((p) => p.id === r.product_id)?.name;
    switch (r.scope_type) {
      case 'GLOBAL':
        return 'Semua Barang di Toko';
      case 'CATEGORY':
        return `Kategori: ${catName ?? '-'}`;
      case 'UNIT':
        return `Satuan: ${r.unit_name ?? '-'}`;
      case 'CATEGORY_UNIT':
        return `Kategori ${catName ?? '-'} (${r.unit_name ?? '-'})`;
      case 'PRODUCT':
        return `Barang: ${prodName ?? '-'}`;
      case 'VARIANT':
        return prodName ? `${prodName} — Ukuran ${r.variant_name}` : `Ukuran/Varian: ${r.variant_name ?? '-'}`;
      default:
        return r.scope_type;
    }
  };

  const describeProfitFriendly = (r: CostingRule) => {
    if (r.pricing_model === 'FIXED_MARGIN_RP') {
      return `Ambil Untung Tetap ${formatRp(r.value_num)} per barang`;
    }
    return `Ambil Untung +${(r.value_num / 100).toFixed(1).replace(/\.0$/, '')}% dari Modal`;
  };

  const computeRuleExample = (sampleModal = 20000) => {
    const step = Math.max(1, Number(roundingStep) || 100);
    const rawSell =
      pricingModel === 'FIXED_MARGIN_RP'
        ? sampleModal + Math.max(0, fixedRpInput)
        : sampleModal + Math.round((sampleModal * (Number(pctInput) || 0)) / 100);
    const roundedSell = step > 1 ? Math.ceil(rawSell / step) * step : rawSell;
    return {
      modal: sampleModal,
      sell: roundedSell,
      profit: roundedSell - sampleModal,
    };
  };
  const ruleExample = computeRuleExample(20000);

  return (
    <div className="flex min-h-dvh flex-col pb-24">
      <PageHeader
        title="Modal & Harga Jual"
        bottomSlot={
          <div className="grid grid-cols-2 rounded-full bg-[#0E3B2F] p-1">
            <button
              type="button"
              onClick={() => setTab('catalog')}
              className={`flex items-center justify-center gap-1.5 rounded-full py-2.5 text-xs font-bold transition sm:text-sm ${
                tab === 'catalog' ? 'bg-white text-[#134E3E] shadow-xs' : 'text-white/85 hover:text-white'
              }`}
            >
              <PackageCheck className="h-4 w-4" />
              <span>
                Daftar Modal &amp; Harga {unpricedCount > 0 ? `(${unpricedCount} Baru)` : ''}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setTab('rules')}
              className={`flex items-center justify-center gap-1.5 rounded-full py-2.5 text-xs font-bold transition sm:text-sm ${
                tab === 'rules' ? 'bg-white text-[#134E3E] shadow-xs' : 'text-white/85 hover:text-white'
              }`}
            >
              <Layers className="h-4 w-4" />
              <span>Patokan Untung Otomatis ({rules.length})</span>
            </button>
          </div>
        }
      />

      <main className="mx-auto w-full max-w-5xl space-y-4 p-4">
        {/* ── TAB 1 (UTAMA): DAFTAR MODAL & HARGA JUAL BARANG ─────────────────── */}
        {tab === 'catalog' && (
          <section className="space-y-3.5">
            {unpricedCount > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-950">
                <div className="flex items-center gap-2 font-semibold">
                  <AlertCircle className="h-4 w-4 shrink-0 text-amber-700" />
                  <span>
                    Ada <strong>{unpricedCount} barang baru</strong> yang belum memiliki harga jual. Isi <strong>Harga Modal</strong> &amp; <strong>Harga Jual</strong> lalu klik <strong>Simpan Harga</strong> agar bisa dijual di Kasir.
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setPriceFilter(priceFilter === 'unpriced' ? 'all' : 'unpriced')}
                  className="rounded-full bg-amber-600 px-3.5 py-1.5 font-extrabold text-white"
                >
                  {priceFilter === 'unpriced' ? 'Tampilkan Semua' : 'Lihat yang Belum Ada Harga'}
                </button>
              </div>
            )}

            {/* Bar Pencarian & Filter */}
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative flex-1 min-w-[210px]">
                <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
                <input
                  type="search"
                  value={catalogSearch}
                  onChange={(e) => setCatalogSearch(e.target.value)}
                  placeholder="Cari nama barang atau kode barang (BRG-001)..."
                  className="w-full rounded-2xl bg-white py-2.5 pl-10 pr-4 text-sm shadow-xs"
                />
              </div>
              <select
                aria-label="Filter kategori modal"
                value={catFilter}
                onChange={(e) => setCatFilter(e.target.value)}
                className="rounded-2xl bg-white px-3.5 py-2.5 text-xs font-bold shadow-xs"
              >
                <option value="ALL">Semua Kategori</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>

            {/* Daftar Kartu Barang */}
            <div className="space-y-3">
              {sortedCatalog.map((prod) => {
                const draftCost = costDrafts[prod.id] ?? prod.cost_price ?? 0;
                const draftSell = sellDrafts[prod.id] ?? prod.sell_price ?? 0;
                const profitRp = draftSell - draftCost;
                const profitPct = draftCost > 0 ? ((profitRp / draftCost) * 100).toFixed(1) : '0';

                const evalSuggestion =
                  draftCost > 0
                    ? evaluateCostingLocal(rules, prod.id, prod.category_id, prod.unit, draftCost, null, 1)
                    : null;
                const isUnpriced = prod.sell_price <= 0 && !prod.has_variants;
                const isLoss = draftSell > 0 && draftCost > 0 && draftSell < draftCost;

                return (
                  <div
                    key={prod.id}
                    className={`kasmini-card p-4 space-y-3 ${
                      isUnpriced ? 'border-l-4 border-amber-500 bg-amber-50/20' : ''
                    }`}
                  >
                    <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {prod.sku_code && (
                            <span className="rounded bg-[#134E3E] px-1.5 py-0.5 font-mono text-[10px] font-bold text-white">
                              {prod.sku_code}
                            </span>
                          )}
                          <h3 className="text-sm font-extrabold text-gray-900">{prod.name}</h3>
                          <span className="rounded-full bg-[#F4F6F8] px-2.5 py-0.5 text-[11px] font-semibold text-gray-600">
                            {prod.category_name ?? 'Umum'} • per {prod.unit}
                          </span>
                          {isUnpriced && (
                            <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-[10px] font-extrabold text-amber-800">
                              Belum Diberi Harga
                            </span>
                          )}
                        </div>

                        {/* Info Untung Langsung Terbaca */}
                        {!prod.has_variants && (
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            {draftSell <= 0 ? (
                              <span className="text-gray-500">
                                Isi Harga Modal &amp; Harga Jual di samping untuk melihat keuntungan per {prod.unit}.
                              </span>
                            ) : isLoss ? (
                              <span className="inline-flex items-center gap-1 font-extrabold text-[#E5484D]">
                                <AlertTriangle className="h-3.5 w-3.5" />
                                Rugi {formatRp(Math.abs(profitRp))}! Harga jual lebih rendah dari modal.
                              </span>
                            ) : (
                              <span className="font-bold text-[#1F7A5A]">
                                Untung Bersih: <strong>{formatRp(profitRp)}</strong> / {prod.unit}
                                {draftCost > 0 ? ` (+${profitPct}%)` : ''}
                              </span>
                            )}

                            {evalSuggestion &&
                              evalSuggestion.sell_price > 0 &&
                              evalSuggestion.sell_price !== draftSell && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setSellDrafts((d) => ({ ...d, [prod.id]: evalSuggestion.sell_price }))
                                  }
                                  className="inline-flex items-center gap-1 rounded-full bg-[#E6F4EF] px-2.5 py-0.5 text-[11px] font-extrabold text-[#134E3E] hover:bg-[#134E3E] hover:text-white transition"
                                >
                                  <Sparkles className="h-3 w-3" />
                                  Pakai Saran: {formatRp(evalSuggestion.sell_price)}
                                </button>
                              )}
                          </div>
                        )}
                      </div>

                      {/* Kolom Input Modal, Harga Jual, dan 1 Tombol Simpan Jelas */}
                      <div className="grid grid-cols-2 items-end gap-2 sm:flex sm:flex-wrap">
                        {!prod.has_variants && (
                          <>
                            <div className="sm:w-36">
                              <label className="mb-1 block text-[11px] font-bold text-gray-600">
                                Harga Modal Beli
                              </label>
                              <CurrencyInput
                                aria-label={`Harga modal ${prod.name}`}
                                value={draftCost}
                                onValueChange={(val) => {
                                  setCostDrafts((d) => ({ ...d, [prod.id]: val }));
                                  // Jika harga jual masih 0, otomatis bantu isi saran harga jual
                                  if ((sellDrafts[prod.id] ?? 0) <= 0 && val > 0) {
                                    const sug = evaluateCostingLocal(
                                      rules,
                                      prod.id,
                                      prod.category_id,
                                      prod.unit,
                                      val,
                                      null,
                                      1,
                                    );
                                    if (sug && sug.sell_price > 0) {
                                      setSellDrafts((s) => ({ ...s, [prod.id]: sug.sell_price }));
                                    }
                                  }
                                }}
                                className="kasmini-input py-2 text-xs font-bold text-gray-900"
                              />
                            </div>
                            <div className="sm:w-36">
                              <label className="mb-1 block text-[11px] font-bold text-gray-600">
                                Harga Jual Toko
                              </label>
                              <CurrencyInput
                                aria-label={`Harga jual ${prod.name}`}
                                value={draftSell}
                                onValueChange={(val) => setSellDrafts((d) => ({ ...d, [prod.id]: val }))}
                                className="kasmini-input py-2 text-xs font-extrabold text-[#1F7A5A]"
                              />
                            </div>
                          </>
                        )}

                        <button
                          type="button"
                          onClick={() => void saveProductRow(prod)}
                          className="col-span-2 inline-flex h-10 items-center justify-center gap-1.5 rounded-xl bg-[#134E3E] px-4 text-xs font-extrabold text-white shadow-xs hover:bg-[#0E3B2F] transition sm:col-span-1"
                        >
                          <Check className="h-4 w-4" /> Simpan Harga
                        </button>
                      </div>
                    </div>

                    {/* Jika Barang Punya Ukuran / Varian */}
                    {prod.has_variants && prod.variants.length > 0 && (
                      <div className="space-y-2 rounded-xl bg-[#F4F6F8] p-3">
                        <p className="text-[11px] font-extrabold uppercase text-gray-500">
                          Modal &amp; Harga Jual per Ukuran / Varian
                        </p>
                        {prod.variants.map((v) => {
                          const key = `${prod.id}::${v.id}`;
                          const vc = costDrafts[key] ?? v.cost_price ?? 0;
                          const vs = sellDrafts[key] ?? v.sell_price ?? 0;
                          const vProfit = vs - vc;
                          const vev =
                            vc > 0
                              ? evaluateCostingLocal(
                                  rules,
                                  prod.id,
                                  prod.category_id,
                                  v.unit,
                                  vc,
                                  v.variant_name,
                                  1,
                                )
                              : null;
                          return (
                            <div
                              key={v.id}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-white p-3 text-xs"
                            >
                              <div className="space-y-0.5">
                                <p className="font-extrabold text-gray-900">
                                  Ukuran {v.variant_name}{' '}
                                  <span className="font-normal text-gray-500">
                                    (Stok: {v.stock_qty} {v.unit})
                                  </span>
                                </p>
                                {vs > 0 && (
                                  <p className={vProfit >= 0 ? 'font-bold text-[#1F7A5A]' : 'font-bold text-[#E5484D]'}>
                                    {vProfit >= 0
                                      ? `Untung: ${formatRp(vProfit)} / ${v.unit}`
                                      : `Rugi: ${formatRp(Math.abs(vProfit))}`}
                                  </p>
                                )}
                                {vev && vev.sell_price > 0 && vev.sell_price !== vs && (
                                  <button
                                    type="button"
                                    onClick={() => setSellDrafts((d) => ({ ...d, [key]: vev.sell_price }))}
                                    className="text-[11px] font-bold text-[#134E3E] underline"
                                  >
                                    Pakai saran {formatRp(vev.sell_price)}
                                  </button>
                                )}
                              </div>

                              <div className="flex flex-wrap items-center gap-2">
                                <div className="w-34">
                                  <label className="mb-0.5 block text-[10px] font-bold text-gray-500">
                                    Modal
                                  </label>
                                  <CurrencyInput
                                    aria-label={`Modal ${prod.name} ${v.variant_name}`}
                                    value={vc}
                                    onValueChange={(val) => setCostDrafts((d) => ({ ...d, [key]: val }))}
                                    className="kasmini-input py-1.5 text-xs font-bold"
                                  />
                                </div>
                                <div className="w-34">
                                  <label className="mb-0.5 block text-[10px] font-bold text-gray-500">
                                    Harga Jual
                                  </label>
                                  <CurrencyInput
                                    aria-label={`Harga jual ${prod.name} ${v.variant_name}`}
                                    value={vs}
                                    onValueChange={(val) => setSellDrafts((d) => ({ ...d, [key]: val }))}
                                    className="kasmini-input py-1.5 text-xs font-extrabold text-[#1F7A5A]"
                                  />
                                </div>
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
          </section>
        )}

        {/* ── TAB 2 (OPSIONAL): PATOKAN UNTUNG OTOMATIS ───────────────────────── */}
        {tab === 'rules' && (
          <section className="space-y-3.5">
            <div className="kasmini-card flex flex-wrap items-center justify-between gap-3 border-l-4 border-[#134E3E] p-4">
              <div className="max-w-xl space-y-1">
                <h2 className="text-sm font-extrabold text-[#134E3E]">
                  Patokan Keuntungan Otomatis Toko
                </h2>
                <p className="text-xs text-gray-600">
                  Atur patokan untung (dalam <strong>%</strong> atau <strong>Rupiah</strong>) agar saat Anda mengetik Harga Modal, sistem langsung menyarankan Harga Jual yang pas tanpa perlu hitung manual pakai kalkulator.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={repricing || rules.length === 0}
                  onClick={() => void handleBulkReprice()}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[#134E3E] bg-white px-4 py-2 text-xs font-bold text-[#134E3E] hover:bg-[#E6F4EF] disabled:opacity-40"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${repricing ? 'animate-spin' : ''}`} />
                  <span>Terapkan ke Semua Barang</span>
                </button>
                <button
                  type="button"
                  onClick={() => openRuleModal()}
                  className="inline-flex items-center gap-1.5 rounded-full bg-[#134E3E] px-4 py-2 text-xs font-extrabold text-white shadow"
                >
                  <Plus className="h-4 w-4" /> Buat Patokan Untung
                </button>
              </div>
            </div>

            {rules.length === 0 ? (
              <div className="kasmini-card p-10 text-center text-sm text-gray-500">
                Belum ada patokan untung otomatis. Klik <strong>Buat Patokan Untung</strong> untuk membuat rumus sederhana.
              </div>
            ) : (
              <div className="space-y-2.5">
                {rules.map((r) => (
                  <div key={r.id} className="kasmini-card flex items-center justify-between gap-3 p-4">
                    <button
                      type="button"
                      onClick={() => openRuleModal(r)}
                      className="flex min-w-0 flex-1 items-start gap-3.5 text-left"
                    >
                      <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#E6F4EF] text-[#134E3E]">
                        <Percent className="h-5 w-5" />
                      </div>
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="text-sm font-extrabold text-gray-900">{r.name}</p>
                          <span className="rounded-full bg-[#E6F4EF] px-2.5 py-0.5 text-[11px] font-bold text-[#134E3E]">
                            {describeScopeFriendly(r)}
                          </span>
                          {(r.min_qty ?? 1) > 1 && (
                            <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-extrabold text-amber-800">
                              Harga Grosir (Beli Min. {r.min_qty})
                            </span>
                          )}
                        </div>
                        <p className="text-xs font-bold text-[#1F7A5A]">{describeProfitFriendly(r)}</p>
                        <p className="text-[11px] text-gray-500">
                          Pembulatan harga jual ke kelipatan {formatRp(r.rounding_step_rp)}
                        </p>
                      </div>
                    </button>
                    <button
                      type="button"
                      aria-label={`Hapus patokan ${r.name}`}
                      onClick={async () => {
                        if (!user) return;
                        await enterpriseApi.deleteCostingRule(user, r.id);
                        showToast('Patokan untung dihapus');
                        void load();
                      }}
                      className="flex h-9 w-9 items-center justify-center rounded-full text-[#E5484D] hover:bg-red-50"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}
      </main>

      {/* Modal Form Patokan Untung Otomatis — 4 Langkah Ringkas + Contoh Hitungan Langsung */}
      <ModalDialog
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editId ? 'Ubah Patokan Untung' : 'Buat Patokan Untung Otomatis'}
        size="lg"
      >
        <form onSubmit={handleSaveRule} className="space-y-4">
          <div>
            <label htmlFor="cr-name" className="mb-1 block text-xs font-bold text-gray-700">
              Nama Patokan (Opsional)
            </label>
            <input
              id="cr-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Contoh: Untung Standar Kantong Plastik"
              className="kasmini-input"
            />
          </div>

          {/* 1. Berlaku Untuk Apa? */}
          <div>
            <label htmlFor="cr-scope" className="mb-1 block text-xs font-bold text-gray-700">
              1. Patokan Ini Berlaku Untuk Apa?
            </label>
            <select
              id="cr-scope"
              value={scopeType}
              onChange={(e) => setScopeType(e.target.value as CostingScope)}
              className="kasmini-input text-xs font-bold"
            >
              <option value="GLOBAL">Semua Barang di Toko (Patokan Umum)</option>
              <option value="CATEGORY">Kategori Barang Tertentu</option>
              <option value="UNIT">Satuan Jual Tertentu (bks, dos, krg, ikat)</option>
              <option value="PRODUCT">Satu Barang Tertentu Saja</option>
              <option value="VARIANT">Ukuran / Varian Barang Tertentu</option>
            </select>
          </div>

          {(scopeType === 'CATEGORY' || scopeType === 'CATEGORY_UNIT') && (
            <div>
              <label htmlFor="cr-cat" className="mb-1 block text-xs font-bold text-gray-700">
                Pilih Kategori Barang
              </label>
              <select
                id="cr-cat"
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                className="kasmini-input text-xs font-semibold"
              >
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {(scopeType === 'UNIT' || scopeType === 'CATEGORY_UNIT') && (
            <div>
              <label htmlFor="cr-unit" className="mb-1 block text-xs font-bold text-gray-700">
                Ketik Satuan Barang (contoh: bks, dos, krg)
              </label>
              <input
                id="cr-unit"
                required
                value={unitName}
                onChange={(e) => setUnitName(e.target.value)}
                className="kasmini-input text-xs"
              />
            </div>
          )}

          {(scopeType === 'PRODUCT' || scopeType === 'VARIANT') && (
            <div>
              <label htmlFor="cr-prod" className="mb-1 block text-xs font-bold text-gray-700">
                Pilih Barang
              </label>
              <select
                id="cr-prod"
                required={scopeType === 'PRODUCT'}
                value={productId}
                onChange={(e) => setProductId(e.target.value)}
                className="kasmini-input text-xs font-semibold"
              >
                {scopeType === 'VARIANT' && <option value="">(Semua Barang yang Punya Ukuran Ini)</option>}
                {products.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {scopeType === 'VARIANT' && (
            <div>
              <label htmlFor="cr-var" className="mb-1 block text-xs font-bold text-gray-700">
                Ketik Nama Ukuran / Varian (contoh: 16 OZ)
              </label>
              <input
                id="cr-var"
                required
                value={variantPattern}
                onChange={(e) => setVariantPattern(e.target.value)}
                placeholder="Contoh: 16 OZ"
                className="kasmini-input text-xs"
              />
            </div>
          )}

          {/* 2. Cara Ambil Untung */}
          <div className="space-y-2">
            <p className="text-xs font-bold text-gray-700">2. Cara Mengambil Keuntungan</p>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setPricingModel('PERCENTAGE_MARKUP')}
                className={`rounded-xl border px-3 py-2.5 text-xs font-bold transition ${
                  pricingModel === 'PERCENTAGE_MARKUP'
                    ? 'border-[#134E3E] bg-[#134E3E] text-white'
                    : 'border-gray-200 bg-white text-gray-700'
                }`}
              >
                Persen dari Modal (%)
              </button>
              <button
                type="button"
                onClick={() => setPricingModel('FIXED_MARGIN_RP')}
                className={`rounded-xl border px-3 py-2.5 text-xs font-bold transition ${
                  pricingModel === 'FIXED_MARGIN_RP'
                    ? 'border-[#134E3E] bg-[#134E3E] text-white'
                    : 'border-gray-200 bg-white text-gray-700'
                }`}
              >
                Nominal Rupiah Tetap (Rp)
              </button>
            </div>

            {pricingModel === 'PERCENTAGE_MARKUP' ? (
              <div>
                <label htmlFor="cr-pct" className="mb-1 block text-xs font-bold text-gray-700">
                  Berapa Persen Untung yang Diinginkan? (%)
                </label>
                <input
                  id="cr-pct"
                  type="number"
                  step="0.5"
                  min="0"
                  required
                  value={pctInput}
                  onChange={(e) => setPctInput(e.target.value)}
                  className="kasmini-input text-base font-extrabold text-[#134E3E]"
                />
              </div>
            ) : (
              <div>
                <label htmlFor="cr-rp" className="mb-1 block text-xs font-bold text-gray-700">
                  Berapa Rupiah Untung per Barang?
                </label>
                <CurrencyInput
                  id="cr-rp"
                  value={fixedRpInput}
                  onValueChange={setFixedRpInput}
                  className="kasmini-input text-base font-extrabold text-[#134E3E]"
                />
              </div>
            )}
          </div>

          {/* 3 & 4. Minimal Pembelian & Pembulatan */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="cr-qty" className="mb-1 block text-xs font-bold text-gray-700">
                3. Minimal Beli (1 = Eceran)
              </label>
              <input
                id="cr-qty"
                type="number"
                min="1"
                step="1"
                required
                value={minQtyStr}
                onChange={(e) => setMinQtyStr(e.target.value)}
                className="kasmini-input text-sm font-bold"
              />
              <p className="mt-0.5 text-[10px] text-gray-500">
                Isi &gt; 1 (mis. 10) untuk Harga Grosir otomatis.
              </p>
            </div>
            <div>
              <label htmlFor="cr-round" className="mb-1 block text-xs font-bold text-gray-700">
                4. Pembulatan Harga
              </label>
              <select
                id="cr-round"
                value={roundingStep}
                onChange={(e) => setRoundingStep(e.target.value)}
                className="kasmini-input text-xs font-bold"
              >
                <option value="100">Bulatkan ke Rp. 100</option>
                <option value="500">Bulatkan ke Rp. 500</option>
                <option value="1000">Bulatkan ke Rp. 1,000</option>
                <option value="1">Tanpa Pembulatan</option>
              </select>
            </div>
          </div>

          {/* Contoh Hitungan Langsung */}
          <div className="rounded-2xl bg-[#E6F4EF] p-3.5 text-xs text-[#134E3E]">
            <p className="font-extrabold">Contoh Hitungan Otomatis:</p>
            <p className="mt-0.5">
              Jika harga modal barang <strong>{formatRp(ruleExample.modal)}</strong>, maka harga jual disarankan menjadi{' '}
              <strong className="text-[#1F7A5A]">{formatRp(ruleExample.sell)}</strong> (Untung{' '}
              <strong>{formatRp(ruleExample.profit)}</strong> per barang).
            </p>
          </div>

          <button type="submit" className="w-full rounded-full bg-[#134E3E] py-3 text-sm font-extrabold text-white">
            Simpan Patokan Untung
          </button>
        </form>
      </ModalDialog>
    </div>
  );
}
