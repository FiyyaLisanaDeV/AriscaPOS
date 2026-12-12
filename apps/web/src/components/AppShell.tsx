import {
  Activity,
  BarChart3,
  BookOpenCheck,
  Boxes,
  Calculator,
  ChevronRight,
  KeyRound,
  Landmark,
  LogOut,
  Menu,
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  Printer,
  ReceiptText,
  RefreshCw,
  Settings,
  Shield,
  ShieldAlert,
  ShoppingCart,
  Store,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { logCenter } from '../services/diagnostics/logCenter';
import { posApi } from '../services/transport';
import { triggerHaptic } from '../services/hardware/haptics';
import { usePosStore } from '../stores/usePosStore';
import type { PermissionKey } from '../types/pos';
import { canUser, formatRoleLabel } from '../utils/format';

interface NavEntry {
  label: string;
  financeLabel?: string;
  to: string;
  icon: typeof Store;
  perm?: PermissionKey | PermissionKey[];
  dividerBefore?: boolean;
}

const NAV_ITEMS: NavEntry[] = [
  { label: 'BERANDA TOKO', to: '/', icon: Store },
  { label: 'KASIR / TRANSAKSI', to: '/cashier', icon: ShoppingCart, perm: 'checkout' },
  { label: 'DAFTAR BARANG', to: '/products', icon: Package, perm: 'manage_products' },
  { label: 'MANAJEMEN STOK', to: '/stock', icon: Boxes, perm: 'manage_stock' },
  {
    label: 'RIWAYAT NOTA',
    to: '/transactions',
    icon: ReceiptText,
    perm: ['checkout', 'finance_readonly', 'view_reports'],
  },
  { label: 'PENGELUARAN TOKO', to: '/expenses', icon: Wallet, perm: ['manage_expenses', 'finance_readonly'] },
  { label: 'LAPORAN USAHA', to: '/reports', icon: BarChart3, perm: 'view_reports' },
  { label: 'PAJAK TOKO', to: '/tax', icon: Landmark, perm: ['view_reports', 'finance_readonly'] },
  { label: 'CETAK RESI', to: '/shipping', icon: Printer, perm: 'print_shipping_label' },
  {
    label: 'MODAL & HARGA JUAL',
    to: '/costing',
    icon: Calculator,
    perm: 'manage_costing',
    dividerBefore: true,
  },
  {
    label: 'PENGAWASAN & IZIN',
    financeLabel: 'SETORAN KASIR',
    to: '/fraud-audit',
    icon: ShieldAlert,
    perm: ['view_audit_fraud', 'finance_readonly'],
  },
  { label: 'PENGATURAN TOKO', to: '/settings', icon: Settings, perm: 'manage_settings' },
  { label: 'KELOLA KARYAWAN', to: '/security', icon: Shield, perm: 'manage_users' },
  { label: 'LOG CENTER', to: '/logs', icon: Activity, perm: 'view_diagnostics' },
  { label: 'GANTI SANDI', to: '/change-password', icon: KeyRound },
];

const SIDEBAR_PREF_KEY = 'kasmini_sidebar_expanded_v1';

interface AppShellProps {
  drawerOpen: boolean;
  onCloseDrawer: () => void;
  children: ReactNode;
}

export function AppShell({ drawerOpen, onCloseDrawer, children }: AppShellProps) {
  const {
    user,
    dashboard,
    resetSession,
    recordRoute,
    setOnboardingOpen,
    setMobileDrawerOpen,
    syncReport,
    runSync,
    toast,
    showToast,
  } = usePosStore();
  const location = useLocation();
  const navigate = useNavigate();
  const drawerRef = useRef<HTMLDialogElement>(null);
  const toastPopoverRef = useRef<HTMLDivElement>(null);

  // Keep Toast in the browser Top Layer via Popover API so it stays visible ABOVE open <dialog> modals
  useEffect(() => {
    const el = toastPopoverRef.current as (HTMLDivElement & { showPopover?: () => void; hidePopover?: () => void }) | null;
    if (!el) return;
    try {
      if (toast) {
        if (!el.matches(':popover-open')) {
          el.showPopover?.();
        }
      } else if (el.matches(':popover-open')) {
        el.hidePopover?.();
      }
    } catch {
      // Fallback gracefully on runtimes without Popover API
    }
  }, [toast]);

  // Stable explicit expand/collapse state without mouse-hover layout reflow jitter
  const [isSidebarExpanded, setIsSidebarExpanded] = useState<boolean>(() => {
    if (typeof window === 'undefined') return true;
    try {
      const saved = window.localStorage.getItem(SIDEBAR_PREF_KEY);
      if (saved === 'true') return window.innerWidth >= 1280;
      if (saved === 'false') return false;
    } catch {
      // ignore storage errors
    }
    return window.innerWidth >= 1360;
  });

  // Floating tooltip pill for collapsed desktop sidebar (never clipped, never shifts layout)
  const [floatingTip, setFloatingTip] = useState<{ label: string; top: number } | null>(null);
  const [diagAlertCount, setDiagAlertCount] = useState<number>(() =>
    user?.role === 'DEV' ? logCenter.getAlertCount() : 0,
  );

  useEffect(() => {
    if (user?.role !== 'DEV') {
      setDiagAlertCount(0);
      return;
    }
    setDiagAlertCount(logCenter.getAlertCount());
    return logCenter.subscribe(() => {
      setDiagAlertCount(logCenter.getAlertCount());
    });
  }, [user?.role]);

  // Record every distinct visited route so the Header Back button always knows the exact previous page
  useEffect(() => {
    recordRoute(location.pathname);
    setFloatingTip(null);
  }, [location.pathname, recordRoute]);

  // Auto-collapse smoothly on narrower desktop screens (< 1280px) so main content stays roomy
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(max-width: 1279px)');
    const handleViewportChange = (e: MediaQueryListEvent | MediaQueryList) => {
      if (e.matches) {
        setIsSidebarExpanded(false);
        setFloatingTip(null);
      }
    };
    handleViewportChange(mq);
    mq.addEventListener('change', handleViewportChange);
    return () => mq.removeEventListener('change', handleViewportChange);
  }, []);

  useEffect(() => {
    const el = drawerRef.current;
    if (!el) return;
    if (drawerOpen && !el.open) el.showModal();
    else if (!drawerOpen && el.open) el.close();
  }, [drawerOpen]);

  const toggleSidebar = () => {
    setFloatingTip(null);
    setIsSidebarExpanded((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(SIDEBAR_PREF_KEY, String(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  const visibleNav = NAV_ITEMS.filter((item) => {
    if (!item.perm) return true;
    const perms = Array.isArray(item.perm) ? item.perm : [item.perm];
    return perms.some((p) => canUser(user?.role, user?.permissions, p));
  });

  const handleLogout = async () => {
    await posApi.logout();
    resetSession();
    onCloseDrawer();
    navigate('/login', { replace: true });
  };

  const handleQuickSync = async () => {
    const res = await runSync();
    if (res.online) {
      showToast(`Data toko berhasil disinkronkan (${res.pushed_count} terkirim, ${res.pulled_count} diterima)`);
    } else {
      showToast(`Tersimpan aman di perangkat (${res.pending_remaining} data menunggu koneksi)`, 'info');
    }
  };

  const showFloatingLabel = (e: React.MouseEvent<HTMLElement>, label: string, collapsed: boolean) => {
    if (!collapsed) return;
    const rect = e.currentTarget.getBoundingClientRect();
    setFloatingTip({ label, top: rect.top + rect.height / 2 });
  };

  const renderSidebarContent = ({ isMobile, collapsed }: { isMobile: boolean; collapsed: boolean }) => (
    <div className="flex h-full flex-col bg-[#155142] text-white select-none overflow-hidden">
      {/* Header Profile & Explicit Toggle Icon */}
      <div
        className={`flex items-center bg-[#1F5E4E] border-b border-white/10 ${
          collapsed ? 'flex-col gap-2.5 px-2 py-3.5' : 'justify-between px-4 py-4'
        }`}
      >
        <div className={`flex items-center min-w-0 ${collapsed ? 'justify-center' : 'gap-3'}`}>
          <div
            title={`${user?.full_name ?? 'Pemilik Toko'} (${formatRoleLabel(user?.role)})`}
            className={`flex shrink-0 items-center justify-center rounded-full bg-white font-extrabold text-[#134E3E] ${
              collapsed ? 'h-9 w-9 text-xs' : 'h-11 w-11 text-base'
            }`}
          >
            {(user?.full_name ?? 'O').slice(0, 2).toUpperCase()}
          </div>
          {!collapsed && (
            <div className="min-w-0">
              <p className="truncate text-sm font-bold">{user?.full_name}</p>
              <span
                className={`inline-block rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                  user?.role === 'ADMIN_STOK'
                    ? 'bg-amber-400/25 text-amber-200'
                    : user?.role === 'ADMIN_KEUANGAN'
                      ? 'bg-sky-400/25 text-sky-200'
                      : 'bg-[#5CC98D]/20 text-[#5CC98D]'
                }`}
              >
                {formatRoleLabel(user?.role)}
              </span>
            </div>
          )}
        </div>

        {isMobile ? (
          <button
            type="button"
            onClick={onCloseDrawer}
            aria-label="Tutup menu"
            className="flex h-9 w-9 items-center justify-center rounded-full hover:bg-white/15"
          >
            <X className="h-5 w-5" />
          </button>
        ) : (
          <button
            type="button"
            onClick={toggleSidebar}
            aria-expanded={!collapsed}
            aria-label={collapsed ? 'Lebarkan menu samping' : 'Kecilkan menu samping'}
            onMouseEnter={(e) =>
              showFloatingLabel(e, collapsed ? 'Lebarkan Menu' : 'Kecilkan Menu', collapsed)
            }
            onMouseLeave={() => setFloatingTip(null)}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/10 text-white hover:bg-white/20 transition"
          >
            {collapsed ? <PanelLeftOpen className="h-5 w-5" /> : <PanelLeftClose className="h-5 w-5" />}
          </button>
        )}
      </div>

      {/* Navigation Links */}
      <nav aria-label="Menu utama toko" className="flex-1 overflow-y-auto overflow-x-hidden px-2.5 py-3 space-y-1">
        {visibleNav.map((item) => {
          const Icon = item.icon;
          const active =
            item.to === '/'
              ? location.pathname === '/'
              : location.pathname === item.to || location.pathname.startsWith(`${item.to}/`);
          const label = user?.role === 'ADMIN_KEUANGAN' && item.financeLabel ? item.financeLabel : item.label;
          return (
            <div key={item.to}>
              {item.dividerBefore && <hr className="my-2.5 border-white/15" />}
              <Link
                to={item.to}
                aria-label={label}
                aria-current={active ? 'page' : undefined}
                onMouseEnter={(e) => showFloatingLabel(e, label, collapsed)}
                onMouseLeave={() => setFloatingTip(null)}
                onClick={(e) => {
                  onCloseDrawer();
                  setFloatingTip(null);
                  // Prevent pushing duplicate history entries if already on this exact route
                  if (location.pathname === item.to) {
                    e.preventDefault();
                  }
                }}
                className={`flex items-center rounded-xl py-2.5 text-[13px] font-semibold transition ${
                  collapsed ? 'justify-center px-2' : 'justify-between px-3.5'
                } ${
                  active
                    ? 'bg-white text-[#134E3E] font-extrabold shadow-xs'
                    : 'text-white/90 hover:bg-white/12'
                }`}
              >
                <span className="flex items-center gap-3 min-w-0">
                  <Icon className="h-5 w-5 shrink-0" />
                  {!collapsed && <span className="truncate">{label}</span>}
                </span>
                {!collapsed && (
                  <span className="flex items-center gap-1.5 shrink-0">
                    {item.to === '/logs' && user?.role === 'DEV' && diagAlertCount > 0 && (
                      <span className="rounded-full bg-rose-500 px-1.5 py-0.5 text-[10px] font-extrabold text-white">
                        {diagAlertCount}
                      </span>
                    )}
                    <ChevronRight className={`h-4 w-4 shrink-0 ${active ? 'opacity-90' : 'opacity-45'}`} />
                  </span>
                )}
              </Link>
            </div>
          );
        })}

        <hr className="my-2.5 border-white/15" />

        {/* Interactive Onboarding & Role Guide Launcher */}
        <button
          type="button"
          aria-label="Panduan Pemakaian Toko"
          onMouseEnter={(e) => showFloatingLabel(e, 'PANDUAN PEMAKAIAN', collapsed)}
          onMouseLeave={() => setFloatingTip(null)}
          onClick={() => {
            onCloseDrawer();
            setFloatingTip(null);
            setOnboardingOpen(true);
          }}
          className={`flex w-full items-center rounded-xl py-2.5 text-[13px] font-semibold text-[#9AF0C2] hover:bg-white/12 transition ${
            collapsed ? 'justify-center px-2' : 'justify-between px-3.5'
          }`}
        >
          <span className="flex items-center gap-3 min-w-0">
            <BookOpenCheck className="h-5 w-5 shrink-0" />
            {!collapsed && <span className="truncate">PANDUAN TOKO</span>}
          </span>
          {!collapsed && <ChevronRight className="h-4 w-4 opacity-50" />}
        </button>

        <button
          type="button"
          aria-label="Keluar dari akun"
          onMouseEnter={(e) => showFloatingLabel(e, 'KELUAR AKUN', collapsed)}
          onMouseLeave={() => setFloatingTip(null)}
          onClick={() => void handleLogout()}
          className={`mt-1 flex w-full items-center rounded-xl py-2.5 text-[13px] font-semibold text-red-200 hover:bg-red-500/20 transition ${
            collapsed ? 'justify-center px-2' : 'justify-between px-3.5'
          }`}
        >
          <span className="flex items-center gap-3">
            <LogOut className="h-5 w-5 shrink-0" />
            {!collapsed && <span>KELUAR AKUN</span>}
          </span>
        </button>
      </nav>

      {/* Footer Sync & Version */}
      <div className={`border-t border-white/15 ${collapsed ? 'p-2' : 'p-3.5'} space-y-2`}>
        <button
          type="button"
          onClick={() => void handleQuickSync()}
          onMouseEnter={(e) =>
            showFloatingLabel(
              e,
              syncReport?.online
                ? 'Tersambung ke Server'
                : `Tersimpan di Perangkat (${dashboard?.pending_sync_count ?? 0} belum kirim)`,
              collapsed,
            )
          }
          onMouseLeave={() => setFloatingTip(null)}
          className={`relative flex w-full items-center rounded-xl bg-white/10 text-xs font-semibold hover:bg-white/15 transition ${
            collapsed ? 'justify-center p-2.5' : 'justify-between px-3 py-2'
          }`}
        >
          <span className="flex items-center gap-2 min-w-0">
            <RefreshCw className="h-4 w-4 shrink-0" />
            {!collapsed && (
              <span className="truncate">
                {syncReport?.online ? 'Tersambung Online' : 'Tersimpan Offline'}
              </span>
            )}
          </span>
          {collapsed ? (
            (dashboard?.pending_sync_count ?? 0) > 0 && (
              <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-400 px-1 text-[9px] font-black text-gray-900">
                {dashboard?.pending_sync_count}
              </span>
            )
          ) : (
            <span className="shrink-0 rounded-full bg-[#5CC98D]/20 px-2 py-0.5 text-[11px] text-[#5CC98D]">
              {dashboard?.pending_sync_count ?? 0} antre
            </span>
          )}
        </button>
        {!collapsed && (
          <p className="text-center text-[11px] text-white/60">
            Arisca POS • v2.5.0 ({posApi.mode === 'tauri-native' ? 'Aplikasi Desktop/HP' : 'Mode Offline'})
          </p>
        )}
      </div>
    </div>
  );

  const roleTabs = (() => {
    if (!user) return [] as Array<{ label: string; to: string; icon: typeof Store }>;
    if (user.role === 'KASIR') {
      return [
        { label: 'Kasir', to: '/cashier', icon: ShoppingCart },
        { label: 'Riwayat', to: '/transactions', icon: ReceiptText },
        { label: 'Pelanggan', to: '/customers', icon: Users },
        { label: 'Resi', to: '/shipping', icon: Printer },
      ];
    }
    if (user.role === 'ADMIN_STOK') {
      return [
        { label: 'Stok', to: '/stock', icon: Boxes },
        { label: 'Barang', to: '/products', icon: Package },
        { label: 'Beranda', to: '/', icon: Store },
      ];
    }
    if (user.role === 'ADMIN_KEUANGAN') {
      return [
        { label: 'Laporan', to: '/reports', icon: BarChart3 },
        { label: 'Pajak', to: '/tax', icon: Landmark },
        { label: 'Biaya', to: '/expenses', icon: Wallet },
        { label: 'Nota', to: '/transactions', icon: ReceiptText },
      ];
    }
    return [
      { label: 'Beranda', to: '/', icon: Store },
      { label: 'Kasir', to: '/cashier', icon: ShoppingCart },
      { label: 'Stok', to: '/stock', icon: Boxes },
      { label: 'Laporan', to: '/reports', icon: BarChart3 },
    ];
  })();

  const isFormSubRoute =
    location.pathname === '/products/new' || /^\/products\/[^/]+\/edit$/.test(location.pathname);

  return (
    <div
      style={{ '--sidebar-w': isSidebarExpanded ? '16.5rem' : '4.75rem' } as CSSProperties}
      className="flex min-h-dvh bg-[#F4F6F8]"
    >
      {/* M3 Tablet Navigation Rail (Medium Breakpoint: 768px – 1023px) */}
      <aside
        aria-label="Navigasi Tablet"
        className="hidden md:flex lg:hidden md:w-[78px] md:shrink-0 md:sticky md:top-0 md:h-dvh flex-col items-center justify-between bg-[#155142] py-3 text-white shadow-lg"
      >
        <div className="flex w-full flex-col items-center gap-2">
          <button
            type="button"
            onClick={() => setMobileDrawerOpen(true)}
            aria-label="Buka semua menu"
            className="flex h-11 w-11 items-center justify-center rounded-2xl hover:bg-white/15 transition"
          >
            <Menu className="h-5 w-5" />
          </button>

          <div className="mt-1 flex w-full flex-col items-center gap-2">
            {roleTabs.map((tab) => {
              const Icon = tab.icon;
              const active =
                tab.to === '/'
                  ? location.pathname === '/'
                  : location.pathname === tab.to || location.pathname.startsWith(`${tab.to}/`);
              return (
                <button
                  key={tab.to}
                  type="button"
                  onClick={() => {
                    triggerHaptic('tap');
                    if (location.pathname !== tab.to) navigate(tab.to);
                  }}
                  aria-current={active ? 'page' : undefined}
                  className="flex w-full flex-col items-center gap-1 py-1 text-[11px] transition"
                >
                  <span
                    className={`flex h-8 w-14 items-center justify-center rounded-full transition ${
                      active ? 'bg-[#5CC98D] text-[#0E3B2F] shadow-xs' : 'text-white/80 hover:bg-white/10'
                    }`}
                  >
                    <Icon className={`h-5 w-5 ${active ? 'stroke-[2.4]' : 'stroke-[1.9]'}`} />
                  </span>
                  <span className={active ? 'font-extrabold text-white' : 'font-medium text-white/75'}>
                    {tab.label}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <button
          type="button"
          onClick={() => void handleLogout()}
          aria-label="Keluar akun"
          title="Keluar akun"
          className="flex h-11 w-11 items-center justify-center rounded-2xl text-red-200 hover:bg-red-500/20 transition"
        >
          <LogOut className="h-5 w-5" />
        </button>
      </aside>

      {/* Desktop Sidebar (>= 1024px) — Stable width, zero hover layout-shift */}
      <aside
        className={`hidden lg:block lg:shrink-0 lg:sticky lg:top-0 lg:h-dvh shadow-lg transition-[width] duration-200 ease-out motion-reduce:transition-none ${
          isSidebarExpanded ? 'lg:w-[16.5rem]' : 'lg:w-[4.75rem]'
        }`}
      >
        {renderSidebarContent({ isMobile: false, collapsed: !isSidebarExpanded })}
      </aside>

      {/* Non-clipping Floating Label Badge for Collapsed Desktop Sidebar */}
      {!isSidebarExpanded && floatingTip && (
        <div
          style={{ top: `${floatingTip.top}px` }}
          className="pointer-events-none fixed left-[5.25rem] z-50 hidden -translate-y-1/2 rounded-xl bg-[#0E3B2F] px-3 py-1.5 text-xs font-bold text-white shadow-xl lg:block"
        >
          {floatingTip.label}
        </div>
      )}

      {/* Mobile & Tablet Modal Drawer (< 1024px) */}
      <dialog
        ref={drawerRef}
        aria-label="Menu navigasi toko"
        onClose={onCloseDrawer}
        onClick={(e) => {
          if (e.target === drawerRef.current) onCloseDrawer();
        }}
        className="mobile-drawer lg:hidden"
      >
        <div className="h-full w-[min(82vw,300px)] shadow-2xl">
          {renderSidebarContent({ isMobile: true, collapsed: false })}
        </div>
      </dialog>

      <div className="flex min-w-0 flex-1 flex-col pb-[72px] md:pb-0">{children}</div>

      {/* M3 Flexible Bottom Navigation Bar (Compact Phones < 768px) — Active Indicator Pill 56x32dp */}
      {!isFormSubRoute && user && (
        <nav
          aria-label="Navigasi cepat bawah"
          className="fixed bottom-0 left-0 right-0 z-30 flex h-16 items-center border-t border-gray-200/90 bg-white/98 px-1 shadow-[0_-2px_12px_rgb(15_23_42/0.06)] backdrop-blur-md md:hidden"
        >
          {roleTabs.map((tab) => {
            const Icon = tab.icon;
            const active =
              tab.to === '/'
                ? location.pathname === '/'
                : location.pathname === tab.to || location.pathname.startsWith(`${tab.to}/`);
            return (
              <button
                key={tab.to}
                type="button"
                onClick={() => {
                  triggerHaptic('tap');
                  if (location.pathname !== tab.to) navigate(tab.to);
                }}
                aria-current={active ? 'page' : undefined}
                className="flex h-full flex-1 flex-col items-center justify-center gap-1 transition"
              >
                <span
                  className={`flex h-8 w-14 items-center justify-center rounded-full transition-colors ${
                    active ? 'bg-[#E6F4EF] text-[#134E3E]' : 'text-gray-500'
                  }`}
                >
                  <Icon className={`h-5 w-5 ${active ? 'stroke-[2.4]' : 'stroke-[1.9]'}`} />
                </span>
                <span
                  className={`text-[11px] leading-none ${
                    active ? 'font-extrabold text-[#134E3E]' : 'font-semibold text-gray-500'
                  }`}
                >
                  {tab.label}
                </span>
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => {
              triggerHaptic('tap');
              setMobileDrawerOpen(true);
            }}
            aria-label="Buka semua menu dan keluar akun"
            className="flex h-full flex-1 flex-col items-center justify-center gap-1 transition"
          >
            <span className="flex h-8 w-14 items-center justify-center rounded-full text-gray-500 hover:bg-gray-100">
              <Menu className="h-5 w-5 stroke-[1.9]" />
            </span>
            <span className="text-[11px] font-semibold leading-none text-gray-500">Menu</span>
          </button>
        </nav>
      )}

      <div
        ref={toastPopoverRef}
        popover="manual"
        role="status"
        aria-live="polite"
        className="pointer-events-none fixed inset-x-0 top-auto bottom-20 z-[100] m-0 flex w-full justify-center border-0 bg-transparent p-0"
      >
        {toast && (
          <div
            className={`pointer-events-auto max-w-[92vw] rounded-full px-5 py-2.5 text-center text-sm font-semibold text-white shadow-xl ${
              toast.kind === 'error'
                ? 'bg-[#E5484D]'
                : toast.kind === 'info'
                  ? 'bg-[#0E3B2F]'
                  : 'bg-[#1F7A5A]'
            }`}
          >
            {toast.text}
          </div>
        )}
      </div>
    </div>
  );
}
