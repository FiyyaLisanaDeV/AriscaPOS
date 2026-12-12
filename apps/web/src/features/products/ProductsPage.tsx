import {
  ArrowUpDown,
  Camera,
  Copy,
  Edit3,
  Filter,
  FolderKanban,
  MoreVertical,
  Package,
  Plus,
  ScanBarcode,
  Search,
  SearchX,
  Star,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { BarcodeScannerModal } from '../../components/BarcodeScannerModal';
import { ModalDialog } from '../../components/ModalDialog';
import { PageHeader } from '../../components/PageHeader';
import { posApi } from '../../services/transport';
import { usePosStore } from '../../stores/usePosStore';
import type { Category, Product, ProductQuery } from '../../types/pos';
import { canUser, formatRp } from '../../utils/format';

export function ProductsPage() {
  const { user, showToast } = usePosStore();
  const navigate = useNavigate();

  const [activeTab, setActiveTab] = useState<'produk' | 'kategori' | 'favorit'>('produk');
  const [search, setSearch] = useState('');
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const [sortBy, setSortBy] = useState<ProductQuery['sort_by']>('name_asc');

  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);

  const [filterOpen, setFilterOpen] = useState(false);
  const [sortMenuOpen, setSortMenuOpen] = useState(false);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [addCatOpen, setAddCatOpen] = useState(false);
  const [newCatName, setNewCatName] = useState('');
  const [editCat, setEditCat] = useState<Category | null>(null);
  const [editCatName, setEditCatName] = useState('');
  const [favPickerOpen, setFavPickerOpen] = useState(false);
  const [allProductsForFav, setAllProductsForFav] = useState<Product[]>([]);

  const canManage = canUser(user?.role, user?.permissions, 'manage_products');
  const canDelete = canUser(user?.role, user?.permissions, 'delete_products');
  const canViewPrices =
    canUser(user?.role, user?.permissions, 'manage_pricing') ||
    canUser(user?.role, user?.permissions, 'manage_costing') ||
    user?.role !== 'ADMIN_STOK';

  const loadData = useCallback(async () => {
    const [prods, cats] = await Promise.all([
      posApi.listProducts({
        search,
        category_id: activeTab === 'produk' ? categoryId : null,
        favorites_only: activeTab === 'favorit',
        sort_by: sortBy,
      }),
      posApi.listCategories(activeTab === 'kategori' ? search : undefined),
    ]);
    setProducts(prods);
    setCategories(cats);
  }, [search, categoryId, activeTab, sortBy]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleDuplicate = async (id: string) => {
    setOpenMenuId(null);
    await posApi.duplicateProduct(id);
    showToast('Produk berhasil diduplikasi');
    void loadData();
  };

  const handleDeleteProduct = async (id: string) => {
    setOpenMenuId(null);
    if (!window.confirm('Hapus barang ini dari daftar toko?')) return;
    await posApi.deleteProduct(id);
    showToast('Produk dihapus');
    void loadData();
  };

  const handleCreateCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCatName.trim()) return;
    await posApi.createCategory(newCatName.trim());
    setNewCatName('');
    setAddCatOpen(false);
    showToast('Kategori ditambahkan');
    void loadData();
  };

  const openFavPicker = async () => {
    const all = await posApi.listProducts({});
    setAllProductsForFav(all);
    setFavPickerOpen(true);
  };

  const activeCategoryName = categories.find((c) => c.id === categoryId)?.name;

  return (
    <div className="flex min-h-dvh flex-col pb-24">
      {/* Curved Header with 3 Pill Tabs matching 1000018814.jpg / 1000018816.jpg / 1000018818.jpg */}
      <PageHeader
        title="Kelola Produk"
        bottomSlot={
          <div className="grid grid-cols-3 rounded-full bg-[#0E3B2F] p-1">
            {(
              [
                { id: 'produk', label: 'Produk', icon: Package },
                { id: 'kategori', label: 'Kategori', icon: FolderKanban },
                { id: 'favorit', label: 'Favorit', icon: Star },
              ] as const
            ).map((t) => {
              const Icon = t.icon;
              const active = activeTab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setActiveTab(t.id)}
                  className={`flex items-center justify-center gap-1.5 rounded-full py-2.5 text-xs font-bold transition sm:text-sm ${
                    active ? 'bg-white text-[#134E3E] shadow-sm' : 'text-white/85 hover:text-white'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  <span>{t.label}</span>
                </button>
              );
            })}
          </div>
        }
      />

      <main className="mx-auto w-full max-w-5xl flex-1 space-y-3 px-4 pt-4">
        {/* Search + Scan + Filter + Sort Toolbar */}
        <search className="flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cari"
              className="w-full rounded-2xl bg-white py-3 pl-10 pr-4 text-sm shadow-xs"
            />
          </div>

          {activeTab === 'produk' && (
            <>
              <button
                type="button"
                onClick={() => setScannerOpen(true)}
                className="flex flex-col items-center justify-center rounded-xl px-2.5 py-1.5 text-[11px] font-bold text-[#134E3E] hover:bg-white"
              >
                <ScanBarcode className="h-5 w-5" />
                <span>Scan</span>
              </button>
              <button
                type="button"
                onClick={() => setFilterOpen(true)}
                className={`flex flex-col items-center justify-center rounded-xl px-2.5 py-1.5 text-[11px] font-bold ${
                  categoryId ? 'bg-[#134E3E] text-white' : 'text-[#134E3E] hover:bg-white'
                }`}
              >
                <Filter className="h-5 w-5" />
                <span>Filter</span>
              </button>
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setSortMenuOpen((v) => !v)}
                  className="flex flex-col items-center justify-center rounded-xl px-2.5 py-1.5 text-[11px] font-bold text-[#134E3E] hover:bg-white"
                >
                  <ArrowUpDown className="h-5 w-5" />
                  <span>Sort</span>
                </button>
                {/* Sort Popup Menu matching 1000018822.jpg */}
                {sortMenuOpen && (
                  <div className="absolute right-0 top-14 z-30 w-40 overflow-hidden rounded-2xl bg-[#134E3E] py-1.5 text-white shadow-xl">
                    {(
                      [
                        ['name_asc', 'Nama A-Z'],
                        ['name_desc', 'Nama Z-A'],
                        ['stock_asc', 'Stok ↑'],
                        ['stock_desc', 'Stok ↓'],
                      ] as const
                    ).map(([key, label]) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => {
                          setSortBy(key);
                          setSortMenuOpen(false);
                        }}
                        className={`flex w-full items-center gap-2 px-4 py-2.5 text-left text-xs font-semibold hover:bg-white/15 ${
                          sortBy === key ? 'bg-white/15 text-[#5CC98D]' : ''
                        }`}
                      >
                        <span>{label}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </search>

        {activeCategoryName && activeTab === 'produk' && (
          <div className="flex items-center justify-between rounded-xl bg-[#E6F4EF] px-3.5 py-2 text-xs font-bold text-[#134E3E]">
            <span>Filter Kategori: {activeCategoryName}</span>
            <button type="button" onClick={() => setCategoryId(null)} className="underline">
              Reset
            </button>
          </div>
        )}

        {/* TAB 1 & TAB 3: Produk & Favorit List */}
        {activeTab !== 'kategori' ? (
          products.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-24 text-center">
              <SearchX className="mb-3 h-16 w-16 text-[#134E3E]" strokeWidth={1.6} />
              <p className="text-base font-bold text-gray-800">Data Tidak Di temukan</p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {products.map((prod) => (
                <div
                  key={prod.id}
                  className="kasmini-card relative flex items-center justify-between gap-3 p-3.5"
                >
                  <button
                    type="button"
                    onClick={() => (canManage ? navigate(`/products/${prod.id}/edit`) : undefined)}
                    className="flex min-w-0 flex-1 items-center gap-3.5 text-left"
                  >
                    {prod.photo_path ? (
                      <img
                        src={prod.photo_path}
                        alt={prod.name}
                        className="h-14 w-14 shrink-0 rounded-xl object-cover border border-gray-100"
                      />
                    ) : (
                      <div className="flex h-14 w-14 shrink-0 flex-col items-center justify-center rounded-xl bg-[#134E3E] text-white">
                        <Camera className="h-4 w-4 opacity-90" />
                        <span className="mt-0.5 rounded-full bg-white px-2 text-[9px] font-bold text-[#134E3E]">
                          photo
                        </span>
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {prod.sku_code && (
                          <span className="rounded bg-[#E6F4EF] px-1.5 py-0.5 font-mono text-[10px] font-extrabold text-[#134E3E]">
                            {prod.sku_code}
                          </span>
                        )}
                        <p className="truncate text-sm font-bold text-gray-900">{prod.name}</p>
                      </div>
                      <p className="text-xs text-gray-600">
                        Stok :{' '}
                        <strong className="tabular-nums text-gray-900">
                          {prod.track_stock ? `${prod.stock_qty} ${prod.unit}` : 'Tanpa Hitung Stok'}
                        </strong>
                      </p>
                      {canViewPrices ? (
                        prod.sell_price <= 0 ? (
                          <span className="mt-1 inline-block rounded-full bg-amber-100 px-2.5 py-0.5 text-[10px] font-extrabold text-amber-800">
                            BELUM DIBERI HARGA
                          </span>
                        ) : (
                          <p className="mt-0.5 text-sm font-extrabold tabular-nums text-[#1F7A5A]">
                            {formatRp(prod.sell_price)}
                          </p>
                        )
                      ) : (
                        <span
                          className={`mt-1 inline-block rounded-full px-2.5 py-0.5 text-[10px] font-bold ${
                            prod.sell_price <= 0
                              ? 'bg-amber-100 text-amber-800'
                              : 'bg-gray-100 text-gray-600'
                          }`}
                        >
                          {prod.sell_price <= 0 ? 'MENUNGGU HARGA PEMILIK' : 'HARGA DIATUR PEMILIK'}
                        </span>
                      )}
                    </div>
                  </button>

                  {canManage && (
                    <div className="relative">
                      <button
                        type="button"
                        aria-label={`Opsi ${prod.name}`}
                        onClick={() => setOpenMenuId(openMenuId === prod.id ? null : prod.id)}
                        className="flex h-9 w-9 items-center justify-center rounded-full text-gray-600 hover:bg-gray-100"
                      >
                        <MoreVertical className="h-5 w-5" />
                      </button>

                      {/* Overflow Menu matching 1000018824.jpg */}
                      {openMenuId === prod.id && (
                        <div className="absolute right-0 top-10 z-30 w-40 overflow-hidden rounded-2xl bg-[#134E3E] py-1.5 text-white shadow-xl">
                          <button
                            type="button"
                            onClick={async () => {
                              setOpenMenuId(null);
                              await posApi.toggleFavorite(prod.id, !prod.is_favorite);
                              void loadData();
                            }}
                            className="flex w-full items-center gap-2.5 px-4 py-2.5 text-xs font-semibold hover:bg-white/15"
                          >
                            <Star className="h-4 w-4 text-amber-300" />
                            <span>{prod.is_favorite ? 'Hapus Favorit' : 'Jadikan Favorit'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDuplicate(prod.id)}
                            className="flex w-full items-center gap-2.5 px-4 py-2.5 text-xs font-semibold hover:bg-white/15"
                          >
                            <Copy className="h-4 w-4" />
                            <span>Duplikat</span>
                          </button>
                          {canDelete && (
                            <button
                              type="button"
                              onClick={() => void handleDeleteProduct(prod.id)}
                              className="flex w-full items-center gap-2.5 px-4 py-2.5 text-xs font-semibold text-red-300 hover:bg-white/15"
                            >
                              <Trash2 className="h-4 w-4" />
                              <span>Hapus</span>
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )
        ) : (
          /* TAB 2: Kategori List matching 1000018816.jpg */
          <div className="space-y-2.5">
            {categories.map((cat) => (
              <div key={cat.id} className="kasmini-card flex items-center justify-between px-4 py-3.5">
                <div className="flex items-center gap-3.5">
                  <div className="flex h-11 w-11 items-center justify-center rounded-full bg-[#134E3E] text-sm font-extrabold text-white">
                    {cat.initial_code}
                  </div>
                  <div>
                    <p className="font-bold text-gray-900">{cat.name}</p>
                    <span className="mt-0.5 inline-flex items-center gap-1 rounded-full bg-gray-100 px-2.5 py-0.5 text-[11px] font-semibold text-gray-600">
                      <Package className="h-3 w-3" /> {cat.product_count} Produk
                    </span>
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  {canManage && posApi.renameCategory && (
                    <button
                      type="button"
                      aria-label={`Ubah nama kategori ${cat.name}`}
                      onClick={() => {
                        setEditCat(cat);
                        setEditCatName(cat.name);
                      }}
                      className="flex h-9 w-9 items-center justify-center rounded-full text-[#134E3E] hover:bg-[#E6F4EF]"
                    >
                      <Edit3 className="h-4 w-4" />
                    </button>
                  )}
                  {canDelete && (
                    <button
                      type="button"
                      aria-label={`Hapus kategori ${cat.name}`}
                      onClick={async () => {
                        if (!window.confirm(`Hapus kategori "${cat.name}"?`)) return;
                        await posApi.deleteCategory(cat.id);
                        showToast(`Kategori ${cat.name} dihapus`);
                        void loadData();
                      }}
                      className="flex h-9 w-9 items-center justify-center rounded-full text-[#E5484D] hover:bg-red-50"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </main>

      {/* Bottom Sticky CTA */}
      {canManage && (
        <div className="fixed bottom-16 left-0 right-0 z-20 border-t border-gray-200/80 bg-white/95 px-4 py-2.5 backdrop-blur-md md:bottom-0 md:left-[78px] lg:left-[var(--sidebar-w,4.75rem)] transition-[left] duration-200 ease-out">
          <div className="mx-auto max-w-md">
            <button
              type="button"
              onClick={() => {
                if (activeTab === 'produk') navigate('/products/new');
                else if (activeTab === 'kategori') setAddCatOpen(true);
                else void openFavPicker();
              }}
              className="flex w-full items-center justify-center gap-2 rounded-full bg-[#134E3E] py-3.5 text-sm font-extrabold text-white shadow-lg hover:bg-[#0E3B2F]"
            >
              <Plus className="h-5 w-5" />
              <span>
                {activeTab === 'produk'
                  ? 'Tambah Produk'
                  : activeTab === 'kategori'
                    ? 'Tambah Kategori'
                    : 'Tambah Favorit'}
              </span>
            </button>
          </div>
        </div>
      )}

      {/* Filter Berdasarkan Kategori Modal (matching 1000018820.jpg) */}
      <ModalDialog
        open={filterOpen}
        onClose={() => setFilterOpen(false)}
        title="Filter Berdasarkan Kategori"
      >
        <div className="space-y-2">
          <button
            type="button"
            onClick={() => {
              setCategoryId(null);
              setFilterOpen(false);
            }}
            className="flex w-full items-center justify-between rounded-xl bg-[#F4F6F8] px-4 py-3 text-sm font-bold text-[#134E3E]"
          >
            <span>Semua Kategori</span>
          </button>
          {categories.map((cat) => (
            <button
              key={cat.id}
              type="button"
              onClick={() => {
                setCategoryId(cat.id);
                setFilterOpen(false);
              }}
              className="flex w-full items-center gap-3 rounded-xl border border-gray-100 p-3 text-left hover:bg-[#E6F4EF]/50"
            >
              <span className="flex h-10 w-10 items-center justify-center rounded-full bg-[#134E3E] text-xs font-extrabold text-white">
                {cat.initial_code}
              </span>
              <div>
                <p className="text-sm font-bold text-gray-900">{cat.name}</p>
                <p className="text-xs text-gray-500">{cat.product_count} Produk</p>
              </div>
            </button>
          ))}
        </div>
      </ModalDialog>

      {/* Tambah Kategori Dialog */}
      <ModalDialog open={addCatOpen} onClose={() => setAddCatOpen(false)} title="Tambah Kategori">
        <form onSubmit={handleCreateCategory} className="space-y-4">
          <div>
            <label htmlFor="new-cat-name" className="mb-1.5 block text-xs font-bold text-gray-700">
              Nama Kategori
            </label>
            <input
              id="new-cat-name"
              required
              value={newCatName}
              onChange={(e) => setNewCatName(e.target.value)}
              placeholder="Contoh: Kantong Sampah"
              className="kasmini-input"
              autoFocus
            />
          </div>
          <button
            type="submit"
            className="w-full rounded-full bg-[#134E3E] py-3 text-sm font-bold text-white"
          >
            Simpan Kategori
          </button>
        </form>
      </ModalDialog>

      {/* Rename Kategori Dialog */}
      <ModalDialog open={!!editCat} onClose={() => setEditCat(null)} title="Ubah Nama Kategori">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!editCat || !editCatName.trim() || !posApi.renameCategory) return;
            await posApi.renameCategory(editCat.id, editCatName.trim());
            setEditCat(null);
            showToast('Nama kategori diperbarui');
            void loadData();
          }}
          className="space-y-4"
        >
          <div><label className="mb-1 block text-[11px] font-bold text-gray-600">Nama Kategori</label><input
            required
            value={editCatName}
            onChange={(e) => setEditCatName(e.target.value)}
            className="kasmini-input"
            autoFocus
          /></div>
          <button type="submit" className="w-full rounded-full bg-[#134E3E] py-3 text-sm font-bold text-white">
            Simpan Perubahan
          </button>
        </form>
      </ModalDialog>

      {/* Tambah Favorit Dialog */}
      <ModalDialog open={favPickerOpen} onClose={() => setFavPickerOpen(false)} title="Pilih Produk Favorit">
        <div className="space-y-2 max-h-96 overflow-y-auto">
          {allProductsForFav.map((p) => (
            <label
              key={p.id}
              className="flex items-center justify-between rounded-xl border border-gray-100 p-3 cursor-pointer hover:bg-gray-50"
            >
              <div>
                <p className="text-sm font-bold text-gray-900">{p.name}</p>
                {canViewPrices ? (
                  <p className="text-xs font-semibold text-[#1F7A5A]">{formatRp(p.sell_price)}</p>
                ) : (
                  <p className="text-xs text-gray-500">Harga diatur Pemilik Toko</p>
                )}
              </div>
              <input
                type="checkbox"
                checked={p.is_favorite}
                onChange={async (e) => {
                  await posApi.toggleFavorite(p.id, e.target.checked);
                  setAllProductsForFav((prev) =>
                    prev.map((x) => (x.id === p.id ? { ...x, is_favorite: e.target.checked } : x)),
                  );
                  void loadData();
                }}
                className="h-5 w-5"
              />
            </label>
          ))}
        </div>
      </ModalDialog>

      <BarcodeScannerModal
        open={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onDetected={(code) => setSearch(code)}
      />
    </div>
  );
}
