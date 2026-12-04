import { Camera, Plus, Search, Tag, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { CurrencyInput } from '../../components/CurrencyInput';
import { ModalDialog } from '../../components/ModalDialog';
import { PageHeader } from '../../components/PageHeader';
import { posApi } from '../../services/transport';
import { usePosStore } from '../../stores/usePosStore';
import type { Product } from '../../types/pos';
import { formatRp } from '../../utils/format';

export function WholesalePage() {
  const { showToast } = usePosStore();
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<'all' | 'has_tiers' | 'no_tiers'>('all');
  const [products, setProducts] = useState<Product[]>([]);
  const [editing, setEditing] = useState<Product | null>(null);
  const [draftTiers, setDraftTiers] = useState<Array<{ min_qty: number; wholesale_price: number }>>([]);

  const load = useCallback(async () => {
    const list = await posApi.listProducts({ search, wholesale_filter: filter });
    setProducts(list);
  }, [search, filter]);

  useEffect(() => {
    void load();
  }, [load]);

  const openEditor = (prod: Product) => {
    setEditing(prod);
    setDraftTiers(
      prod.wholesale_tiers.length > 0
        ? prod.wholesale_tiers.map((t) => ({ min_qty: t.min_qty, wholesale_price: t.wholesale_price }))
        : [{ min_qty: 10, wholesale_price: Math.max(0, Math.round(prod.sell_price * 0.9)) }],
    );
  };

  const handleSaveTiers = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    await posApi.setWholesaleTiers(editing.id, null, draftTiers);
    setEditing(null);
    showToast('Harga grosir diperbarui');
    void load();
  };

  return (
    <div className="flex min-h-dvh flex-col pb-12">
      <PageHeader title="Harga Grosir" />

      <main className="mx-auto w-full max-w-5xl space-y-3.5 p-4">
        <search className="relative">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Cari"
            className="w-full rounded-2xl bg-white py-3 pl-10 pr-4 text-sm shadow-xs"
          />
        </search>

        {/* 3 Filter Pills matching 1000018832.jpg */}
        <div className="flex justify-center gap-2">
          {(
            [
              ['all', 'Semua'],
              ['has_tiers', 'Sudah Ada'],
              ['no_tiers', 'Belum Ada'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
              className={`rounded-full px-5 py-2 text-xs font-bold transition ${
                filter === key ? 'bg-[#134E3E] text-white shadow' : 'bg-white text-gray-600'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="space-y-2.5">
          {products.map((prod) => (
            <button
              key={prod.id}
              type="button"
              onClick={() => openEditor(prod)}
              className="kasmini-card flex w-full items-center justify-between gap-3 p-3.5 text-left hover:ring-2 hover:ring-[#134E3E]"
            >
              <div className="flex flex-1 items-center gap-3.5 min-w-0">
                <div className="flex h-13 w-13 shrink-0 flex-col items-center justify-center rounded-xl bg-[#134E3E] text-white">
                  <Camera className="h-4 w-4" />
                  <span className="mt-0.5 rounded-full bg-white px-1.5 text-[9px] font-bold text-[#134E3E]">
                    photo
                  </span>
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-bold text-gray-900">{prod.name}</p>
                  <p className="text-xs tabular-nums text-gray-500">
                    Stok : {prod.track_stock ? `${prod.stock_qty} ${prod.unit}` : 'Tanpa Stok'}
                  </p>
                  <p className="mt-0.5 text-sm font-extrabold tabular-nums text-[#1F7A5A]">{formatRp(prod.sell_price)}</p>
                </div>
              </div>
              <div className="text-right shrink-0">
                {prod.wholesale_tiers.length > 0 ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-[#E6F4EF] px-3 py-1 text-xs font-bold text-[#134E3E]">
                    <Tag className="h-3.5 w-3.5" /> {prod.wholesale_tiers.length} Tier
                  </span>
                ) : (
                  <span className="text-xs font-semibold text-gray-400">Atur Grosir →</span>
                )}
              </div>
            </button>
          ))}
        </div>
      </main>

      <ModalDialog
        open={!!editing}
        onClose={() => setEditing(null)}
        title={`Harga Grosir — ${editing?.name ?? ''}`}
      >
        <form onSubmit={handleSaveTiers} className="space-y-4">
          <p className="text-xs text-gray-500">
            Harga eceran standar: <strong className="text-[#1F7A5A]">{formatRp(editing?.sell_price ?? 0)}</strong>
          </p>
          <div className="space-y-2.5">
            {draftTiers.map((t, idx) => (
              <div key={idx} className="flex items-center gap-2">
                <div className="flex-1">
                  <label className="text-[10px] font-bold text-gray-500">Beli Minimal</label>
                  <input
                    type="number"
                    min="2"
                    required
                    value={t.min_qty}
                    onChange={(e) =>
                      setDraftTiers((prev) =>
                        prev.map((x, i) => (i === idx ? { ...x, min_qty: Number(e.target.value) } : x)),
                      )
                    }
                    className="kasmini-input text-sm font-bold"
                  />
                </div>
                <div className="flex-1">
                  <label className="text-[10px] font-bold text-gray-500">Harga Satuan Grosir</label>
                  <CurrencyInput
                    required
                    value={t.wholesale_price}
                    onValueChange={(val) =>
                      setDraftTiers((prev) =>
                        prev.map((x, i) => (i === idx ? { ...x, wholesale_price: val } : x)),
                      )
                    }
                    className="kasmini-input text-sm font-bold text-[#1F7A5A]"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setDraftTiers((prev) => prev.filter((_, i) => i !== idx))}
                  className="mt-4 flex h-11 w-11 items-center justify-center rounded-xl bg-red-50 text-[#E5484D]"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            ))}
          </div>

          <button
            type="button"
            onClick={() =>
              setDraftTiers((prev) => [
                ...prev,
                { min_qty: (prev[prev.length - 1]?.min_qty ?? 5) * 2, wholesale_price: editing?.sell_price ?? 0 },
              ])
            }
            className="inline-flex items-center gap-1 rounded-xl bg-[#E6F4EF] px-3.5 py-2 text-xs font-bold text-[#134E3E]"
          >
            <Plus className="h-4 w-4" /> Tambah Tier
          </button>

          <button type="submit" className="w-full rounded-full bg-[#134E3E] py-3 text-sm font-bold text-white">
            Simpan Harga Grosir
          </button>
        </form>
      </ModalDialog>
    </div>
  );
}
