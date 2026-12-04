import { Calendar, Edit3, Eye, FileText, Info, Search, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { CurrencyInput } from '../../components/CurrencyInput';
import { PageHeader } from '../../components/PageHeader';
import { posApi } from '../../services/transport';
import { usePosStore } from '../../stores/usePosStore';
import type { Expense, ExpenseCategory } from '../../types/pos';
import { formatDateId, formatRp, localDateIso } from '../../utils/format';

const EXPENSE_CATEGORIES: ExpenseCategory[] = [
  'Operasional Toko',
  'Listrik, Air & Sewa',
  'Gaji & Tunjangan',
  'Ekspedisi & Ongkir',
  'Pembelian Bahan/Kemasan',
  'Pajak & Retribusi',
  'Lainnya',
];

export function ExpensesPage() {
  const { user, showToast } = usePosStore();
  const isReadOnly = user?.role === 'ADMIN_KEUANGAN';

  const [search, setSearch] = useState('');
  const [catFilter, setCatFilter] = useState<string>('ALL');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [formMode, setFormMode] = useState(false);

  const [editId, setEditId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [category, setCategory] = useState<ExpenseCategory>('Operasional Toko');
  const [isDeductible, setIsDeductible] = useState(true);
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(() => localDateIso());
  const [note, setNote] = useState('');

  const load = useCallback(async () => {
    setExpenses(await posApi.listExpenses(search));
  }, [search]);

  useEffect(() => {
    void load();
  }, [load]);

  const filteredExpenses = useMemo(
    () =>
      expenses.filter((e) => {
        const cat = e.category ?? 'Operasional Toko';
        if (catFilter !== 'ALL' && cat !== catFilter) return false;
        if (dateFrom && e.expense_date < dateFrom) return false;
        if (dateTo && e.expense_date > dateTo) return false;
        return true;
      }),
    [expenses, catFilter, dateFrom, dateTo],
  );

  const totalFiltered = useMemo(
    () => filteredExpenses.reduce((s, e) => s + e.amount, 0),
    [filteredExpenses],
  );

  const openForm = (exp?: Expense) => {
    if (isReadOnly) return;
    if (exp) {
      setEditId(exp.id);
      setName(exp.name);
      setCategory(exp.category ?? 'Operasional Toko');
      setIsDeductible(exp.is_tax_deductible !== false);
      setAmount(String(exp.amount));
      setDate(exp.expense_date);
      setNote(exp.note);
    } else {
      setEditId(null);
      setName('');
      setCategory('Operasional Toko');
      setIsDeductible(true);
      setAmount('');
      setDate(localDateIso());
      setNote('');
    }
    setFormMode(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const numericAmount = Number(amount) || 0;
    if (numericAmount <= 0) {
      showToast('Nominal pengeluaran harus lebih dari Rp 0', 'error');
      return;
    }
    try {
      await posApi.upsertExpense({
        id: editId,
        name,
        category,
        is_tax_deductible: isDeductible,
        amount: numericAmount,
        expense_date: date,
        note,
      });
      setFormMode(false);
      showToast('Data pengeluaran disimpan');
      void load();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal menyimpan pengeluaran', 'error');
    }
  };

  /* DATA PENGELUARAN Form */
  if (formMode) {
    return (
      <div className="flex min-h-dvh flex-col bg-[#F4F6F8] pb-24">
        <PageHeader title="Data Pengeluaran" onBack={() => setFormMode(false)} />
        <form onSubmit={handleSave} className="mx-auto w-full max-w-2xl space-y-4 p-4">
          <button
            type="button"
            onClick={() => setFormMode(false)}
            className="text-xs font-bold text-[#134E3E] hover:underline"
          >
            ← Kembali ke List Pengeluaran
          </button>

          <div className="kasmini-card p-5 space-y-4">
            <h2 className="flex items-center gap-2 text-sm font-extrabold text-[#134E3E]">
              <Edit3 className="h-4 w-4" /> Informasi Utama
            </h2>
            <div>
              <label htmlFor="exp-name" className="mb-1.5 block text-xs font-bold text-gray-700">
                Nama Pengeluaran
              </label>
              <input
                id="exp-name"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Contoh: ekspedisi lintas abadi"
                className="kasmini-input font-semibold"
              />
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="exp-cat" className="mb-1.5 block text-xs font-bold text-gray-700">
                  Kategori Biaya (Laba Rugi &amp; Pajak)
                </label>
                <select
                  id="exp-cat"
                  value={category}
                  onChange={(e) => setCategory(e.target.value as ExpenseCategory)}
                  className="kasmini-input font-semibold text-xs"
                >
                  {EXPENSE_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="exp-amount" className="mb-1.5 block text-xs font-bold text-gray-700">
                  Jumlah Pengeluaran
                </label>
                <CurrencyInput
                  id="exp-amount"
                  required
                  allowEmptyZero
                  placeholder="Rp. 0"
                  value={amount}
                  onValueChange={(val) => setAmount(String(val))}
                  className="kasmini-input font-extrabold text-[#134E3E]"
                />
              </div>
            </div>
            <label className="inline-flex items-center gap-2 text-xs font-bold text-gray-700 cursor-pointer">
              <input
                type="checkbox"
                checked={isDeductible}
                onChange={(e) => setIsDeductible(e.target.checked)}
                className="h-4 w-4 rounded accent-[#134E3E]"
              />
              Biaya Resmi Operasional Toko (dapat menjadi pengurang laba pada laporan pajak)
            </label>
          </div>

          <div className="kasmini-card p-5 space-y-4">
            <h2 className="flex items-center gap-2 text-sm font-extrabold text-[#134E3E]">
              <Info className="h-4 w-4" /> Detail Tambahan
            </h2>
            <div>
              <label htmlFor="exp-date" className="mb-1.5 block text-xs font-bold text-gray-700">
                Tanggal Pengeluaran
              </label>
              <input
                id="exp-date"
                type="date"
                required
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="kasmini-input font-semibold"
              />
            </div>
            <div>
              <label htmlFor="exp-note" className="mb-1.5 block text-xs font-bold text-gray-700">
                Catatan / No. Kwitansi
              </label>
              <textarea
                id="exp-note"
                rows={3}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Keterangan tambahan atau nomor bukti..."
                className="kasmini-input"
              />
            </div>
          </div>

          <div className="fixed bottom-16 left-0 right-0 z-20 border-t border-gray-200/80 bg-white/95 px-4 py-2.5 backdrop-blur-md md:bottom-0 md:left-[78px] lg:left-[var(--sidebar-w,4.75rem)] transition-[left] duration-200 ease-out">
            <div className="mx-auto max-w-md">
              <button
                type="submit"
                className="w-full rounded-full bg-[#134E3E] py-3.5 text-sm font-extrabold text-white shadow-lg"
              >
                Simpan Pengeluaran
              </button>
            </div>
          </div>
        </form>
      </div>
    );
  }

  /* LIST PENGELUARAN */
  return (
    <div className="flex min-h-dvh flex-col pb-24">
      <PageHeader title="List Pengeluaran" curved={false} />

      <main className="mx-auto w-full max-w-5xl space-y-3 p-4">
        {isReadOnly && (
          <div className="flex items-center gap-2 rounded-2xl border border-blue-200 bg-blue-50 px-4 py-2.5 text-xs font-bold text-blue-800">
            <Eye className="h-4 w-4 shrink-0" />
            Mode Read-Only Keuangan — Daftar pengeluaran hanya dapat dibaca dan diaudit.
          </div>
        )}

        {/* Total Summary Banner */}
        <div className="kasmini-card flex flex-wrap items-center justify-between gap-2 px-4 py-3.5">
          <div>
            <p className="text-[11px] font-bold text-gray-500">
              Total Pengeluaran Terfilter ({filteredExpenses.length} item)
            </p>
            <p className="text-xl font-black tabular-nums text-[#E5484D]">{formatRp(totalFiltered)}</p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <input
              type="date"
              aria-label="Filter tanggal mulai"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="rounded-xl border border-gray-200 bg-[#F4F6F8] px-2.5 py-1.5 text-xs font-bold"
            />
            <span className="text-xs text-gray-400">s/d</span>
            <input
              type="date"
              aria-label="Filter tanggal akhir"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="rounded-xl border border-gray-200 bg-[#F4F6F8] px-2.5 py-1.5 text-xs font-bold"
            />
            {(dateFrom || dateTo) && (
              <button
                type="button"
                onClick={() => {
                  setDateFrom('');
                  setDateTo('');
                }}
                className="text-xs font-bold text-[#134E3E] underline"
              >
                Reset
              </button>
            )}
          </div>
        </div>

        <search className="relative">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Cari nama pengeluaran atau catatan..."
            className="w-full rounded-2xl bg-white py-3 pl-10 pr-4 text-sm shadow-xs"
          />
        </search>

        {/* Category Filter Pills */}
        <div className="flex gap-1.5 overflow-x-auto pb-1">
          <button
            type="button"
            onClick={() => setCatFilter('ALL')}
            className={`shrink-0 rounded-full px-3.5 py-1.5 text-xs font-bold ${
              catFilter === 'ALL' ? 'bg-[#134E3E] text-white' : 'bg-white text-gray-600'
            }`}
          >
            Semua
          </button>
          {EXPENSE_CATEGORIES.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => setCatFilter(c)}
              className={`shrink-0 rounded-full px-3.5 py-1.5 text-xs font-bold ${
                catFilter === c ? 'bg-[#134E3E] text-white' : 'bg-white text-gray-600'
              }`}
            >
              {c}
            </button>
          ))}
        </div>

        <div className="space-y-2.5">
          {filteredExpenses.map((exp) => (
            <div
              key={exp.id}
              className="kasmini-card flex items-center justify-between gap-3 overflow-hidden border-l-4 border-[#134E3E] p-4"
            >
              <button
                type="button"
                disabled={isReadOnly}
                onClick={() => openForm(exp)}
                className="flex flex-1 items-center gap-3.5 text-left min-w-0 disabled:cursor-default"
              >
                <div className="flex flex-col items-center text-gray-500">
                  <FileText className="h-5 w-5 text-[#134E3E]" />
                  <span className="text-[10px] font-semibold">Note</span>
                </div>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <p className="truncate text-sm font-bold text-gray-900">{exp.name}</p>
                    <span className="rounded-full bg-[#E6F4EF] px-2 py-0.5 text-[10px] font-bold text-[#134E3E]">
                      {exp.category ?? 'Operasional Toko'}
                    </span>
                  </div>
                  <p className="mt-0.5 flex items-center gap-1 text-xs text-gray-400">
                    <Calendar className="h-3 w-3" /> {formatDateId(exp.expense_date)}
                    {exp.note && <span>• {exp.note}</span>}
                  </p>
                  <p className="mt-1 text-base font-extrabold tabular-nums text-[#134E3E]">{formatRp(exp.amount)}</p>
                </div>
              </button>
              {!isReadOnly && (
                <button
                  type="button"
                  aria-label={`Hapus pengeluaran ${exp.name}`}
                  onClick={async () => {
                    if (!window.confirm(`Hapus pengeluaran "${exp.name}"?`)) return;
                    await posApi.deleteExpense(exp.id);
                    showToast('Pengeluaran dihapus');
                    void load();
                  }}
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-[#E5484D] hover:bg-red-50"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              )}
            </div>
          ))}
        </div>
      </main>

      {!isReadOnly && (
        <div className="fixed bottom-16 left-0 right-0 z-20 border-t border-gray-200/80 bg-white/95 px-4 py-2.5 backdrop-blur-md md:bottom-0 md:left-[78px] lg:left-[var(--sidebar-w,4.75rem)] transition-[left] duration-200 ease-out">
          <div className="mx-auto max-w-md">
            <button
              type="button"
              onClick={() => openForm()}
              className="w-full rounded-full bg-[#134E3E] py-3.5 text-sm font-extrabold text-white shadow-lg"
            >
              Tambah Pengeluaran
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
