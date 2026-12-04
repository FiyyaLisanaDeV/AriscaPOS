import { Camera, History, Phone, Search, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ModalDialog } from '../../components/ModalDialog';
import { PageHeader } from '../../components/PageHeader';
import { posApi } from '../../services/transport';
import { usePosStore } from '../../stores/usePosStore';
import type { Customer, Transaction } from '../../types/pos';
import { canUser, formatDateId, formatRp, formatTxStatusLabel } from '../../utils/format';

export function CustomersPage() {
  const { user, showToast } = usePosStore();
  const navigate = useNavigate();

  const [search, setSearch] = useState('');
  const [filterMode, setFilterMode] = useState<'all' | 'piutang'>('all');
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [allTxs, setAllTxs] = useState<Transaction[]>([]);
  const [modalOpen, setModalOpen] = useState(false);
  const [historyCust, setHistoryCust] = useState<Customer | null>(null);

  const [editId, setEditId] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');

  const canDelete = canUser(user?.role, user?.permissions, 'delete_customers');

  const load = useCallback(async () => {
    const [custs, txs] = await Promise.all([
      posApi.listCustomers(search),
      posApi.listTransactions({ limit: 500 }),
    ]);
    setCustomers(custs);
    setAllTxs(txs);
  }, [search]);

  useEffect(() => {
    void load();
  }, [load]);

  const enrichedCustomers = useMemo(
    () =>
      customers
        .map((c) => {
          const cTxs = allTxs.filter((t) => t.customer_id === c.id && t.status !== 'CANCELLED');
          const unpaid = cTxs.reduce((s, t) => s + Math.max(0, t.total_amount - t.paid_amount), 0);
          return { ...c, unpaid_balance: unpaid, txs: cTxs };
        })
        .filter((c) => filterMode === 'all' || c.unpaid_balance > 0),
    [customers, allTxs, filterMode],
  );

  const openEditor = (c?: Customer) => {
    if (c) {
      setEditId(c.id);
      setCode(c.customer_code);
      setName(c.name);
      setPhone(c.phone);
      setAddress(c.address);
    } else {
      setEditId(null);
      setCode('');
      setName('');
      setPhone('');
      setAddress('');
    }
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    await posApi.upsertCustomer({ id: editId, customer_code: code || undefined, name, phone, address });
    setModalOpen(false);
    showToast('Data pelanggan tersimpan');
    void load();
  };

  const selectedHistoryTxs = historyCust
    ? allTxs.filter((t) => t.customer_id === historyCust.id)
    : [];

  return (
    <div className="flex min-h-dvh flex-col pb-24">
      <PageHeader title="Kelola Pelanggan" curved={false} />

      <main className="mx-auto w-full max-w-5xl space-y-3 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <search className="relative flex-1 min-w-[200px]">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cari nama, kode, atau HP..."
              className="w-full rounded-2xl bg-white py-3 pl-10 pr-4 text-sm shadow-xs"
            />
          </search>
          <button
            type="button"
            onClick={() => setFilterMode('all')}
            className={`rounded-full px-4 py-2 text-xs font-bold ${
              filterMode === 'all' ? 'bg-[#134E3E] text-white' : 'bg-white text-gray-600'
            }`}
          >
            Semua
          </button>
          <button
            type="button"
            onClick={() => setFilterMode('piutang')}
            className={`rounded-full px-4 py-2 text-xs font-bold ${
              filterMode === 'piutang' ? 'bg-[#E5484D] text-white' : 'bg-white text-gray-600'
            }`}
          >
            Punya Piutang
          </button>
        </div>

        <div className="space-y-2.5">
          {enrichedCustomers.map((c) => (
            <div key={c.id} className="kasmini-card flex items-center justify-between gap-3 p-3.5">
              <button
                type="button"
                onClick={() => openEditor(c)}
                className="flex flex-1 items-center gap-3.5 text-left min-w-0"
              >
                <div className="flex h-13 w-13 shrink-0 items-center justify-center rounded-xl bg-gray-100 text-gray-400">
                  <Camera className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <p className="text-xs font-bold text-[#1F7A5A]">{c.customer_code}</p>
                    {c.unpaid_balance > 0 && (
                      <span className="rounded-full bg-red-100 px-2 py-0.5 text-[10px] font-extrabold tabular-nums text-[#E5484D]">
                        Piutang {formatRp(c.unpaid_balance)}
                      </span>
                    )}
                  </div>
                  <p className="truncate text-sm font-extrabold text-gray-900">{c.name}</p>
                  <p className="mt-0.5 flex items-center gap-1 text-xs text-gray-500">
                    <Phone className="h-3 w-3 shrink-0" /> {c.phone || '-'}
                  </p>
                  {c.total_transactions > 0 && (
                    <p className="text-[11px] font-semibold tabular-nums text-gray-500">
                      {c.total_transactions} transaksi • {formatRp(c.total_spent)}
                    </p>
                  )}
                </div>
              </button>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  aria-label={`Riwayat ${c.name}`}
                  title="Lihat riwayat & piutang"
                  onClick={() => setHistoryCust(c)}
                  className="flex h-10 w-10 items-center justify-center rounded-xl bg-[#E6F4EF] text-[#134E3E]"
                >
                  <History className="h-4 w-4" />
                </button>
                {canDelete && (
                  <button
                    type="button"
                    aria-label={`Hapus ${c.name}`}
                    onClick={async () => {
                      if (!window.confirm(`Hapus pelanggan "${c.name}"?`)) return;
                      await posApi.deleteCustomer(c.id);
                      showToast('Pelanggan dihapus');
                      void load();
                    }}
                    className="flex h-10 w-10 items-center justify-center rounded-xl bg-red-50 text-[#E5484D]"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      </main>

      <div className="fixed bottom-16 left-0 right-0 z-20 border-t border-gray-200/80 bg-white/95 px-4 py-2.5 backdrop-blur-md md:bottom-0 md:left-[78px] lg:left-[var(--sidebar-w,4.75rem)] transition-[left] duration-200 ease-out">
        <div className="mx-auto max-w-md">
          <button
            type="button"
            onClick={() => openEditor()}
            className="w-full rounded-full bg-[#134E3E] py-3.5 text-sm font-extrabold text-white shadow-lg"
          >
            Tambah Pelanggan
          </button>
        </div>
      </div>

      {/* Riwayat & Piutang Pelanggan Modal */}
      <ModalDialog
        open={!!historyCust}
        onClose={() => setHistoryCust(null)}
        title={`Riwayat Belanja — ${historyCust?.name ?? ''}`}
      >
        <div className="space-y-3">
          {selectedHistoryTxs.length === 0 ? (
            <p className="py-6 text-center text-xs text-gray-400">Belum ada riwayat transaksi untuk pelanggan ini.</p>
          ) : (
            <div className="max-h-80 space-y-2 overflow-y-auto">
              {selectedHistoryTxs.map((tx) => {
                const due = tx.status === 'CANCELLED' ? 0 : Math.max(0, tx.total_amount - tx.paid_amount);
                return (
                  <div key={tx.id} className="rounded-xl border border-gray-100 p-3 text-xs">
                    <div className="flex justify-between font-bold">
                      <span className="text-[#134E3E]">{tx.receipt_no}</span>
                      <span className="text-[#1F7A5A]">{formatRp(tx.total_amount)}</span>
                    </div>
                    <div className="mt-1 flex justify-between text-gray-500">
                      <span>{formatDateId(tx.transacted_at)}</span>
                      <span>
                        {formatTxStatusLabel(tx.status)}
                        {due > 0 && <strong className="ml-1 text-[#E5484D]">(Sisa {formatRp(due)})</strong>}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          <button
            type="button"
            onClick={() => {
              setHistoryCust(null);
              navigate('/transactions');
            }}
            className="w-full rounded-full bg-[#134E3E] py-2.5 text-xs font-bold text-white"
          >
            Buka Riwayat Transaksi (Pelunasan Piutang)
          </button>
        </div>
      </ModalDialog>

      <ModalDialog
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editId ? 'Edit Pelanggan' : 'Tambah Pelanggan'}
      >
        <form onSubmit={handleSave} className="space-y-3.5">
          <div>
            <label htmlFor="cust-code" className="mb-1 block text-xs font-bold text-gray-700">
              Kode Pelanggan (Opsional, otomatis jika kosong)
            </label>
            <input
              id="cust-code"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="Contoh: 016"
              className="kasmini-input"
            />
          </div>
          <div>
            <label htmlFor="cust-name" className="mb-1 block text-xs font-bold text-gray-700">
              Nama Pelanggan
            </label>
            <input
              id="cust-name"
              required
              autoComplete="name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Nama toko / pembeli"
              className="kasmini-input"
            />
          </div>
          <div>
            <label htmlFor="cust-phone" className="mb-1 block text-xs font-bold text-gray-700">
              Nomor HP / WhatsApp
            </label>
            <input
              id="cust-phone"
              type="tel"
              autoComplete="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="08xxxxxxxxxx"
              className="kasmini-input"
            />
          </div>
          <div>
            <label htmlFor="cust-addr" className="mb-1 block text-xs font-bold text-gray-700">
              Alamat
            </label>
            <textarea
              id="cust-addr"
              rows={2}
              autoComplete="street-address"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              className="kasmini-input"
            />
          </div>
          <button type="submit" className="w-full rounded-full bg-[#134E3E] py-3 text-sm font-bold text-white">
            Simpan Pelanggan
          </button>
        </form>
      </ModalDialog>
    </div>
  );
}
