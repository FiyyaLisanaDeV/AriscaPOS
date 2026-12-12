import type { PermissionKey, Role, WholesaleTier } from '../types/pos';

/**
 * Returns local calendar date as YYYY-MM-DD (prevents UTC midnight drift in WIB/WITA/WIT).
 */
export function localDateIso(d: Date = new Date()): string {
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export function localDaysAgoIso(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return localDateIso(d);
}

/**
 * Converts an ISO timestamp or YYYY-MM-DD string into a local YYYY-MM-DD calendar date.
 */
export function isoToLocalDate(iso: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return localDateIso(d);
}

export function formatRp(amount: number, withDash = false): string {
  const neg = amount < 0;
  const formatted = Math.abs(Math.round(amount))
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg ? '-' : ''}Rp. ${formatted}${withDash ? ',-' : ''}`;
}

/**
 * Parses a formatted Rupiah string (e.g. "Rp. 1,000,000" or "1000000") into a non-negative integer.
 */
export function parseRpInput(raw: string | number | null | undefined): number {
  if (typeof raw === 'number') return Number.isFinite(raw) ? Math.max(0, Math.round(raw)) : 0;
  if (!raw) return 0;
  const digits = String(raw).replace(/[^\d]/g, '');
  if (!digits) return 0;
  const parsed = Number.parseInt(digits, 10);
  return Number.isFinite(parsed) ? Math.max(0, parsed) : 0;
}

/**
 * Formats a number or digit string for live display inside CurrencyInput as "Rp. 1,000,000".
 */
export function formatRpInput(
  value: number | string | null | undefined,
  allowEmptyZero = false,
): string {
  if (value === '' || value === null || value === undefined) {
    return allowEmptyZero ? '' : 'Rp. 0';
  }
  const num = parseRpInput(value);
  if (num === 0 && allowEmptyZero) return '';
  return formatRp(num);
}

export function formatRoleLabel(role: Role | string | undefined): string {
  switch (role) {
    case 'OWNER':
      return 'Pemilik Toko';
    case 'MANAGER':
      return 'Kepala Toko';
    case 'KASIR':
      return 'Kasir';
    case 'ADMIN_STOK':
      return 'Staf Gudang & Stok';
    case 'ADMIN_KEUANGAN':
      return 'Bagian Keuangan';
    case 'DEV':
      return 'Developer / Diagnostik';
    default:
      return role ?? 'Pengguna';
  }
}

export function formatTxStatusLabel(status: string): string {
  switch (status) {
    case 'COMPLETED':
      return 'Lunas';
    case 'PARTIAL':
      return 'Cicilan / DP';
    case 'UNPAID':
      return 'Belum Bayar (Bon)';
    case 'CANCELLED':
      return 'Dibatalkan';
    default:
      return status;
  }
}

export function formatShiftStatusLabel(status: string): string {
  switch (status) {
    case 'OPEN':
      return 'Sedang Buka';
    case 'BALANCED':
      return 'Uang Pas';
    case 'SHORTAGE':
      return 'Uang Kurang';
    case 'OVERAGE':
      return 'Uang Lebih';
    default:
      return status;
  }
}

export function formatMovementLabel(movementType: string): string {
  switch (movementType) {
    case 'USAGE':
      return 'Terjual di Kasir';
    case 'RESTOCK':
      return 'Barang Masuk';
    case 'REVISION':
      return 'Penyesuaian Opname';
    case 'WASTE':
      return 'Barang Rusak / Keluar';
    case 'VOID_RETURN':
      return 'Kembali dari Batal Nota';
    default:
      return movementType;
  }
}

export function formatDateId(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  const days = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  return `${days[d.getDay()]}, ${dd}/${mm}/${yyyy}`;
}

export function formatTimeId(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(11, 16);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function resolveWholesalePrice(
  basePrice: number,
  qty: number,
  tiers: WholesaleTier[],
  variantId: string | null = null,
): { unitPrice: number; isWholesale: boolean } {
  const eligible = tiers.filter(
    (t) => t.min_qty > 0 && qty >= t.min_qty && (!t.variant_id || t.variant_id === variantId),
  );
  let best: WholesaleTier | null = null;
  for (const t of eligible) {
    if (!best) {
      best = t;
      continue;
    }
    // Variant-specific tier wins over product-wide tier at equal or higher min_qty
    const tSpecific = !!t.variant_id && t.variant_id === variantId;
    const bestSpecific = !!best.variant_id && best.variant_id === variantId;
    if (t.min_qty > best.min_qty || (t.min_qty === best.min_qty && tSpecific && !bestSpecific)) {
      best = t;
    }
  }
  return best
    ? { unitPrice: best.wholesale_price, isWholesale: true }
    : { unitPrice: basePrice, isWholesale: false };
}

const KASIR_HARD_DENIED = new Set<PermissionKey>([
  'view_profit',
  'view_cost_price',
  'delete_transaction',
  'delete_products',
  'manage_products',
  'manage_stock',
  'manage_wholesale',
  'manage_expenses',
  'view_reports',
  'export_excel',
  'manage_users',
  'manage_settings',
  'backup_restore',
  'manage_costing',
  'manage_pricing',
  'view_audit_fraud',
]);

// Strict Separation of Duties: ADMIN_STOK manages physical catalog & stock ONLY — ZERO pricing or wholesale!
const ADMIN_STOK_PERMS = new Set<PermissionKey>([
  'manage_products',
  'manage_stock',
]);

const ADMIN_KEUANGAN_PERMS = new Set<PermissionKey>([
  'view_dashboard_all',
  'view_profit',
  'view_reports',
  'export_excel',
  'finance_readonly',
]);

const MANAGER_DEFAULTS = new Set<PermissionKey>([
  'view_dashboard_all',
  'checkout',
  'manage_products',
  'manage_stock',
  'void_transaction',
  'manage_customers',
  'delete_customers',
  'manage_expenses',
  'view_reports',
  'print_shipping_label',
]);

const KASIR_DEFAULTS = new Set<PermissionKey>([
  'checkout',
  'manage_customers',
  'print_shipping_label',
]);

export function canUser(
  role: Role | undefined,
  overrides: Record<string, boolean> | undefined,
  perm: PermissionKey,
): boolean {
  if (!role) return false;
  if (perm === 'view_diagnostics') return role === 'DEV';
  if (role === 'DEV' || role === 'OWNER') return true;
  if (role === 'ADMIN_STOK') return ADMIN_STOK_PERMS.has(perm);
  if (role === 'ADMIN_KEUANGAN') return ADMIN_KEUANGAN_PERMS.has(perm);
  if (role === 'KASIR' && KASIR_HARD_DENIED.has(perm)) return false;
  if (perm === 'manage_costing' || perm === 'manage_pricing') return false;
  if (overrides && typeof overrides[perm] === 'boolean') return overrides[perm];
  if (role === 'MANAGER') return MANAGER_DEFAULTS.has(perm);
  return KASIR_DEFAULTS.has(perm);
}

export function csvCell(value: unknown): string {
  const raw = String(value ?? '');
  // Neutralize Excel/Sheets CSV formula injection (=, +, -, @, tab, CR)
  const neutralized = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function downloadTextFile(filename: string, content: string, mime = 'text/csv;charset=utf-8;') {
  if (typeof window !== 'undefined') {
    const native = (
      window as unknown as {
        AriscaNative?: { saveAndShareFile?: (f: string, c: string, m: string) => string };
      }
    ).AriscaNative;
    if (native && typeof native.saveAndShareFile === 'function') {
      native.saveAndShareFile(filename, content, mime);
      return;
    }
  }
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
