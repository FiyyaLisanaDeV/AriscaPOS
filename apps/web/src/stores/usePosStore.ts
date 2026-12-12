import { create } from 'zustand';
import { logCenter } from '../services/diagnostics/logCenter';
import { enterpriseApi } from '../services/enterprise/enterpriseApi';
import { taxApi } from '../services/tax/taxEngine';
import { posApi } from '../services/transport';
import type {
  DashboardSummary,
  Product,
  ProductVariant,
  PublicUser,
  SyncCycleReport,
  WholesaleTier,
} from '../types/pos';
import { resolveWholesalePrice } from '../utils/format';

const PRINTER_PREF_KEY = 'arisca_printer_config_v1';

function loadSavedPrinterConfig(): { printerName: string; paperWidth: 58 | 80 } {
  const fallback = {
    printerName: 'Browser / OS Print Dialog (58mm / 80mm)',
    paperWidth: 58 as 58 | 80,
  };
  try {
    if (typeof localStorage === 'undefined') return fallback;
    const raw = localStorage.getItem(PRINTER_PREF_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as { printerName?: string; paperWidth?: number };
    return {
      printerName: parsed.printerName || fallback.printerName,
      paperWidth: parsed.paperWidth === 80 ? 80 : 58,
    };
  } catch {
    return fallback;
  }
}

const initialPrinter = loadSavedPrinterConfig();

export interface CartEntry {
  key: string;
  product_id: string;
  variant_id: string | null;
  product_name: string;
  unit: string;
  qty: number;
  base_sell_price: number;
  unit_price: number;
  is_wholesale: boolean;
  wholesale_tiers: WholesaleTier[];
  line_discount: number;
}

interface ToastMessage {
  id: number;
  text: string;
  kind: 'success' | 'error' | 'info';
}

interface PosStoreState {
  user: PublicUser | null;
  dashboard: DashboardSummary | null;
  cart: CartEntry[];
  selectedCustomerId: string | null;
  orderDiscount: number;
  syncReport: SyncCycleReport | null;
  printerName: string;
  paperWidth: 58 | 80;
  toast: ToastMessage | null;
  navHistory: string[];
  onboardingOpen: boolean;
  mobileDrawerOpen: boolean;
  defaultOwnerWarning: boolean;

  setUser: (user: PublicUser | null) => void;
  resetSession: () => void;
  checkDefaultOwnerWarning: () => Promise<void>;
  recordRoute: (pathname: string) => void;
  popPreviousRoute: (currentPath: string, fallbackPath: string) => string;
  resetNavHistory: (initialPath?: string) => void;
  setOnboardingOpen: (open: boolean) => void;
  setMobileDrawerOpen: (open: boolean) => void;
  refreshDashboard: () => Promise<void>;
  runSync: () => Promise<SyncCycleReport>;
  addToCart: (product: Product, variant?: ProductVariant | null, qty?: number) => void;
  updateCartQty: (key: string, qty: number) => void;
  updateLineDiscount: (key: string, discount: number) => void;
  restoreCartState: (items: CartEntry[], customerId: string | null, orderDiscount: number) => void;
  removeFromCart: (key: string) => void;
  clearCart: () => void;
  setSelectedCustomerId: (id: string | null) => void;
  setOrderDiscount: (amount: number) => void;
  setPrinterConfig: (name: string, width: 58 | 80) => void;
  showToast: (text: string, kind?: ToastMessage['kind']) => void;
  clearToast: () => void;
}

export const usePosStore = create<PosStoreState>((set, get) => ({
  user: null,
  dashboard: null,
  cart: [],
  selectedCustomerId: null,
  orderDiscount: 0,
  syncReport: null,
  printerName: initialPrinter.printerName,
  paperWidth: initialPrinter.paperWidth,
  toast: null,
  navHistory: [],
  onboardingOpen: false,
  mobileDrawerOpen: false,
  defaultOwnerWarning: false,

  setUser: (user) => {
    logCenter.setActor(user);
    set({ user });
  },

  resetSession: () => {
    logCenter.setActor(null);
    enterpriseApi.resetHydration();
    taxApi.resetHydration();
    set({
      user: null,
      dashboard: null,
      cart: [],
      selectedCustomerId: null,
      orderDiscount: 0,
      syncReport: null,
      onboardingOpen: false,
      mobileDrawerOpen: false,
      navHistory: [],
      defaultOwnerWarning: false,
    });
  },

  checkDefaultOwnerWarning: async () => {
    try {
      const warn = posApi.isDefaultOwnerCredentials
        ? await posApi.isDefaultOwnerCredentials()
        : false;
      set({ defaultOwnerWarning: warn });
    } catch {
      set({ defaultOwnerWarning: false });
    }
  },

  recordRoute: (pathname) => {
    if (!pathname || pathname === '/login') return;
    set((state) => {
      const last = state.navHistory[state.navHistory.length - 1];
      if (last === pathname) return state;
      const next = [...state.navHistory, pathname].slice(-40);
      return { navHistory: next };
    });
  },

  popPreviousRoute: (currentPath, fallbackPath) => {
    const history = get().navHistory;
    // Walk backwards to find the most recent route distinct from currentPath
    let idx = history.length - 1;
    while (idx >= 0 && history[idx] === currentPath) {
      idx--;
    }
    if (idx >= 0) {
      const target = history[idx];
      set({ navHistory: history.slice(0, idx + 1) });
      return target;
    }
    set({ navHistory: [fallbackPath] });
    return fallbackPath;
  },

  resetNavHistory: (initialPath) => {
    set({ navHistory: initialPath && initialPath !== '/login' ? [initialPath] : [] });
  },

  setOnboardingOpen: (onboardingOpen) => set({ onboardingOpen }),
  setMobileDrawerOpen: (mobileDrawerOpen) => set({ mobileDrawerOpen }),

  refreshDashboard: async () => {
    if (!get().user) return;
    try {
      const summary = await posApi.getDashboardSummary();
      set({ dashboard: summary });
    } catch {
      // Handled by screen
    }
  },

  runSync: async () => {
    const report = await posApi.triggerSync();
    set({ syncReport: report });
    await get().refreshDashboard();
    return report;
  },

  addToCart: (product, variant = null, addQty = 1) => {
    const key = variant ? `${product.id}::${variant.id}` : product.id;
    const basePrice = variant ? variant.sell_price : product.sell_price;
    const displayName = variant ? `${product.name} - ${variant.variant_name}` : product.name;
    const unit = variant ? variant.unit : product.unit;

    set((state) => {
      const existing = state.cart.find((c) => c.key === key);
      if (existing) {
        const nextQty = existing.qty + addQty;
        const { unitPrice, isWholesale } = resolveWholesalePrice(
          existing.base_sell_price,
          nextQty,
          existing.wholesale_tiers,
          existing.variant_id,
        );
        return {
          cart: state.cart.map((c) =>
            c.key === key ? { ...c, qty: nextQty, unit_price: unitPrice, is_wholesale: isWholesale } : c,
          ),
        };
      }
      const { unitPrice, isWholesale } = resolveWholesalePrice(
        basePrice,
        addQty,
        product.wholesale_tiers,
        variant?.id ?? null,
      );
      return {
        cart: [
          ...state.cart,
          {
            key,
            product_id: product.id,
            variant_id: variant?.id ?? null,
            product_name: displayName,
            unit,
            qty: addQty,
            base_sell_price: basePrice,
            unit_price: unitPrice,
            is_wholesale: isWholesale,
            wholesale_tiers: product.wholesale_tiers,
            line_discount: 0,
          },
        ],
      };
    });
  },

  updateCartQty: (key, qty) => {
    if (!Number.isFinite(qty) || qty <= 0) {
      get().removeFromCart(key);
      return;
    }
    set((state) => ({
      cart: state.cart.map((c) => {
        if (c.key !== key) return c;
        const { unitPrice, isWholesale } = resolveWholesalePrice(
          c.base_sell_price,
          qty,
          c.wholesale_tiers,
          c.variant_id,
        );
        const maxDisc = Math.round(unitPrice * qty);
        return {
          ...c,
          qty,
          unit_price: unitPrice,
          is_wholesale: isWholesale,
          line_discount: Math.min(Math.max(0, c.line_discount), maxDisc),
        };
      }),
    }));
  },

  updateLineDiscount: (key, discount) =>
    set((state) => ({
      cart: state.cart.map((c) => {
        if (c.key !== key) return c;
        const maxDisc = Math.round(c.unit_price * c.qty);
        const safe = Number.isFinite(discount) ? Math.min(Math.max(0, Math.round(discount)), maxDisc) : 0;
        return { ...c, line_discount: safe };
      }),
    })),

  restoreCartState: (items, selectedCustomerId, orderDiscount) =>
    set({ cart: items, selectedCustomerId, orderDiscount }),

  removeFromCart: (key) =>
    set((state) => {
      const nextCart = state.cart.filter((c) => c.key !== key);
      return {
        cart: nextCart,
        orderDiscount: nextCart.length === 0 ? 0 : state.orderDiscount,
      };
    }),

  clearCart: () => set({ cart: [], selectedCustomerId: null, orderDiscount: 0 }),

  setSelectedCustomerId: (selectedCustomerId) => set({ selectedCustomerId }),

  setOrderDiscount: (orderDiscount) =>
    set((state) => {
      const netSub = state.cart.reduce(
        (s, c) => s + Math.max(0, Math.round(c.unit_price * c.qty) - c.line_discount),
        0,
      );
      const safe = Number.isFinite(orderDiscount) ? Math.max(0, Math.round(orderDiscount)) : 0;
      return { orderDiscount: netSub > 0 ? Math.min(safe, netSub) : safe };
    }),

  setPrinterConfig: (printerName, paperWidth) => {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(PRINTER_PREF_KEY, JSON.stringify({ printerName, paperWidth }));
      }
    } catch {
      // ignore storage errors
    }
    set({ printerName, paperWidth });
  },

  showToast: (text, kind = 'success') => {
    logCenter.notifyUiToast(text, kind);
    const id = Date.now();
    set({ toast: { id, text, kind } });
    setTimeout(() => {
      if (get().toast?.id === id) set({ toast: null });
    }, 3200);
  },

  clearToast: () => set({ toast: null }),
}));
