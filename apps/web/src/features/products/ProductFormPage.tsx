import { Calculator, Camera, Lock, Plus, Printer, QrCode, Save, Sparkles, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { BarcodeScannerModal } from '../../components/BarcodeScannerModal';
import { CurrencyInput } from '../../components/CurrencyInput';
import { ModalDialog } from '../../components/ModalDialog';
import { PageHeader } from '../../components/PageHeader';
import { enterpriseApi, evaluateCostingLocal } from '../../services/enterprise/enterpriseApi';
import { printThermalText } from '../../services/hardware/printer';
import { posApi } from '../../services/transport';
import { usePosStore } from '../../stores/usePosStore';
import type { Category, CostingRule } from '../../types/pos';
import { canUser, formatRp } from '../../utils/format';

interface VariantDraft {
  id?: string | null;
  variant_name: string;
  barcode: string;
  unit: string;
  stock_qty: number;
  cost_price: number;
  sell_price: number;
}

export function ProductFormPage() {
  const { id } = useParams();
  const isEdit = !!id;
  const navigate = useNavigate();
  const { user, printerName, showToast } = usePosStore();
  const canViewCost = canUser(user?.role, user?.permissions, 'view_cost_price');
  const canManagePricing =
    canUser(user?.role, user?.permissions, 'manage_pricing') ||
    canUser(user?.role, user?.permissions, 'manage_costing');

  const [categories, setCategories] = useState<Category[]>([]);
  const [costingRules, setCostingRules] = useState<CostingRule[]>([]);
  const [autoCosting, setAutoCosting] = useState(!isEdit);
  const [skuCode, setSkuCode] = useState('');
  const [name, setName] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [hasVariants, setHasVariants] = useState(false);
  const [barcode, setBarcode] = useState('');
  const [barcodeLabelMode, setBarcodeLabelMode] = useState('Barcode Saja');
  const [noStock, setNoStock] = useState(true);
  const [stockQty, setStockQty] = useState('0');
  const [minStockAlert, setMinStockAlert] = useState('5');
  const [photoDataUrl, setPhotoDataUrl] = useState<string | null>(null);
  const [unit, setUnit] = useState('pcs');
  const [costPrice, setCostPrice] = useState('0');
  const [sellPrice, setSellPrice] = useState('0');
  const [isFavorite, setIsFavorite] = useState(false);
  const [variants, setVariants] = useState<VariantDraft[]>([]);

  const [scannerOpen, setScannerOpen] = useState(false);
  const [addCatOpen, setAddCatOpen] = useState(false);
  const [newCatName, setNewCatName] = useState('');
  const [saving, setSaving] = useState(false);

  const costingPreview = useMemo(
    () =>
      evaluateCostingLocal(
        costingRules,
        id ?? null,
        categoryId || null,
        unit,
        Number(costPrice) || 0,
      ),
    [costingRules, id, categoryId, unit, costPrice],
  );

  useEffect(() => {
    if (autoCosting && canManagePricing && costingPreview && costingPreview.sell_price > 0) {
      setSellPrice(String(costingPreview.sell_price));
    }
  }, [autoCosting, canManagePricing, costingPreview]);

  useEffect(() => {
    const load = async () => {
      const [cats, rules] = await Promise.all([
        posApi.listCategories(),
        enterpriseApi.listCostingRules(),
      ]);
      setCategories(cats);
      setCostingRules(rules);
      if (id) {
        const list = await posApi.listProducts({});
        const prod = list.find((p) => p.id === id);
        if (prod) {
          setSkuCode(prod.sku_code ?? '');
          setName(prod.name);
          setCategoryId(prod.category_id ?? '');
          setHasVariants(prod.has_variants);
          setBarcode(prod.barcode ?? '');
          setNoStock(!prod.track_stock);
          setStockQty(String(prod.stock_qty));
          setMinStockAlert(String(prod.min_stock_alert ?? 5));
          setIsFavorite(prod.is_favorite);
          setPhotoDataUrl(prod.photo_path ?? null);
          setUnit(prod.unit);
          setCostPrice(String(prod.cost_price ?? 0));
          setSellPrice(String(prod.sell_price));
          setVariants(
            prod.variants.map((v) => ({
              id: v.id,
              variant_name: v.variant_name,
              barcode: v.barcode ?? '',
              unit: v.unit,
              stock_qty: v.stock_qty,
              cost_price: v.cost_price ?? 0,
              sell_price: v.sell_price,
            })),
          );
        }
      }
    };
    void load();
  }, [id]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsedStock = Number(stockQty);
    const parsedAlert = Number(minStockAlert);
    const safeStock = Number.isFinite(parsedStock) && parsedStock >= 0 ? parsedStock : 0;
    const safeAlert = Number.isFinite(parsedAlert) && parsedAlert >= 0 ? parsedAlert : 5;
    if (canManagePricing && !hasVariants && Number(sellPrice) <= 0) {
      showToast('Harga jual wajib lebih dari Rp 0', 'error');
      return;
    }
    if (hasVariants) {
      if (variants.length === 0) {
        showToast('Tambahkan minimal 1 varian produk', 'error');
        return;
      }
      if (variants.some((v) => !v.variant_name.trim())) {
        showToast('Semua nama varian wajib diisi', 'error');
        return;
      }
      if (canManagePricing && variants.some((v) => v.sell_price <= 0)) {
        showToast('Harga jual setiap varian wajib lebih dari Rp 0', 'error');
        return;
      }
    }
    setSaving(true);
    try {
      const saved = await posApi.upsertProduct({
        id: id ?? null,
        category_id: categoryId || null,
        sku_code: skuCode.trim() || null,
        name,
        barcode: barcode || null,
        photo_path: photoDataUrl,
        unit,
        has_variants: hasVariants,
        track_stock: !noStock,
        stock_qty: noStock ? 0 : safeStock,
        min_stock_alert: safeAlert,
        cost_price: canManagePricing ? Math.max(0, Number(costPrice) || 0) : 0,
        sell_price: canManagePricing ? Math.max(0, Number(sellPrice) || 0) : 0,
        is_favorite: isFavorite,
        variants: hasVariants
          ? variants.map((v) => ({
              ...v,
              cost_price: canManagePricing ? v.cost_price : 0,
              sell_price: canManagePricing ? v.sell_price : 0,
            }))
          : [],
      });
      if (user) {
        await enterpriseApi.appendAudit(
          user,
          user.role === 'OWNER' ? 'OWNER' : 'STOCK',
          isEdit ? 'PRODUCT_UPDATED' : 'PRODUCT_CREATED',
          'PRODUCT',
          saved.id,
          autoCosting && costingPreview ? costingPreview.applied_rule_id : null,
          null,
          {
            name: saved.name,
            unit: saved.unit,
            sell_price: saved.sell_price,
            auto_costing: autoCosting,
          },
        );
      }
      showToast(isEdit ? 'Produk diperbarui' : 'Produk berhasil disimpan');
      navigate('/products');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal menyimpan produk', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handlePrintBarcode = async () => {
    if (!barcode.trim()) {
      showToast('Isi atau generate kode barcode dulu', 'info');
      return;
    }
    const text =
      barcodeLabelMode === 'Barcode + Harga'
        ? `${name || 'PRODUK'}\n[${barcode}]\n${formatRp(Number(sellPrice) || 0)}`
        : `${name || 'PRODUK'}\n[${barcode}]`;
    await printThermalText(text, printerName);
    showToast('Label barcode dikirim ke printer');
  };

  return (
    <div className="flex min-h-dvh flex-col bg-white pb-24">
      <PageHeader title={isEdit ? 'Ubah Data Barang' : 'Tambah Barang Baru'} backTo="/products" />

      <form onSubmit={handleSubmit} className="mx-auto w-full max-w-3xl space-y-5 p-5">
        {/* Photo Uploader (resizes local image cleanly to compact JPEG data URL) */}
        <div className="flex flex-col items-center gap-2">
          <label className="relative flex h-28 w-28 cursor-pointer flex-col items-center justify-center overflow-hidden rounded-2xl bg-[#134E3E] text-white shadow-md hover:opacity-95">
            {photoDataUrl ? (
              <img src={photoDataUrl} alt="Foto produk" className="h-full w-full object-cover" />
            ) : (
              <>
                <Camera className="h-7 w-7" />
                <span className="mt-1.5 rounded-full bg-white px-3 py-0.5 text-xs font-bold text-[#134E3E]">
                  Upload Foto
                </span>
              </>
            )}
            <input
              type="file"
              accept="image/*"
              className="sr-only"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                const reader = new FileReader();
                reader.onload = () => {
                  const img = new Image();
                  img.onload = () => {
                    const maxDim = 280;
                    const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
                    const canvas = document.createElement('canvas');
                    canvas.width = Math.round(img.width * scale);
                    canvas.height = Math.round(img.height * scale);
                    const ctx = canvas.getContext('2d');
                    if (ctx) {
                      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
                      setPhotoDataUrl(canvas.toDataURL('image/jpeg', 0.8));
                    }
                  };
                  img.src = String(reader.result);
                };
                reader.readAsDataURL(file);
              }}
            />
          </label>
          {photoDataUrl && (
            <button
              type="button"
              onClick={() => setPhotoDataUrl(null)}
              className="text-[11px] font-bold text-[#E5484D] hover:underline"
            >
              Hapus Foto
            </button>
          )}
        </div>

        {/* Kode Barang & Nama Barang */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div>
            <label htmlFor="prod-sku" className="mb-1.5 block text-sm font-bold text-gray-800">
              Kode Barang
            </label>
            <input
              id="prod-sku"
              value={skuCode}
              onChange={(e) => setSkuCode(e.target.value.toUpperCase())}
              placeholder="Contoh: BRG-001"
              className="kasmini-input font-mono font-bold"
            />
          </div>
          <div className="sm:col-span-2">
            <label htmlFor="prod-name" className="mb-1.5 block text-sm font-bold text-gray-800">
              Nama Barang
            </label>
            <input
              id="prod-name"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Masukkan nama barang"
              className="kasmini-input"
            />
          </div>
        </div>

        {/* Kategori + inline + Tambah button */}
        <div>
          <label htmlFor="prod-cat" className="mb-1.5 block text-sm font-bold text-gray-800">
            Kategori
          </label>
          <div className="flex gap-2.5">
            <select
              id="prod-cat"
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
              className="kasmini-input flex-1"
            >
              <option value="">Pilih Kategori</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setAddCatOpen(true)}
              className="inline-flex shrink-0 items-center gap-1 rounded-xl border-2 border-[#134E3E] bg-[#E6F4EF] px-4 text-xs font-extrabold text-[#134E3E]"
            >
              <Plus className="h-4 w-4" /> Tambah
            </button>
          </div>
        </div>

        {/* Gunakan Varian Toggle (Multi harga & stok) */}
        <div className="flex items-center justify-between rounded-2xl border border-gray-100 bg-[#F4F6F8] px-4 py-3">
          <div>
            <p className="text-sm font-bold text-gray-900">Gunakan Varian</p>
            <p className="text-xs text-gray-500">Multi harga &amp; stok</p>
          </div>
          <label className="relative inline-flex cursor-pointer items-center">
            <input
              type="checkbox"
              checked={hasVariants}
              onChange={(e) => {
                setHasVariants(e.target.checked);
                if (e.target.checked && variants.length === 0) {
                  setVariants([
                    { variant_name: 'Ukuran Standar', barcode: '', unit, stock_qty: 0, cost_price: Number(costPrice) || 0, sell_price: Number(sellPrice) || 0 },
                  ]);
                }
              }}
              className="sr-only peer"
            />
            <div className="h-7 w-14 rounded-full bg-gray-300 peer-checked:bg-[#134E3E] after:absolute after:left-1 after:top-1 after:h-5 after:w-5 after:rounded-full after:bg-white after:transition-all peer-checked:after:translate-x-7" />
          </label>
        </div>

        {/* Variant Rows Editor */}
        {hasVariants && (
          <fieldset className="space-y-3 rounded-2xl border border-[#134E3E]/20 bg-[#E6F4EF]/30 p-4">
            <legend className="px-2 text-xs font-extrabold text-[#134E3E]">Daftar Varian Produk</legend>
            {variants.map((v, idx) => (
              <div
                key={idx}
                className={`grid grid-cols-2 gap-2 rounded-xl bg-white p-3 shadow-xs ${
                  canManagePricing ? 'sm:grid-cols-6' : 'sm:grid-cols-4'
                }`}
              >
                <div className="col-span-2 sm:col-span-2"><label className="mb-1 block text-[11px] font-bold text-gray-600">Nama Varian</label><input
                  placeholder="Nama Varian (mis. 14 Oz)"
                  value={v.variant_name}
                  onChange={(e) =>
                    setVariants((prev) =>
                      prev.map((x, i) => (i === idx ? { ...x, variant_name: e.target.value } : x)),
                    )
                  }
                  className="kasmini-input col-span-2 sm:col-span-2 text-xs"
                /></div>
                {canManagePricing && (
                  <>
                    <div><label className="mb-1 block text-[11px] font-bold text-gray-600">Harga Modal</label><CurrencyInput
                      aria-label={`Harga modal varian ${v.variant_name || idx + 1}`}
                      placeholder="Modal"
                      value={v.cost_price}
                      onValueChange={(val) =>
                        setVariants((prev) =>
                          prev.map((x, i) => (i === idx ? { ...x, cost_price: val } : x)),
                        )
                      }
                      className="kasmini-input text-xs font-bold text-gray-700"
                    /></div>
                    <div><label className="mb-1 block text-[11px] font-bold text-gray-600">Harga Jual</label><CurrencyInput
                      aria-label={`Harga jual varian ${v.variant_name || idx + 1}`}
                      placeholder="Harga Jual"
                      value={v.sell_price}
                      onValueChange={(val) =>
                        setVariants((prev) =>
                          prev.map((x, i) => (i === idx ? { ...x, sell_price: val } : x)),
                        )
                      }
                      className="kasmini-input text-xs font-extrabold text-[#1F7A5A]"
                    /></div>
                  </>
                )}
                <div><label className="mb-1 block text-[11px] font-bold text-gray-600">Stok</label><input
                  type="number"
                  placeholder="Stok"
                  value={v.stock_qty}
                  onChange={(e) =>
                    setVariants((prev) =>
                      prev.map((x, i) => (i === idx ? { ...x, stock_qty: Number(e.target.value) } : x)),
                    )
                  }
                  className="kasmini-input text-xs"
                /></div>
                <button
                  type="button"
                  onClick={() => setVariants((prev) => prev.filter((_, i) => i !== idx))}
                  className="flex items-center justify-center rounded-xl bg-red-50 text-[#E5484D]"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            ))}
            <button
              type="button"
              onClick={() =>
                setVariants((prev) => [
                  ...prev,
                  { variant_name: '', barcode: '', unit, stock_qty: 0, cost_price: 0, sell_price: 0 },
                ])
              }
              className="inline-flex items-center gap-1 rounded-xl bg-[#134E3E] px-3.5 py-2 text-xs font-bold text-white"
            >
              <Plus className="h-3.5 w-3.5" /> Tambah Varian
            </button>
          </fieldset>
        )}

        {/* Barcode / Qrcode + Generate + Scan + Cetak Barcode (matching 1000018826.jpg) */}
        <div className="space-y-2.5">
          <label htmlFor="prod-barcode" className="block text-sm font-bold text-gray-800">
            Barcode / Qrcode
          </label>
          <div className="flex gap-2">
            <div className="relative flex-1">
              <input
                id="prod-barcode"
                type="text"
                inputMode="numeric"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={barcode}
                onChange={(e) => setBarcode(e.target.value)}
                placeholder="Scan atau input manual"
                className="kasmini-input pr-24"
              />
              <button
                type="button"
                onClick={async () => setBarcode(await posApi.generateBarcode())}
                className="absolute right-2 top-1/2 -translate-y-1/2 inline-flex items-center gap-1 rounded-lg bg-white px-2.5 py-1.5 text-[11px] font-bold text-amber-600 shadow-xs"
              >
                <Sparkles className="h-3.5 w-3.5" /> Generate
              </button>
            </div>
            <button
              type="button"
              onClick={() => setScannerOpen(true)}
              aria-label="Scan barcode dengan kamera"
              className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-[#134E3E] text-white"
            >
              <QrCode className="h-5 w-5" />
            </button>
          </div>

          <div className="flex items-center gap-2">
            <select
              aria-label="Format cetak barcode"
              value={canManagePricing ? barcodeLabelMode : 'Barcode Saja'}
              onChange={(e) => setBarcodeLabelMode(e.target.value)}
              className="flex-1 rounded-full border border-gray-300 bg-white px-4 py-2 text-xs font-semibold"
            >
              <option value="Barcode Saja">Barcode Saja</option>
              {canManagePricing && <option value="Barcode + Harga">Barcode + Nama &amp; Harga</option>}
            </select>
            <button
              type="button"
              onClick={() => void handlePrintBarcode()}
              className="inline-flex items-center gap-1.5 rounded-full bg-[#134E3E] px-5 py-2 text-xs font-bold text-white"
            >
              <Printer className="h-3.5 w-3.5" /> Cetak Barcode
            </button>
          </div>
        </div>

        {/* Stok + Checkbox Tanpa Stok */}
        <div>
          <label htmlFor="prod-stock" className="mb-1.5 block text-sm font-bold text-gray-800">
            Stok
          </label>
          <div className="flex items-center gap-4">
            <input
              id="prod-stock"
              type="number"
              step="0.01"
              disabled={noStock}
              value={noStock ? '' : stockQty}
              onChange={(e) => setStockQty(e.target.value)}
              placeholder="Masukan Stok"
              className="kasmini-input flex-1 disabled:opacity-50"
            />
            <label className="inline-flex shrink-0 items-center gap-2 text-sm font-bold text-gray-800 cursor-pointer">
              <input
                type="checkbox"
                checked={noStock}
                onChange={(e) => setNoStock(e.target.checked)}
                className="h-5 w-5 rounded"
              />
              Tanpa Stok
            </label>
          </div>
          {!noStock && (
            <div className="mt-2.5">
              <label htmlFor="prod-min-stock" className="mb-1 block text-xs font-bold text-gray-600">
                Batas Peringatan Stok Menipis (Min Alert)
              </label>
              <input
                id="prod-min-stock"
                type="number"
                min="0"
                value={minStockAlert}
                onChange={(e) => setMinStockAlert(e.target.value)}
                className="kasmini-input text-sm"
              />
            </div>
          )}
        </div>

        {/* Satuan Produk */}
        <div>
          <label htmlFor="prod-unit" className="mb-1.5 block text-sm font-bold text-gray-800">
            Satuan Produk <span className="font-normal text-gray-500">(contoh: pcs, kg, gr, dos, krg)</span>
          </label>
          <input
            id="prod-unit"
            value={unit}
            onChange={(e) => setUnit(e.target.value)}
            placeholder="Masukan Satuan Produk"
            className="kasmini-input"
          />
        </div>

        {/* Harga Modal & Harga Jual (KHUSUS PEMILIK TOKO) */}
        {canManagePricing ? (
          <div className="space-y-3">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {canViewCost && (
                <div>
                  <label htmlFor="prod-cost" className="mb-1.5 block text-sm font-bold text-gray-800">
                    Harga Modal Beli
                  </label>
                  <CurrencyInput
                    id="prod-cost"
                    value={costPrice}
                    onValueChange={(val) => setCostPrice(String(val))}
                    className="kasmini-input font-bold"
                  />
                </div>
              )}
              <div>
                <label htmlFor="prod-sell" className="mb-1.5 block text-sm font-bold text-gray-800">
                  Harga Jual Toko
                </label>
                <CurrencyInput
                  id="prod-sell"
                  required
                  value={sellPrice}
                  onValueChange={(val) => {
                    setAutoCosting(false);
                    setSellPrice(String(val));
                  }}
                  className="kasmini-input font-extrabold text-[#1F7A5A]"
                />
              </div>
            </div>

            {costingPreview && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[#134E3E]/20 bg-[#E6F4EF]/60 px-4 py-3 text-xs">
                <div className="flex items-center gap-2 min-w-0">
                  <Calculator className="h-4 w-4 shrink-0 text-[#134E3E]" />
                  <div className="min-w-0">
                    <p className="font-extrabold text-[#134E3E] truncate">
                      Patokan Untung Toko: {costingPreview.applied_rule_name}
                    </p>
                    <p className="text-[11px] text-gray-600">
                      Saran Harga Jual: <strong className="text-[#134E3E]">{formatRp(costingPreview.sell_price)}</strong>
                      {canViewCost && costingPreview.sell_price > 0 && (
                        <span> • Untung {formatRp(costingPreview.margin_rp)} ({(costingPreview.margin_bps / 100).toFixed(1)}%)</span>
                      )}
                    </p>
                  </div>
                </div>
                <label className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 font-bold text-[#134E3E]">
                  <input
                    type="checkbox"
                    checked={autoCosting}
                    onChange={(e) => {
                      const checked = e.target.checked;
                      setAutoCosting(checked);
                      if (checked && costingPreview.sell_price > 0) {
                        setSellPrice(String(costingPreview.sell_price));
                      }
                    }}
                    className="h-4 w-4 rounded accent-[#134E3E]"
                  />
                  Ikuti Saran Harga
                </label>
              </div>
            )}
          </div>
        ) : (
          <div className="flex items-start gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3.5 text-xs text-amber-900">
            <Lock className="h-4 w-4 shrink-0 mt-0.5 text-amber-700" />
            <div>
              <p className="font-extrabold">Harga Modal &amp; Harga Jual Diatur oleh Pemilik Toko</p>
              <p className="mt-0.5 text-amber-800">
                {isEdit
                  ? 'Perubahan data fisik barang oleh Staf Gudang tidak akan mengubah harga modal maupun harga jual yang sudah diatur Pemilik Toko.'
                  : 'Barang baru ini akan tersimpan dan menunggu penetapan harga oleh Pemilik Toko sebelum bisa dijual di Kasir.'}
              </p>
            </div>
          </div>
        )}

        {/* Sticky Save CTA */}
        <div className="fixed bottom-0 left-0 right-0 z-20 border-t border-gray-200/80 bg-white/95 px-4 py-3 backdrop-blur-md md:left-[78px] lg:left-[var(--sidebar-w,4.75rem)] transition-[left] duration-200 ease-out">
          <div className="mx-auto max-w-md">
            <button
              type="submit"
              disabled={saving}
              className="flex w-full items-center justify-center gap-2 rounded-full bg-[#134E3E] py-3.5 text-sm font-extrabold text-white shadow-lg hover:bg-[#0E3B2F]"
            >
              <Save className="h-4 w-4" />
              <span>{saving ? 'Menyimpan...' : 'Simpan'}</span>
            </button>
          </div>
        </div>
      </form>

      <BarcodeScannerModal
        open={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onDetected={(code) => setBarcode(code)}
      />

      <ModalDialog open={addCatOpen} onClose={() => setAddCatOpen(false)} title="Tambah Kategori Cepat">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!newCatName.trim()) return;
            const created = await posApi.createCategory(newCatName.trim());
            setCategories((prev) => [...prev, created]);
            setCategoryId(created.id);
            setNewCatName('');
            setAddCatOpen(false);
          }}
          className="space-y-4"
        >
          <div><label className="mb-1 block text-[11px] font-bold text-gray-600">Nama Kategori Baru</label><input
            required
            value={newCatName}
            onChange={(e) => setNewCatName(e.target.value)}
            placeholder="Nama kategori baru..."
            className="kasmini-input"
            autoFocus
          /></div>
          <button type="submit" className="w-full rounded-full bg-[#134E3E] py-3 text-sm font-bold text-white">
            Simpan
          </button>
        </form>
      </ModalDialog>
    </div>
  );
}
