import {
  AlertTriangle,
  BarChart3,
  BookOpenCheck,
  Boxes,
  Calculator,
  ChevronRight,
  Cloud,
  CloudOff,
  Edit3,
  FileSpreadsheet,
  History,
  Landmark,
  LogOut,
  MapPin,
  Menu,
  Package,
  Pencil,
  Printer,
  ReceiptText,
  Settings,
  Shield,
  ShieldAlert,
  ShoppingCart,
  Sparkles,
  Tag,
  UserCog,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { posApi } from '../../services/transport';
import { usePosStore } from '../../stores/usePosStore';
import type { PermissionKey } from '../../types/pos';
import { canUser, formatRoleLabel, formatRp } from '../../utils/format';

const ONBOARDING_DISMISSED_KEY = 'kasmini_onboarding_checklist_dismissed_v1';

interface GridMenu {
  label: string;
  to: string;
  icon: typeof Package;
  iconBg: string;
  iconColor: string;
  section: 'daily' | 'manage';
  perm?: PermissionKey | PermissionKey[];
  financeLabel?: string;
}

const DASHBOARD_GRID: GridMenu[] = [
  // Operasional Harian (6 menu inti = pas 2 baris x 3 kolom di HP)
  { label: 'Daftar Barang', to: '/products', icon: Package, iconBg: 'bg-amber-50', iconColor: 'text-amber-700', section: 'daily', perm: 'manage_products' },
  { label: 'Kelola Stok', to: '/stock', icon: Boxes, iconBg: 'bg-emerald-50', iconColor: 'text-[#134E3E]', section: 'daily', perm: 'manage_stock' },
  { label: 'Riwayat Nota', to: '/transactions', icon: History, iconBg: 'bg-orange-50', iconColor: 'text-orange-700', section: 'daily', perm: ['checkout', 'finance_readonly', 'view_reports'] },
  { label: 'Pengeluaran', to: '/expenses', icon: FileSpreadsheet, iconBg: 'bg-rose-50', iconColor: 'text-rose-700', section: 'daily', perm: ['manage_expenses', 'finance_readonly'] },
  { label: 'Pelanggan', to: '/customers', icon: Users, iconBg: 'bg-sky-50', iconColor: 'text-sky-700', section: 'daily', perm: 'manage_customers' },
  { label: 'Cetak Resi', to: '/shipping', icon: Printer, iconBg: 'bg-teal-50', iconColor: 'text-teal-700', section: 'daily', perm: 'print_shipping_label' },

  // Keuangan, Harga & Pengaturan (9 menu manajemen = pas 3 baris x 3 kolom di HP)
  { label: 'Laporan Usaha', to: '/reports', icon: BarChart3, iconBg: 'bg-emerald-50', iconColor: 'text-[#134E3E]', section: 'manage', perm: 'view_reports' },
  { label: 'Modal & Harga', to: '/costing', icon: Calculator, iconBg: 'bg-emerald-100', iconColor: 'text-[#134E3E]', section: 'manage', perm: 'manage_costing' },
  { label: 'Harga Grosir', to: '/wholesale', icon: Tag, iconBg: 'bg-teal-50', iconColor: 'text-[#134E3E]', section: 'manage', perm: 'manage_wholesale' },
  { label: 'Pajak Toko', to: '/tax', icon: Landmark, iconBg: 'bg-blue-50', iconColor: 'text-blue-800', section: 'manage', perm: ['view_reports', 'finance_readonly'] },
  {
    label: 'Pengawasan',
    financeLabel: 'Setoran Kasir',
    to: '/fraud-audit',
    icon: ShieldAlert,
    iconBg: 'bg-red-50',
    iconColor: 'text-[#E5484D]',
    section: 'manage',
    perm: ['view_audit_fraud', 'finance_readonly'],
  },
  { label: 'Karyawan', to: '/staff', icon: UserCog, iconBg: 'bg-slate-100', iconColor: 'text-slate-700', section: 'manage', perm: 'manage_users' },
  { label: 'Metode Bayar', to: '/payment-methods', icon: Wallet, iconBg: 'bg-amber-50', iconColor: 'text-amber-700', section: 'manage', perm: 'manage_settings' },
  { label: 'Akun & PIN', to: '/security', icon: Shield, iconBg: 'bg-indigo-50', iconColor: 'text-indigo-700', section: 'manage', perm: 'manage_users' },
  { label: 'Pengaturan', to: '/settings', icon: Settings, iconBg: 'bg-gray-100', iconColor: 'text-gray-600', section: 'manage', perm: 'manage_settings' },
];

export function DashboardPage({ onOpenDrawer }: { onOpenDrawer: () => void }) {
  const {
    user,
    dashboard,
    refreshDashboard,
    resetSession,
    defaultOwnerWarning,
    setOnboardingOpen,
    syncReport,
    runSync,
    showToast,
  } = usePosStore();
  const navigate = useNavigate();

  const [checklistVisible, setChecklistVisible] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(ONBOARDING_DISMISSED_KEY) !== 'true';
    } catch {
      return true;
    }
  });
  const [productCount, setProductCount] = useState<number>(0);
  const [pricedCount, setPricedCount] = useState<number>(0);

  useEffect(() => {
    void refreshDashboard();
    void posApi
      .listProducts({})
      .then((list) => {
        setProductCount(list.length);
        setPricedCount(list.filter((p) => p.sell_price > 0).length);
      })
      .catch(() => {});
  }, [refreshDashboard]);

  const handleLogout = async () => {
    await posApi.logout();
    resetSession();
    navigate('/login', { replace: true });
  };

  const handleSync = async () => {
    const res = await runSync();
    if (res.online) {
      showToast(`Data berhasil disinkronkan (${res.pushed_count} terkirim, ${res.pulled_count} diterima)`);
    } else {
      showToast(`Data tersimpan aman di perangkat (${res.pending_remaining} transaksi belum dikirim)`, 'info');
    }
  };

  const dismissChecklist = () => {
    try {
      window.localStorage.setItem(ONBOARDING_DISMISSED_KEY, 'true');
    } catch {
      // ignore
    }
    setChecklistVisible(false);
  };

  const visibleMenus = DASHBOARD_GRID.filter((m) => {
    if (!m.perm) return true;
    const perms = Array.isArray(m.perm) ? m.perm : [m.perm];
    return perms.some((p) => canUser(user?.role, user?.permissions, p));
  });
  const dailyMenus = visibleMenus.filter((m) => m.section === 'daily');
  const manageMenus = visibleMenus.filter((m) => m.section === 'manage');

  const isStockRole = user?.role === 'ADMIN_STOK';
  const isFinanceRole = user?.role === 'ADMIN_KEUANGAN';
  const isOwner = user?.role === 'OWNER';
  const canViewProfit =
    canUser(user?.role, user?.permissions, 'view_profit') &&
    dashboard?.today_profit !== null &&
    dashboard?.today_profit !== undefined;

  const readinessDoneCount = [
    Boolean(dashboard?.store.name && dashboard?.store.address),
    productCount > 0,
    productCount > 0 && pricedCount === productCount,
    (dashboard?.today_transactions ?? 0) > 0,
  ].filter(Boolean).length;

  const renderTile = (item: GridMenu) => {
    const Icon = item.icon;
    return (
      <button
        key={item.to}
        type="button"
        onClick={() => navigate(item.to)}
        className="flex min-h-[88px] flex-col items-center justify-center gap-1.5 rounded-2xl border border-gray-100 bg-white px-2 py-3 text-center shadow-[0_1px_4px_rgb(15_23_42/0.04)] transition hover:-translate-y-0.5 hover:border-[#134E3E]/25 hover:shadow-md active:scale-[0.97] sm:min-h-[108px] sm:gap-2 sm:px-3 sm:py-4"
      >
        <div
          className={`flex h-10 w-10 items-center justify-center rounded-xl sm:h-11 sm:w-11 ${item.iconBg} ${item.iconColor}`}
        >
          <Icon className="h-5 w-5" />
        </div>
        <span className="line-clamp-2 text-[11px] font-bold leading-tight text-gray-800 sm:text-xs">
          {isFinanceRole && item.financeLabel ? item.financeLabel : item.label}
        </span>
      </button>
    );
  };

  return (
    <div className="flex min-h-dvh flex-col bg-[#F4F6F8] pb-8">
      {/* Header Beranda Hijau Zamrud — menyatu mulus dengan Status Bar Android */}
      <header className="kasmini-header-curve px-4 pb-5 pt-2 text-white shadow-md">
        <div className="mx-auto max-w-5xl">
          {/* Baris Navigasi Atas */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onOpenDrawer}
                aria-label="Buka menu navigasi"
                className="flex h-9 w-9 items-center justify-center rounded-full hover:bg-white/15 lg:hidden"
              >
                <Menu className="h-5 w-5" />
              </button>

              <div className="inline-flex h-7 items-center gap-1.5 rounded-full bg-white/12 px-2.5 text-[11px] font-extrabold tracking-wide">
                <span>ARISCA</span>
                <span className="rounded-full bg-white px-1.5 py-0.5 text-[9px] leading-none text-[#134E3E]">
                  POS
                </span>
              </div>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setOnboardingOpen(true)}
                className="inline-flex h-7 items-center gap-1 rounded-full bg-[#5CC98D] px-2.5 text-[11px] font-extrabold text-[#0E3B2F] hover:opacity-95"
              >
                <BookOpenCheck className="h-3.5 w-3.5" />
                <span>Panduan</span>
              </button>
              <button
                type="button"
                onClick={() => void handleSync()}
                aria-label="Sinkronisasi data"
                className="inline-flex h-7 items-center gap-1 rounded-full bg-white/15 px-2.5 text-[11px] font-semibold hover:bg-white/25"
              >
                {syncReport?.online ? (
                  <Cloud className="h-3.5 w-3.5 text-[#5CC98D]" />
                ) : (
                  <CloudOff className="h-3.5 w-3.5 text-amber-300" />
                )}
                <span className="hidden sm:inline">
                  {syncReport?.online ? 'Online' : 'Offline'}
                </span>
              </button>
            </div>
          </div>

          {/* Ringkasan KPI Hari Ini — Grid 2 Kolom Simetris Anti-Lipat */}
          <div className="mt-3.5">
            {isStockRole ? (
              <div className="rounded-2xl bg-white/10 px-3.5 py-3 backdrop-blur-xs">
                <div className="flex items-center gap-2 text-xs font-extrabold uppercase tracking-wide text-[#5CC98D]">
                  <Boxes className="h-4 w-4" />
                  <span>Bagian Gudang &amp; Stok Barang</span>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-white/85">
                  Kelola barang baru, terima stok masuk, dan pengecekan stok fisik di rak (Stock Opname).
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2.5">
                <div className="rounded-2xl bg-white/10 px-3.5 py-2.5 backdrop-blur-xs">
                  <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-white/75">
                    <ShoppingCart className="h-3 w-3 text-[#5CC98D]" />
                    <span>Omzet Hari Ini</span>
                  </div>
                  <p className="mt-1 truncate text-base font-extrabold tabular-nums text-white sm:text-lg">
                    {formatRp(dashboard?.today_sales ?? 0)}
                  </p>
                  <p className="mt-0.5 flex items-center gap-1 text-[11px] text-white/75">
                    <ReceiptText className="h-3 w-3" />
                    <span>{dashboard?.today_transactions ?? 0} Nota hari ini</span>
                  </p>
                </div>

                {canViewProfit ? (
                  <div className="rounded-2xl bg-white/10 px-3.5 py-2.5 backdrop-blur-xs">
                    <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-emerald-200">
                      <Wallet className="h-3 w-3 text-[#5CC98D]" />
                      <span>Untung Bersih</span>
                    </div>
                    <p className="mt-1 truncate text-base font-extrabold tabular-nums text-[#5CC98D] sm:text-lg">
                      {formatRp(dashboard?.today_profit ?? 0)}
                    </p>
                    <p className="mt-0.5 truncate text-[11px] text-amber-200/95">
                      {(dashboard?.pending_sync_count ?? 0) > 0
                        ? `${dashboard?.pending_sync_count} data menunggu sync`
                        : 'Semua data tersimpan aman'}
                    </p>
                  </div>
                ) : (
                  <div className="rounded-2xl bg-white/10 px-3.5 py-2.5 backdrop-blur-xs">
                    <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-white/75">
                      <ReceiptText className="h-3 w-3 text-[#5CC98D]" />
                      <span>Status Kasir</span>
                    </div>
                    <p className="mt-1 truncate text-base font-extrabold text-white sm:text-lg">
                      {dashboard?.active_shift ? 'Laci Terbuka' : 'Belum Buka'}
                    </p>
                    <p className="mt-0.5 truncate text-[11px] text-white/75">
                      {(dashboard?.pending_sync_count ?? 0) > 0
                        ? `${dashboard?.pending_sync_count} nota antre sync`
                        : 'Mode Offline Aktif'}
                    </p>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Konten Utama Beranda */}
      <main className="mx-auto w-full max-w-5xl flex-1 space-y-3.5 px-4 pt-3.5">
        {/* Pengingat Keamanan Go-Live jika Owner masih memakai password/PIN bawaan */}
        {isOwner && defaultOwnerWarning && (
          <div className="flex items-center justify-between gap-3 rounded-2xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-amber-950">
            <div className="flex min-w-0 items-center gap-2.5">
              <ShieldAlert className="h-5 w-5 shrink-0 text-amber-600" />
              <div className="min-w-0">
                <p className="text-xs font-extrabold">Keamanan Go-Live: Ganti Sandi &amp; PIN Bawaan</p>
                <p className="text-[11px] text-amber-800">
                  Akun Pemilik Toko masih memakai kata sandi / PIN awal. Ubah segera sebelum dipakai harian.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => navigate('/settings')}
              className="shrink-0 rounded-full bg-amber-600 px-3 py-1.5 text-[11px] font-extrabold text-white hover:bg-amber-700"
            >
              Ubah
            </button>
          </div>
        )}

        {/* Tombol Utama Transaksi Kasir — Paling Atas untuk Akses Checkout Cepat */}
        {canUser(user?.role, user?.permissions, 'checkout') && (
          <button
            type="button"
            onClick={() => navigate('/cashier')}
            className="flex w-full items-center justify-between gap-3 rounded-2xl bg-[#134E3E] px-4 py-3.5 text-left text-white shadow-md shadow-[#134E3E]/20 transition hover:bg-[#0E3B2F] active:scale-[0.99]"
          >
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/15">
                <ShoppingCart className="h-5 w-5 text-[#5CC98D]" />
              </div>
              <div className="min-w-0">
                <p className="text-sm font-extrabold tracking-tight sm:text-base">
                  Buka Transaksi Kasir
                </p>
                <p className="truncate text-[11px] text-white/80">
                  Scan barang, hitung otomatis &amp; proses checkout cepat
                </p>
              </div>
            </div>
            <ChevronRight className="h-5 w-5 shrink-0 text-white/80" />
          </button>
        )}

        {/* 1 Kartu Terpadu: Identitas Toko & Akun Aktif (Ringkas & Bersih) */}
        <section className="rounded-2xl border border-gray-100 bg-white px-3.5 py-3 shadow-[0_1px_6px_rgb(15_23_42/0.04)]">
          <div className="flex items-center justify-between gap-2.5">
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 flex-col items-center justify-center rounded-xl border border-gray-100 bg-[#F9FAFB]">
                <span className="text-sm font-black leading-none tracking-tighter">
                  <span className="text-red-600">A</span>
                  <span className="text-blue-800">P</span>
                </span>
                <span className="text-[6.5px] font-bold text-red-600">ARISCA</span>
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <h2 className="truncate text-sm font-extrabold uppercase tracking-tight text-gray-900">
                    {dashboard?.store.name ?? 'ARISCA PLASTIK'}
                  </h2>
                </div>
                <p className="mt-0.5 flex items-center gap-1 truncate text-[11px] text-gray-500">
                  <MapPin className="h-3 w-3 shrink-0 text-gray-400" />
                  <span className="truncate">
                    {dashboard?.store.address ?? 'Jl. Bunggasi, Anduonohu Kendari'}
                  </span>
                </p>
              </div>
            </div>

            {canUser(user?.role, user?.permissions, 'manage_settings') && (
              <button
                type="button"
                onClick={() => navigate('/settings')}
                aria-label="Ubah info toko"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-gray-400 hover:bg-gray-100 hover:text-gray-700"
              >
                <Edit3 className="h-4 w-4" />
              </button>
            )}
          </div>

          <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-gray-100 pt-2">
            <div className="flex min-w-0 items-center gap-2">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[#E6F4EF] text-[11px] font-extrabold text-[#134E3E]">
                {(user?.full_name ?? 'O').slice(0, 1).toUpperCase()}
              </span>
              <span className="truncate text-xs font-bold text-[#134E3E]">
                {user?.full_name} • {formatRoleLabel(user?.role)}
              </span>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => navigate('/change-password')}
                aria-label="Ganti kata sandi"
                title="Ganti kata sandi"
                className="flex h-7 w-7 items-center justify-center rounded-full text-gray-400 hover:bg-gray-100 hover:text-gray-700"
              >
                <Pencil className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => void handleLogout()}
                aria-label="Keluar akun"
                title="Keluar akun"
                className="flex h-7 w-7 items-center justify-center rounded-full text-[#E5484D] hover:bg-red-50"
              >
                <LogOut className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </section>

        {/* Peringatan Stok Minus (jika ada) */}
        {(dashboard?.negative_stock_alerts ?? 0) > 0 && isOwner && (
          <div className="flex items-center justify-between gap-2 rounded-2xl bg-[#FEE2E2] px-3.5 py-2.5 text-xs font-semibold text-[#E5484D]">
            <span className="flex items-center gap-2 leading-snug">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{dashboard?.negative_stock_alerts} barang stoknya minus, segera cek gudang.</span>
            </span>
            <button
              type="button"
              onClick={() => navigate('/stock')}
              className="shrink-0 rounded-lg bg-[#E5484D] px-2.5 py-1 text-[11px] font-bold text-white"
            >
              Cek
            </button>
          </div>
        )}

        {/* Strip Panduan Persiapan Ringkas (1 Baris — Tidak Menutupi Menu Utama) */}
        {isOwner && checklistVisible && (
          <div className="flex items-center justify-between gap-2 rounded-2xl border border-[#1F7A5A]/20 bg-[#E6F4EF]/70 px-3.5 py-2.5">
            <button
              type="button"
              onClick={() => setOnboardingOpen(true)}
              className="flex min-w-0 flex-1 items-center gap-2 text-left"
            >
              <Sparkles className="h-4 w-4 shrink-0 text-amber-500" />
              <div className="min-w-0">
                <p className="truncate text-xs font-extrabold text-[#134E3E]">
                  Persiapan Toko ({readinessDoneCount}/4 siap)
                </p>
                <p className="truncate text-[11px] text-[#134E3E]/75">
                  Ketuk untuk panduan singkat 4 langkah
                </p>
              </div>
              <ChevronRight className="ml-auto h-4 w-4 shrink-0 text-[#134E3E]/60" />
            </button>
            <button
              type="button"
              onClick={dismissChecklist}
              aria-label="Sembunyikan strip panduan"
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[#134E3E]/60 hover:bg-white/60"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Bagian 1: Menu Operasional Harian */}
        {dailyMenus.length > 0 && (
          <section aria-label="Menu Operasional Harian" className="space-y-2">
            <h3 className="px-0.5 text-[11px] font-extrabold uppercase tracking-wider text-gray-500">
              Operasional Harian
            </h3>
            <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-6 sm:gap-3">
              {dailyMenus.map(renderTile)}
            </div>
          </section>
        )}

        {/* Bagian 2: Keuangan, Harga & Pengaturan */}
        {manageMenus.length > 0 && (
          <section aria-label="Keuangan dan Pengaturan" className="space-y-2">
            <h3 className="px-0.5 text-[11px] font-extrabold uppercase tracking-wider text-gray-500">
              Keuangan, Harga &amp; Pengaturan
            </h3>
            <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-5 sm:gap-3">
              {manageMenus.map(renderTile)}
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
