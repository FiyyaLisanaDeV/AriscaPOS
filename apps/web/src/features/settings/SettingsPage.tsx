import {
  BookOpenCheck,
  Boxes,
  ChevronRight,
  Cloud,
  CreditCard,
  Database,
  Download,
  Edit3,
  FileText,
  Info,
  KeyRound,
  Landmark,
  Plus,
  Printer,
  RefreshCw,
  Search,
  Shield,
  Store,
  Upload,
  UserPlus,
  Wallet,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ModalDialog } from '../../components/ModalDialog';
import { PageHeader } from '../../components/PageHeader';
import { ReceiptPreviewCard } from '../../components/ReceiptPreviewCard';
import {
  getAndroidNativeBridge,
  listThermalPrinters,
  printThermalText,
  type ThermalPrinterDevice,
} from '../../services/hardware/printer';
import { canUser } from '../../utils/format';
import { posApi } from '../../services/transport';
import { enterpriseApi } from '../../services/enterprise/enterpriseApi';
import { taxApi } from '../../services/tax/taxEngine';

function clearAndRehydrateCaches() {
  try {
    localStorage.removeItem('kasmini_enterprise_antifraud_v2_2');
    localStorage.removeItem('kasmini_tax_assistant_v1');
    localStorage.removeItem('kasmini_parked_carts_v1');
    localStorage.removeItem('kasmini_stock_opname_draft_v1');
  } catch {
    // ignore storage errors
  }
  enterpriseApi.resetHydration?.();
  taxApi.resetHydration?.();
}
import { usePosStore } from '../../stores/usePosStore';
import type { PaymentMethod, PublicUser, Role } from '../../types/pos';
import { formatRoleLabel } from '../../utils/format';

type SettingSection =
  | 'hub'
  | 'toko'
  | 'stok'
  | 'struk'
  | 'printer'
  | 'keuangan'
  | 'backup'
  | 'staff'
  | 'metode'
  | 'password';

