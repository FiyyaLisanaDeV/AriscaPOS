import {
  ArrowRight,
  BarChart3,
  BookOpenCheck,
  Boxes,
  Calculator,
  CheckCircle2,
  Percent,
  ShieldCheck,
  ShoppingCart,
  Store,
  Users,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { enterpriseApi } from '../services/enterprise/enterpriseApi';
import { posApi } from '../services/transport';
import { usePosStore } from '../stores/usePosStore';
import { formatRoleLabel } from '../utils/format';
import { ModalDialog } from './ModalDialog';

export const ONBOARDING_DISMISSED_KEY = 'kasmini_onboarding_done_v1';

export function OnboardingModal() {
  const { user, dashboard, onboardingOpen, setOnboardingOpen, refreshDashboard, showToast } =
    usePosStore();
  const navigate = useNavigate();

  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [storeName, setStoreName] = useState('ARISCA PLASTIK');
  const [storeAddress, setStoreAddress] = useState('');
  const [storePhone, setStorePhone] = useState('');
  const [receiptHeader, setReceiptHeader] = useState('');

  const [defaultMarkupPct, setDefaultMarkupPct] = useState<number>(15);
  const [isPkp, setIsPkp] = useState<boolean>(false);
  const [savingStep, setSavingStep] = useState(false);

  useEffect(() => {
    if (dashboard?.store) {
      setStoreName(dashboard.store.name);
      setStoreAddress(dashboard.store.address);
      setStorePhone(dashboard.store.phone);
      setReceiptHeader(dashboard.store.receipt_header);
      setIsPkp((dashboard.store.tax_rate_bps ?? 0) > 0);
    }
  }, [dashboard, onboardingOpen]);

  if (!user) return null;

  const isOwner = user.role === 'OWNER';

  const markOnboardingDone = () => {
    try {
      window.localStorage.setItem(ONBOARDING_DISMISSED_KEY, 'true');
    } catch {
      // ignore
    }
    setOnboardingOpen(false);
  };

  const handleSaveStoreStep = async () => {
    if (!dashboard) {
      setStep(2);
      return;
    }
    setSavingStep(true);
    try {
      await posApi.updateStore({
        name: storeName.trim() || 'ARISCA PLASTIK',
        address: storeAddress.trim(),
        phone: storePhone.trim(),
        receipt_header: receiptHeader.trim(),
        receipt_footer: dashboard.store.receipt_footer,
        tax_rate_bps: dashboard.store.tax_rate_bps,
        allow_neg_stock: dashboard.store.allow_neg_stock,
      });
      await refreshDashboard();
      showToast('Identitas toko disimpan');
      setStep(2);
    } finally {
      setSavingStep(false);
    }
  };

  const handleSaveProfitAndTaxStep = async () => {
    if (!dashboard) {
      setStep(3);
      return;
    }
    setSavingStep(true);
    try {
      await posApi.updateStore({
        name: dashboard.store.name,
        address: dashboard.store.address,
        phone: dashboard.store.phone,
        receipt_header: dashboard.store.receipt_header,
        receipt_footer: dashboard.store.receipt_footer,
        tax_rate_bps: isPkp ? 1100 : 0,
        allow_neg_stock: dashboard.store.allow_neg_stock,
      });

      const rules = await enterpriseApi.listCostingRules();
      const existingGlobal = rules.find((r) => r.scope_type === 'GLOBAL' && (r.min_qty ?? 1) === 1);
      await enterpriseApi.upsertCostingRule(user, {
        id: existingGlobal?.id ?? null,
        name: `Patokan Umum Toko (+${defaultMarkupPct}%)`,
        scope_type: 'GLOBAL',
        category_id: null,
        unit_name: null,
        product_id: null,
        variant_name: null,
        min_qty: 1,
        pricing_model: 'PERCENTAGE_MARKUP',
        value_num: Math.round(defaultMarkupPct * 100),
        min_margin_floor_bps: 0,
        rounding_step_rp: 100,
        priority: 100,
        is_active: true,
      });

      await refreshDashboard();
      showToast(`Patokan untung +${defaultMarkupPct}% & aturan pajak disimpan`);
      setStep(3);
    } finally {
      setSavingStep(false);
    }
  };

  /* ── PANDUAN SINGKAT KHUSUS KARYAWAN (KASIR / STAF GUDANG / BAGIAN KEUANGAN) ── */
  if (!isOwner) {
    const roleGuides =
      user.role === 'KASIR'
        ? [
            {
              title: '1. Buka Kasir & Isi Uang Modal Laci',
              desc: 'Sebelum melayani pembeli pertama, klik tombol "Buka Kasir" lalu ketik jumlah uang kembalian modal awal yang ada di laci.',
            },
            {
              title: '2. Cari Barang / Kode Barang / Scan Barcode',
              desc: 'Ketik nama barang, kode singkat (contoh: BRG-001), atau arahkan alat scan barcode. Tekan Enter untuk langsung memasukkan ke Keranjang di atas.',
            },
            {
              title: '3. Terima Pembayaran & Cetak Struk',
              desc: 'Klik "Bayar Sekarang", ketik nominal uang pembeli (otomatis berformat Rp. 1,000,000), lalu cetak struk atau kirim ke WhatsApp pembeli.',
            },
            {
              title: '4. Tutup Kasir Saat Selesai Jaga',
              desc: 'Klik "Tutup Kasir", hitung semua uang tunai yang ada di laci, lalu simpan sebagai bukti setoran kasir.',
            },
          ]
        : user.role === 'ADMIN_STOK'
          ? [
              {
                title: '1. Tambah Barang Baru di Gudang',
                desc: 'Klik "+ Barang Baru" pada halaman Manajemen Stok untuk mendaftarkan nama barang, kode barang, satuan, barcode, dan stok awal.',
              },
              {
                title: '2. Catat Barang Masuk / Barang Rusak',
                desc: 'Ketik jumlah di kolom samping nama barang lalu klik "+ Masuk" saat barang datang, atau "-" jika ada barang rusak/sobek.',
              },
              {
                title: '3. Hitung Fisik (Stock Opname Jujur)',
                desc: 'Buka tab "Hitung Fisik (Stock Opname)", hitung langsung jumlah barang nyata di rak tanpa melihat angka sistem, lalu klik Simpan.',
              },
            ]
          : [
              {
                title: '1. Pantau Laporan Penjualan & Laba Rugi',
                desc: 'Buka menu "Laporan Usaha" untuk memeriksa grafik omzet, laba bersih, barang terlaris, piutang pembeli, dan biaya pengeluaran.',
              },
              {
                title: '2. Periksa Setoran Kasir & Riwayat Nota',
                desc: 'Buka menu "Setoran Kasir" dan "Riwayat Nota" untuk mencocokkan uang setoran laci kasir dengan catatan penjualan.',
              },
              {
                title: '3. Siapkan Laporan Pajak Toko',
                desc: 'Buka menu "Pajak Toko" untuk mengunduh rekap omzet bulanan UMKM 0,5% atau rekap PPN siap lapor.',
              },
            ];

    return (
      <ModalDialog
        open={onboardingOpen}
        onClose={() => setOnboardingOpen(false)}
        title={`Panduan Tugas — ${formatRoleLabel(user.role)}`}
        size="md"
      >
        <div className="space-y-3">
          <div className="flex items-center gap-2 rounded-2xl bg-[#E6F4EF] p-3 text-xs font-semibold text-[#134E3E]">
            <BookOpenCheck className="h-5 w-5 shrink-0" />
            <span>Berikut panduan langkah kerja harian sesuai peran akun Anda di toko:</span>
          </div>
          {roleGuides.map((g, i) => (
            <div key={i} className="rounded-xl border border-gray-100 bg-[#F9FAFB] p-3.5 space-y-1">
              <p className="text-xs font-extrabold text-[#134E3E]">{g.title}</p>
              <p className="text-xs text-gray-600 leading-relaxed">{g.desc}</p>
            </div>
          ))}
          <button
            type="button"
            onClick={markOnboardingDone}
            className="w-full rounded-full bg-[#134E3E] py-3 text-sm font-extrabold text-white"
          >
            Mengerti, Mulai Bekerja
          </button>
        </div>
      </ModalDialog>
    );
  }

  /* ── WIZARD PERSIAPAN AWAL & PANDUAN ALUR BISNIS UNTUK PEMILIK TOKO (4 LANGKAH) ── */
  return (
    <ModalDialog
      open={onboardingOpen}
      onClose={() => setOnboardingOpen(false)}
      title="Panduan & Persiapan Toko"
      size="lg"
    >
      <div className="space-y-4">
        {/* Indikator 4 Langkah */}
        <div className="grid grid-cols-4 gap-1.5">
          {(
            [
              [1, '1. Profil Toko'],
              [2, '2. Untung & Pajak'],
              [3, '3. Akun Staf'],
              [4, '4. Alur Jualan'],
            ] as const
          ).map(([num, lbl]) => (
            <button
              key={num}
              type="button"
              onClick={() => setStep(num)}
              className={`rounded-xl py-2 text-[11px] font-extrabold transition ${
                step === num
                  ? 'bg-[#134E3E] text-white shadow-xs'
                  : step > num
                    ? 'bg-[#E6F4EF] text-[#134E3E]'
                    : 'bg-gray-100 text-gray-500'
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>

        {/* LANGKAH 1: IDENTITAS TOKO & STRUK */}
        {step === 1 && (
          <div className="space-y-3">
            <div className="flex items-start gap-2.5 rounded-2xl bg-[#E6F4EF] p-3 text-xs text-[#134E3E]">
              <Store className="mt-0.5 h-5 w-5 shrink-0" />
              <div>
                <p className="font-extrabold">Selamat datang di Arisca POS!</p>
                <p className="mt-0.5">
                  Pastikan nama, alamat, dan nomor telepon toko sudah sesuai agar langsung tercetak rapi pada struk belanja pembeli.
                </p>
              </div>
            </div>

            <div>
              <label htmlFor="ob-name" className="mb-1 block text-xs font-bold text-gray-700">
                Nama Toko / Usaha
              </label>
              <input
                id="ob-name"
                value={storeName}
                onChange={(e) => setStoreName(e.target.value)}
                className="kasmini-input font-bold"
              />
            </div>
            <div>
              <label htmlFor="ob-addr" className="mb-1 block text-xs font-bold text-gray-700">
                Alamat Toko
              </label>
              <input
                id="ob-addr"
                value={storeAddress}
                onChange={(e) => setStoreAddress(e.target.value)}
                placeholder="Contoh: Jl. Bunggasi, Anduonohu Kendari"
                className="kasmini-input text-xs"
              />
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div>
                <label htmlFor="ob-phone" className="mb-1 block text-xs font-bold text-gray-700">
                  No. HP / WhatsApp Toko
                </label>
                <input
                  id="ob-phone"
                  value={storePhone}
                  onChange={(e) => setStorePhone(e.target.value)}
                  className="kasmini-input text-xs"
                />
              </div>
              <div>
                <label htmlFor="ob-header" className="mb-1 block text-xs font-bold text-gray-700">
                  Keterangan di Atas Struk
                </label>
                <input
                  id="ob-header"
                  value={receiptHeader}
                  onChange={(e) => setReceiptHeader(e.target.value)}
                  placeholder="Grosir & Eceran Kemasan"
                  className="kasmini-input text-xs"
                />
              </div>
            </div>

            <div className="flex items-center justify-between pt-2">
              <button
                type="button"
                onClick={markOnboardingDone}
                className="text-xs font-bold text-gray-500 hover:underline"
              >
                Lewati Panduan
              </button>
              <button
                type="button"
                disabled={savingStep}
                onClick={() => void handleSaveStoreStep()}
                className="inline-flex items-center gap-1.5 rounded-full bg-[#134E3E] px-5 py-2.5 text-xs font-extrabold text-white"
              >
                <span>Simpan &amp; Lanjut</span>
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}

        {/* LANGKAH 2: PATOKAN UNTUNG & PAJAK SEDERHANA */}
        {step === 2 && (
          <div className="space-y-3.5">
            <div className="flex items-start gap-2.5 rounded-2xl bg-[#E6F4EF] p-3 text-xs text-[#134E3E]">
              <Percent className="mt-0.5 h-5 w-5 shrink-0" />
              <p>
                Pilih patokan untung standar agar saat Anda mengisi <strong>Harga Modal</strong>, aplikasi langsung membantu menyarankan <strong>Harga Jual</strong>. (Anda tetap bebas mengubah harga tiap barang kapan saja).
              </p>
            </div>

            <div>
              <p className="mb-1.5 text-xs font-bold text-gray-700">
                Patokan Keuntungan Umum dari Harga Modal
              </p>
              <div className="grid grid-cols-4 gap-2">
                {[10, 15, 20, 25].map((pct) => (
                  <button
                    key={pct}
                    type="button"
                    onClick={() => setDefaultMarkupPct(pct)}
                    className={`rounded-xl border py-2.5 text-xs font-extrabold transition ${
                      defaultMarkupPct === pct
                        ? 'border-[#134E3E] bg-[#134E3E] text-white'
                        : 'border-gray-200 bg-white text-gray-700'
                    }`}
                  >
                    +{pct}%
                  </button>
                ))}
              </div>
            </div>

            <div>
              <p className="mb-1.5 text-xs font-bold text-gray-700">Jenis Pajak di Struk Kasir</p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => setIsPkp(false)}
                  className={`rounded-xl border p-3 text-left text-xs transition ${
                    !isPkp ? 'border-[#134E3E] bg-[#E6F4EF]/60' : 'border-gray-200 bg-white'
                  }`}
                >
                  <p className="font-extrabold text-gray-900">Toko UMKM Biasa (Tanpa PPN di Struk)</p>
                  <p className="mt-0.5 text-[11px] text-gray-600">
                    Harga barang di kasir tidak ditambah PPN (0%). Cocok untuk mayoritas toko grosir/eceran UMKM.
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => setIsPkp(true)}
                  className={`rounded-xl border p-3 text-left text-xs transition ${
                    isPkp ? 'border-[#134E3E] bg-[#E6F4EF]/60' : 'border-gray-200 bg-white'
                  }`}
                >
                  <p className="font-extrabold text-gray-900">Pengusaha Kena Pajak (PKP)</p>
                  <p className="mt-0.5 text-[11px] text-gray-600">
                    Menambahkan PPN otomatis pada struk belanja kasir.
                  </p>
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between pt-2">
              <button
                type="button"
                onClick={() => setStep(1)}
                className="text-xs font-bold text-gray-500 hover:underline"
              >
                &larr; Kembali
              </button>
              <button
                type="button"
                disabled={savingStep}
                onClick={() => void handleSaveProfitAndTaxStep()}
                className="inline-flex items-center gap-1.5 rounded-full bg-[#134E3E] px-5 py-2.5 text-xs font-extrabold text-white"
              >
                <span>Simpan &amp; Lanjut</span>
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}

        {/* LANGKAH 3: PEMBAGIAN TUGAS KARYAWAN TOKO */}
        {step === 3 && (
          <div className="space-y-3">
            <div className="flex items-start gap-2.5 rounded-2xl bg-[#E6F4EF] p-3 text-xs text-[#134E3E]">
              <Users className="mt-0.5 h-5 w-5 shrink-0" />
              <p>
                Aplikasi ini memisahkan tugas karyawan agar <strong>harga modal dan keuntungan toko Anda tetap rahasia</strong> serta stok dan uang laci terkontrol rapi:
              </p>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 text-xs">
              <div className="rounded-xl border border-gray-100 bg-[#F9FAFB] p-3">
                <p className="font-extrabold text-[#134E3E]">1. Pemilik Toko (Anda)</p>
                <p className="mt-0.5 text-gray-600">
                  Mengatur harga modal &amp; harga jual, menyetujui diskon besar/batal nota (PIN), dan melihat keuntungan bersih.
                </p>
              </div>
              <div className="rounded-xl border border-gray-100 bg-[#F9FAFB] p-3">
                <p className="font-extrabold text-[#1F7A5A]">2. Kasir Toko</p>
                <p className="mt-0.5 text-gray-600">
                  Hanya melayani pembeli, cetak struk, dan setor uang laci. Tidak bisa melihat untung atau mengubah stok.
                </p>
              </div>
              <div className="rounded-xl border border-gray-100 bg-[#F9FAFB] p-3">
                <p className="font-extrabold text-amber-700">3. Staf Gudang &amp; Stok</p>
                <p className="mt-0.5 text-gray-600">
                  Menambah barang baru, mencatat barang masuk, dan menghitung stok fisik di rak (tanpa tahu harga modal).
                </p>
              </div>
              <div className="rounded-xl border border-gray-100 bg-[#F9FAFB] p-3">
                <p className="font-extrabold text-blue-700">4. Bagian Keuangan</p>
                <p className="mt-0.5 text-gray-600">
                  Hanya membaca laporan penjualan, setoran kasir, dan pajak tanpa bisa mengubah transaksi atau stok.
                </p>
              </div>
            </div>

            <div className="flex items-center justify-between pt-2">
              <button
                type="button"
                onClick={() => {
                  setOnboardingOpen(false);
                  navigate('/security');
                }}
                className="inline-flex items-center gap-1 text-xs font-extrabold text-[#134E3E] underline"
              >
                <ShieldCheck className="h-4 w-4" /> Buka Kelola Akun Karyawan
              </button>
              <button
                type="button"
                onClick={() => setStep(4)}
                className="inline-flex items-center gap-1.5 rounded-full bg-[#134E3E] px-5 py-2.5 text-xs font-extrabold text-white"
              >
                <span>Lanjut ke Alur Jualan</span>
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}

        {/* LANGKAH 4: ALUR HARIAN 1-2-3-4 SIAP JUALAN */}
        {step === 4 && (
          <div className="space-y-3">
            <p className="text-xs font-bold text-gray-700">
              Urutan termudah menjalankan toko setiap hari (klik salah satu untuk langsung membuka menunya):
            </p>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {[
                {
                  title: '1. Input Barang & Stok',
                  desc: 'Daftarkan barang dagangan, kode barang, dan jumlah stok awal.',
                  to: '/stock',
                  icon: Boxes,
                },
                {
                  title: '2. Isi Modal & Harga Jual',
                  desc: 'Tentukan harga modal beli dan harga jual eceran/grosir.',
                  to: '/costing',
                  icon: Calculator,
                },
                {
                  title: '3. Buka Kasir & Transaksi',
                  desc: 'Cari kode/scan barang dan terima pembayaran pembeli.',
                  to: '/cashier',
                  icon: ShoppingCart,
                },
                {
                  title: '4. Cek Setoran & Laporan',
                  desc: 'Pantau uang laci kasir, laba bersih harian, dan rekap pajak.',
                  to: '/reports',
                  icon: BarChart3,
                },
              ].map((card) => {
                const Icon = card.icon;
                return (
                  <button
                    key={card.to}
                    type="button"
                    onClick={() => {
                      markOnboardingDone();
                      navigate(card.to);
                    }}
                    className="flex items-start gap-3 rounded-2xl border border-gray-200 bg-white p-3.5 text-left hover:border-[#134E3E] hover:bg-[#E6F4EF]/40 transition"
                  >
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#E6F4EF] text-[#134E3E]">
                      <Icon className="h-5 w-5" />
                    </div>
                    <div>
                      <p className="text-xs font-extrabold text-gray-900">{card.title}</p>
                      <p className="mt-0.5 text-[11px] text-gray-500">{card.desc}</p>
                    </div>
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={markOnboardingDone}
              className="flex w-full items-center justify-center gap-2 rounded-full bg-[#134E3E] py-3 text-sm font-extrabold text-white shadow"
            >
              <CheckCircle2 className="h-4 w-4" /> Selesai &amp; Siap Jualan
            </button>
          </div>
        )}
      </div>
    </ModalDialog>
  );
}
