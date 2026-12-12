import { lazy, Suspense, useEffect } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { AppShell } from './components/AppShell';
import { OnboardingModal } from './components/OnboardingModal';
import { LoginPage } from './features/auth/LoginPage';
import { DashboardPage } from './features/dashboard/DashboardPage';
import { CashierPage } from './features/pos-cashier/CashierPage';
import { StockPage } from './features/stock/StockPage';
import { usePosStore } from './stores/usePosStore';
import type { PermissionKey } from './types/pos';
import { canUser } from './utils/format';

// Lazy-load secondary and chart-heavy modules to keep initial Android WebView bundle fast
const CostingEnginePage = lazy(() =>
  import('./features/costing/CostingEnginePage').then((m) => ({ default: m.CostingEnginePage })),
);
const CustomersPage = lazy(() =>
  import('./features/customers/CustomersPage').then((m) => ({ default: m.CustomersPage })),
);
const ExpensesPage = lazy(() =>
  import('./features/expenses/ExpensesPage').then((m) => ({ default: m.ExpensesPage })),
);
const FraudAuditPage = lazy(() =>
  import('./features/fraud-audit/FraudAuditPage').then((m) => ({ default: m.FraudAuditPage })),
);
const LogCenterPage = lazy(() =>
  import('./features/diagnostics/LogCenterPage').then((m) => ({ default: m.LogCenterPage })),
);
const ProductFormPage = lazy(() =>
  import('./features/products/ProductFormPage').then((m) => ({ default: m.ProductFormPage })),
);
const ProductsPage = lazy(() =>
  import('./features/products/ProductsPage').then((m) => ({ default: m.ProductsPage })),
);
const ReportsPage = lazy(() =>
  import('./features/reports/ReportsPage').then((m) => ({ default: m.ReportsPage })),
);
const SettingsPage = lazy(() =>
  import('./features/settings/SettingsPage').then((m) => ({ default: m.SettingsPage })),
);
const ShippingPage = lazy(() =>
  import('./features/shipping/ShippingPage').then((m) => ({ default: m.ShippingPage })),
);
const TaxAssistantPage = lazy(() =>
  import('./features/tax/TaxAssistantPage').then((m) => ({ default: m.TaxAssistantPage })),
);
const TransactionsPage = lazy(() =>
  import('./features/transactions/TransactionsPage').then((m) => ({ default: m.TransactionsPage })),
);
const WholesalePage = lazy(() =>
  import('./features/wholesale/WholesalePage').then((m) => ({ default: m.WholesalePage })),
);

function RouteLoadingFallback() {
  return (
    <div className="flex min-h-[50dvh] items-center justify-center p-8 text-xs font-bold text-[#134E3E]">
      Memuat halaman...
    </div>
  );
}

function GuardedRoute({
  perm,
  children,
}: {
  perm?: PermissionKey | PermissionKey[];
  children: React.ReactNode;
}) {
  const user = usePosStore((s) => s.user);
  if (!user) return <Navigate to="/login" replace />;
  if (perm) {
    const perms = Array.isArray(perm) ? perm : [perm];
    const allowed = perms.some((p) => canUser(user.role, user.permissions, p));
    if (!allowed) {
      return <Navigate to="/" replace />;
    }
  }
  return <>{children}</>;
}

