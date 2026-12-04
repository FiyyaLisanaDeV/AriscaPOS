import {
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  FileCheck,
  ScanSearch,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { PageHeader } from '../../components/PageHeader';
import { enterpriseApi } from '../../services/enterprise/enterpriseApi';
import { usePosStore } from '../../stores/usePosStore';
import type {
  AnomalyFlag,
  ApprovalRequest,
  AuditLogRecord,
  ChainVerificationReport,
  ShiftReconciliation,
} from '../../types/pos';
import {
  formatDateId,
  formatRoleLabel,
  formatRp,
  formatShiftStatusLabel,
  formatTimeId,
} from '../../utils/format';

type TabKey = 'approvals' | 'anomalies' | 'shifts' | 'audit';

function friendlyActionTitle(actionType: string): string {
  switch (actionType) {
    case 'VOID_TRANSACTION':
      return 'Permintaan Pembatalan Nota';
    case 'DISCOUNT_OVERRIDE':
      return 'Permintaan Potongan Harga Besar';
    case 'PRICE_OVERRIDE':
      return 'Permintaan Perubahan Harga Khusus';
    case 'LARGE_STOCK_WASTE':
      return 'Permintaan Hapus Stok Rusak Besar';
    default:
      return actionType;
  }
}

function friendlyApprovalStatus(status: string): string {
  switch (status) {
    case 'APPROVED':
      return 'Disetujui';
    case 'REJECTED':
      return 'Ditolak';
    case 'EXPIRED':
      return 'Kedaluwarsa';
    default:
      return 'Menunggu Keputusan';
  }
}

function friendlyReasonLabel(reasonCode: string | null | undefined): string {
  switch (reasonCode) {
    case 'CUSTOMER_CANCEL':
      return 'Pembeli Membatalkan Pesanan';
    case 'INPUT_ERROR':
      return 'Salah Ketik Barang / Nominal';
    case 'ITEM_UNAVAILABLE':
      return 'Barang Kosong / Rusak';
    case 'DUPLICATE_ORDER':
      return 'Nota Tercatat Ganda';
    case 'SUPPLIER_IN':
      return 'Barang Masuk dari Supplier';
    case 'DAMAGED':
      return 'Barang Rusak / Sobek';
    case 'EXPIRED':
      return 'Barang Kedaluwarsa';
    case 'RETURN_VENDOR':
      return 'Retur ke Supplier';
    case 'OPNAME_SURPLUS':
      return 'Kelebihan Stok Saat Opname';
    case 'OPNAME_MISSING':
      return 'Kekurangan Stok Saat Opname';
    case 'MANUAL_OWNER':
      return 'Diubah Langsung oleh Pemilik';
    case 'AUTO_COSTING':
      return 'Dihitung Otomatis dari Patokan Untung';
    case 'STOCK_CRUD':
      return 'Pengelolaan Daftar Barang';
    default:
      return reasonCode || '-';
  }
}

function friendlyRuleTitle(ruleCode: string): string {
  switch (ruleCode) {
    case 'CASH_DRAWER_SHORTAGE':
      return 'Uang Tunai di Laci Kasir Kurang';
    case 'LATE_SHIFT_VOID_SPIKE':
      return 'Banyak Pembatalan Nota Menjelang Tutup Kasir';
    case 'OFF_PEAK_DISCOUNT_ABUSE':
      return 'Potongan Harga Besar di Jam Sepi';
    case 'SWEETHEARTING_CART_ABORT':
      return 'Pembatalan Keranjang Belanja Berulang';
    default:
      return 'Aktivitas Tidak Biasa Terdeteksi';
  }
}

function friendlySeverityLabel(severity: AnomalyFlag['severity']): string {
  switch (severity) {
    case 'CRITICAL':
      return 'Sangat Penting';
    case 'HIGH':
      return 'Penting';
    case 'MEDIUM':
      return 'Perlu Dicek';
    default:
      return 'Info';
  }
}

function renderEvidencePoints(evidenceJson: string): string[] {
  try {
    const parsed = JSON.parse(evidenceJson) as Record<string, unknown>;
    const lines: string[] = [];
    for (const [k, v] of Object.entries(parsed)) {
      if (v === null || v === undefined) continue;
      if (typeof v === 'number' && /cash|amount|discrepancy|discount|total|price|rp/i.test(k)) {
        const label = k
          .replace(/_/g, ' ')
          .replace(/discrepancy amount/i, 'Selisih Uang')
          .replace(/expected system cash/i, 'Seharusnya di Nota')
          .replace(/actual physical cash/i, 'Uang Tunai Dihitung')
          .replace(/opening cash/i, 'Modal Awal Laci')
          .replace(/discount/i, 'Potongan Harga');
        lines.push(`${label}: ${formatRp(v)}`);
      } else if (typeof v === 'string' || typeof v === 'number') {
        const label = k
          .replace(/_/g, ' ')
          .replace(/cashier name/i, 'Kasir')
          .replace(/void count/i, 'Jumlah Batal Nota');
        lines.push(`${label}: ${v}`);
      }
    }
    return lines;
  } catch {
    return [];
  }
}

function friendlyAuditAction(action: string): string {
  switch (action) {
    case 'SHIFT_OPENED':
      return 'Buka Laci Kasir (Mulai Jualan)';
    case 'SHIFT_CLOSED':
    case 'BLIND_SHIFT_CLOSED':
      return 'Tutup Laci Kasir & Setor Uang';
    case 'CHECKOUT_HELD_DISCOUNT_LIMIT':
      return 'Potongan Harga Besar Menunggu Izin Pemilik';
    case 'VOID_REQUESTED':
      return 'Permintaan Pembatalan Nota';
    case 'APPROVAL_GRANTED_PIN':
    case 'APPROVAL_GRANTED_LOCAL_PIN':
      return 'Disetujui Langsung dengan PIN Pemilik';
    case 'APPROVAL_RESOLVED_REMOTE':
    case 'APPROVAL_GRANTED_REMOTE':
      return 'Disetujui Jarak Jauh oleh Pemilik';
    case 'APPROVAL_REJECTED_REMOTE':
      return 'Ditolak Jarak Jauh oleh Pemilik';
    case 'TRANSACTION_VOIDED':
      return 'Nota Transaksi Dibatalkan';
    case 'PRODUCT_CREATED':
      return 'Barang Baru Ditambahkan';
    case 'PRODUCT_UPDATED':
      return 'Data Barang Diperbarui';
    case 'OWNER_PRICING_UPDATED':
      return 'Harga Modal / Harga Jual Diperbarui';
    case 'BULK_REPRICE_EXECUTED':
    case 'COSTING_BULK_REPRICE':
      return 'Penyesuaian Harga Seluruh Barang';
    case 'COSTING_RULE_UPSERTED':
      return 'Patokan Untung Otomatis Disimpan';
    case 'STOCK_OPNAME_FINALIZED':
      return 'Stock Opname Selesai Disimpan';
    default:
      if (action.startsWith('STOCK_')) return 'Perubahan Jumlah Stok Barang';
      return action.replace(/_/g, ' ');
  }
}

function friendlyModuleLabel(mod: string): string {
  switch (mod) {
    case 'ALL':
      return 'Semua Aktivitas';
    case 'AUTH':
      return 'Akses Masuk';
    case 'SALES':
      return 'Kasir & Nota';
    case 'STOCK':
      return 'Barang & Stok';
    case 'FINANCE':
      return 'Keuangan & Pajak';
    case 'OWNER':
      return 'Pengaturan Pemilik';
    default:
      return mod;
  }
}

export function FraudAuditPage() {
  const { user, showToast } = usePosStore();
  const isOwner = user?.role === 'OWNER';

  const [tab, setTab] = useState<TabKey>(isOwner ? 'approvals' : 'shifts');
  const [approvals, setApprovals] = useState<ApprovalRequest[]>([]);
  const [anomalies, setAnomalies] = useState<AnomalyFlag[]>([]);
  const [shifts, setShifts] = useState<ShiftReconciliation[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogRecord[]>([]);
  const [moduleFilter, setModuleFilter] = useState('ALL');
  const [chainReport, setChainReport] = useState<ChainVerificationReport | null>(null);

  const load = useCallback(async () => {
    const [a, an, sh, lg] = await Promise.all([
      enterpriseApi.listApprovals(),
      enterpriseApi.listAnomalies(),
      enterpriseApi.listShiftReconciliations(),
      enterpriseApi.listAuditLogs(moduleFilter),
    ]);
    setApprovals(a);
    setAnomalies(an);
    setShifts(sh);
    setAuditLogs(lg);
  }, [moduleFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleVerifyChain = async () => {
    const res = await enterpriseApi.verifyAuditChain();
    setChainReport(res);
    showToast(
      res.is_valid
        ? `Semua ${res.total_records} catatan aktivitas toko aman dan asli.`
        : 'Peringatan: Ditemukan ketidaksesuaian pada catatan aktivitas!',
      res.is_valid ? 'success' : 'error',
    );
  };

  const handleRunScan = async () => {
    if (!user) return;
    const found = await enterpriseApi.runAnomalyScan(user);
    setAnomalies(found);
    const activeCount = found.filter((f) => f.status === 'OPEN').length;
    showToast(
      activeCount > 0
        ? `Pemeriksaan selesai: ada ${activeCount} transaksi yang perlu Anda periksa.`
        : 'Pemeriksaan selesai: seluruh transaksi kasir tampak wajar & aman.',
    );
  };

  const pendingCount = approvals.filter((a) => a.status === 'PENDING').length;
  const openAnomalyCount = anomalies.filter((a) => a.status === 'OPEN').length;

  return (
    <div className="flex min-h-dvh flex-col pb-16">
      <PageHeader
        title={isOwner ? 'Pengawasan & Persetujuan Toko' : 'Rekap Setoran Kasir'}
        bottomSlot={
          <div className="flex gap-2 overflow-x-auto pb-1">
            {isOwner && (
              <button
                type="button"
                onClick={() => setTab('approvals')}
                className={`flex shrink-0 items-center gap-1.5 rounded-full px-4 py-2 text-xs font-bold ${
                  tab === 'approvals' ? 'bg-white text-[#134E3E]' : 'text-white/90 hover:bg-white/10'
                }`}
              >
                <ClipboardCheck className="h-3.5 w-3.5" />
                <span>Izin Kasir ({pendingCount})</span>
              </button>
            )}
            {isOwner && (
              <button
                type="button"
                onClick={() => setTab('anomalies')}
                className={`flex shrink-0 items-center gap-1.5 rounded-full px-4 py-2 text-xs font-bold ${
                  tab === 'anomalies' ? 'bg-white text-[#134E3E]' : 'text-white/90 hover:bg-white/10'
                }`}
              >
                <AlertTriangle className="h-3.5 w-3.5" />
                <span>Peringatan ({openAnomalyCount})</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setTab('shifts')}
              className={`flex shrink-0 items-center gap-1.5 rounded-full px-4 py-2 text-xs font-bold ${
                tab === 'shifts' ? 'bg-white text-[#134E3E]' : 'text-white/90 hover:bg-white/10'
              }`}
            >
              <Clock className="h-3.5 w-3.5" />
              <span>Setoran Kasir</span>
            </button>
            {isOwner && (
              <button
                type="button"
                onClick={() => setTab('audit')}
                className={`flex shrink-0 items-center gap-1.5 rounded-full px-4 py-2 text-xs font-bold ${
                  tab === 'audit' ? 'bg-white text-[#134E3E]' : 'text-white/90 hover:bg-white/10'
                }`}
              >
                <FileCheck className="h-3.5 w-3.5" />
                <span>Catatan Aktivitas ({auditLogs.length})</span>
              </button>
            )}
          </div>
        }
      />

      <main className="mx-auto w-full max-w-5xl space-y-4 p-4">
        {/* TAB 1: PERSETUJUAN IZIN KASIR */}
        {tab === 'approvals' && isOwner && (
          <section className="space-y-3">
            <div className="kasmini-card bg-[#E6F4EF]/60 px-4 py-3 text-xs text-[#134E3E]">
              Setiap kali kasir ingin memberikan <strong>potongan harga besar (&gt; 5%)</strong> atau <strong>membatalkan nota</strong> tanpa PIN langsung, permintaannya muncul di sini untuk Anda setujui atau tolak.
            </div>

            {approvals.length === 0 ? (
              <div className="kasmini-card p-10 text-center text-gray-500">
                <ShieldCheck className="mx-auto mb-2 h-12 w-12 text-[#1F7A5A]/50" />
                <p className="font-bold text-gray-800">Tidak ada permintaan izin dari kasir saat ini.</p>
                <p className="text-xs">Semua transaksi berjalan normal sesuai batas potongan harga toko.</p>
              </div>
            ) : (
              approvals.map((req) => (
                <div key={req.id} className="kasmini-card space-y-3 border-l-4 border-amber-400 p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded-full bg-[#134E3E] px-3 py-0.5 text-[11px] font-extrabold text-white">
                          {friendlyActionTitle(req.action_type)}
                        </span>
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-[11px] font-extrabold ${
                            req.status === 'APPROVED'
                              ? 'bg-emerald-100 text-emerald-800'
                              : req.status === 'REJECTED'
                                ? 'bg-red-100 text-red-700'
                                : 'bg-amber-100 text-amber-800'
                          }`}
                        >
                          {friendlyApprovalStatus(req.status)}
                        </span>
                      </div>
                      <p className="text-sm font-extrabold text-gray-900">
                        Diajukan oleh: {req.requester_name} • {friendlyReasonLabel(req.reason_code)}
                      </p>
                      <p className="text-xs text-gray-700">{req.reason_note}</p>
                      <p className="text-[11px] text-gray-400">
                        Waktu: {formatDateId(req.requested_at)} pukul {formatTimeId(req.requested_at)}
                      </p>
                    </div>
                  </div>
                  {req.status === 'PENDING' && (
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={async () => {
                          if (!user) return;
                          await enterpriseApi.resolveApprovalRemote(
                            user,
                            req.id,
                            true,
                            'Disetujui oleh Pemilik Toko',
                          );
                          showToast('Permintaan kasir telah disetujui');
                          void load();
                        }}
                        className="flex items-center gap-1.5 rounded-full bg-[#1F7A5A] px-4 py-2 text-xs font-bold text-white"
                      >
                        <CheckCircle2 className="h-4 w-4" /> Izinkan
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          if (!user) return;
                          await enterpriseApi.resolveApprovalRemote(
                            user,
                            req.id,
                            false,
                            'Ditolak oleh Pemilik Toko',
                          );
                          showToast('Permintaan kasir ditolak', 'info');
                          void load();
                        }}
                        className="flex items-center gap-1.5 rounded-full bg-[#E5484D] px-4 py-2 text-xs font-bold text-white"
                      >
                        <XCircle className="h-4 w-4" /> Tolak
                      </button>
                    </div>
                  )}
                </div>
              ))
            )}
          </section>
        )}

        {/* TAB 2: PERINGATAN TRANSAKSI MENCURIGAKAN (TANPA KODE JSON MENTAH!) */}
        {tab === 'anomalies' && isOwner && (
          <section className="space-y-3">
            <div className="kasmini-card flex flex-wrap items-center justify-between gap-2 p-4">
              <div className="space-y-0.5">
                <p className="text-sm font-extrabold text-gray-900">Deteksi Transaksi &amp; Kas Tidak Wajar</p>
                <p className="text-xs text-gray-500">
                  Membantu pemilik toko menemukan selisih uang laci, diskon berlebihan, atau pembatalan nota berulang.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleRunScan()}
                className="inline-flex items-center gap-2 rounded-full bg-[#134E3E] px-4 py-2.5 text-xs font-bold text-white shadow"
              >
                <ScanSearch className="h-4 w-4" /> Periksa Sekarang
              </button>
            </div>

            {anomalies.length === 0 ? (
              <div className="kasmini-card p-10 text-center text-gray-500">
                <ShieldCheck className="mx-auto mb-2 h-12 w-12 text-[#1F7A5A]/50" />
                <p className="font-bold text-gray-800">Tidak ada peringatan transaksi mencurigakan.</p>
                <p className="text-xs">Uang laci kasir dan transaksi penjualan tercatat wajar.</p>
              </div>
            ) : (
              anomalies.map((flag) => {
                const points = renderEvidencePoints(flag.evidence_json);
                return (
                  <div key={flag.id} className="kasmini-card space-y-2.5 border-l-4 border-[#E5484D] p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="rounded-full bg-[#E5484D] px-2.5 py-0.5 text-[10px] font-black text-white">
                          {friendlySeverityLabel(flag.severity)}
                        </span>
                        <span className="text-sm font-extrabold text-gray-900">
                          {friendlyRuleTitle(flag.rule_code)}
                        </span>
                      </div>
                      <span className="rounded-full bg-gray-100 px-2.5 py-0.5 text-[11px] font-bold text-gray-700">
                        {flag.status === 'OPEN'
                          ? 'Belum Dicek'
                          : flag.status === 'CONFIRMED_FRAUD'
                            ? 'Ditandai Bermasalah'
                            : 'Sudah Dicek (Aman)'}
                      </span>
                    </div>

                    <p className="text-xs font-semibold text-gray-700">{flag.summary}</p>

                    {points.length > 0 && (
                      <div className="flex flex-wrap gap-2 rounded-xl bg-[#F4F6F8] p-3 text-xs">
                        {points.map((pt, idx) => (
                          <span
                            key={idx}
                            className="rounded-lg bg-white px-2.5 py-1 font-bold text-gray-800 shadow-2xs"
                          >
                            {pt}
                          </span>
                        ))}
                      </div>
                    )}

                    <p className="text-[11px] text-gray-400">
                      Terdeteksi pada {formatDateId(flag.detected_at)} pukul {formatTimeId(flag.detected_at)}
                    </p>

                    {flag.status === 'OPEN' && (
                      <div className="flex gap-2 pt-1">
                        <button
                          type="button"
                          onClick={async () => {
                            if (!user) return;
                            await enterpriseApi.resolveAnomaly(user, flag.id, 'CONFIRMED_FRAUD');
                            showToast('Peringatan ditandai bermasalah untuk ditindaklanjuti', 'error');
                            void load();
                          }}
                          className="rounded-full bg-[#E5484D] px-4 py-1.5 text-xs font-bold text-white"
                        >
                          Tandai Bermasalah
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            if (!user) return;
                            await enterpriseApi.resolveAnomaly(user, flag.id, 'DISMISSED');
                            showToast('Peringatan ditandai sudah dicek & aman');
                            void load();
                          }}
                          className="rounded-full bg-gray-200 px-4 py-1.5 text-xs font-bold text-gray-700"
                        >
                          Sudah Dicek (Aman)
                        </button>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </section>
        )}

        {/* TAB 3: REKAP SETORAN KASIR (BUKA / TUTUP KAS) */}
        {tab === 'shifts' && (
          <section className="space-y-3">
            {shifts.length === 0 ? (
              <div className="kasmini-card p-10 text-center text-gray-500">
                <Clock className="mx-auto mb-2 h-10 w-10 opacity-40" />
                <p className="font-bold text-gray-800">Belum ada catatan setoran kasir.</p>
                <p className="text-xs">
                  Saat kasir menekan tombol Buka Kasir &amp; Tutup Kasir, rincian uang laci akan tampil di sini.
                </p>
              </div>
            ) : (
              shifts.map((sh) => (
                <div key={sh.id} className="kasmini-card space-y-2.5 p-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="font-extrabold text-gray-900">{sh.cashier_name}</p>
                      <p className="text-xs text-gray-500">
                        Mulai Buka: {formatDateId(sh.opened_at)} pukul {formatTimeId(sh.opened_at)}
                      </p>
                    </div>
                    <span
                      className={`rounded-full px-3 py-1 text-xs font-extrabold ${
                        sh.discrepancy_status === 'SHORTAGE'
                          ? 'bg-red-100 text-[#E5484D]'
                          : sh.discrepancy_status === 'BALANCED'
                            ? 'bg-emerald-100 text-[#1F7A5A]'
                            : sh.discrepancy_status === 'OVERAGE'
                              ? 'bg-amber-100 text-amber-800'
                              : 'bg-blue-100 text-blue-700'
                      }`}
                    >
                      {formatShiftStatusLabel(sh.discrepancy_status)}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2.5 rounded-xl bg-[#F4F6F8] p-3 text-xs sm:grid-cols-4">
                    <div>
                      <span className="text-gray-500">Modal Awal Laci</span>
                      <p className="font-bold text-gray-900">{formatRp(sh.opening_cash)}</p>
                    </div>
                    <div>
                      <span className="text-gray-500">Uang Tunai Dihitung</span>
                      <p className="font-bold text-gray-900">
                        {sh.actual_physical_cash !== null ? formatRp(sh.actual_physical_cash) : '-'}
                      </p>
                    </div>
                    <div>
                      <span className="text-gray-500">Seharusnya Menurut Nota</span>
                      <p className="font-bold text-gray-900">
                        {sh.expected_system_cash !== null ? formatRp(sh.expected_system_cash) : '-'}
                      </p>
                    </div>
                    <div>
                      <span className="text-gray-500">Selisih Kas</span>
                      <p
                        className={`font-extrabold ${
                          (sh.discrepancy_amount ?? 0) < 0 ? 'text-[#E5484D]' : 'text-[#1F7A5A]'
                        }`}
                      >
                        {sh.discrepancy_amount !== null ? formatRp(sh.discrepancy_amount) : 'Masih Buka'}
                      </p>
                    </div>
                  </div>
                  {sh.closing_notes && (
                    <p className="text-xs text-gray-600">Catatan kasir: {sh.closing_notes}</p>
                  )}
                </div>
              ))
            )}
          </section>
        )}

        {/* TAB 4: CATATAN AKTIVITAS TOKO */}
        {tab === 'audit' && isOwner && (
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex gap-1.5 overflow-x-auto">
                {(['ALL', 'SALES', 'STOCK', 'FINANCE', 'OWNER', 'AUTH'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setModuleFilter(m)}
                    className={`shrink-0 rounded-full px-3.5 py-1.5 text-xs font-bold ${
                      moduleFilter === m ? 'bg-[#134E3E] text-white' : 'bg-white text-gray-600'
                    }`}
                  >
                    {friendlyModuleLabel(m)}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => void handleVerifyChain()}
                className="inline-flex items-center gap-1.5 rounded-full bg-[#134E3E] px-4 py-2 text-xs font-extrabold text-white shadow"
              >
                <ShieldCheck className="h-4 w-4 text-[#5CC98D]" /> Cek Keaslian Catatan
              </button>
            </div>

            {chainReport && (
              <div
                className={`flex items-center gap-3 rounded-2xl p-4 text-xs font-bold ${
                  chainReport.is_valid
                    ? 'border border-emerald-200 bg-emerald-50 text-[#134E3E]'
                    : 'border border-red-200 bg-red-50 text-[#E5484D]'
                }`}
              >
                {chainReport.is_valid ? (
                  <ShieldCheck className="h-6 w-6 shrink-0 text-[#1F7A5A]" />
                ) : (
                  <ShieldAlert className="h-6 w-6 shrink-0 text-[#E5484D]" />
                )}
                <span>
                  {chainReport.is_valid
                    ? `Aman! Seluruh ${chainReport.total_records} catatan aktivitas toko asli, terkunci, dan belum pernah dihapus atau dimanipulasi.`
                    : chainReport.message}
                </span>
              </div>
            )}

            <div className="space-y-2">
              {auditLogs.map((log) => (
                <div key={log.id} className="kasmini-card space-y-1 p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-full bg-[#E6F4EF] px-2.5 py-0.5 text-[10px] font-extrabold text-[#134E3E]">
                        {friendlyModuleLabel(log.module)}
                      </span>
                      <span className="text-xs font-extrabold text-gray-900">
                        {friendlyAuditAction(log.action)}
                      </span>
                    </div>
                    <span className="text-[11px] text-gray-500">
                      {formatRoleLabel(log.user_role)} • {formatDateId(log.timestamp)} {formatTimeId(log.timestamp)}
                    </span>
                  </div>
                  {log.reason_code && (
                    <p className="text-xs text-gray-600">
                      Keterangan: <strong>{friendlyReasonLabel(log.reason_code)}</strong>
                    </p>
                  )}
                </div>
              ))}
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