export function SettingsPage({ initialSection = 'hub' }: { initialSection?: SettingSection }) {
  const {
    user,
    dashboard,
    refreshDashboard,
    printerName,
    paperWidth,
    setPrinterConfig,
    setOnboardingOpen,
    runSync,
    showToast,
  } = usePosStore();
  const navigate = useNavigate();

  const [section, setSection] = useState<SettingSection>(initialSection);
  const [search, setSearch] = useState('');

  // Store Form
  const [storeName, setStoreName] = useState(dashboard?.store.name ?? 'ARISCA PLASTIK');
  const [storeAddr, setStoreAddr] = useState(dashboard?.store.address ?? '');
  const [storePhone, setStorePhone] = useState(dashboard?.store.phone ?? '');
  const [receiptHeader, setReceiptHeader] = useState(dashboard?.store.receipt_header ?? '');
  const [receiptFooter, setReceiptFooter] = useState(dashboard?.store.receipt_footer ?? '');
  const [taxPercent, setTaxPercent] = useState(String((dashboard?.store.tax_rate_bps ?? 0) / 100));
  const [allowNegStock, setAllowNegStock] = useState(dashboard?.store.allow_neg_stock ?? true);

  // Printer & Sync
  const [printers, setPrinters] = useState<ThermalPrinterDevice[]>([]);
  const [syncUrl, setSyncUrl] = useState('http://192.168.1.10:8787');
  const [syncToken, setSyncToken] = useState('');
  const [dlq, setDlq] = useState<Array<Record<string, string>>>([]);
  const [resetDemoOpen, setResetDemoOpen] = useState(false);
  const [resetDemoPw, setResetDemoPw] = useState('');
  const [resettingDemo, setResettingDemo] = useState(false);

  // Staff / RBAC
  const [users, setUsers] = useState<PublicUser[]>([]);
  const [addUserOpen, setAddUserOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<PublicUser | null>(null);
  const [editFullName, setEditFullName] = useState('');
  const [editRole, setEditRole] = useState<Role>('KASIR');
  const [editActive, setEditActive] = useState(true);
  const [editPin, setEditPin] = useState('');

  const [newUsername, setNewUsername] = useState('');
  const [newFullName, setNewFullName] = useState('');
  const [newRole, setNewRole] = useState<Role>('KASIR');
  const [newPassword, setNewPassword] = useState('');
  const [newPin, setNewPin] = useState('');

  // Payment Methods
  const [methods, setMethods] = useState<PaymentMethod[]>([]);
  const [newPmName, setNewPmName] = useState('');
  const [newPmKind, setNewPmKind] = useState<PaymentMethod['kind']>('QRIS');

  // Change Password
  const [oldPw, setOldPw] = useState('');
  const [newPw, setNewPw] = useState('');

  useEffect(() => {
    setSection(initialSection);
  }, [initialSection]);

  useEffect(() => {
    if (dashboard?.store) {
      setStoreName(dashboard.store.name);
      setStoreAddr(dashboard.store.address);
      setStorePhone(dashboard.store.phone);
      setReceiptHeader(dashboard.store.receipt_header);
      setReceiptFooter(dashboard.store.receipt_footer);
      setTaxPercent(String((dashboard.store.tax_rate_bps ?? 0) / 100));
      setAllowNegStock(dashboard.store.allow_neg_stock);
    }
  }, [dashboard]);

  useEffect(() => {
    if (section === 'printer') {
      const native = getAndroidNativeBridge();
      if (native && typeof native.requestBluetoothPermissions === 'function') {
        native.requestBluetoothPermissions();
      }
      void listThermalPrinters().then(setPrinters);
    }
    if (section === 'staff') void posApi.listUsers().then(setUsers).catch(() => {});
    if (section === 'metode') void posApi.listPaymentMethods().then(setMethods);
    if (section === 'backup') {
      void posApi.listDeadLetters().then(setDlq).catch(() => {});
      if (posApi.getSyncUrl) {
        void posApi.getSyncUrl().then((u) => {
          if (u) setSyncUrl(u);
        }).catch(() => {});
      }
    }
  }, [section]);

  const saveStore = async (e: React.FormEvent, msg = 'Pengaturan toko diperbarui') => {
    e.preventDefault();
    await posApi.updateStore({
      name: storeName,
      address: storeAddr,
      phone: storePhone,
      receipt_header: receiptHeader,
      receipt_footer: receiptFooter,
      tax_rate_bps: Math.round((Number(taxPercent) || 0) * 100),
      allow_neg_stock: allowNegStock,
    });
    await refreshDashboard();
    showToast(msg);
  };

  // ── 1. PENGATURAN TOKO ───────────────────────────────────────────────────
  if (section === 'toko') {
    return (
      <div className="flex min-h-dvh flex-col pb-12">
        <PageHeader title="Pengaturan Identitas Toko" onBack={initialSection === 'hub' ? () => setSection('hub') : undefined} />
        <form onSubmit={(e) => void saveStore(e)} className="mx-auto w-full max-w-2xl space-y-4 p-4">
          {initialSection === 'hub' && (
            <button type="button" onClick={() => setSection('hub')} className="text-xs font-bold text-[#134E3E]">
              ← Kembali ke Pengaturan
            </button>
          )}
          <div className="kasmini-card space-y-4 p-5">
            <div>
              <label htmlFor="st-name" className="mb-1 block text-xs font-bold text-gray-700">Nama Toko</label>
              <input id="st-name" required value={storeName} onChange={(e) => setStoreName(e.target.value)} className="kasmini-input font-bold" />
            </div>
            <div>
              <label htmlFor="st-addr" className="mb-1 block text-xs font-bold text-gray-700">Alamat Toko</label>
              <input id="st-addr" value={storeAddr} onChange={(e) => setStoreAddr(e.target.value)} className="kasmini-input" />
            </div>
            <div>
              <label htmlFor="st-phone" className="mb-1 block text-xs font-bold text-gray-700">Nomor Telepon / WhatsApp</label>
              <input id="st-phone" value={storePhone} onChange={(e) => setStorePhone(e.target.value)} className="kasmini-input" />
            </div>
            <button type="submit" className="w-full rounded-full bg-[#134E3E] py-3 text-sm font-bold text-white">
              Simpan Identitas Toko
            </button>
          </div>
        </form>
      </div>
    );
  }

  // ── 2. PENGATURAN STOK ───────────────────────────────────────────────────
  if (section === 'stok') {
    return (
      <div className="flex min-h-dvh flex-col pb-12">
        <PageHeader title="Pengaturan Stok & Inventaris" onBack={initialSection === 'hub' ? () => setSection('hub') : undefined} />
        <form onSubmit={(e) => void saveStore(e, 'Kebijakan stok diperbarui')} className="mx-auto w-full max-w-2xl space-y-4 p-4">
          <button type="button" onClick={() => setSection('hub')} className="text-xs font-bold text-[#134E3E]">
            ← Kembali ke Pengaturan
          </button>
          <div className="kasmini-card space-y-4 p-5">
            <label className="flex items-start justify-between gap-4 cursor-pointer">
              <div>
                <p className="text-sm font-extrabold text-gray-900">Izinkan Transaksi Saat Stok Negatif (Offline-First)</p>
                <p className="mt-0.5 text-xs text-gray-500">
                  Direkomendasikan aktif agar kasir tetap dapat bertransaksi saat 2 perangkat offline menjual barang terakhir bersamaan. Owner akan menerima peringatan stok negatif di Dashboard.
                </p>
              </div>
              <input
                type="checkbox"
                checked={allowNegStock}
                onChange={(e) => setAllowNegStock(e.target.checked)}
                className="mt-1 h-5 w-5 rounded accent-[#134E3E]"
              />
            </label>
            <div className="rounded-xl bg-[#E6F4EF]/60 p-3.5 text-xs text-[#134E3E]">
              <strong>Pencatatan Stok Otomatis Aktif:</strong> Setiap perubahan stok manual wajib disertai keterangan alasan dan tercatat permanen di menu Pengawasan Toko.
            </div>
            <button type="submit" className="w-full rounded-full bg-[#134E3E] py-3 text-sm font-bold text-white">
              Simpan Pengaturan Stok
            </button>
          </div>
        </form>
      </div>
    );
  }

  // ── 3. PENGATURAN STRUK & LIVE PREVIEW ───────────────────────────────────
  if (section === 'struk') {
    const nowIso = new Date().toISOString();
    const sampleStore = {
      id: 'preview',
      name: storeName || 'TOKO PLASTIK ARISCA',
      address: storeAddr,
      phone: storePhone,
      receipt_header: receiptHeader,
      receipt_footer: receiptFooter || 'Terima kasih telah berbelanja di Toko Plastik Arisca',
      tax_rate_bps: 0,
      currency: 'IDR',
      logo_path: null,
      allow_neg_stock: true,
      updated_hlc: '',
      created_at: nowIso,
      updated_at: nowIso,
    };
    const sampleTx = {
      id: 'preview-tx',
      store_id: 'preview',
      device_id: 'preview-dev',
      shift_id: null,
      receipt_no: 'INV-261203-005',
      queue_number: 5,
      status: 'COMPLETED' as const,
      cashier_id: 'owner',
      cashier_name: 'Pemilik Toko',
      customer_id: null,
      customer_name: 'Ibu Sari',
      subtotal: 56000,
      discount_amount: 0,
      tax_amount: 0,
      total_amount: 56000,
      total_cost: null,
      paid_amount: 100000,
      change_amount: 44000,
      primary_payment: 'Tunai',
      total_items: 2,
      profit: null,
      notes: '',
      cancel_reason: '',
      transacted_at: nowIso,
      items: [
        {
          id: 'preview-item-1',
          transaction_id: 'preview-tx',
          product_id: 'p1',
          variant_id: null,
          product_name: 'Asera Bening 14 (Gelas Plastik)',
          unit: 'bks',
          qty: 2,
          unit_price: 28000,
          cost_price: null,
          discount_amount: 0,
          subtotal: 56000,
          is_wholesale: false,
        },
      ],
      payments: [
        {
          id: 'pay-1',
          transaction_id: 'preview-tx',
          payment_method_id: 'cash',
          payment_method_name: 'Tunai',
          amount: 100000,
          reference_no: '',
          paid_at: nowIso,
        },
      ],
    };

    return (
      <div className="flex min-h-dvh flex-col pb-12">
        <PageHeader title="Desain Struk Belanja" onBack={initialSection === 'hub' ? () => setSection('hub') : undefined} />
        <form onSubmit={(e) => void saveStore(e, 'Desain struk disimpan')} className="mx-auto w-full max-w-3xl space-y-4 p-4">
          <button type="button" onClick={() => setSection('hub')} className="text-xs font-bold text-[#134E3E]">
            ← Kembali ke Pengaturan
          </button>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div className="kasmini-card space-y-4 p-5">
              <div>
                <label htmlFor="st-header" className="mb-1 block text-xs font-bold text-gray-700">
                  Header / Slogan Struk
                </label>
                <input
                  id="st-header"
                  value={receiptHeader}
                  onChange={(e) => setReceiptHeader(e.target.value)}
                  placeholder="Contoh: Grosir & Eceran Kemasan Plastik"
                  className="kasmini-input"
                />
              </div>
              <div>
                <label htmlFor="st-footer" className="mb-1 block text-xs font-bold text-gray-700">
                  Catatan Footer Struk
                </label>
                <textarea
                  id="st-footer"
                  rows={3}
                  value={receiptFooter}
                  onChange={(e) => setReceiptFooter(e.target.value)}
                  placeholder="Terima kasih telah berbelanja di Toko Plastik Arisca"
                  className="kasmini-input"
                />
              </div>
              <button type="submit" className="w-full rounded-full bg-[#134E3E] py-3 text-sm font-bold text-white">
                Simpan Tampilan Struk
              </button>
            </div>

            <div className="space-y-2">
              <p className="px-1 text-xs font-extrabold uppercase text-gray-500">
                Live Preview Struk ({paperWidth}mm &amp; Gambar WA)
              </p>
              <ReceiptPreviewCard store={sampleStore} tx={sampleTx} compact />
            </div>
          </div>
        </form>
      </div>
    );
  }

  // ── 4. KEUANGAN & PAJAK ──────────────────────────────────────────────────
  if (section === 'keuangan') {
    return (
      <div className="flex min-h-dvh flex-col pb-12">
        <PageHeader title="Keuangan & Pajak Kasir" onBack={initialSection === 'hub' ? () => setSection('hub') : undefined} />
        <form onSubmit={(e) => void saveStore(e, 'Tarif pajak kasir diperbarui')} className="mx-auto w-full max-w-2xl space-y-4 p-4">
          <button type="button" onClick={() => setSection('hub')} className="text-xs font-bold text-[#134E3E]">
            ← Kembali ke Pengaturan
          </button>
          <div className="kasmini-card space-y-4 p-5">
            <div>
              <label htmlFor="st-tax" className="mb-1 block text-xs font-bold text-gray-700">
                Pajak PPN Default di Kasir (%)
              </label>
              <input
                id="st-tax"
                type="number"
                step="0.1"
                min="0"
                max="30"
                value={taxPercent}
                onChange={(e) => setTaxPercent(e.target.value)}
                className="kasmini-input font-extrabold"
              />
              <p className="mt-1 text-[11px] text-gray-500">
                Isi <strong>0</strong> untuk toko UMKM Non-PKP, atau <strong>11</strong> untuk toko PKP (efektif PMK 131/2024: 12% × DPP 11/12).
              </p>
            </div>
            <button type="submit" className="w-full rounded-full bg-[#134E3E] py-3 text-sm font-bold text-white">
              Simpan Tarif PPN Kasir
            </button>
          </div>

          <button
            type="button"
            onClick={() => navigate('/tax')}
            className="kasmini-card flex w-full items-center justify-between border-2 border-[#134E3E]/20 bg-[#E6F4EF]/50 p-4 text-left hover:bg-[#E6F4EF]"
          >
            <div className="flex items-center gap-3">
              <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-[#134E3E] text-white">
                <Landmark className="h-5 w-5" />
              </div>
              <div>
                <p className="text-sm font-extrabold text-[#134E3E]">Buka Asisten Pelaporan Pajak Toko</p>
                <p className="text-xs text-gray-600">
                  Rekap PPh Final UMKM 0,5% (PP 55/2022), PPN PMK 131/2024, NTPN &amp; Export Lampiran SPT
                </p>
              </div>
            </div>
            <ChevronRight className="h-5 w-5 text-[#134E3E]" />
          </button>
        </form>
      </div>
    );
  }

  // ── 5. PRINTER THERMAL + TEST PRINT ──────────────────────────────────────
  if (section === 'printer') {
    return (
      <div className="flex min-h-dvh flex-col pb-12">
        <PageHeader title="Perangkat & Printer Thermal" onBack={initialSection === 'hub' ? () => setSection('hub') : undefined} />
        <main className="mx-auto w-full max-w-2xl space-y-4 p-4">
          <button type="button" onClick={() => setSection('hub')} className="text-xs font-bold text-[#134E3E]">
            ← Kembali ke Pengaturan
          </button>
          <div className="kasmini-card space-y-4 p-5">
            <h2 className="text-sm font-extrabold text-gray-900">Pilih Printer Thermal (Bluetooth / USB / OS)</h2>
            <div className="space-y-2">
              {printers.map((p) => (
                <button
                  key={p.name}
                  type="button"
                  onClick={() => {
                    setPrinterConfig(p.name, paperWidth);
                    showToast(`Printer aktif: ${p.name}`);
                  }}
                  className={`flex w-full items-center justify-between rounded-xl border p-3.5 text-left ${
                    printerName === p.name ? 'border-[#134E3E] bg-[#E6F4EF]' : 'border-gray-200'
                  }`}
                >
                  <div>
                    <p className="text-sm font-bold text-gray-900">{p.name}</p>
                    <p className="text-xs uppercase text-gray-500">{p.interface_type}</p>
                  </div>
                  {printerName === p.name && (
                    <span className="rounded-full bg-[#134E3E] px-2.5 py-0.5 text-[10px] font-bold text-white">Aktif</span>
                  )}
                </button>
              ))}
            </div>
            <div>
              <p className="mb-2 text-xs font-bold text-gray-700">Lebar Kertas Thermal</p>
              <div className="grid grid-cols-2 gap-2">
                {([58, 80] as const).map((w) => (
                  <button
                    key={w}
                    type="button"
                    onClick={() => setPrinterConfig(printerName, w)}
                    className={`rounded-xl py-2.5 text-xs font-bold ${
                      paperWidth === w ? 'bg-[#134E3E] text-white' : 'bg-[#F2F4F5] text-gray-700'
                    }`}
                  >
                    Kertas {w}mm
                  </button>
                ))}
              </div>
            </div>
            <button
              type="button"
              onClick={async () => {
                const native = getAndroidNativeBridge();
                if (native && typeof native.requestBluetoothPermissions === 'function') {
                  native.requestBluetoothPermissions();
                }
                const found = await listThermalPrinters();
                setPrinters(found);
                showToast(`Ditemukan ${found.length} perangkat printer`);
              }}
              className="flex w-full items-center justify-center gap-2 rounded-full border border-[#134E3E] bg-[#E6F4EF] py-2.5 text-xs font-extrabold text-[#134E3E]"
            >
              <RefreshCw className="h-3.5 w-3.5" /> Pindai Ulang Printer Bluetooth / USB
            </button>
            <button
              type="button"
              onClick={async () => {
                await printThermalText(
                  `${storeName}\nTEST PRINT Arisca POS v2.5.0\nLebar Kertas: ${paperWidth}mm\nTanggal: ${new Date().toLocaleString('id-ID')}\nPrinter siap digunakan!`,
                  printerName,
                  paperWidth,
                  'Test Print Arisca POS',
                );
                showToast('Test print dikirim ke printer');
              }}
              className="flex w-full items-center justify-center gap-2 rounded-full bg-[#134E3E] py-3 text-xs font-extrabold text-white"
            >
              <Printer className="h-4 w-4" /> Test Print Struk
            </button>
          </div>
        </main>
      </div>
    );
  }

  // ── 6. BACKUP, RESTORE & SYNC ────────────────────────────────────────────
  if (section === 'backup') {
    return (
      <div className="flex min-h-dvh flex-col pb-12">
        <PageHeader title="Backup, Restore & Sinkronisasi" onBack={initialSection === 'hub' ? () => setSection('hub') : undefined} />
        <main className="mx-auto w-full max-w-2xl space-y-4 p-4">
          <button type="button" onClick={() => setSection('hub')} className="text-xs font-bold text-[#134E3E]">
            ← Kembali ke Pengaturan
          </button>

          <div className="kasmini-card space-y-3 p-5">
            <h2 className="flex items-center gap-2 text-sm font-extrabold text-[#134E3E]">
              <Cloud className="h-4 w-4" /> Konfigurasi Sync Server LAN (Multi-Kasir)
            </h2>
            <div className="space-y-2">
              <div><label className="mb-1 block text-[11px] font-bold text-gray-600">Alamat Server Sync LAN</label><input
                value={syncUrl}
                onChange={(e) => setSyncUrl(e.target.value)}
                placeholder="http://192.168.1.10:8787"
                className="kasmini-input font-mono text-xs"
              /></div>
              <div><label className="mb-1 block text-[11px] font-bold text-gray-600">Token Keamanan LAN (opsional)</label><input
                type="password"
                value={syncToken}
                onChange={(e) => setSyncToken(e.target.value)}
                placeholder="Token Keamanan LAN (KASMINI_SYNC_TOKEN — opsional)"
                className="kasmini-input font-mono text-xs"
              /></div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={async () => {
                  try {
                    await posApi.configureSyncUrl(syncUrl, syncToken || undefined);
                    showToast('Konfigurasi Sync Server disimpan');
                  } catch (err) {
                    showToast(err instanceof Error ? err.message : 'URL tidak valid', 'error');
                  }
                }}
                className="rounded-xl bg-[#E6F4EF] py-2.5 text-xs font-bold text-[#134E3E]"
              >
                Simpan Server
              </button>
              <button
                type="button"
                onClick={async () => {
                  const res = await runSync();
                  showToast(
                    res.online
                      ? `Sync OK (${res.pushed_count} push, ${res.pulled_count} pull)`
                      : res.error ?? 'Mode Offline',
                    res.online ? 'success' : 'info',
                  );
                }}
                className="flex items-center justify-center gap-1.5 rounded-xl bg-[#134E3E] py-2.5 text-xs font-bold text-white"
              >
                <RefreshCw className="h-3.5 w-3.5" /> Sinkronkan Sekarang
              </button>
            </div>
            <p className="text-xs text-gray-500">
              Data Menunggu Sinkronisasi: <strong>{dashboard?.pending_sync_count ?? 0}</strong> item • Data Gagal Terkirim:{' '}
              <strong>{dlq.length}</strong>
            </p>
          </div>

          <div className="kasmini-card space-y-3 p-5">
            <h2 className="flex items-center gap-2 text-sm font-extrabold text-gray-900">
              <Database className="h-4 w-4 text-[#134E3E]" /> Backup &amp; Restore Database Lengkap
            </h2>
            <p className="text-xs text-gray-500">
              {posApi.mode === 'tauri-native'
                ? 'Backup mencakup 100% data SQLite (produk, stok, transaksi, pelanggan, pengeluaran, shift, costing, audit & pajak) dalam 1 file .db.'
                : 'Backup mencakup data POS, aturan costing, audit, dan pajak dalam 1 file .json.'}
            </p>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <button
                type="button"
                onClick={async () => {
                  try {
                    const file = await posApi.backupDatabase();
                    showToast(`Backup berhasil disimpan: ${file}`);
                  } catch (err) {
                    showToast(err instanceof Error ? err.message : 'Backup dibatalkan', 'error');
                  }
                }}
                className="flex items-center justify-center gap-2 rounded-full bg-[#134E3E] py-3 text-xs font-bold text-white"
              >
                <Download className="h-4 w-4" />{' '}
                {posApi.mode === 'tauri-native' ? 'Simpan Backup (.db)' : 'Unduh Backup (.json)'}
              </button>
              <label className="flex cursor-pointer items-center justify-center gap-2 rounded-full border-2 border-[#134E3E] bg-[#E6F4EF] py-3 text-xs font-extrabold text-[#134E3E] hover:bg-[#134E3E] hover:text-white transition">
                <Upload className="h-4 w-4" />
                <span>Restore dari File Backup</span>
                <input
                  type="file"
                  accept={posApi.mode === 'tauri-native' ? '.db,.sqlite,application/octet-stream' : '.json,application/json'}
                  className="sr-only"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    try {
                      if (posApi.mode === 'tauri-native') {
                        const buf = await file.arrayBuffer();
                        const bytes = new Uint8Array(buf);
                        let bin = '';
                        const chunk = 0x8000;
                        for (let i = 0; i < bytes.length; i += chunk) {
                          bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
                        }
                        await posApi.restoreDatabase(`BASE64_DB:${btoa(bin)}`);
                      } else {
                        const text = await file.text();
                        await posApi.restoreDatabase(text);
                      }
                      await refreshDashboard();
                      clearAndRehydrateCaches();
                      await enterpriseApi.hydrateFromSqlite();
                      await taxApi.hydrateFromSqlite();
                      showToast(`Database berhasil dipulihkan dari ${file.name}. Silakan login ulang.`);
                    } catch (err) {
                      showToast(err instanceof Error ? err.message : 'File backup tidak valid', 'error');
                    } finally {
                      e.target.value = '';
                    }
                  }}
                />
              </label>
            </div>
          </div>

          {user?.role === 'OWNER' && posApi.resetDemoData && (
            <div className="kasmini-card space-y-3 border border-red-200 bg-red-50/50 p-5">
              <h2 className="text-sm font-extrabold text-[#E5484D]">
                Mulai Toko Bersih (Hapus Data Contoh)
              </h2>
              <p className="text-xs leading-relaxed text-gray-600">
                Gunakan tombol ini sekali sebelum hari pertama toko beroperasi untuk menghapus seluruh barang contoh, transaksi contoh, pelanggan contoh, dan pengeluaran contoh. Profil toko, akun staf, kategori, dan metode bayar tetap dipertahankan.
              </p>
              <button
                type="button"
                onClick={() => {
                  setResetDemoPw('');
                  setResetDemoOpen(true);
                }}
                className="w-full rounded-full border-2 border-[#E5484D] bg-white py-2.5 text-xs font-extrabold text-[#E5484D] hover:bg-[#E5484D] hover:text-white transition"
              >
                Bersihkan Data Contoh untuk Go-Live
              </button>
            </div>
          )}

          <ModalDialog
            open={resetDemoOpen}
            onClose={() => setResetDemoOpen(false)}
            title="Konfirmasi Mulai Toko Bersih"
          >
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!posApi.resetDemoData || resettingDemo) return;
                setResettingDemo(true);
                try {
                  await posApi.resetDemoData(resetDemoPw);
                  clearAndRehydrateCaches();
                  await enterpriseApi.hydrateFromSqlite();
                  await taxApi.hydrateFromSqlite();
                  setResetDemoOpen(false);
                  setResetDemoPw('');
                  await refreshDashboard();
                  showToast('Data contoh dibersihkan! Toko siap digunakan untuk operasional sungguhan.');
                } catch (err) {
                  showToast(err instanceof Error ? err.message : 'Gagal membersihkan data', 'error');
                } finally {
                  setResettingDemo(false);
                }
              }}
              className="space-y-4"
            >
              <p className="rounded-xl bg-red-50 p-3 text-xs font-semibold text-red-800">
                Peringatan: Seluruh daftar barang, riwayat transaksi, stok, pelanggan, pengeluaran, dan shift saat ini akan dihapus permanen. Disarankan membuat Backup terlebih dahulu.
              </p>
              <div>
                <label htmlFor="reset-demo-pw" className="mb-1 block text-xs font-bold text-gray-700">
                  Masukkan Password Pemilik Toko (Owner)
                </label>
                <input
                  id="reset-demo-pw"
                  type="password"
                  required
                  value={resetDemoPw}
                  onChange={(e) => setResetDemoPw(e.target.value)}
                  placeholder="Password akun Owner"
                  className="kasmini-input"
                />
              </div>
              <button
                type="submit"
                disabled={resettingDemo}
                className="w-full rounded-full bg-[#E5484D] py-3 text-sm font-extrabold text-white disabled:opacity-60"
              >
                {resettingDemo ? 'Membersihkan...' : 'Ya, Bersihkan Data Contoh'}
              </button>
            </form>
          </ModalDialog>
        </main>
      </div>
    );
  }

  // ── 7. KELOLA AKUN KARYAWAN TOKO ─────────────────────────────────────────
  if (section === 'staff') {
    return (
      <div className="flex min-h-dvh flex-col pb-24">
        <PageHeader title="Kelola Akun Karyawan Toko" onBack={initialSection === 'hub' ? () => setSection('hub') : undefined} />
        <main className="mx-auto w-full max-w-3xl space-y-3 p-4">
          {initialSection === 'hub' && (
            <button type="button" onClick={() => setSection('hub')} className="text-xs font-bold text-[#134E3E]">
              ← Kembali ke Pengaturan
            </button>
          )}
          {users.map((u) => (
            <div key={u.id} className="kasmini-card flex items-center justify-between gap-3 p-4">
              <div>
                <p className="font-extrabold text-gray-900">
                  {u.full_name}{' '}
                  {!u.is_active && (
                    <span className="ml-1 rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-bold text-[#E5484D]">
                      NONAKTIF
                    </span>
                  )}
                </p>
                <p className="text-xs text-gray-500">@{u.username}</p>
              </div>
              <div className="flex items-center gap-2">
                <span
                  className={`rounded-full px-3 py-1 text-xs font-extrabold ${
                    u.role === 'OWNER'
                      ? 'bg-[#134E3E] text-white'
                      : u.role === 'ADMIN_KEUANGAN'
                        ? 'bg-blue-100 text-blue-800'
                        : u.role === 'ADMIN_STOK'
                          ? 'bg-amber-100 text-amber-800'
                          : 'bg-[#E6F4EF] text-[#134E3E]'
                  }`}
                >
                  {formatRoleLabel(u.role)}
                </span>
                {posApi.updateUser && (
                  <button
                    type="button"
                    aria-label={`Edit ${u.full_name}`}
                    onClick={() => {
                      setEditingUser(u);
                      setEditFullName(u.full_name);
                      setEditRole(u.role);
                      setEditActive(u.is_active);
                      setEditPin('');
                    }}
                    className="flex h-8 w-8 items-center justify-center rounded-lg bg-gray-100 text-gray-600 hover:bg-[#E6F4EF] hover:text-[#134E3E]"
                  >
                    <Edit3 className="h-4 w-4" />
                  </button>
                )}
              </div>
            </div>
          ))}
        </main>

        <div className="fixed bottom-16 left-0 right-0 z-20 border-t border-gray-200/80 bg-white/95 px-4 py-2.5 backdrop-blur-md md:bottom-0 md:left-[78px] lg:left-[var(--sidebar-w,4.75rem)] transition-[left] duration-200 ease-out">
          <div className="mx-auto max-w-md">
            <button
              type="button"
              onClick={() => setAddUserOpen(true)}
              className="flex w-full items-center justify-center gap-2 rounded-full bg-[#134E3E] py-3.5 text-sm font-extrabold text-white shadow-lg"
            >
              <UserPlus className="h-4 w-4" /> Tambah Akun Staff (4-Role)
            </button>
          </div>
        </div>

        <ModalDialog open={addUserOpen} onClose={() => setAddUserOpen(false)} title="Tambah Akun Staff">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                await posApi.createUser({
                  username: newUsername,
                  full_name: newFullName,
                  role: newRole,
                  password: newPassword,
                  pin: newPin || undefined,
                });
                setUsers(await posApi.listUsers());
                setAddUserOpen(false);
                setNewUsername('');
                setNewFullName('');
                setNewPassword('');
                setNewPin('');
                showToast('Akun staff berhasil dibuat');
              } catch (err) {
                showToast(err instanceof Error ? err.message : 'Gagal membuat akun staff', 'error');
              }
            }}
            className="space-y-3"
          >
            <div><label className="mb-1 block text-[11px] font-bold text-gray-600">Nama Lengkap</label><input required placeholder="Nama Lengkap" value={newFullName} onChange={(e) => setNewFullName(e.target.value)} className="kasmini-input" /></div>
            <div><label className="mb-1 block text-[11px] font-bold text-gray-600">Username (untuk login)</label><input required placeholder="Username" value={newUsername} onChange={(e) => setNewUsername(e.target.value)} className="kasmini-input" /></div>
            <div><label className="mb-1 block text-[11px] font-bold text-gray-600">Peran / Jabatan</label><select value={newRole} onChange={(e) => setNewRole(e.target.value as Role)} className="kasmini-input font-semibold text-xs">
              <option value="KASIR">Kasir Toko — Melayani Pembeli &amp; Cetak Struk</option>
              <option value="ADMIN_STOK">Staf Gudang — Kelola Barang &amp; Stock Opname</option>
              <option value="ADMIN_KEUANGAN">Bagian Keuangan — Lihat Laporan &amp; Pajak Saja</option>
              <option value="OWNER">Pemilik Toko — Akses Penuh (Modal, Harga &amp; Izin PIN)</option>
            </select></div>
            <div><label className="mb-1 block text-[11px] font-bold text-gray-600">Password (min. 6 karakter)</label><input required minLength={6} type="password" placeholder="Password (min. 6 karakter)" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} className="kasmini-input" /></div>
            <div><label className="mb-1 block text-[11px] font-bold text-gray-600">PIN Cepat 6 Digit (Opsional)</label><input type="text" inputMode="numeric" placeholder="PIN Cepat 6 Digit (Opsional)" value={newPin} onChange={(e) => setNewPin(e.target.value)} className="kasmini-input" /></div>
            <button type="submit" className="w-full rounded-full bg-[#134E3E] py-3 text-sm font-bold text-white">
              Simpan Staff
            </button>
          </form>
        </ModalDialog>

        <ModalDialog open={!!editingUser} onClose={() => setEditingUser(null)} title={`Edit Staff — @${editingUser?.username ?? ''}`}>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!editingUser || !posApi.updateUser) return;
              try {
                await posApi.updateUser(editingUser.id, {
                  full_name: editFullName,
                  role: editRole,
                  is_active: editActive,
                  pin: editPin || undefined,
                });
                setUsers(await posApi.listUsers());
                setEditingUser(null);
                showToast('Data staff diperbarui');
              } catch (err) {
                showToast(err instanceof Error ? err.message : 'Gagal memperbarui staff', 'error');
              }
            }}
            className="space-y-3"
          >
            <div><label className="mb-1 block text-[11px] font-bold text-gray-600">Nama Lengkap</label><input required placeholder="Nama Lengkap" value={editFullName} onChange={(e) => setEditFullName(e.target.value)} className="kasmini-input" /></div>
            <div><label className="mb-1 block text-[11px] font-bold text-gray-600">Peran / Jabatan</label><select value={editRole} onChange={(e) => setEditRole(e.target.value as Role)} className="kasmini-input font-semibold text-xs">
              <option value="KASIR">KASIR</option>
              <option value="ADMIN_STOK">ADMIN_STOK</option>
              <option value="ADMIN_KEUANGAN">ADMIN_KEUANGAN (Read-Only)</option>
              <option value="OWNER">OWNER</option>
            </select></div>
            <div><label className="mb-1 block text-[11px] font-bold text-gray-600">Reset PIN 6 Digit (kosongkan jika tidak diubah)</label><input type="text" inputMode="numeric" placeholder="Reset PIN 6 Digit (Kosongkan jika tidak ubah)" value={editPin} onChange={(e) => setEditPin(e.target.value)} className="kasmini-input" /></div>
            <label className="inline-flex items-center gap-2 text-xs font-bold text-gray-800 cursor-pointer">
              <input type="checkbox" checked={editActive} onChange={(e) => setEditActive(e.target.checked)} className="h-4 w-4 rounded accent-[#134E3E]" />
              Akun Aktif (dapat login)
            </label>
            <button type="submit" className="w-full rounded-full bg-[#134E3E] py-3 text-sm font-bold text-white">
              Simpan Perubahan Staff
            </button>
          </form>
        </ModalDialog>
      </div>
    );
  }

  // ── 8. METODE BAYAR (TOGGLE AKTIF/NONAKTIF) ──────────────────────────────
  if (section === 'metode') {
    return (
      <div className="flex min-h-dvh flex-col pb-12">
        <PageHeader title="Metode Bayar" onBack={initialSection === 'hub' ? () => setSection('hub') : undefined} />
        <main className="mx-auto w-full max-w-2xl space-y-4 p-4">
          {initialSection === 'hub' && (
            <button type="button" onClick={() => setSection('hub')} className="text-xs font-bold text-[#134E3E]">
              ← Kembali ke Pengaturan
            </button>
          )}
          <div className="space-y-2">
            {methods.map((m) => (
              <div key={m.id} className="kasmini-card flex items-center justify-between px-4 py-3.5">
                <div>
                  <p className="font-bold text-gray-900">{m.name}</p>
                  <p className="text-xs text-gray-500">{m.kind}</p>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await posApi.upsertPaymentMethod({
                        id: m.id,
                        name: m.name,
                        kind: m.kind,
                        is_active: !m.is_active,
                      });
                      setMethods(await posApi.listPaymentMethods());
                      showToast(`Metode ${m.name} ${!m.is_active ? 'diaktifkan' : 'dinonaktifkan'}`);
                    } catch (err) {
                      showToast(err instanceof Error ? err.message : 'Gagal mengubah metode bayar', 'error');
                    }
                  }}
                  className={`rounded-full px-3.5 py-1.5 text-xs font-extrabold transition ${
                    m.is_active ? 'bg-[#E6F4EF] text-[#134E3E]' : 'bg-gray-200 text-gray-500'
                  }`}
                >
                  {m.is_active ? 'Aktif' : 'Nonaktif'}
                </button>
              </div>
            ))}
          </div>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!newPmName.trim()) return;
              await posApi.upsertPaymentMethod({ name: newPmName, kind: newPmKind, is_active: true });
              setMethods(await posApi.listPaymentMethods());
              setNewPmName('');
              showToast('Metode bayar ditambahkan');
            }}
            className="kasmini-card flex items-end gap-2 p-4"
          >
            <div className="flex-1"><label className="mb-1 block text-[11px] font-bold text-gray-600">Nama Metode Bayar</label><input
              required
              value={newPmName}
              onChange={(e) => setNewPmName(e.target.value)}
              placeholder="Contoh: Transfer BRI"
              className="kasmini-input flex-1"
            /></div>
            <div><label className="mb-1 block text-[11px] font-bold text-gray-600">Jenis</label><select
              value={newPmKind}
              onChange={(e) => setNewPmKind(e.target.value as PaymentMethod['kind'])}
              className="rounded-xl bg-[#F2F4F5] px-3 text-xs font-bold"
            >
              <option value="CASH">CASH</option>
              <option value="QRIS">QRIS</option>
              <option value="TRANSFER">TRANSFER</option>
              <option value="EWALLET">EWALLET</option>
            </select></div>
            <button type="submit" className="flex items-center gap-1 rounded-xl bg-[#134E3E] px-4 text-xs font-bold text-white">
              <Plus className="h-4 w-4" /> Tambah
            </button>
          </form>
        </main>
      </div>
    );
  }

  // ── 9. GANTI PASSWORD ────────────────────────────────────────────────────
  if (section === 'password') {
    return (
      <div className="flex min-h-dvh flex-col pb-12">
        <PageHeader title="Ganti Password" />
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              await posApi.changePassword(oldPw, newPw);
              setOldPw('');
              setNewPw('');
              showToast('Password berhasil diperbarui');
            } catch (err) {
              showToast(err instanceof Error ? err.message : 'Gagal mengganti password', 'error');
            }
          }}
          className="mx-auto w-full max-w-md space-y-4 p-4"
        >
          <div className="kasmini-card space-y-4 p-5">
            <div className="flex items-center gap-2 text-sm font-extrabold text-[#134E3E]">
              <KeyRound className="h-4 w-4" /> Perbarui Password Akun
            </div>
            <div><label className="mb-1 block text-[11px] font-bold text-gray-600">Password Lama</label><input type="password" required placeholder="Password Lama" value={oldPw} onChange={(e) => setOldPw(e.target.value)} className="kasmini-input" /></div>
            <div><label className="mb-1 block text-[11px] font-bold text-gray-600">Password Baru (min. 6 karakter)</label><input type="password" required minLength={6} placeholder="Password Baru (min. 6 karakter)" value={newPw} onChange={(e) => setNewPw(e.target.value)} className="kasmini-input" /></div>
            <button type="submit" className="w-full rounded-full bg-[#134E3E] py-3 text-sm font-bold text-white">
              Simpan Password Baru
            </button>
          </div>
        </form>
      </div>
    );
  }

  /* PENGATURAN HUB — Setiap item kini membuka modul khusus yang fungsional penuh */
  const groups = [
    { group: 'PANDUAN AWAL', label: 'Panduan Pemakaian & Persiapan Toko (Onboarding)', icon: BookOpenCheck, bg: 'bg-[#1F7A5A]', onClick: () => setOnboardingOpen(true) },
    { group: 'TOKO', label: 'Identitas Toko (Nama, Alamat, No. HP)', icon: Store, bg: 'bg-amber-500', onClick: () => setSection('toko') },
    { group: 'PERANGKAT', label: 'Printer Struk Thermal & Coba Cetak', icon: Printer, bg: 'bg-blue-500', onClick: () => setSection('printer') },
    { group: 'STOK', label: 'Aturan Stok & Penjualan Saat Stok Habis', icon: Boxes, bg: 'bg-teal-600', onClick: () => setSection('stok') },
    { group: 'PAJAK & KEUANGAN', label: 'Tarif Pajak Kasir & Asisten Pajak UMKM', icon: Wallet, bg: 'bg-green-600', onClick: () => setSection('keuangan') },
    { group: 'PEMBAYARAN', label: 'Kelola Metode Bayar (Tunai, QRIS, Transfer)', icon: CreditCard, bg: 'bg-indigo-600', onClick: () => setSection('metode') },
    { group: 'STRUK BELANJA', label: 'Tampilan Struk & Contoh Cetakan 58mm/80mm', icon: FileText, bg: 'bg-purple-600', onClick: () => setSection('struk') },
    { group: 'CADANGAN DATA', label: 'Simpan Cadangan Data (Backup) & Sinkronisasi', icon: Database, bg: 'bg-gray-600', onClick: () => setSection('backup') },
    ...(canUser(user?.role, user?.permissions, 'manage_users')
      ? [{ group: 'KARYAWAN & AKSES', label: 'Kelola Akun Karyawan & PIN Toko', icon: Shield, bg: 'bg-[#134E3E]', onClick: () => setSection('staff') }]
      : []),
    { group: 'KEAMANAN AKUN', label: 'Ganti Password Akun Saya', icon: KeyRound, bg: 'bg-slate-700', onClick: () => setSection('password') },
    { group: 'TENTANG APLIKASI', label: 'Informasi Aplikasi Arisca POS v2.5.0', icon: Info, bg: 'bg-emerald-500', onClick: () => showToast('Arisca POS v2.5.0 — Aplikasi Kasir, Stok, Pembukuan & Pajak Toko', 'info') },
  ].filter((g) => !search.trim() || g.label.toLowerCase().includes(search.toLowerCase()));

  return (
    <div className="flex min-h-dvh flex-col pb-12">
      <PageHeader title="Pengaturan" />
      <main className="mx-auto w-full max-w-4xl space-y-4 p-4">
        <search className="relative">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Cari pengaturan..."
            className="w-full rounded-2xl bg-white py-3 pl-10 pr-4 text-sm shadow-xs"
          />
        </search>

        <div className="space-y-4">
          {groups.map((item) => {
            const Icon = item.icon;
            return (
              <div key={item.label} className="space-y-1.5">
                <p className="px-1 text-[11px] font-extrabold uppercase tracking-wider text-gray-400">
                  {item.group}
                </p>
                <button
                  type="button"
                  onClick={item.onClick}
                  className="kasmini-card flex w-full items-center justify-between px-4 py-3.5 text-left hover:ring-2 hover:ring-[#134E3E]"
                >
                  <span className="flex items-center gap-3.5">
                    <span className={`flex h-10 w-10 items-center justify-center rounded-xl text-white ${item.bg}`}>
                      <Icon className="h-5 w-5" />
                    </span>
                    <span className="text-sm font-bold text-gray-900">{item.label}</span>
                  </span>
                  <ChevronRight className="h-5 w-5 text-gray-400" />
                </button>
              </div>
            );
          })}
        </div>
      </main>
    </div>
  );
}
