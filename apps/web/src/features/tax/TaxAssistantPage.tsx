import {
  AlertTriangle,
  Building2,
  CalendarCheck,
  CheckCircle2,
  Download,
  Eye,
  FileCheck2,
  FileSpreadsheet,
  Info,
  Landmark,
  Plus,
  Printer,
  Receipt,
  Save,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { CurrencyInput } from '../../components/CurrencyInput';
import { ModalDialog } from '../../components/ModalDialog';
import { PageHeader } from '../../components/PageHeader';
import {
  computePmk131Vat,
  computeTaxWorksheet,
  exportPp55AnnualCsv,
  exportVatCoretaxCsv,
  PKP_TURNOVER_THRESHOLD_RP,
  printTaxWorksheetHtml,
  taxApi,
  UMKM_OP_EXEMPT_THRESHOLD_RP,
} from '../../services/tax/taxEngine';
import { posApi } from '../../services/transport';
import { usePosStore } from '../../stores/usePosStore';
import type {
  Expense,
  MonthlyTaxRow,
  TaxInputVat,
  TaxMonthlyPayment,
  TaxProfile,
  TaxScheme,
  Transaction,
} from '../../types/pos';
import { formatRp, isoToLocalDate, localDateIso } from '../../utils/format';

type TaxTab = 'overview' | 'pp55' | 'ppn' | 'fiscal';

export function TaxAssistantPage() {
  const { user, dashboard, refreshDashboard, showToast } = usePosStore();
  const isOwner = user?.role === 'OWNER';
  const isReadOnly = !isOwner;

  const currentYear = new Date().getFullYear();
  const [selectedYear, setSelectedYear] = useState(currentYear);
  const [tab, setTab] = useState<TaxTab>('overview');

  const [profile, setProfile] = useState<TaxProfile>(() => taxApi.getProfile());
  const [payments, setPayments] = useState<TaxMonthlyPayment[]>(() => taxApi.listPayments());
  const [inputVats, setInputVats] = useState<TaxInputVat[]>(() => taxApi.listInputVats());
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [expenses, setExpenses] = useState<Expense[]>([]);

  // Record Monthly NTPN Modal
  const [ntpnModalRow, setNtpnModalRow] = useState<MonthlyTaxRow | null>(null);
  const [billingCode, setBillingCode] = useState('');
  const [ntpnCode, setNtpnCode] = useState('');
  const [paidAmount, setPaidAmount] = useState('');
  const [paidDate, setPaidDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [paymentNote, setPaymentNote] = useState('');

  // Add Input VAT Modal
  const [addVatOpen, setAddVatOpen] = useState(false);
  const [vatInvNo, setVatInvNo] = useState('');
  const [vatSupplier, setVatSupplier] = useState('');
  const [vatNpwp, setVatNpwp] = useState('');
  const [vatDate, setVatDate] = useState(() => localDateIso());
  const [vatDpp, setVatDpp] = useState('');
  const [vatAmount, setVatAmount] = useState('');
  const [vatCreditable, setVatCreditable] = useState(true);
  const [vatNotes, setVatNotes] = useState('');

  const loadSourceData = useCallback(async () => {
    const [txs, exps] = await Promise.all([
      posApi.listTransactions({
        date_from: `${selectedYear}-01-01`,
        date_to: `${selectedYear}-12-31`,
        limit: 50000,
      }),
      posApi.listExpenses(),
    ]);
    setTransactions(txs);
    setExpenses(exps);
    setProfile(taxApi.getProfile());
    setPayments(taxApi.listPayments());
    setInputVats(taxApi.listInputVats());
  }, [selectedYear]);

  useEffect(() => {
    void loadSourceData();
  }, [loadSourceData]);

  const worksheet = useMemo(
    () => computeTaxWorksheet(selectedYear, profile, transactions, payments, inputVats),
    [selectedYear, profile, transactions, payments, inputVats],
  );

  // Fiscal P&L numbers for the selected year
  const fiscalSummary = useMemo(() => {
    const yearTxs = transactions.filter(
      (t) => t.status !== 'CANCELLED' && Number(isoToLocalDate(t.transacted_at).slice(0, 4)) === selectedYear,
    );
    const yearExps = expenses.filter((e) => Number(e.expense_date.slice(0, 4)) === selectedYear);
    const cogs = yearTxs.reduce((s, t) => s + (t.total_cost ?? 0), 0);
    const deductible = yearExps
      .filter((e) => e.is_tax_deductible !== false)
      .reduce((s, e) => s + e.amount, 0);
    const nonDeductible = yearExps
      .filter((e) => e.is_tax_deductible === false)
      .reduce((s, e) => s + e.amount, 0);
    const grossProfit = worksheet.annual_gross_turnover - cogs;
    const commercialNetProfit = grossProfit - (deductible + nonDeductible);
    const fiscalNetProfit = grossProfit - deductible;
    return { cogs, deductible, nonDeductible, grossProfit, commercialNetProfit, fiscalNetProfit };
  }, [transactions, expenses, selectedYear, worksheet.annual_gross_turnover]);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || isReadOnly) return;
    const saved = await taxApi.saveProfile(user, profile);
    setProfile(saved);
    showToast('Profil Wajib Pajak toko diperbarui & dicatat ke Audit Log');
  };

  const handleSyncCashierVatRate = async (targetBps: number) => {
    if (!dashboard || isReadOnly) return;
    await posApi.updateStore({
      name: dashboard.store.name,
      address: dashboard.store.address,
      phone: dashboard.store.phone,
      receipt_header: dashboard.store.receipt_header,
      receipt_footer: dashboard.store.receipt_footer,
      tax_rate_bps: targetBps,
      allow_neg_stock: dashboard.store.allow_neg_stock,
    });
    await refreshDashboard();
    showToast(
      targetBps > 0
        ? `Tarif PPN Kasir disinkronkan ke ${(targetBps / 100).toFixed(1)}% efektif (PMK 131/2024)`
        : 'Tarif PPN Kasir dinonaktifkan (0% — Non-PKP)',
    );
  };

  const openNtpnModal = (row: MonthlyTaxRow) => {
    if (isReadOnly) return;
    const dueForScheme = profile.tax_scheme === 'PKP_UMUM' ? row.vat_net_payable : row.pph_final_due;
    setNtpnModalRow(row);
    setBillingCode(row.payment?.billing_code ?? '');
    setNtpnCode(row.payment?.ntpn ?? '');
    setPaidAmount(String(row.payment?.paid_amount || dueForScheme));
    setPaidDate(row.payment?.paid_at ? isoToLocalDate(row.payment.paid_at) : localDateIso());
    setPaymentNote(row.payment?.notes ?? '');
  };

  const handleSaveNtpn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || !ntpnModalRow || isReadOnly) return;
    try {
      await taxApi.upsertMonthlyPayment(user, {
        fiscal_year: selectedYear,
        fiscal_month: ntpnModalRow.month,
        tax_kind: profile.tax_scheme === 'PKP_UMUM' ? 'PPN_MASA' : 'PPH_FINAL_UMKM',
        kap_code: profile.tax_scheme === 'PKP_UMUM' ? '411211' : '411128',
        kjs_code: profile.tax_scheme === 'PKP_UMUM' ? '100' : '420',
        billing_code: billingCode.trim(),
        ntpn: ntpnCode.trim().toUpperCase(),
        paid_amount: Number(paidAmount) || 0,
        paid_at: paidDate,
        status: ntpnCode.trim() ? 'PAID' : 'UNPAID',
        notes: paymentNote.trim(),
      });
      setPayments(taxApi.listPayments());
      setNtpnModalRow(null);
      showToast(`Bukti setor pajak Masa ${ntpnModalRow.month_label} ${selectedYear} tersimpan`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal menyimpan bukti setor pajak', 'error');
    }
  };

  const handleAddInputVat = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || isReadOnly) return;
    try {
      const dppNum = Number(vatDpp) || 0;
      const vatNum = Number(vatAmount) || computePmk131Vat(dppNum, profile.use_pmk131_dpp).vat_amount;
      await taxApi.addInputVat(user, {
        invoice_no: vatInvNo.trim(),
        supplier_name: vatSupplier.trim(),
        supplier_npwp: vatNpwp.trim(),
        invoice_date: vatDate,
        dpp_amount: dppNum,
        vat_amount: vatNum,
        is_creditable: vatCreditable,
        notes: vatNotes.trim(),
      });
      setInputVats(taxApi.listInputVats());
      setAddVatOpen(false);
      setVatInvNo('');
      setVatSupplier('');
      setVatNpwp('');
      setVatDpp('');
      setVatAmount('');
      setVatNotes('');
      showToast('Faktur PPN Masukan berhasil dicatat');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal mencatat faktur PPN masukan', 'error');
    }
  };

  const yearInputVats = inputVats.filter((v) => Number(v.invoice_date.slice(0, 4)) === selectedYear);

  return (
    <div className="flex min-h-dvh flex-col pb-14">
      <PageHeader
        title="Pajak Toko"
        rightAction={
          <div className="flex items-center gap-1.5">
            <select
              aria-label="Pilih Tahun Pajak"
              value={selectedYear}
              onChange={(e) => setSelectedYear(Number(e.target.value))}
              className="h-8 rounded-full bg-white/15 px-2.5 text-xs font-extrabold text-white"
            >
              {[currentYear - 1, currentYear, currentYear + 1].map((yr) => (
                <option key={yr} value={yr} className="text-gray-900">
                  {yr}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() =>
                printTaxWorksheetHtml(selectedYear, profile, worksheet.rows, worksheet, expenses)
              }
              className="inline-flex h-8 items-center gap-1 rounded-full bg-white/15 px-2.5 text-xs font-bold hover:bg-white/25 sm:px-3"
            >
              <Printer className="h-3.5 w-3.5" />
              <span>Cetak</span>
              <span className="hidden sm:inline">SPT</span>
            </button>
          </div>
        }
        bottomSlot={
          <div className="flex gap-2 overflow-x-auto pb-1">
            {(
              [
                ['overview', 'Ringkasan & Profil', Landmark],
                ['pp55', 'Rekap PP 55/2022 (SPT)', FileSpreadsheet],
                ['ppn', 'PPN & Coretax (PMK 131)', Receipt],
                ['fiscal', 'Laba Rugi Fiskal & Jadwal', CalendarCheck],
              ] as const
            ).map(([key, label, Icon]) => (
              <button
                key={key}
                type="button"
                onClick={() => setTab(key)}
                className={`flex shrink-0 items-center gap-1.5 rounded-full px-4 py-2 text-xs font-bold transition ${
                  tab === key ? 'bg-white text-[#134E3E] shadow' : 'text-white/90 hover:bg-white/10'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{label}</span>
              </button>
            ))}
          </div>
        }
      />

      <main className="mx-auto w-full max-w-6xl space-y-4 p-4">
        {isReadOnly && (
          <div className="flex items-center gap-2 rounded-2xl border border-blue-200 bg-blue-50 px-4 py-2.5 text-xs font-bold text-blue-800">
            <Eye className="h-4 w-4 shrink-0" />
            Mode Read-Only Keuangan — Anda dapat melihat kertas kerja pajak, mencetak lampiran SPT, dan mengekspor CSV Coretax tanpa mengubah profil/NTPN.
          </div>
        )}

        {/* ── TAB 1: RINGKASAN & PROFIL WAJIB PAJAK ────────────────────────── */}
        {tab === 'overview' && (
          <div className="space-y-4">
            {/* Top KPI Cards */}
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="kasmini-card p-4">
                <p className="text-[11px] font-bold text-gray-500">Omzet Bruto YTD ({selectedYear})</p>
                <p className="mt-1 text-lg font-black text-[#134E3E]">
                  {formatRp(worksheet.annual_gross_turnover)}
                </p>
                <p className="text-[10px] text-gray-400">Netto non-void, di luar PPN</p>
              </div>
              <div className="kasmini-card p-4">
                <p className="text-[11px] font-bold text-gray-500">PPh Final Terutang ({selectedYear})</p>
                <p className="mt-1 text-lg font-black text-amber-700">
                  {formatRp(worksheet.annual_pph_final_due)}
                </p>
                <p className="text-[10px] text-gray-400">
                  Disetor: {formatRp(worksheet.annual_pph_final_paid)}
                </p>
              </div>
              <div className="kasmini-card p-4">
                <p className="text-[11px] font-bold text-gray-500">PPN Keluaran − Masukan</p>
                <p className="mt-1 text-lg font-black text-[#1F7A5A]">
                  {profile.is_pkp || profile.tax_scheme === 'PKP_UMUM'
                    ? formatRp(worksheet.annual_vat_net)
                    : 'Non-PKP (Rp. 0)'}
                </p>
                <p className="text-[10px] text-gray-400">
                  {profile.is_pkp || profile.tax_scheme === 'PKP_UMUM'
                    ? `Out ${formatRp(worksheet.annual_vat_output)} / In ${formatRp(worksheet.annual_vat_input)}`
                    : 'Aktifkan PKP jika omzet > Rp 4,8M'}
                </p>
              </div>
              <div className="kasmini-card p-4">
                <p className="text-[11px] font-bold text-gray-500">Skema &amp; Sisa Masa UMKM</p>
                <p className="mt-1 text-sm font-black text-gray-900">{profile.tax_scheme}</p>
                <p className="text-[10px] text-[#134E3E] font-semibold">
                  {worksheet.umkm_remaining_years !== null
                    ? `Sisa hak PP 55/2022: ~${worksheet.umkm_remaining_years} tahun lagi`
                    : 'Pembukuan & Tarif Umum / PKP'}
                </p>
              </div>
            </div>

            {/* Threshold Progress Bars */}
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <div className="kasmini-card space-y-2.5 p-5">
                <div className="flex items-center justify-between">
                  <h2 className="text-xs font-extrabold uppercase text-[#134E3E]">
                    Batas Bebas PPh UMKM Orang Pribadi (PP 55/2022)
                  </h2>
                  <span className="rounded-full bg-[#E6F4EF] px-2.5 py-0.5 text-xs font-black text-[#134E3E]">
                    {worksheet.exempt_progress_pct}%
                  </span>
                </div>
                <div className="h-3 w-full overflow-hidden rounded-full bg-gray-100">
                  <div
                    className={`h-full rounded-full transition-all ${
                      worksheet.annual_gross_turnover > UMKM_OP_EXEMPT_THRESHOLD_RP
                        ? 'bg-amber-500'
                        : 'bg-[#1F7A5A]'
                    }`}
                    style={{ width: `${Math.min(100, worksheet.exempt_progress_pct)}%` }}
                  />
                </div>
                <p className="text-xs text-gray-600">
                  {profile.tax_scheme === 'UMKM_OP' ? (
                    worksheet.annual_gross_turnover <= UMKM_OP_EXEMPT_THRESHOLD_RP ? (
                      <>
                        Sisa kuota bebas pajak tahun {selectedYear}:{' '}
                        <strong className="text-[#1F7A5A]">
                          {formatRp(UMKM_OP_EXEMPT_THRESHOLD_RP - worksheet.annual_gross_turnover)}
                        </strong>{' '}
                        dari batas Rp. 500,000,000. PPh Final saat ini <strong>Rp. 0 (Bebas Pajak)</strong>.
                      </>
                    ) : (
                      <>
                        Omzet telah melewati Rp. 500,000,000. Kelebihan{' '}
                        <strong className="text-amber-700">{formatRp(worksheet.annual_taxable_turnover)}</strong>{' '}
                        dikenakan PPh Final 0,5% = <strong>{formatRp(worksheet.annual_pph_final_due)}</strong>.
                      </>
                    )
                  ) : (
                    'Fasilitas bebas pajak Rp 500 juta hanya berlaku untuk Wajib Pajak Orang Pribadi (UMKM_OP).'
                  )}
                </p>
              </div>

              <div className="kasmini-card space-y-2.5 p-5">
                <div className="flex items-center justify-between">
                  <h2 className="text-xs font-extrabold uppercase text-gray-700">
                    Ambang Batas Wajib PKP (Rp 4,8 Miliar / Tahun)
                  </h2>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-xs font-black ${
                      worksheet.pkp_progress_pct >= 80
                        ? 'bg-red-100 text-[#E5484D]'
                        : 'bg-gray-100 text-gray-700'
                    }`}
                  >
                    {worksheet.pkp_progress_pct}%
                  </span>
                </div>
                <div className="h-3 w-full overflow-hidden rounded-full bg-gray-100">
                  <div
                    className={`h-full rounded-full transition-all ${
                      worksheet.pkp_progress_pct >= 80 ? 'bg-[#E5484D]' : 'bg-[#134E3E]'
                    }`}
                    style={{ width: `${Math.min(100, worksheet.pkp_progress_pct)}%` }}
                  />
                </div>
                <p className="text-xs text-gray-600">
                  Sisa jarak ke wajib kukuh PKP:{' '}
                  <strong>
                    {formatRp(Math.max(0, PKP_TURNOVER_THRESHOLD_RP - worksheet.annual_gross_turnover))}
                  </strong>
                  . Jika melampaui Rp 4,8 M dalam 1 tahun buku, toko wajib mendaftar PKP paling lambat akhir bulan berikutnya.
                </p>
              </div>
            </div>

            {/* Store Tax Profile Form */}
            <form onSubmit={handleSaveProfile} className="kasmini-card space-y-4 p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="flex items-center gap-2 text-sm font-extrabold text-[#134E3E]">
                  <Building2 className="h-4 w-4" /> Pengaturan Profil Wajib Pajak Toko
                </h2>
                {!isReadOnly && (
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => void handleSyncCashierVatRate(
                        profile.is_pkp || profile.tax_scheme === 'PKP_UMUM'
                          ? (profile.use_pmk131_dpp ? 1100 : 1200)
                          : 0,
                      )}
                      className="rounded-full bg-[#E6F4EF] px-3.5 py-1.5 text-xs font-bold text-[#134E3E] hover:bg-[#134E3E] hover:text-white transition"
                    >
                      Sinkronkan Tarif PPN ke Kasir ({profile.is_pkp || profile.tax_scheme === 'PKP_UMUM' ? (profile.use_pmk131_dpp ? '11%' : '12%') : '0%'})
                    </button>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-3">
                <div>
                  <label htmlFor="tax-scheme" className="mb-1 block text-xs font-bold text-gray-700">
                    Skema Pajak Toko
                  </label>
                  <select
                    id="tax-scheme"
                    disabled={isReadOnly}
                    value={profile.tax_scheme}
                    onChange={(e) => {
                      const next = e.target.value as TaxScheme;
                      setProfile((p) => ({
                        ...p,
                        tax_scheme: next,
                        is_pkp: next === 'PKP_UMUM' ? true : p.is_pkp,
                      }));
                    }}
                    className="kasmini-input text-xs font-bold"
                  >
                    <option value="UMKM_OP">UMKM Orang Pribadi (PP 55/2022 — Bebas Rp 500 Jt + 0,5%)</option>
                    <option value="UMKM_BADAN">UMKM Badan Usaha CV/PT (PP 55/2022 — 0,5% dari Rp 1)</option>
                    <option value="PKP_UMUM">PKP / Tarif Umum (PPN PMK 131/2024 + Pembukuan)</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="tax-name" className="mb-1 block text-xs font-bold text-gray-700">
                    Nama Wajib Pajak / Usaha
                  </label>
                  <input
                    id="tax-name"
                    disabled={isReadOnly}
                    value={profile.taxpayer_name}
                    onChange={(e) => setProfile((p) => ({ ...p, taxpayer_name: e.target.value }))}
                    className="kasmini-input text-xs font-bold"
                  />
                </div>
                <div>
                  <label htmlFor="tax-npwp" className="mb-1 block text-xs font-bold text-gray-700">
                    NPWP 16 Digit / NIK (Coretax)
                  </label>
                  <input
                    id="tax-npwp"
                    disabled={isReadOnly}
                    value={profile.npwp}
                    onChange={(e) => setProfile((p) => ({ ...p, npwp: e.target.value }))}
                    placeholder="Contoh: 7471010101880001"
                    className="kasmini-input font-mono text-xs"
                  />
                </div>
                <div>
                  <label htmlFor="tax-nitku" className="mb-1 block text-xs font-bold text-gray-700">
                    NITKU (Nomor Identitas Tempat Kegiatan Usaha)
                  </label>
                  <input
                    id="tax-nitku"
                    disabled={isReadOnly}
                    value={profile.nitku}
                    onChange={(e) => setProfile((p) => ({ ...p, nitku: e.target.value }))}
                    placeholder="22 digit NITKU (Opsional)"
                    className="kasmini-input font-mono text-xs"
                  />
                </div>
                <div>
                  <label htmlFor="tax-start" className="mb-1 block text-xs font-bold text-gray-700">
                    Tahun Mulai Manfaatkan PP 55/2022
                  </label>
                  <input
                    id="tax-start"
                    type="number"
                    disabled={isReadOnly}
                    value={profile.umkm_start_year}
                    onChange={(e) => setProfile((p) => ({ ...p, umkm_start_year: Number(e.target.value) || 2024 }))}
                    className="kasmini-input text-xs font-bold"
                  />
                </div>
                <div className="flex flex-col justify-center gap-2 pt-2">
                  <label className="inline-flex items-center gap-2 text-xs font-bold text-gray-800 cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={isReadOnly}
                      checked={profile.is_pkp}
                      onChange={(e) => setProfile((p) => ({ ...p, is_pkp: e.target.checked }))}
                      className="h-4 w-4 rounded accent-[#134E3E]"
                    />
                    Status Pengusaha Kena Pajak (PKP — Pungut PPN)
                  </label>
                  <label className="inline-flex items-center gap-2 text-xs font-bold text-gray-700 cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={isReadOnly}
                      checked={profile.use_pmk131_dpp}
                      onChange={(e) => setProfile((p) => ({ ...p, use_pmk131_dpp: e.target.checked }))}
                      className="h-4 w-4 rounded accent-[#134E3E]"
                    />
                    Gunakan DPP Nilai Lain 11/12 × 12% (PMK 131/2024)
                  </label>
                </div>
              </div>

              {!isReadOnly && (
                <button
                  type="submit"
                  className="inline-flex items-center gap-2 rounded-full bg-[#134E3E] px-6 py-2.5 text-xs font-extrabold text-white shadow hover:bg-[#0E3B2F]"
                >
                  <Save className="h-4 w-4" /> Simpan Profil Pajak Toko
                </button>
              )}
            </form>
          </div>
        )}

        {/* ── TAB 2: REKAP BULANAN & LAMPIRAN SPT PP 55/2022 ───────────────── */}
        {tab === 'pp55' && (
          <div className="space-y-4">
            <div className="kasmini-card flex flex-wrap items-center justify-between gap-3 p-4">
              <div>
                <h2 className="text-sm font-extrabold text-[#134E3E]">
                  Lampiran Daftar Peredaran Bruto &amp; PPh Final UMKM ({selectedYear})
                </h2>
                <p className="text-xs text-gray-500">
                  Kode Akun Pajak (KAP): <strong>411128</strong> • Kode Jenis Setoran (KJS): <strong>420</strong> (Setor Sendiri maks. tanggal 15 bulan berikutnya)
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const f = exportPp55AnnualCsv(selectedYear, profile, worksheet.rows);
                    showToast(`Lampiran SPT PP 55/2022 diunduh: ${f}`);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-full bg-[#134E3E] px-4 py-2 text-xs font-extrabold text-white"
                >
                  <Download className="h-3.5 w-3.5" /> Export CSV Lampiran SPT
                </button>
                <button
                  type="button"
                  onClick={() =>
                    printTaxWorksheetHtml(selectedYear, profile, worksheet.rows, worksheet, expenses)
                  }
                  className="inline-flex items-center gap-1.5 rounded-full bg-[#E6F4EF] px-4 py-2 text-xs font-extrabold text-[#134E3E]"
                >
                  <Printer className="h-3.5 w-3.5" /> Cetak Kertas Kerja SPT
                </button>
              </div>
            </div>

            <div className="kasmini-card overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-gray-100 bg-[#F4F6F8] text-[11px] font-extrabold uppercase text-gray-500">
                  <tr>
                    <th className="px-3.5 py-3">Masa Pajak</th>
                    <th className="px-3.5 py-3 text-right">Nota</th>
                    <th className="px-3.5 py-3 text-right">Omzet Bruto</th>
                    <th className="px-3.5 py-3 text-right">Akumulasi YTD</th>
                    <th className="px-3.5 py-3 text-right">Bebas OP ≤500Jt</th>
                    <th className="px-3.5 py-3 text-right">DPP PPh 0,5%</th>
                    <th className="px-3.5 py-3 text-right">PPh Terutang</th>
                    <th className="px-3.5 py-3">Status &amp; NTPN</th>
                    {!isReadOnly && <th className="px-3.5 py-3 text-right">Aksi</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {worksheet.rows.map((r) => (
                    <tr key={r.month} className="hover:bg-gray-50">
                      <td className="px-3.5 py-3 font-extrabold text-gray-900">
                        {r.month_label} {selectedYear}
                        <p className="text-[10px] font-normal text-gray-400">JT: {r.due_date_pph}</p>
                      </td>
                      <td className="px-3.5 py-3 text-right font-semibold">{r.tx_count}</td>
                      <td className="px-3.5 py-3 text-right font-bold text-[#134E3E]">{formatRp(r.gross_turnover)}</td>
                      <td className="px-3.5 py-3 text-right text-gray-600">{formatRp(r.cumulative_turnover)}</td>
                      <td className="px-3.5 py-3 text-right text-[#1F7A5A]">{formatRp(r.exempt_portion)}</td>
                      <td className="px-3.5 py-3 text-right font-semibold">{formatRp(r.taxable_turnover)}</td>
                      <td className="px-3.5 py-3 text-right font-extrabold text-amber-700">
                        {formatRp(r.pph_final_due)}
                      </td>
                      <td className="px-3.5 py-3">
                        {r.payment?.status === 'PAID' ? (
                          <div>
                            <span className="inline-flex items-center gap-1 rounded-full bg-green-100 px-2.5 py-0.5 text-[10px] font-extrabold text-green-800">
                              <CheckCircle2 className="h-3 w-3" /> LUNAS
                            </span>
                            <p className="mt-0.5 font-mono text-[10px] text-gray-500">NTPN: {r.payment.ntpn}</p>
                          </div>
                        ) : r.pph_final_due === 0 ? (
                          <span className="rounded-full bg-[#E6F4EF] px-2.5 py-0.5 text-[10px] font-extrabold text-[#134E3E]">
                            {r.gross_turnover === 0 ? 'NIHIL' : 'BEBAS PAJAK'}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-0.5 text-[10px] font-extrabold text-amber-800">
                            <AlertTriangle className="h-3 w-3" /> BELUM SETOR
                          </span>
                        )}
                      </td>
                      {!isReadOnly && (
                        <td className="px-3.5 py-3 text-right">
                          <button
                            type="button"
                            onClick={() => openNtpnModal(r)}
                            className="rounded-lg bg-[#E6F4EF] px-2.5 py-1 text-[11px] font-bold text-[#134E3E] hover:bg-[#134E3E] hover:text-white"
                          >
                            Catat NTPN
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
                <tfoot className="bg-[#E6F4EF]/70 font-extrabold text-[#134E3E]">
                  <tr>
                    <td className="px-3.5 py-3" colSpan={2}>
                      TOTAL TAHUN {selectedYear}
                    </td>
                    <td className="px-3.5 py-3 text-right">{formatRp(worksheet.annual_gross_turnover)}</td>
                    <td className="px-3.5 py-3 text-right">{formatRp(worksheet.annual_gross_turnover)}</td>
                    <td className="px-3.5 py-3 text-right">{formatRp(worksheet.annual_exempt_turnover)}</td>
                    <td className="px-3.5 py-3 text-right">{formatRp(worksheet.annual_taxable_turnover)}</td>
                    <td className="px-3.5 py-3 text-right">{formatRp(worksheet.annual_pph_final_due)}</td>
                    <td className="px-3.5 py-3" colSpan={isReadOnly ? 1 : 2}>
                      Sudah Disetor: {formatRp(worksheet.annual_pph_final_paid)}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
        )}

        {/* ── TAB 3: PPN KELUARAN & MASUKAN (PMK 131/2024 — CORETAX) ───────── */}
        {tab === 'ppn' && (
          <div className="space-y-4">
            <div className="flex items-start gap-2.5 rounded-2xl border border-[#134E3E]/20 bg-[#E6F4EF]/60 p-4 text-xs text-[#134E3E]">
              <Info className="h-4 w-4 shrink-0 mt-0.5" />
              <div>
                <p className="font-extrabold">
                  Skema PPN Barang Umum Non-Mewah — PMK 131/2024 &amp; Coretax DJP
                </p>
                <p className="mt-0.5 text-gray-700">
                  Untuk pedagang eceran PKP, PPN dihitung dengan <strong>DPP Nilai Lain = 11/12 × Harga Jual</strong> dan tarif <strong>12% × DPP Nilai Lain</strong> (tarif efektif tetap <strong>11%</strong>, kode transaksi Coretax <strong>04</strong> — Faktur Digunggung). Kode Billing setor PPN Dalam Negeri: <strong>KAP 411211 / KJS 100</strong>.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="kasmini-card p-4">
                <p className="text-[11px] font-bold text-gray-500">Total PPN Keluaran ({selectedYear})</p>
                <p className="mt-1 text-xl font-black text-[#134E3E]">{formatRp(worksheet.annual_vat_output)}</p>
              </div>
              <div className="kasmini-card p-4">
                <p className="text-[11px] font-bold text-gray-500">Total PPN Masukan Dikreditkan</p>
                <p className="mt-1 text-xl font-black text-[#1F7A5A]">{formatRp(worksheet.annual_vat_input)}</p>
              </div>
              <div className="kasmini-card p-4">
                <p className="text-[11px] font-bold text-gray-500">PPN Kurang / (Lebih) Bayar</p>
                <p
                  className={`mt-1 text-xl font-black ${
                    worksheet.annual_vat_net >= 0 ? 'text-amber-700' : 'text-blue-700'
                  }`}
                >
                  {formatRp(worksheet.annual_vat_net)}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-extrabold text-gray-900">
                Rekap PPN Bulanan ({profile.is_pkp || profile.tax_scheme === 'PKP_UMUM' ? 'Mode PKP Aktif' : 'Mode Non-PKP — Aktifkan PKP di Tab Profil untuk menghitung PPN'})
              </h2>
              <div className="flex gap-2">
                {!isReadOnly && (
                  <button
                    type="button"
                    onClick={() => setAddVatOpen(true)}
                    className="inline-flex items-center gap-1.5 rounded-full bg-[#134E3E] px-4 py-2 text-xs font-bold text-white"
                  >
                    <Plus className="h-3.5 w-3.5" /> Catat Faktur PPN Masukan
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    const f = exportVatCoretaxCsv(selectedYear, profile, worksheet.rows, inputVats);
                    showToast(`Rekap PPN Coretax diunduh: ${f}`);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-full bg-[#E6F4EF] px-4 py-2 text-xs font-extrabold text-[#134E3E]"
                >
                  <Download className="h-3.5 w-3.5" /> Export CSV Coretax
                </button>
              </div>
            </div>

            <div className="kasmini-card overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-gray-100 bg-[#F4F6F8] text-[11px] font-extrabold uppercase text-gray-500">
                  <tr>
                    <th className="px-3.5 py-3">Masa Pajak</th>
                    <th className="px-3.5 py-3 text-right">Omzet (Harga Jual)</th>
                    <th className="px-3.5 py-3 text-right">DPP Nilai Lain (11/12)</th>
                    <th className="px-3.5 py-3 text-right">PPN Keluaran</th>
                    <th className="px-3.5 py-3 text-right">PPN Masukan</th>
                    <th className="px-3.5 py-3 text-right">Kurang/(Lebih) Bayar</th>
                    <th className="px-3.5 py-3">JT SPT Masa</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {worksheet.rows.map((r) => (
                    <tr key={r.month} className="hover:bg-gray-50">
                      <td className="px-3.5 py-2.5 font-bold text-gray-900">{r.month_label}</td>
                      <td className="px-3.5 py-2.5 text-right">{formatRp(r.gross_turnover)}</td>
                      <td className="px-3.5 py-2.5 text-right text-gray-600">{formatRp(r.vat_dpp_nilai_lain)}</td>
                      <td className="px-3.5 py-2.5 text-right font-bold text-[#134E3E]">{formatRp(r.vat_output)}</td>
                      <td className="px-3.5 py-2.5 text-right text-[#1F7A5A]">{formatRp(r.vat_input)}</td>
                      <td className="px-3.5 py-2.5 text-right font-extrabold text-amber-700">{formatRp(r.vat_net_payable)}</td>
                      <td className="px-3.5 py-2.5 text-gray-500">{r.due_date_ppn}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Input VAT Invoices List */}
            <div className="kasmini-card p-4 space-y-3">
              <h3 className="text-xs font-extrabold uppercase text-gray-500">
                Daftar Faktur Pajak Masukan Supplier ({yearInputVats.length})
              </h3>
              {yearInputVats.length === 0 ? (
                <p className="text-xs text-gray-400">
                  Belum ada faktur PPN Masukan yang dicatat pada tahun {selectedYear}.
                </p>
              ) : (
                <div className="divide-y divide-gray-100">
                  {yearInputVats.map((v) => (
                    <div key={v.id} className="flex items-center justify-between py-2.5 text-xs">
                      <div>
                        <p className="font-bold text-gray-900">
                          {v.supplier_name} • <span className="font-mono text-[#134E3E]">{v.invoice_no}</span>
                        </p>
                        <p className="text-[11px] text-gray-500">
                          {v.invoice_date} • NPWP: {v.supplier_npwp || '-'} • DPP {formatRp(v.dpp_amount)}
                        </p>
                      </div>
                      <div className="flex items-center gap-3">
                        <span className="font-extrabold text-[#1F7A5A]">{formatRp(v.vat_amount)}</span>
                        {!isReadOnly && (
                          <button
                            type="button"
                            aria-label="Hapus faktur masukan"
                            onClick={async () => {
                              if (!user) return;
                              await taxApi.deleteInputVat(user, v.id);
                              setInputVats(taxApi.listInputVats());
                              showToast('Faktur PPN Masukan dihapus');
                            }}
                            className="rounded-lg p-1.5 text-[#E5484D] hover:bg-red-50"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* ── TAB 4: LABA RUGI FISKAL & CHECKLIST KEPATUHAN ────────────────── */}
        {tab === 'fiscal' && (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="kasmini-card space-y-3 p-5 text-sm">
              <h2 className="flex items-center gap-2 text-sm font-extrabold text-[#134E3E]">
                <FileCheck2 className="h-4 w-4" /> Rekonsiliasi Laba Rugi Fiskal ({selectedYear})
              </h2>
              <div className="divide-y divide-gray-100 space-y-2">
                <div className="flex justify-between pt-2">
                  <span>Peredaran Usaha (Omzet Bersih)</span>
                  <span className="font-bold">{formatRp(worksheet.annual_gross_turnover)}</span>
                </div>
                <div className="flex justify-between pt-2 text-[#E5484D]">
                  <span>Harga Pokok Penjualan (HPP)</span>
                  <span className="font-bold">({formatRp(fiscalSummary.cogs)})</span>
                </div>
                <div className="flex justify-between pt-2 font-extrabold text-gray-900">
                  <span>Laba Kotor Usaha</span>
                  <span>{formatRp(fiscalSummary.grossProfit)}</span>
                </div>
                <div className="flex justify-between pt-2 text-blue-700">
                  <span>Biaya Resmi Operasional Toko</span>
                  <span className="font-bold">({formatRp(fiscalSummary.deductible)})</span>
                </div>
                <div className="flex justify-between pt-2 text-gray-500">
                  <span>Biaya Pribadi / Non-Usaha</span>
                  <span className="font-semibold">{formatRp(fiscalSummary.nonDeductible)}</span>
                </div>
                <div className="flex justify-between rounded-xl bg-[#E6F4EF] px-3 py-3 font-black text-[#134E3E]">
                  <span>Penghasilan Neto Fiskal (Estimasi Pembukuan)</span>
                  <span>{formatRp(fiscalSummary.fiscalNetProfit)}</span>
                </div>
              </div>
              <p className="text-[11px] text-gray-500">
                *Jika toko menggunakan PPh Final UMKM (PP 55/2022), dasar perhitungan pajak adalah <strong>Omzet Bruto</strong> (Tab 2), namun Laporan Laba Rugi ini tetap berguna untuk pembukuan internal &amp; pengajuan kredit/SPT Badan.
              </p>
            </div>

            <div className="kasmini-card space-y-3 p-5">
              <h2 className="flex items-center gap-2 text-sm font-extrabold text-[#134E3E]">
                <CalendarCheck className="h-4 w-4" /> Jadwal &amp; Panduan Lapor Coretax DJP
              </h2>
              <ul className="space-y-2.5 text-xs text-gray-700">
                <li className="rounded-xl bg-[#F4F6F8] p-3">
                  <p className="font-extrabold text-[#134E3E]">1. Setor PPh Final UMKM — Maks. Tgl 15 Bulan Berikutnya</p>
                  <p className="mt-0.5 text-gray-600">
                    Buat kode billing mandiri di Coretax dengan <strong>KAP 411128 / KJS 420</strong> sebesar 0,5% dari omzet kena pajak bulan lalu, lalu simpan nomor <strong>NTPN</strong> di Tab 2.
                  </p>
                </li>
                <li className="rounded-xl bg-[#F4F6F8] p-3">
                  <p className="font-extrabold text-[#134E3E]">2. SPT Masa PPN (Khusus PKP) — Akhir Bulan Berikutnya</p>
                  <p className="mt-0.5 text-gray-600">
                    Laporkan Faktur Digunggung Pedagang Eceran (kode <strong>04</strong>, DPP Nilai Lain 11/12) &amp; kreditkan PPN Masukan supplier. Setor kurang bayar dengan <strong>KAP 411211 / KJS 100</strong>.
                  </p>
                </li>
                <li className="rounded-xl bg-[#F4F6F8] p-3">
                  <p className="font-extrabold text-[#134E3E]">3. SPT Tahunan Orang Pribadi — Maks. 31 Maret {selectedYear + 1}</p>
                  <p className="mt-0.5 text-gray-600">
                    Unduh <strong>CSV Lampiran SPT PP 55/2022</strong> dari Tab 2 untuk melampirkan rekap omzet 12 bulan &amp; daftar NTPN setor sendiri.
                  </p>
                </li>
                <li className="rounded-xl bg-[#F4F6F8] p-3">
                  <p className="font-extrabold text-[#134E3E]">4. SPT Tahunan Badan (CV/PT) — Maks. 30 April {selectedYear + 1}</p>
                  <p className="mt-0.5 text-gray-600">
                    Lampirkan Laporan Laba Rugi (Menu Laporan → Laba Rugi) &amp; Rekap Omzet 12 bulan.
                  </p>
                </li>
              </ul>
            </div>
          </div>
        )}
      </main>

      {/* Modal: Record Monthly NTPN / Kode Billing */}
      <ModalDialog
        open={!!ntpnModalRow}
        onClose={() => setNtpnModalRow(null)}
        title={`Catat Bukti Setor Pajak — ${ntpnModalRow?.month_label ?? ''} ${selectedYear}`}
      >
        <form onSubmit={handleSaveNtpn} className="space-y-3.5">
          <div className="rounded-xl bg-[#E6F4EF] p-3 text-xs text-[#134E3E]">
            <p className="font-extrabold">
              KAP {profile.tax_scheme === 'PKP_UMUM' ? '411211' : '411128'} / KJS{' '}
              {profile.tax_scheme === 'PKP_UMUM' ? '100' : '420'}
            </p>
            <p>
              Pajak Terutang Masa Ini:{' '}
              <strong>
                {formatRp(
                  profile.tax_scheme === 'PKP_UMUM'
                    ? (ntpnModalRow?.vat_net_payable ?? 0)
                    : (ntpnModalRow?.pph_final_due ?? 0),
                )}
              </strong>
            </p>
          </div>
          <div>
            <label htmlFor="ntpn-billing" className="mb-1 block text-xs font-bold text-gray-700">
              Kode Billing (ID Billing 15 Digit)
            </label>
            <input
              id="ntpn-billing"
              value={billingCode}
              onChange={(e) => setBillingCode(e.target.value)}
              placeholder="Contoh: 029912345678901"
              className="kasmini-input font-mono"
            />
          </div>
          <div>
            <label htmlFor="ntpn-code" className="mb-1 block text-xs font-bold text-gray-700">
              NTPN (Nomor Transaksi Penerimaan Negara — 16 Karakter)
            </label>
            <input
              id="ntpn-code"
              required
              value={ntpnCode}
              onChange={(e) => setNtpnCode(e.target.value)}
              placeholder="Contoh: A1B2C3D4E5F6G7H8"
              className="kasmini-input font-mono uppercase"
            />
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label htmlFor="ntpn-amt" className="mb-1 block text-xs font-bold text-gray-700">
                Jumlah Pajak Disetor
              </label>
              <CurrencyInput
                id="ntpn-amt"
                required
                value={paidAmount}
                onValueChange={(val) => setPaidAmount(String(val))}
                className="kasmini-input font-extrabold text-[#134E3E]"
              />
            </div>
            <div>
              <label htmlFor="ntpn-date" className="mb-1 block text-xs font-bold text-gray-700">
                Tanggal Setor
              </label>
              <input
                id="ntpn-date"
                type="date"
                required
                value={paidDate}
                onChange={(e) => setPaidDate(e.target.value)}
                className="kasmini-input"
              />
            </div>
          </div>
          <div>
            <label htmlFor="ntpn-note" className="mb-1 block text-xs font-bold text-gray-700">
              Catatan Bank / Kanal Bayar
            </label>
            <input
              id="ntpn-note"
              value={paymentNote}
              onChange={(e) => setPaymentNote(e.target.value)}
              placeholder="Contoh: Bayar via BRI / Mandiri / Coretax"
              className="kasmini-input"
            />
          </div>
          <button type="submit" className="w-full rounded-full bg-[#134E3E] py-3 text-sm font-extrabold text-white">
            Simpan Bukti Setor &amp; NTPN
          </button>
        </form>
      </ModalDialog>

      {/* Modal: Add Input VAT Invoice */}
      <ModalDialog
        open={addVatOpen}
        onClose={() => setAddVatOpen(false)}
        title="Catat Faktur Pajak Masukan (Supplier)"
        size="lg"
      >
        <form onSubmit={handleAddInputVat} className="space-y-3">
          <div><label className="mb-1 block text-[11px] font-bold text-gray-600">Nomor Seri Faktur Pajak (NSFP)</label><input
            required
            placeholder="Nomor Seri Faktur Pajak (NSFP)"
            value={vatInvNo}
            onChange={(e) => setVatInvNo(e.target.value)}
            className="kasmini-input font-mono text-xs"
          /></div>
          <div><label className="mb-1 block text-[11px] font-bold text-gray-600">Nama Supplier / Distributor</label><input
            required
            placeholder="Nama Supplier / Distributor"
            value={vatSupplier}
            onChange={(e) => setVatSupplier(e.target.value)}
            className="kasmini-input text-xs"
          /></div>
          <div className="grid grid-cols-2 gap-2.5">
            <div><label className="mb-1 block text-[11px] font-bold text-gray-600">NPWP Supplier</label><input
              placeholder="NPWP Supplier"
              value={vatNpwp}
              onChange={(e) => setVatNpwp(e.target.value)}
              className="kasmini-input font-mono text-xs"
            /></div>
            <div><label className="mb-1 block text-[11px] font-bold text-gray-600">Tanggal Faktur</label><input
              type="date"
              required
              value={vatDate}
              onChange={(e) => setVatDate(e.target.value)}
              className="kasmini-input text-xs"
            /></div>
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label htmlFor="vat-dpp" className="mb-1 block text-[11px] font-bold text-gray-600">
                Nilai Beli Barang (DPP)
              </label>
              <CurrencyInput
                id="vat-dpp"
                required
                allowEmptyZero
                placeholder="Rp. 0"
                value={vatDpp}
                onValueChange={(val) => {
                  setVatDpp(String(val));
                  const autoVat = computePmk131Vat(val, profile.use_pmk131_dpp).vat_amount;
                  setVatAmount(String(autoVat));
                }}
                className="kasmini-input font-bold"
              />
            </div>
            <div>
              <label htmlFor="vat-amt" className="mb-1 block text-[11px] font-bold text-gray-600">
                Nilai PPN di Faktur
              </label>
              <CurrencyInput
                id="vat-amt"
                required
                value={vatAmount}
                onValueChange={(val) => setVatAmount(String(val))}
                className="kasmini-input font-extrabold text-[#1F7A5A]"
              />
            </div>
          </div>
          <label className="inline-flex items-center gap-2 text-xs font-bold text-gray-700 cursor-pointer">
            <input
              type="checkbox"
              checked={vatCreditable}
              onChange={(e) => setVatCreditable(e.target.checked)}
              className="h-4 w-4 rounded accent-[#134E3E]"
            />
            Dapat dikreditkan terhadap PPN Keluaran
          </label>
          <div><label className="mb-1 block text-[11px] font-bold text-gray-600">Catatan (Opsional)</label><input
            placeholder="Catatan (Opsional)"
            value={vatNotes}
            onChange={(e) => setVatNotes(e.target.value)}
            className="kasmini-input text-xs"
          /></div>
          <button type="submit" className="w-full rounded-full bg-[#134E3E] py-3 text-sm font-extrabold text-white">
            Simpan Faktur PPN Masukan
          </button>
        </form>
      </ModalDialog>
    </div>
  );
}