export function App() {
  const user = usePosStore((s) => s.user);
  const mobileDrawerOpen = usePosStore((s) => s.mobileDrawerOpen);
  const setMobileDrawerOpen = usePosStore((s) => s.setMobileDrawerOpen);
  const navHistory = usePosStore((s) => s.navHistory);
  const popPreviousRoute = usePosStore((s) => s.popPreviousRoute);
  const location = useLocation();
  const navigate = useNavigate();

  // Bridge for Android hardware/gesture Back button in MainActivity.kt:
  // 1) Close open modal/drawer first; 2) Navigate back from sub-pages; 3) Return false at root to trigger exit confirmation popup
  useEffect(() => {
    const win = window as unknown as { __ariscaHandleAndroidBack?: () => boolean };
    win.__ariscaHandleAndroidBack = () => {
      if (usePosStore.getState().mobileDrawerOpen) {
        usePosStore.getState().setMobileDrawerOpen(false);
        return true;
      }
      const openDialogs = Array.from(document.querySelectorAll<HTMLDialogElement>('dialog[open]'));
      if (openDialogs.length > 0) {
        openDialogs[openDialogs.length - 1].close();
        return true;
      }
      if (!user || location.pathname === '/login') {
        return false;
      }
      const roleHome =
        user.role === 'DEV'
          ? '/logs'
          : user.role === 'KASIR'
            ? '/cashier'
            : user.role === 'ADMIN_STOK'
              ? '/stock'
              : user.role === 'ADMIN_KEUANGAN'
                ? '/reports'
                : '/';
      if (location.pathname === roleHome) {
        return false;
      }
      const hasPrev = navHistory.some((p) => p !== location.pathname);
      if (hasPrev) {
        const prev = popPreviousRoute(location.pathname, roleHome);
        navigate(prev, { replace: true });
        return true;
      }
      return false;
    };
    return () => {
      delete win.__ariscaHandleAndroidBack;
    };
  }, [user, location.pathname, navHistory, popPreviousRoute, navigate]);

  if (!user) {
    return (
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="*" element={<Navigate to="/login" replace />} />
      </Routes>
    );
  }

  return (
    <AppShell drawerOpen={mobileDrawerOpen} onCloseDrawer={() => setMobileDrawerOpen(false)}>
      <Suspense fallback={<RouteLoadingFallback />}>
        <Routes>
          <Route path="/" element={<DashboardPage onOpenDrawer={() => setMobileDrawerOpen(true)} />} />
          <Route path="/cashier" element={<GuardedRoute perm="checkout"><CashierPage /></GuardedRoute>} />
          <Route path="/products" element={<GuardedRoute perm="manage_products"><ProductsPage /></GuardedRoute>} />
          <Route path="/products/new" element={<GuardedRoute perm="manage_products"><ProductFormPage /></GuardedRoute>} />
          <Route path="/products/:id/edit" element={<GuardedRoute perm="manage_products"><ProductFormPage /></GuardedRoute>} />
          <Route path="/stock" element={<GuardedRoute perm="manage_stock"><StockPage /></GuardedRoute>} />
          <Route path="/wholesale" element={<GuardedRoute perm="manage_wholesale"><WholesalePage /></GuardedRoute>} />
          <Route path="/transactions" element={<GuardedRoute perm={['checkout', 'finance_readonly', 'view_reports']}><TransactionsPage /></GuardedRoute>} />
          <Route path="/expenses" element={<GuardedRoute perm={['manage_expenses', 'finance_readonly']}><ExpensesPage /></GuardedRoute>} />
          <Route path="/customers" element={<GuardedRoute perm="manage_customers"><CustomersPage /></GuardedRoute>} />
          <Route path="/shipping" element={<GuardedRoute perm="print_shipping_label"><ShippingPage /></GuardedRoute>} />
          <Route path="/reports" element={<GuardedRoute perm={['view_reports', 'finance_readonly']}><ReportsPage /></GuardedRoute>} />
          <Route path="/tax" element={<GuardedRoute perm={['view_reports', 'finance_readonly']}><TaxAssistantPage /></GuardedRoute>} />
          <Route path="/costing" element={<GuardedRoute perm={['manage_costing', 'manage_pricing']}><CostingEnginePage /></GuardedRoute>} />
          <Route path="/fraud-audit" element={<GuardedRoute perm={['view_audit_fraud', 'finance_readonly']}><FraudAuditPage /></GuardedRoute>} />
          <Route path="/logs" element={<GuardedRoute perm="view_diagnostics"><LogCenterPage /></GuardedRoute>} />
          <Route path="/settings" element={<GuardedRoute perm="manage_settings"><SettingsPage /></GuardedRoute>} />
          <Route path="/settings/staff" element={<GuardedRoute perm="manage_users"><SettingsPage initialSection="staff" /></GuardedRoute>} />
          <Route path="/staff" element={<GuardedRoute perm="manage_users"><SettingsPage initialSection="staff" /></GuardedRoute>} />
          <Route path="/security" element={<GuardedRoute perm="manage_users"><SettingsPage initialSection="staff" /></GuardedRoute>} />
          <Route path="/settings/payment-methods" element={<GuardedRoute perm="manage_settings"><SettingsPage initialSection="metode" /></GuardedRoute>} />
          <Route path="/payment-methods" element={<GuardedRoute perm="manage_settings"><SettingsPage initialSection="metode" /></GuardedRoute>} />
          <Route path="/settings/password" element={<SettingsPage initialSection="password" />} />
          <Route path="/change-password" element={<SettingsPage initialSection="password" />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
      <OnboardingModal />
    </AppShell>
  );
}
