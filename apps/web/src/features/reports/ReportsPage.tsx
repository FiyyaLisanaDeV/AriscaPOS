import {
  AlertTriangle,
  ArrowLeftRight,
  BarChart3,
  Boxes,
  ChevronRight,
  CreditCard,
  Download,
  FileSpreadsheet,
  FolderTree,
  Landmark,
  Package,
  Printer,
  Scale,
  Search,
  TrendingUp,
  UserCog,
  Users,
  Wallet,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { PageHeader } from '../../components/PageHeader';
import { enterpriseApi } from '../../services/enterprise/enterpriseApi';
import { posApi } from '../../services/transport';
import { printCurrentPage } from '../../services/hardware/printer';
import { triggerHaptic } from '../../services/hardware/haptics';
import { usePosStore } from '../../stores/usePosStore';
import type {
  Customer,
  Expense,
  FullReportsBundle,
  Product,
  ShiftReconciliation,
  Transaction,
} from '../../types/pos';
import {
  canUser,
  csvCell,
  downloadTextFile,
  formatDateId,
  formatRp,
  formatTimeId,
  formatTxStatusLabel,
  isoToLocalDate,
  localDateIso,
  localDaysAgoIso,
} from '../../utils/format';

type ReportView =
  | 'hub'
  | 'grafik'
  | 'labarugi'
  | 'transaksi'
  | 'produk'
  | 'kasir'
  | 'stok'
  | 'kategori'
  | 'pelanggan'
  | 'pengeluaran'
  | 'metode';

const CHART_COLORS = ['#134E3E', '#1F7A5A', '#5CC98D', '#D99100', '#2563EB', '#E5484D', '#7C3AED'];

const VIEW_TITLES: Record<Exclude<ReportView, 'hub'>, string> = {
  grafik: 'Laporan Grafik & Analitik',
  labarugi: 'Laporan Laba Rugi (P&L)',
  transaksi: 'Laporan Detail Transaksi',
  produk: 'Laporan Produk Terjual',
  kasir: 'Laporan Kinerja Kasir & Shift',
  stok: 'Laporan Stok & Valuasi Aset',
  kategori: 'Laporan Performa Kategori',
  pelanggan: 'Laporan Pelanggan & Piutang',
  pengeluaran: 'Laporan Pengeluaran Operasional',
  metode: 'Laporan Metode Pembayaran',
};

export function ReportsPage() {
  const { user, dashboard, showToast } = usePosStore();
  const canProfit = canUser(user?.role, user?.permissions, 'view_profit');
  const navigate = useNavigate();

  const [view, setView] = useState<ReportView>('hub');
  const [dateFrom, setDateFrom] = useState(() => localDaysAgoIso(30));
  const [dateTo, setDateTo] = useState(() => localDateIso());

  const [bundle, setBundle] = useState<FullReportsBundle | null>(null);
  const [allTx, setAllTx] = useState<Transaction[]>([]);
  const [allProducts, setAllProducts] = useState<Product[]>([]);
  const [allExpenses, setAllExpenses] = useState<Expense[]>([]);
  const [allCustomers, setAllCustomers] = useState<Customer[]>([]);
  const [allShifts, setAllShifts] = useState<ShiftReconciliation[]>([]);
  const [loading, setLoading] = useState(false);

  // Per-report interactive filters
  const [txStatusFilter, setTxStatusFilter] = useState<string>('ALL');
  const [txPayFilter, setTxPayFilter] = useState<string>('ALL');
  const [txSearch, setTxSearch] = useState('');
  const [prodSearch, setProdSearch] = useState('');
  const [prodSort, setProdSort] = useState<'rev' | 'qty' | 'profit' | 'margin'>('rev');
  const [stockFilter, setStockFilter] = useState<'all' | 'low' | 'negative' | 'healthy'>('all');
  const [stockSearch, setStockSearch] = useState('');
  const [custFilter, setCustFilter] = useState<'all' | 'piutang'>('all');
  const [custSearch, setCustSearch] = useState('');
  const [expCatFilter, setExpCatFilter] = useState<string>('ALL');
  const [expSearch, setExpSearch] = useState('');

  const loadAllData = useCallback(async () => {
    setLoading(true);
    try {
      const [b, txs, prods, exps, custs, shifts] = await Promise.all([
        posApi.getReportsBundle(dateFrom, dateTo),
        posApi.listTransactions({ date_from: dateFrom, date_to: dateTo, limit: 10000 }),
        posApi.listProducts({}),
        posApi.listExpenses(),
        posApi.listCustomers(),
        enterpriseApi.listShiftReconciliations(),
      ]);
      setBundle(b);
      setAllTx(txs);
      setAllProducts(prods);
      setAllExpenses(exps);
      setAllCustomers(custs);
      setAllShifts(shifts);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal memuat laporan', 'error');
    } finally {
      setLoading(false);
    }
  }, [dateFrom, dateTo, showToast]);

  useEffect(() => {
    void loadAllData();
  }, [loadAllData]);

  const applyPreset = (preset: 'today' | '7d' | 'month' | 'year') => {
    const today = localDateIso();
    if (preset === 'today') {
      setDateFrom(today);
      setDateTo(today);
    } else if (preset === '7d') {
      setDateFrom(localDaysAgoIso(6));
      setDateTo(today);
    } else if (preset === 'month') {
      setDateFrom(`${today.slice(0, 7)}-01`);
      setDateTo(today);
    } else {
      setDateFrom(`${today.slice(0, 4)}-01-01`);
      setDateTo(today);
    }
  };

  // Filtered datasets for selected date range (using local calendar date)
  const periodTxs = useMemo(
    () =>
      allTx.filter((t) => {
        const d = isoToLocalDate(t.transacted_at);
        return d >= dateFrom && d <= dateTo;
      }),
    [allTx, dateFrom, dateTo],
  );

  const validPeriodTxs = useMemo(
    () => periodTxs.filter((t) => t.status !== 'CANCELLED'),
    [periodTxs],
  );

  const periodExpenses = useMemo(
    () => allExpenses.filter((e) => e.expense_date >= dateFrom && e.expense_date <= dateTo),
    [allExpenses, dateFrom, dateTo],
  );

  // 1. Hourly Peak Chart data
  const hourlySeries = useMemo(() => {
    const map = new Map<number, { hour: string; sales: number; count: number }>();
    for (let h = 6; h <= 22; h++) {
      map.set(h, { hour: `${String(h).padStart(2, '0')}:00`, sales: 0, count: 0 });
    }
    for (const t of validPeriodTxs) {
      const hr = new Date(t.transacted_at).getHours();
      const bucket = map.get(hr) ?? { hour: `${String(hr).padStart(2, '0')}:00`, sales: 0, count: 0 };
      bucket.sales += t.total_amount;
      bucket.count += 1;
      map.set(hr, bucket);
    }
    return Array.from(map.entries())
      .sort(([a], [b]) => a - b)
      .map(([, v]) => v);
  }, [validPeriodTxs]);

  // 2. Profit & Loss (Laba Rugi) computation
  const pnlSummary = useMemo(() => {
    const grossSales = validPeriodTxs.reduce((s, t) => s + t.subtotal, 0);
    const totalDiscount = validPeriodTxs.reduce((s, t) => s + t.discount_amount, 0);
    const totalTax = validPeriodTxs.reduce((s, t) => s + t.tax_amount, 0);
    const netSales = validPeriodTxs.reduce((s, t) => s + (t.total_amount - t.tax_amount), 0);
    const totalCogs = validPeriodTxs.reduce((s, t) => s + (t.total_cost ?? 0), 0);
    const grossProfit = netSales - totalCogs;
    const totalExpenses = periodExpenses.reduce((s, e) => s + e.amount, 0);
    const netProfit = grossProfit - totalExpenses;
    const grossMarginPct = netSales > 0 ? (grossProfit / netSales) * 100 : 0;
    const netMarginPct = netSales > 0 ? (netProfit / netSales) * 100 : 0;

    const expByCategory = new Map<string, number>();
    for (const e of periodExpenses) {
      const cat = e.category ?? 'Operasional Toko';
      expByCategory.set(cat, (expByCategory.get(cat) ?? 0) + e.amount);
    }

    return {
      grossSales,
      totalDiscount,
      totalTax,
      netSales,
      totalCogs,
      grossProfit,
      totalExpenses,
      netProfit,
      grossMarginPct,
      netMarginPct,
      expBreakdown: Array.from(expByCategory.entries())
        .map(([category, amount]) => ({ category, amount }))
        .sort((a, b) => b.amount - a.amount),
    };
  }, [validPeriodTxs, periodExpenses]);

  // 3. Detailed Transactions filtered
  const filteredTxs = useMemo(() => {
    const q = txSearch.trim().toLowerCase();
    return periodTxs.filter((t) => {
      if (txStatusFilter !== 'ALL' && t.status !== txStatusFilter) return false;
      if (txPayFilter !== 'ALL' && t.primary_payment !== txPayFilter) return false;
      if (
        q &&
        !t.receipt_no.toLowerCase().includes(q) &&
        !(t.customer_name ?? '').toLowerCase().includes(q) &&
        !t.cashier_name.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [periodTxs, txStatusFilter, txPayFilter, txSearch]);

  // 4. Products Sold enriched (with COGS, Profit, Margin %)
  const productSalesRows = useMemo(() => {
    const map = new Map<
      string,
      { product_id: string; name: string; unit: string; category: string; qty: number; revenue: number; cogs: number; profit: number }
    >();
    const prodMeta = new Map(allProducts.map((p) => [p.id, p]));
    for (const tx of validPeriodTxs) {
      for (const item of tx.items) {
        const meta = prodMeta.get(item.product_id);
        const cur = map.get(item.product_id) ?? {
          product_id: item.product_id,
          name: item.product_name,
          unit: item.unit,
          category: meta?.category_name ?? 'Tanpa Kategori',
          qty: 0,
          revenue: 0,
          cogs: 0,
          profit: 0,
        };
        const lineCogs = Math.round((item.cost_price ?? meta?.cost_price ?? 0) * item.qty);
        cur.qty += item.qty;
        cur.revenue += item.subtotal;
        cur.cogs += lineCogs;
        cur.profit += item.subtotal - lineCogs;
        map.set(item.product_id, cur);
      }
    }
    const q = prodSearch.trim().toLowerCase();
    return Array.from(map.values())
      .map((r) => ({
        ...r,
        marginPct: r.revenue > 0 ? (r.profit / r.revenue) * 100 : 0,
      }))
      .filter((r) => !q || r.name.toLowerCase().includes(q) || r.category.toLowerCase().includes(q))
      .sort((a, b) => {
        if (prodSort === 'qty') return b.qty - a.qty;
        if (prodSort === 'profit') return b.profit - a.profit;
        if (prodSort === 'margin') return b.marginPct - a.marginPct;
        return b.revenue - a.revenue;
      });
  }, [validPeriodTxs, allProducts, prodSearch, prodSort]);

  // 5. Cashier Performance enriched (void count, discount total, avg basket, shift discrepancy)
  const cashierRows = useMemo(() => {
    const map = new Map<
      string,
      {
        cashier_id: string;
        name: string;
        tx_count: number;
        void_count: number;
        total_sales: number;
        total_discount: number;
        shift_count: number;
        shift_shortage_total: number;
      }
    >();
    for (const c of bundle?.cashier_performance ?? []) {
      map.set(c.user_id, {
        cashier_id: c.user_id,
        name: c.full_name,
        tx_count: 0,
        void_count: 0,
        total_sales: 0,
        total_discount: 0,
        shift_count: 0,
        shift_shortage_total: 0,
      });
    }
    for (const tx of periodTxs) {
      const cur = map.get(tx.cashier_id) ?? {
        cashier_id: tx.cashier_id,
        name: tx.cashier_name,
        tx_count: 0,
        void_count: 0,
        total_sales: 0,
        total_discount: 0,
        shift_count: 0,
        shift_shortage_total: 0,
      };
      if (tx.status === 'CANCELLED') {
        cur.void_count += 1;
      } else {
        cur.tx_count += 1;
        cur.total_sales += tx.total_amount;
        cur.total_discount += tx.discount_amount;
      }
      map.set(tx.cashier_id, cur);
    }
    for (const sh of allShifts) {
      const d = sh.opened_at.slice(0, 10);
      if (d < dateFrom || d > dateTo) continue;
      const cur = map.get(sh.cashier_id);
      if (cur) {
        cur.shift_count += 1;
        if (sh.discrepancy_amount !== null && sh.discrepancy_amount < 0) {
          cur.shift_shortage_total += sh.discrepancy_amount;
        }
      }
    }
    return Array.from(map.values())
      .map((r) => ({
        ...r,
        avg_basket: r.tx_count > 0 ? Math.round(r.total_sales / r.tx_count) : 0,
      }))
      .sort((a, b) => b.total_sales - a.total_sales);
  }, [bundle, periodTxs, allShifts, dateFrom, dateTo]);

  // 6. Stock Valuation & Health Table
  const stockRows = useMemo(() => {
    const q = stockSearch.trim().toLowerCase();
    return allProducts
      .filter((p) => p.track_stock)
      .map((p) => {
        const assetValue = p.has_variants && p.variants.length > 0
          ? p.variants.reduce((sum, v) => sum + Math.round(Math.max(0, v.stock_qty) * (v.cost_price ?? 0)), 0)
          : Math.round(Math.max(0, p.stock_qty) * (p.cost_price ?? 0));
        const retailValue = p.has_variants && p.variants.length > 0
          ? p.variants.reduce((sum, v) => sum + Math.round(Math.max(0, v.stock_qty) * v.sell_price), 0)
          : Math.round(Math.max(0, p.stock_qty) * p.sell_price);
        const status: 'negative' | 'low' | 'healthy' =
          p.stock_qty <= 0 ? 'negative' : p.stock_qty <= p.min_stock_alert ? 'low' : 'healthy';
        return { ...p, assetValue, retailValue, status };
      })
      .filter((p) => {
        if (stockFilter !== 'all' && p.status !== stockFilter) return false;
        if (q && !p.name.toLowerCase().includes(q) && !(p.category_name ?? '').toLowerCase().includes(q)) return false;
        return true;
      })
      .sort((a, b) => a.stock_qty - b.stock_qty);
  }, [allProducts, stockFilter, stockSearch]);

  // 7. Category Performance (SKU + Qty Sold + Revenue + Profit + Stock Valuation)
  const categoryPerfRows = useMemo(() => {
    const prodMeta = new Map(allProducts.map((p) => [p.id, p]));
    const map = new Map<
      string,
      { category_name: string; sku_count: number; qty_sold: number; revenue: number; profit: number; stock_value: number }
    >();
    for (const p of allProducts) {
      const cat = p.category_name ?? 'Tanpa Kategori';
      const cur = map.get(cat) ?? {
        category_name: cat,
        sku_count: 0,
        qty_sold: 0,
        revenue: 0,
        profit: 0,
        stock_value: 0,
      };
      cur.sku_count += 1;
      if (p.track_stock) {
        const val = p.has_variants && p.variants.length > 0
          ? p.variants.reduce((sum, v) => sum + Math.round(Math.max(0, v.stock_qty) * (v.cost_price ?? 0)), 0)
          : Math.round(Math.max(0, p.stock_qty) * (p.cost_price ?? 0));
        cur.stock_value += val;
      }
      map.set(cat, cur);
    }
    for (const tx of validPeriodTxs) {
      for (const item of tx.items) {
        const meta = prodMeta.get(item.product_id);
        const cat = meta?.category_name ?? 'Tanpa Kategori';
        const cur = map.get(cat) ?? {
          category_name: cat,
          sku_count: 0,
          qty_sold: 0,
          revenue: 0,
          profit: 0,
          stock_value: 0,
        };
        const lineCogs = Math.round((item.cost_price ?? meta?.cost_price ?? 0) * item.qty);
        cur.qty_sold += item.qty;
        cur.revenue += item.subtotal;
        cur.profit += item.subtotal - lineCogs;
        map.set(cat, cur);
      }
    }
    return Array.from(map.values()).sort((a, b) => b.revenue - a.revenue);
  }, [allProducts, validPeriodTxs]);

  // 8. Customer Performance & Receivables (Piutang)
  const customerRows = useMemo(() => {
    const q = custSearch.trim().toLowerCase();
    return allCustomers
      .map((c) => {
        const cTxs = validPeriodTxs.filter((t) => t.customer_id === c.id);
        const allValidTxs = allTx.filter((t) => t.customer_id === c.id && t.status !== 'CANCELLED');
        const periodSpent = cTxs.reduce((s, t) => s + t.total_amount, 0);
        const unpaidBalance = allValidTxs.reduce(
          (s, t) => s + Math.max(0, t.total_amount - t.paid_amount),
          0,
        );
        const lastDate = allValidTxs[0] ? isoToLocalDate(allValidTxs[0].transacted_at) : '-';
        return {
          ...c,
          period_tx_count: cTxs.length,
          period_spent: periodSpent,
          unpaid_balance: unpaidBalance,
          last_tx_date: lastDate,
        };
      })
      .filter((c) => {
        if (custFilter === 'piutang' && c.unpaid_balance <= 0) return false;
        if (q && !c.name.toLowerCase().includes(q) && !c.phone.toLowerCase().includes(q) && !c.customer_code.toLowerCase().includes(q)) return false;
        return true;
      })
      .sort((a, b) => b.period_spent - a.period_spent || b.unpaid_balance - a.unpaid_balance);
  }, [allCustomers, validPeriodTxs, allTx, custFilter, custSearch]);

  // 9. Expenses Breakdown & Filtered List
  const filteredExpenses = useMemo(() => {
    const q = expSearch.trim().toLowerCase();
    return periodExpenses.filter((e) => {
      const cat = e.category ?? 'Operasional Toko';
      if (expCatFilter !== 'ALL' && cat !== expCatFilter) return false;
      if (q && !e.name.toLowerCase().includes(q) && !e.note.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [periodExpenses, expCatFilter, expSearch]);

  // 10. Payment Methods enriched
  const paymentRows = useMemo(() => {
    const total = (bundle?.payment_methods ?? []).reduce((s, p) => s + p.total_amount, 0);
    return (bundle?.payment_methods ?? [])
      .map((pm) => ({
        ...pm,
        sharePct: total > 0 ? (pm.total_amount / total) * 100 : 0,
        avgTx: pm.tx_count > 0 ? Math.round(pm.total_amount / pm.tx_count) : 0,
      }))
      .sort((a, b) => b.total_amount - a.total_amount);
  }, [bundle]);

  // Per-report CSV export
  const exportCurrentReportCsv = () => {
    const tag = `${dateFrom}_sd_${dateTo}`;
    if (view === 'labarugi') {
      const lines = [
        'Komponen Laba Rugi,Nominal (Rp)',
        `${csvCell('Penjualan Kotor')},${pnlSummary.grossSales}`,
        `${csvCell('Total Diskon')},${-pnlSummary.totalDiscount}`,
        `${csvCell('Penjualan Bersih (Ex-PPN)')},${pnlSummary.netSales}`,
        `${csvCell('Harga Pokok Penjualan (HPP)')},${-pnlSummary.totalCogs}`,
        `${csvCell('Laba Kotor')},${pnlSummary.grossProfit}`,
        ...pnlSummary.expBreakdown.map((e) => `${csvCell(`Biaya: ${e.category}`)},${-e.amount}`),
        `${csvCell('Total Pengeluaran Operasional')},${-pnlSummary.totalExpenses}`,
        `${csvCell('LABA BERSIH USAHA')},${pnlSummary.netProfit}`,
      ];
      downloadTextFile(`laporan-labarugi-${tag}.csv`, lines.join('\n'));
    } else if (view === 'transaksi') {
      const lines = [
        'No Nota,Tanggal,Jam,Kasir,Pelanggan,Status,Metode Bayar,Subtotal,Diskon,Pajak,Total,Dibayar,Sisa Piutang',
        ...filteredTxs.map((t) =>
          `${csvCell(t.receipt_no)},${csvCell(isoToLocalDate(t.transacted_at))},${csvCell(formatTimeId(t.transacted_at))},${csvCell(t.cashier_name)},${csvCell(t.customer_name ?? '-')},${csvCell(t.status)},${csvCell(t.primary_payment)},${t.subtotal},${t.discount_amount},${t.tax_amount},${t.total_amount},${t.paid_amount},${Math.max(0, t.total_amount - t.paid_amount)}`,
        ),
      ];
      downloadTextFile(`laporan-transaksi-${tag}.csv`, lines.join('\n'));
    } else if (view === 'produk') {
      const lines = [
        'Produk,Kategori,Satuan,Qty Terjual,Omzet (Rp),HPP (Rp),Laba Kotor (Rp),Margin (%)',
        ...productSalesRows.map(
          (p) => `${csvCell(p.name)},${csvCell(p.category)},${csvCell(p.unit)},${p.qty},${p.revenue},${p.cogs},${p.profit},${p.marginPct.toFixed(1)}`,
        ),
      ];
      downloadTextFile(`laporan-produk-terjual-${tag}.csv`, lines.join('\n'));
    } else if (view === 'kasir') {
      const lines = [
        'Kasir,Transaksi Valid,Total Penjualan (Rp),Rata-rata Nota (Rp),Total Diskon (Rp),Jumlah Void,Jumlah Shift,Selisih Kas Shift (Rp)',
        ...cashierRows.map(
          (c) => `${csvCell(c.name)},${c.tx_count},${c.total_sales},${c.avg_basket},${c.total_discount},${c.void_count},${c.shift_count},${c.shift_shortage_total}`,
        ),
      ];
      downloadTextFile(`laporan-kinerja-kasir-${tag}.csv`, lines.join('\n'));
    } else if (view === 'stok') {
      const lines = [
        'Produk,Kategori,Stok,Satuan,Min Alert,Status,Harga Beli,Harga Jual,Nilai Aset Stok (Modal),Potensi Nilai Jual',
        ...stockRows.map(
          (s) => `${csvCell(s.name)},${csvCell(s.category_name ?? '-')},${s.stock_qty},${csvCell(s.unit)},${s.min_stock_alert},${csvCell(s.status)},${s.cost_price ?? 0},${s.sell_price},${s.assetValue},${s.retailValue}`,
        ),
      ];
      downloadTextFile(`laporan-stok-valuasi-${tag}.csv`, lines.join('\n'));
    } else if (view === 'kategori') {
      const lines = [
        'Kategori,Jumlah SKU,Qty Terjual,Omzet Penjualan (Rp),Laba Kotor (Rp),Nilai Aset Stok (Rp)',
        ...categoryPerfRows.map(
          (c) => `${csvCell(c.category_name)},${c.sku_count},${c.qty_sold},${c.revenue},${c.profit},${c.stock_value}`,
        ),
      ];
      downloadTextFile(`laporan-kategori-${tag}.csv`, lines.join('\n'));
    } else if (view === 'pelanggan') {
      const lines = [
        'Kode,Nama Pelanggan,HP,Nota Periode,Belanja Periode (Rp),Total Piutang Aktif (Rp),Belanja Terakhir',
        ...customerRows.map(
          (c) => `${csvCell(c.customer_code)},${csvCell(c.name)},${csvCell(c.phone)},${c.period_tx_count},${c.period_spent},${c.unpaid_balance},${csvCell(c.last_tx_date)}`,
        ),
      ];
      downloadTextFile(`laporan-pelanggan-${tag}.csv`, lines.join('\n'));
    } else if (view === 'pengeluaran') {
      const lines = [
        'Tanggal,Kategori,Nama Pengeluaran,Fiskal Deductible,Petugas,Nominal (Rp),Catatan',
        ...filteredExpenses.map(
          (e) => `${csvCell(e.expense_date)},${csvCell(e.category ?? 'Operasional Toko')},${csvCell(e.name)},${csvCell(e.is_tax_deductible === false ? 'TIDAK' : 'YA')},${csvCell(e.user_name ?? '-')},${e.amount},${csvCell(e.note)}`,
        ),
      ];
      downloadTextFile(`laporan-pengeluaran-${tag}.csv`, lines.join('\n'));
    } else if (view === 'metode') {
      const lines = [
        'Metode Pembayaran,Jumlah Transaksi,Total Nominal (Rp),Porsi (%),Rata-rata per Nota (Rp)',
        ...paymentRows.map((p) => `${csvCell(p.method_name)},${p.tx_count},${p.total_amount},${p.sharePct.toFixed(1)},${p.avgTx}`),
      ];
      downloadTextFile(`laporan-metode-bayar-${tag}.csv`, lines.join('\n'));
    } else {
      const lines = [
        'Tanggal,Jumlah Transaksi,Penjualan (Rp),Laba Kotor (Rp)',
        ...(bundle?.daily_series ?? []).map((d) => `${csvCell(d.date)},${d.transactions},${d.sales},${d.profit ?? 0}`),
      ];
      downloadTextFile(`laporan-grafik-harian-${tag}.csv`, lines.join('\n'));
    }
    showToast(`Laporan ${view.toUpperCase()} diekspor ke CSV`);
  };

  const handleExportExcelAll = async () => {
    try {
      const res = await posApi.exportTransactionsExcel();
      showToast(`Export selesai (${res.rows} transaksi -> ${res.pathOrFilename})`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Gagal export Excel', 'error');
    }
  };

  // =========================================================================
  // SUB-REPORT DETAIL VIEW
  // =========================================================================
  if (view !== 'hub') {
    const uniquePayNames = Array.from(new Set(periodTxs.map((t) => t.primary_payment)));
    const uniqueExpCats = Array.from(new Set(periodExpenses.map((e) => e.category ?? 'Operasional Toko')));

    return (
      <div className="flex min-h-dvh flex-col pb-12">
        <PageHeader
          title={VIEW_TITLES[view]}
          onBack={() => setView('hub')}
          rightAction={
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={exportCurrentReportCsv}
                className="inline-flex items-center gap-1 rounded-full bg-white/15 px-3 py-1.5 text-xs font-bold hover:bg-white/25"
              >
                <Download className="h-3.5 w-3.5" /> CSV
              </button>
              <button
                type="button"
                onClick={() => {
                  triggerHaptic('tap');
                  const mode = printCurrentPage(`${VIEW_TITLES[view]} (${dateFrom} s/d ${dateTo})`);
                  showToast(
                    mode === 'android-print'
                      ? 'Membuka dialog cetak / Simpan PDF Android'
                      : 'Membuka pratinjau cetak laporan',
                  );
                }}
                className="inline-flex items-center gap-1 rounded-full bg-white/15 px-3 py-1.5 text-xs font-bold hover:bg-white/25"
              >
                <Printer className="h-3.5 w-3.5" /> Cetak
              </button>
            </div>
          }
        />

        <main className="mx-auto w-full max-w-6xl space-y-4 p-4">
          {/* Navigation + Date Presets + Date Picker Bar */}
          <div className="kasmini-card flex flex-wrap items-center justify-between gap-3 p-3.5">
            <button
              type="button"
              onClick={() => setView('hub')}
              className="text-xs font-extrabold text-[#134E3E] hover:underline"
            >
              ← Kembali ke Hub Laporan
            </button>

            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  ['today', 'Hari Ini'],
                  ['7d', '7 Hari'],
                  ['month', 'Bulan Ini'],
                  ['year', 'Tahun Ini'],
                ] as const
              ).map(([p, lbl]) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => applyPreset(p)}
                  className="rounded-full bg-[#E6F4EF] px-3 py-1 text-[11px] font-bold text-[#134E3E] hover:bg-[#134E3E] hover:text-white transition"
                >
                  {lbl}
                </button>
              ))}
              <label className="inline-flex items-center gap-1.5"><span className="text-[11px] font-bold text-gray-500">Dari</span><input
                type="date"
                aria-label="Tanggal mulai"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                className="rounded-xl border border-gray-200 bg-white px-2.5 py-1 text-xs font-bold"
              /></label>
              <span className="text-xs text-gray-400">s/d</span>
              <label className="inline-flex items-center gap-1.5"><span className="text-[11px] font-bold text-gray-500">Sampai</span><input
                type="date"
                aria-label="Tanggal akhir"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                className="rounded-xl border border-gray-200 bg-white px-2.5 py-1 text-xs font-bold"
              /></label>
            </div>
          </div>

          {loading && <p className="text-center text-xs text-gray-500">Memuat data laporan...</p>}

          {/* ── 1. LAPORAN GRAFIK & ANALITIK ───────────────────────────────── */}
          {view === 'grafik' && bundle && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="kasmini-card p-3.5 sm:p-4">
                  <p className="text-[11px] font-bold text-gray-500">Total Penjualan ({validPeriodTxs.length} Nota)</p>
                  <p className="mt-1 truncate text-base font-black tabular-nums text-[#134E3E] sm:text-lg">{formatRp(bundle.total_sales)}</p>
                </div>
                <div className="kasmini-card p-3.5 sm:p-4">
                  <p className="text-[11px] font-bold text-gray-500">Laba Kotor ({pnlSummary.grossMarginPct.toFixed(1)}%)</p>
                  <p className="mt-1 truncate text-base font-black tabular-nums text-[#1F7A5A] sm:text-lg">{formatRp(pnlSummary.grossProfit)}</p>
                </div>
                <div className="kasmini-card p-3.5 sm:p-4">
                  <p className="text-[11px] font-bold text-gray-500">Pengeluaran ({periodExpenses.length} Item)</p>
                  <p className="mt-1 truncate text-base font-black tabular-nums text-[#E5484D] sm:text-lg">{formatRp(pnlSummary.totalExpenses)}</p>
                </div>
                <div className="kasmini-card border-2 border-[#134E3E]/20 bg-[#E6F4EF]/40 p-3.5 sm:p-4">
                  <p className="text-[11px] font-bold text-[#134E3E]">Laba Bersih ({pnlSummary.netMarginPct.toFixed(1)}%)</p>
                  <p className={`mt-1 truncate text-base font-black tabular-nums sm:text-lg ${pnlSummary.netProfit >= 0 ? 'text-[#134E3E]' : 'text-[#E5484D]'}`}>
                    {formatRp(pnlSummary.netProfit)}
                  </p>
                </div>
              </div>

              <div className="kasmini-card p-5 space-y-3">
                <h2 className="text-sm font-extrabold text-gray-900">Tren Penjualan &amp; Laba Kotor Harian</h2>
                <div className="h-72 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={bundle.daily_series}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#E5E7EB" />
                      <XAxis dataKey="date" tick={{ fontSize: 11 }} />
                      <YAxis tick={{ fontSize: 11 }} />
                      <Tooltip formatter={(v) => formatRp(Number(v ?? 0))} />
                      <Area type="monotone" dataKey="sales" name="Penjualan" stroke="#134E3E" fill="#E6F4EF" strokeWidth={2.5} />
                      <Area type="monotone" dataKey="profit" name="Laba Kotor" stroke="#1F7A5A" fill="#5CC98D" fillOpacity={0.25} strokeWidth={2} />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <div className="kasmini-card p-5 space-y-3">
                  <h2 className="text-sm font-extrabold text-gray-900">Analisa Jam Ramai (Peak Hours)</h2>
                  <div className="h-60 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={hourlySeries}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#E5E7EB" />
                        <XAxis dataKey="hour" tick={{ fontSize: 10 }} />
                        <YAxis tick={{ fontSize: 10 }} />
                        <Tooltip formatter={(v) => formatRp(Number(v ?? 0))} />
                        <Bar dataKey="sales" name="Omzet" fill="#134E3E" radius={[6, 6, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </div>

                <div className="kasmini-card p-5 space-y-3">
                  <h2 className="text-sm font-extrabold text-gray-900">Komposisi Metode Pembayaran</h2>
                  <div className="h-60 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie data={paymentRows} dataKey="total_amount" nameKey="method_name" cx="50%" cy="50%" outerRadius={80} label>
                          {paymentRows.map((entry, idx) => (
                            <Cell key={entry.method_name} fill={CHART_COLORS[idx % CHART_COLORS.length]} />
                          ))}
                        </Pie>
                        <Tooltip formatter={(v) => formatRp(Number(v ?? 0))} />
                      </PieChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ── 2. LAPORAN LABA RUGI (P&L) ─────────────────────────────────── */}
          {view === 'labarugi' && (
            <div className="kasmini-card overflow-hidden">
              <div className="border-b border-gray-100 bg-[#134E3E] px-5 py-4 text-white">
                <p className="text-xs font-semibold uppercase tracking-wider text-white/80">
                  {dashboard?.store.name ?? 'ARISCA PLASTIK'}
                </p>
                <h2 className="text-lg font-black">Laporan Laba Rugi (Profit &amp; Loss Statement)</h2>
                <p className="text-xs text-white/80">
                  Periode {dateFrom} s/d {dateTo} ({validPeriodTxs.length} transaksi valid)
                </p>
              </div>
              <div className="divide-y divide-gray-100 p-5 text-sm">
                <div className="space-y-2 pb-4">
                  <p className="text-xs font-extrabold uppercase text-gray-400">Pendapatan Usaha</p>
                  <div className="flex justify-between">
                    <span>Penjualan Kotor (Gross Sales)</span>
                    <span className="font-bold">{formatRp(pnlSummary.grossSales)}</span>
                  </div>
                  <div className="flex justify-between text-[#E5484D]">
                    <span>Potongan / Diskon Penjualan</span>
                    <span className="font-bold">({formatRp(pnlSummary.totalDiscount)})</span>
                  </div>
                  {pnlSummary.totalTax > 0 && (
                    <div className="flex justify-between text-gray-500 text-xs">
                      <span>PPN Dipungut (Kewajiban Pajak — tidak masuk omzet)</span>
                      <span>{formatRp(pnlSummary.totalTax)}</span>
                    </div>
                  )}
                  <div className="flex justify-between border-t border-dashed pt-2 font-extrabold text-gray-900">
                    <span>Penjualan Bersih (Net Sales)</span>
                    <span>{formatRp(pnlSummary.netSales)}</span>
                  </div>
                </div>

                <div className="space-y-2 py-4">
                  <p className="text-xs font-extrabold uppercase text-gray-400">Harga Pokok Penjualan (HPP / COGS)</p>
                  <div className="flex justify-between text-[#E5484D]">
                    <span>Total Modal Barang Terjual</span>
                    <span className="font-bold">({formatRp(pnlSummary.totalCogs)})</span>
                  </div>
                  <div className="flex justify-between rounded-xl bg-[#E6F4EF] px-3 py-2.5 font-extrabold text-[#134E3E]">
                    <span>LABA KOTOR (Gross Profit — Margin {pnlSummary.grossMarginPct.toFixed(1)}%)</span>
                    <span>{formatRp(pnlSummary.grossProfit)}</span>
                  </div>
                </div>

                <div className="space-y-2 py-4">
                  <p className="text-xs font-extrabold uppercase text-gray-400">Beban &amp; Biaya Operasional</p>
                  {pnlSummary.expBreakdown.length === 0 ? (
                    <p className="text-xs italic text-gray-400">Tidak ada pengeluaran tercatat pada periode ini.</p>
                  ) : (
                    pnlSummary.expBreakdown.map((e) => (
                      <div key={e.category} className="flex justify-between">
                        <span className="text-gray-700">{e.category}</span>
                        <span className="font-semibold text-[#E5484D]">({formatRp(e.amount)})</span>
                      </div>
                    ))
                  )}
                  <div className="flex justify-between border-t border-dashed pt-2 font-bold text-[#E5484D]">
                    <span>Total Biaya Operasional</span>
                    <span>({formatRp(pnlSummary.totalExpenses)})</span>
                  </div>
                </div>

                <div className="pt-4">
                  <div className="flex items-center justify-between rounded-2xl bg-[#134E3E] px-4 py-4 text-white">
                    <div>
                      <p className="text-xs font-semibold text-white/80">LABA BERSIH SEBELUM PAJAK (NET INCOME)</p>
                      <p className="text-[11px] text-[#5CC98D]">Net Margin: {pnlSummary.netMarginPct.toFixed(1)}%</p>
                    </div>
                    <p className="text-2xl font-black">{formatRp(pnlSummary.netProfit)}</p>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ── 3. LAPORAN DETAIL TRANSAKSI ────────────────────────────────── */}
          {view === 'transaksi' && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="kasmini-card p-3.5">
                  <p className="text-[11px] font-bold text-gray-500">Jumlah Nota</p>
                  <p className="text-lg font-black text-[#134E3E]">{filteredTxs.length}</p>
                </div>
                <div className="kasmini-card p-3.5">
                  <p className="text-[11px] font-bold text-gray-500">Total Omzet Terfilter</p>
                  <p className="text-lg font-black text-[#1F7A5A]">
                    {formatRp(filteredTxs.filter((t) => t.status !== 'CANCELLED').reduce((s, t) => s + t.total_amount, 0))}
                  </p>
                </div>
                <div className="kasmini-card p-3.5">
                  <p className="text-[11px] font-bold text-gray-500">Total Diskon</p>
                  <p className="text-lg font-black text-amber-700">
                    {formatRp(filteredTxs.filter((t) => t.status !== 'CANCELLED').reduce((s, t) => s + t.discount_amount, 0))}
                  </p>
                </div>
                <div className="kasmini-card p-3.5">
                  <p className="text-[11px] font-bold text-gray-500">Sisa Piutang</p>
                  <p className="text-lg font-black text-[#E5484D]">
                    {formatRp(
                      filteredTxs
                        .filter((t) => t.status !== 'CANCELLED')
                        .reduce((s, t) => s + Math.max(0, t.total_amount - t.paid_amount), 0),
                    )}
                  </p>
                </div>
              </div>

              <div className="kasmini-card flex flex-wrap items-center gap-2 p-3.5">
                <div className="relative flex-1 min-w-[200px]">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
                  <input
                    type="search"
                    value={txSearch}
                    onChange={(e) => setTxSearch(e.target.value)}
                    placeholder="Cari no nota, pelanggan, atau kasir..."
                    className="w-full rounded-xl bg-[#F4F6F8] py-2 pl-9 pr-3 text-xs font-semibold"
                  />
                </div>
                <select
                  aria-label="Filter status transaksi"
                  value={txStatusFilter}
                  onChange={(e) => setTxStatusFilter(e.target.value)}
                  className="rounded-xl bg-[#F4F6F8] px-3 py-2 text-xs font-bold"
                >
                  <option value="ALL">Semua Status</option>
                  <option value="COMPLETED">Lunas</option>
                  <option value="PARTIAL">Cicilan / DP</option>
                  <option value="UNPAID">Belum Bayar (Bon)</option>
                  <option value="CANCELLED">Dibatalkan</option>
                </select>
                <select
                  aria-label="Filter metode bayar"
                  value={txPayFilter}
                  onChange={(e) => setTxPayFilter(e.target.value)}
                  className="rounded-xl bg-[#F4F6F8] px-3 py-2 text-xs font-bold"
                >
                  <option value="ALL">Semua Metode</option>
                  {uniquePayNames.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>

              <div className="kasmini-card overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-gray-100 bg-[#F4F6F8] text-[11px] font-extrabold uppercase text-gray-500">
                    <tr>
                      <th className="px-4 py-3">Nota &amp; Waktu</th>
                      <th className="px-4 py-3">Pelanggan / Kasir</th>
                      <th className="px-4 py-3">Metode</th>
                      <th className="px-4 py-3 text-right">Diskon</th>
                      <th className="px-4 py-3 text-right">Total</th>
                      <th className="px-4 py-3 text-right">Piutang</th>
                      <th className="px-4 py-3">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {filteredTxs.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="px-4 py-10 text-center text-gray-400">
                          Tidak ada transaksi pada filter &amp; rentang tanggal ini.
                        </td>
                      </tr>
                    ) : (
                      filteredTxs.map((tx) => {
                        const due = tx.status === 'CANCELLED' ? 0 : Math.max(0, tx.total_amount - tx.paid_amount);
                        return (
                          <tr key={tx.id} className="hover:bg-gray-50">
                            <td className="px-4 py-3">
                              <p className="font-extrabold text-[#134E3E]">{tx.receipt_no}</p>
                              <p className="text-[11px] text-gray-400">
                                {formatDateId(tx.transacted_at)} • {formatTimeId(tx.transacted_at)}
                              </p>
                            </td>
                            <td className="px-4 py-3">
                              <p className="font-bold text-gray-900">{tx.customer_name ?? 'Pelanggan Umum'}</p>
                              <p className="text-[11px] text-gray-500">Kasir: {tx.cashier_name} ({tx.total_items} item)</p>
                            </td>
                            <td className="px-4 py-3 font-semibold text-gray-700">{tx.primary_payment}</td>
                            <td className="px-4 py-3 text-right text-amber-700">{tx.discount_amount > 0 ? formatRp(tx.discount_amount) : '-'}</td>
                            <td className="px-4 py-3 text-right font-extrabold text-[#1F7A5A]">{formatRp(tx.total_amount)}</td>
                            <td className="px-4 py-3 text-right font-bold text-[#E5484D]">{due > 0 ? formatRp(due) : '-'}</td>
                            <td className="px-4 py-3">
                              <span
                                className={`rounded-full px-2.5 py-0.5 text-[10px] font-extrabold ${
                                  tx.status === 'COMPLETED'
                                    ? 'bg-[#E6F4EF] text-[#134E3E]'
                                    : tx.status === 'CANCELLED'
                                      ? 'bg-red-100 text-[#E5484D]'
                                      : 'bg-amber-100 text-amber-800'
                                }`}
                              >
                                {formatTxStatusLabel(tx.status)}
                              </span>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ── 4. LAPORAN PRODUK TERJUAL ──────────────────────────────────── */}
          {view === 'produk' && (
            <div className="space-y-4">
              {productSalesRows.length > 0 && (
                <div className="kasmini-card p-5 space-y-3">
                  <h2 className="text-sm font-extrabold text-gray-900">Top 10 Produk Berdasarkan Omzet</h2>
                  <div className="h-64 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={productSalesRows.slice(0, 10)} layout="vertical" margin={{ left: 20 }}>
                        <CartesianGrid strokeDasharray="3 3" />
                        <XAxis type="number" tick={{ fontSize: 10 }} />
                        <YAxis dataKey="name" type="category" width={130} tick={{ fontSize: 10 }} />
                        <Tooltip formatter={(v) => formatRp(Number(v ?? 0))} />
                        <Bar dataKey="revenue" name="Omzet" fill="#134E3E" radius={[0, 6, 6, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              )}

              <div className="kasmini-card flex flex-wrap items-center gap-2 p-3.5">
                <div className="relative flex-1 min-w-[200px]">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
                  <input
                    type="search"
                    value={prodSearch}
                    onChange={(e) => setProdSearch(e.target.value)}
                    placeholder="Cari nama produk atau kategori..."
                    className="w-full rounded-xl bg-[#F4F6F8] py-2 pl-9 pr-3 text-xs font-semibold"
                  />
                </div>
                <select
                  aria-label="Urutkan produk"
                  value={prodSort}
                  onChange={(e) => setProdSort(e.target.value as 'rev' | 'qty' | 'profit' | 'margin')}
                  className="rounded-xl bg-[#F4F6F8] px-3 py-2 text-xs font-bold"
                >
                  <option value="rev">Urut: Omzet Tertinggi</option>
                  <option value="qty">Urut: Qty Terbanyak</option>
                  <option value="profit">Urut: Laba Tertinggi</option>
                  <option value="margin">Urut: Margin % Tertinggi</option>
                </select>
              </div>

              <div className="kasmini-card overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-gray-100 bg-[#F4F6F8] text-[11px] font-extrabold uppercase text-gray-500">
                    <tr>
                      <th className="px-4 py-3">Produk</th>
                      <th className="px-4 py-3">Kategori</th>
                      <th className="px-4 py-3 text-right">Qty Terjual</th>
                      <th className="px-4 py-3 text-right">Omzet</th>
                      <th className="px-4 py-3 text-right">HPP (Modal)</th>
                      <th className="px-4 py-3 text-right">Laba Kotor</th>
                      <th className="px-4 py-3 text-right">Margin</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {productSalesRows.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="px-4 py-10 text-center text-gray-400">
                          Belum ada penjualan produk pada periode ini.
                        </td>
                      </tr>
                    ) : (
                      productSalesRows.map((p) => (
                        <tr key={p.product_id} className="hover:bg-gray-50">
                          <td className="px-4 py-3 font-bold text-gray-900">{p.name}</td>
                          <td className="px-4 py-3 text-gray-500">{p.category}</td>
                          <td className="px-4 py-3 text-right font-bold">
                            {p.qty} {p.unit}
                          </td>
                          <td className="px-4 py-3 text-right font-extrabold text-[#134E3E]">{formatRp(p.revenue)}</td>
                          <td className="px-4 py-3 text-right text-gray-500">{formatRp(p.cogs)}</td>
                          <td className="px-4 py-3 text-right font-extrabold text-[#1F7A5A]">{formatRp(p.profit)}</td>
                          <td className="px-4 py-3 text-right">
                            <span className="rounded-full bg-[#E6F4EF] px-2 py-0.5 font-bold text-[#134E3E]">
                              {p.marginPct.toFixed(1)}%
                            </span>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ── 5. LAPORAN KINERJA KASIR & SHIFT ───────────────────────────── */}
          {view === 'kasir' && (
            <div className="kasmini-card overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-gray-100 bg-[#F4F6F8] text-[11px] font-extrabold uppercase text-gray-500">
                  <tr>
                    <th className="px-4 py-3">Nama Petugas</th>
                    <th className="px-4 py-3 text-right">Nota Valid</th>
                    <th className="px-4 py-3 text-right">Total Penjualan</th>
                    <th className="px-4 py-3 text-right">Rata-rata Nota</th>
                    <th className="px-4 py-3 text-right">Total Diskon</th>
                    <th className="px-4 py-3 text-right">Void / Batal</th>
                    <th className="px-4 py-3 text-right">Shift</th>
                    <th className="px-4 py-3 text-right">Selisih Kas Shift</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {cashierRows.map((c) => (
                    <tr key={c.cashier_id} className="hover:bg-gray-50">
                      <td className="px-4 py-3 font-extrabold text-gray-900">{c.name}</td>
                      <td className="px-4 py-3 text-right font-bold">{c.tx_count}</td>
                      <td className="px-4 py-3 text-right font-extrabold text-[#134E3E]">{formatRp(c.total_sales)}</td>
                      <td className="px-4 py-3 text-right text-gray-600">{formatRp(c.avg_basket)}</td>
                      <td className="px-4 py-3 text-right text-amber-700">{formatRp(c.total_discount)}</td>
                      <td className="px-4 py-3 text-right">
                        <span
                          className={`rounded-full px-2 py-0.5 font-extrabold ${
                            c.void_count > 0 ? 'bg-red-100 text-[#E5484D]' : 'bg-gray-100 text-gray-600'
                          }`}
                        >
                          {c.void_count}x
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right font-semibold">{c.shift_count}</td>
                      <td
                        className={`px-4 py-3 text-right font-extrabold ${
                          c.shift_shortage_total < 0 ? 'text-[#E5484D]' : 'text-[#1F7A5A]'
                        }`}
                      >
                        {c.shift_shortage_total < 0 ? formatRp(c.shift_shortage_total) : 'Rp. 0 (Aman)'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {/* ── 6. LAPORAN STOK & VALUASI ASET ─────────────────────────────── */}
          {view === 'stok' && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="kasmini-card p-3.5">
                  <p className="text-[11px] font-bold text-gray-500">SKU Terlacak Stok</p>
                  <p className="text-lg font-black text-[#134E3E]">
                    {allProducts.filter((p) => p.track_stock).length} SKU
                  </p>
                </div>
                <div className="kasmini-card p-3.5">
                  <p className="text-[11px] font-bold text-gray-500">Stok Menipis / Habis</p>
                  <p className="text-lg font-black text-[#E5484D]">
                    {allProducts.filter((p) => p.track_stock && p.stock_qty <= p.min_stock_alert).length} SKU
                  </p>
                </div>
                <div className="kasmini-card p-3.5">
                  <p className="text-[11px] font-bold text-gray-500">Nilai Aset Stok (Modal)</p>
                  <p className="text-lg font-black text-gray-900">
                    {formatRp(stockRows.reduce((s, r) => s + r.assetValue, 0))}
                  </p>
                </div>
                <div className="kasmini-card p-3.5">
                  <p className="text-[11px] font-bold text-gray-500">Potensi Omzet Jual</p>
                  <p className="text-lg font-black text-[#1F7A5A]">
                    {formatRp(stockRows.reduce((s, r) => s + r.retailValue, 0))}
                  </p>
                </div>
              </div>

              <div className="kasmini-card flex flex-wrap items-center gap-2 p-3.5">
                <div className="relative flex-1 min-w-[200px]">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
                  <input
                    type="search"
                    value={stockSearch}
                    onChange={(e) => setStockSearch(e.target.value)}
                    placeholder="Cari SKU produk atau kategori..."
                    className="w-full rounded-xl bg-[#F4F6F8] py-2 pl-9 pr-3 text-xs font-semibold"
                  />
                </div>
                {(
                  [
                    ['all', 'Semua'],
                    ['low', 'Stok Menipis'],
                    ['negative', 'Habis / Negatif'],
                    ['healthy', 'Stok Aman'],
                  ] as const
                ).map(([k, lbl]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setStockFilter(k)}
                    className={`rounded-full px-3.5 py-1.5 text-xs font-bold ${
                      stockFilter === k ? 'bg-[#134E3E] text-white' : 'bg-[#F4F6F8] text-gray-600'
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>

              <div className="kasmini-card overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-gray-100 bg-[#F4F6F8] text-[11px] font-extrabold uppercase text-gray-500">
                    <tr>
                      <th className="px-4 py-3">Produk</th>
                      <th className="px-4 py-3">Kategori</th>
                      <th className="px-4 py-3 text-right">Sisa Stok</th>
                      <th className="px-4 py-3 text-right">Min Alert</th>
                      <th className="px-4 py-3 text-right">Harga Beli</th>
                      <th className="px-4 py-3 text-right">Nilai Aset (Modal)</th>
                      <th className="px-4 py-3">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {stockRows.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="px-4 py-10 text-center text-gray-400">
                          Tidak ada produk sesuai filter stok.
                        </td>
                      </tr>
                    ) : (
                      stockRows.map((s) => (
                        <tr key={s.id} className="hover:bg-gray-50">
                          <td className="px-4 py-3 font-bold text-gray-900">{s.name}</td>
                          <td className="px-4 py-3 text-gray-500">{s.category_name ?? '-'}</td>
                          <td className="px-4 py-3 text-right font-extrabold">
                            {s.stock_qty} {s.unit}
                          </td>
                          <td className="px-4 py-3 text-right text-gray-500">{s.min_stock_alert}</td>
                          <td className="px-4 py-3 text-right text-gray-600">{formatRp(s.cost_price ?? 0)}</td>
                          <td className="px-4 py-3 text-right font-extrabold text-[#134E3E]">{formatRp(s.assetValue)}</td>
                          <td className="px-4 py-3">
                            <span
                              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[10px] font-extrabold ${
                                s.status === 'negative'
                                  ? 'bg-red-100 text-[#E5484D]'
                                  : s.status === 'low'
                                    ? 'bg-amber-100 text-amber-800'
                                    : 'bg-[#E6F4EF] text-[#134E3E]'
                              }`}
                            >
                              {s.status !== 'healthy' && <AlertTriangle className="h-3 w-3" />}
                              {s.status === 'negative' ? 'HABIS / NEGATIF' : s.status === 'low' ? 'MENIPIS' : 'AMAN'}
                            </span>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ── 7. LAPORAN PERFORMA KATEGORI ───────────────────────────────── */}
          {view === 'kategori' && (
            <div className="space-y-4">
              <div className="kasmini-card p-5 space-y-3">
                <h2 className="text-sm font-extrabold text-gray-900">Omzet Penjualan &amp; Nilai Stok per Kategori</h2>
                <div className="h-64 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={categoryPerfRows}>
                      <CartesianGrid strokeDasharray="3 3" />
                      <XAxis dataKey="category_name" tick={{ fontSize: 11 }} />
                      <YAxis tick={{ fontSize: 11 }} />
                      <Tooltip formatter={(v) => formatRp(Number(v ?? 0))} />
                      <Bar dataKey="revenue" name="Omzet Penjualan" fill="#134E3E" radius={[6, 6, 0, 0]} />
                      <Bar dataKey="profit" name="Laba Kotor" fill="#5CC98D" radius={[6, 6, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>

              <div className="kasmini-card overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-gray-100 bg-[#F4F6F8] text-[11px] font-extrabold uppercase text-gray-500">
                    <tr>
                      <th className="px-4 py-3">Kategori</th>
                      <th className="px-4 py-3 text-right">Jumlah SKU</th>
                      <th className="px-4 py-3 text-right">Qty Terjual</th>
                      <th className="px-4 py-3 text-right">Omzet Penjualan</th>
                      <th className="px-4 py-3 text-right">Laba Kotor</th>
                      <th className="px-4 py-3 text-right">Nilai Aset Stok</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {categoryPerfRows.map((c) => (
                      <tr key={c.category_name} className="hover:bg-gray-50">
                        <td className="px-4 py-3 font-extrabold text-gray-900">{c.category_name}</td>
                        <td className="px-4 py-3 text-right">{c.sku_count} SKU</td>
                        <td className="px-4 py-3 text-right font-bold">{c.qty_sold}</td>
                        <td className="px-4 py-3 text-right font-extrabold text-[#134E3E]">{formatRp(c.revenue)}</td>
                        <td className="px-4 py-3 text-right font-bold text-[#1F7A5A]">{formatRp(c.profit)}</td>
                        <td className="px-4 py-3 text-right text-gray-600">{formatRp(c.stock_value)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ── 8. LAPORAN PELANGGAN & PIUTANG ─────────────────────────────── */}
          {view === 'pelanggan' && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                <div className="kasmini-card p-3.5">
                  <p className="text-[11px] font-bold text-gray-500">Total Pelanggan Terdaftar</p>
                  <p className="text-lg font-black text-[#134E3E]">{allCustomers.length}</p>
                </div>
                <div className="kasmini-card p-3.5">
                  <p className="text-[11px] font-bold text-gray-500">Omzet Pelanggan Periode Ini</p>
                  <p className="text-lg font-black text-[#1F7A5A]">
                    {formatRp(customerRows.reduce((s, c) => s + c.period_spent, 0))}
                  </p>
                </div>
                <div className="kasmini-card p-3.5 col-span-2 sm:col-span-1">
                  <p className="text-[11px] font-bold text-gray-500">Total Piutang Belum Lunas</p>
                  <p className="text-lg font-black text-[#E5484D]">
                    {formatRp(customerRows.reduce((s, c) => s + c.unpaid_balance, 0))}
                  </p>
                </div>
              </div>

              <div className="kasmini-card flex flex-wrap items-center gap-2 p-3.5">
                <div className="relative flex-1 min-w-[200px]">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
                  <input
                    type="search"
                    value={custSearch}
                    onChange={(e) => setCustSearch(e.target.value)}
                    placeholder="Cari nama, kode, atau HP pelanggan..."
                    className="w-full rounded-xl bg-[#F4F6F8] py-2 pl-9 pr-3 text-xs font-semibold"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setCustFilter('all')}
                  className={`rounded-full px-3.5 py-1.5 text-xs font-bold ${
                    custFilter === 'all' ? 'bg-[#134E3E] text-white' : 'bg-[#F4F6F8] text-gray-600'
                  }`}
                >
                  Semua Pelanggan
                </button>
                <button
                  type="button"
                  onClick={() => setCustFilter('piutang')}
                  className={`rounded-full px-3.5 py-1.5 text-xs font-bold ${
                    custFilter === 'piutang' ? 'bg-[#E5484D] text-white' : 'bg-[#F4F6F8] text-gray-600'
                  }`}
                >
                  Punya Piutang
                </button>
              </div>

              <div className="kasmini-card overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-gray-100 bg-[#F4F6F8] text-[11px] font-extrabold uppercase text-gray-500">
                    <tr>
                      <th className="px-4 py-3">Kode &amp; Nama Pelanggan</th>
                      <th className="px-4 py-3">Kontak</th>
                      <th className="px-4 py-3 text-right">Nota Periode</th>
                      <th className="px-4 py-3 text-right">Belanja Periode</th>
                      <th className="px-4 py-3 text-right">Sisa Piutang</th>
                      <th className="px-4 py-3">Transaksi Terakhir</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {customerRows.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="px-4 py-10 text-center text-gray-400">
                          Tidak ada data pelanggan untuk filter ini.
                        </td>
                      </tr>
                    ) : (
                      customerRows.map((c) => (
                        <tr key={c.id} className="hover:bg-gray-50">
                          <td className="px-4 py-3">
                            <span className="mr-1.5 rounded bg-[#E6F4EF] px-1.5 py-0.5 text-[10px] font-extrabold text-[#134E3E]">
                              {c.customer_code}
                            </span>
                            <span className="font-bold text-gray-900">{c.name}</span>
                          </td>
                          <td className="px-4 py-3 text-gray-500">{c.phone || '-'}</td>
                          <td className="px-4 py-3 text-right font-bold">{c.period_tx_count}</td>
                          <td className="px-4 py-3 text-right font-extrabold text-[#1F7A5A]">{formatRp(c.period_spent)}</td>
                          <td className="px-4 py-3 text-right font-extrabold text-[#E5484D]">
                            {c.unpaid_balance > 0 ? formatRp(c.unpaid_balance) : '-'}
                          </td>
                          <td className="px-4 py-3 text-gray-500">{c.last_tx_date}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ── 9. LAPORAN PENGELUARAN OPERASIONAL ─────────────────────────── */}
          {view === 'pengeluaran' && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
                <div className="kasmini-card p-5 space-y-3 lg:col-span-1">
                  <p className="text-xs font-bold text-gray-500">Total Pengeluaran Periode</p>
                  <p className="text-2xl font-black text-[#E5484D]">
                    {formatRp(filteredExpenses.reduce((s, e) => s + e.amount, 0))}
                  </p>
                  <p className="text-xs text-gray-500">
                    Biaya Resmi Operasional Toko:{' '}
                    <strong className="text-[#134E3E]">
                      {formatRp(
                        filteredExpenses
                          .filter((e) => e.is_tax_deductible !== false)
                          .reduce((s, e) => s + e.amount, 0),
                      )}
                    </strong>
                  </p>
                  <div className="space-y-1.5 pt-2 border-t border-gray-100 text-xs">
                    {pnlSummary.expBreakdown.map((b) => (
                      <div key={b.category} className="flex justify-between">
                        <span className="text-gray-600">{b.category}</span>
                        <span className="font-bold text-gray-900">{formatRp(b.amount)}</span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="kasmini-card p-5 lg:col-span-2">
                  <h2 className="mb-3 text-sm font-extrabold text-gray-900">Grafik Pengeluaran per Kategori</h2>
                  <div className="h-56 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={pnlSummary.expBreakdown}>
                        <CartesianGrid strokeDasharray="3 3" />
                        <XAxis dataKey="category" tick={{ fontSize: 10 }} />
                        <YAxis tick={{ fontSize: 10 }} />
                        <Tooltip formatter={(v) => formatRp(Number(v ?? 0))} />
                        <Bar dataKey="amount" name="Pengeluaran" fill="#E5484D" radius={[6, 6, 0, 0]} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              </div>

              <div className="kasmini-card flex flex-wrap items-center gap-2 p-3.5">
                <div className="relative flex-1 min-w-[200px]">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
                  <input
                    type="search"
                    value={expSearch}
                    onChange={(e) => setExpSearch(e.target.value)}
                    placeholder="Cari nama pengeluaran atau catatan..."
                    className="w-full rounded-xl bg-[#F4F6F8] py-2 pl-9 pr-3 text-xs font-semibold"
                  />
                </div>
                <select
                  aria-label="Filter kategori pengeluaran"
                  value={expCatFilter}
                  onChange={(e) => setExpCatFilter(e.target.value)}
                  className="rounded-xl bg-[#F4F6F8] px-3 py-2 text-xs font-bold"
                >
                  <option value="ALL">Semua Kategori</option>
                  {uniqueExpCats.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>

              <div className="kasmini-card overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-gray-100 bg-[#F4F6F8] text-[11px] font-extrabold uppercase text-gray-500">
                    <tr>
                      <th className="px-4 py-3">Tanggal</th>
                      <th className="px-4 py-3">Kategori</th>
                      <th className="px-4 py-3">Nama Pengeluaran &amp; Catatan</th>
                      <th className="px-4 py-3">Fiskal</th>
                      <th className="px-4 py-3">Petugas</th>
                      <th className="px-4 py-3 text-right">Nominal</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {filteredExpenses.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="px-4 py-10 text-center text-gray-400">
                          Tidak ada pengeluaran tercatat pada periode ini.
                        </td>
                      </tr>
                    ) : (
                      filteredExpenses.map((e) => (
                        <tr key={e.id} className="hover:bg-gray-50">
                          <td className="px-4 py-3 font-semibold text-gray-600">{formatDateId(e.expense_date)}</td>
                          <td className="px-4 py-3">
                            <span className="rounded-full bg-[#E6F4EF] px-2.5 py-0.5 text-[10px] font-bold text-[#134E3E]">
                              {e.category ?? 'Operasional Toko'}
                            </span>
                          </td>
                          <td className="px-4 py-3">
                            <p className="font-bold text-gray-900">{e.name}</p>
                            {e.note && <p className="text-[11px] text-gray-400">{e.note}</p>}
                          </td>
                          <td className="px-4 py-3">
                            <span
                              className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                                e.is_tax_deductible === false
                                  ? 'bg-gray-100 text-gray-500'
                                  : 'bg-blue-50 text-blue-700'
                              }`}
                            >
                              {e.is_tax_deductible === false ? 'Non-Usaha' : 'Biaya Usaha'}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-gray-500">{e.user_name ?? '-'}</td>
                          <td className="px-4 py-3 text-right font-extrabold text-[#E5484D]">{formatRp(e.amount)}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ── 10. LAPORAN METODE PEMBAYARAN ──────────────────────────────── */}
          {view === 'metode' && (
            <div className="space-y-4">
              <div className="kasmini-card p-5">
                <h2 className="mb-3 text-sm font-extrabold text-gray-900">Perbandingan Nominal per Metode Bayar</h2>
                <div className="h-60 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={paymentRows}>
                      <CartesianGrid strokeDasharray="3 3" />
                      <XAxis dataKey="method_name" tick={{ fontSize: 11 }} />
                      <YAxis tick={{ fontSize: 11 }} />
                      <Tooltip formatter={(v) => formatRp(Number(v ?? 0))} />
                      <Bar dataKey="total_amount" name="Total Nominal" fill="#1F7A5A" radius={[8, 8, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              </div>

              <div className="kasmini-card overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-gray-100 bg-[#F4F6F8] text-[11px] font-extrabold uppercase text-gray-500">
                    <tr>
                      <th className="px-4 py-3">Metode Pembayaran</th>
                      <th className="px-4 py-3 text-right">Jumlah Transaksi</th>
                      <th className="px-4 py-3 text-right">Total Nominal</th>
                      <th className="px-4 py-3 text-right">Porsi (%)</th>
                      <th className="px-4 py-3 text-right">Rata-rata / Nota</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {paymentRows.map((pm) => (
                      <tr key={pm.method_name} className="hover:bg-gray-50">
                        <td className="px-4 py-3 font-extrabold text-gray-900">{pm.method_name}</td>
                        <td className="px-4 py-3 text-right font-bold">{pm.tx_count}</td>
                        <td className="px-4 py-3 text-right font-extrabold text-[#1F7A5A]">{formatRp(pm.total_amount)}</td>
                        <td className="px-4 py-3 text-right">
                          <span className="rounded-full bg-[#E6F4EF] px-2.5 py-0.5 font-bold text-[#134E3E]">
                            {pm.sharePct.toFixed(1)}%
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right text-gray-600">{formatRp(pm.avgTx)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </main>
      </div>
    );
  }

  // =========================================================================
  // HUB LAPORAN (10 REAL REPORTS + TAX ASSISTANT SHORTCUT)
  // =========================================================================
  const groups: Array<{
    heading?: string;
    items: Array<{ title: string; subtitle: string; icon: typeof BarChart3; badge?: string; action: () => void }>;
  }> = [
    {
      items: [
        { title: 'Laporan Grafik & Analitik', subtitle: 'Tren penjualan, jam ramai & komposisi bayar', icon: TrendingUp, action: () => setView('grafik') },
        { title: 'Laporan Laba Rugi (P&L)', subtitle: 'Omzet bersih, HPP, biaya operasional & laba bersih', icon: Scale, badge: 'BARU', action: () => setView('labarugi') },
        { title: 'Asisten Pelaporan Pajak Toko', subtitle: 'PPh Final UMKM PP 55/2022, PPN PMK 131/2024 & Lampiran SPT', icon: Landmark, badge: 'PAJAK', action: () => navigate('/tax') },
      ],
    },
    {
      heading: 'TRANSAKSI & PENJUALAN',
      items: [
        { title: 'Laporan Detail Transaksi', subtitle: 'Tabel nota lengkap, filter status, diskon & piutang', icon: ArrowLeftRight, action: () => setView('transaksi') },
        { title: 'Laporan Produk Terjual', subtitle: 'Top 10 omzet, qty, HPP, profit & margin per SKU', icon: Package, action: () => setView('produk') },
        { title: 'Laporan Kinerja Kasir & Shift', subtitle: 'Omzet, rata-rata nota, void & selisih kas shift', icon: UserCog, action: () => setView('kasir') },
      ],
    },
    {
      heading: 'INVENTARIS & STOK',
      items: [
        { title: 'Laporan Stok & Valuasi Aset', subtitle: 'Sisa stok, peringatan menipis & total nilai modal', icon: Boxes, action: () => setView('stok') },
        { title: 'Laporan Performa Kategori', subtitle: 'Omzet, profit, qty terjual & aset stok per kategori', icon: FolderTree, action: () => setView('kategori') },
      ],
    },
    {
      heading: 'PELANGGAN',
      items: [
        { title: 'Laporan Pelanggan & Piutang', subtitle: 'Total belanja, frekuensi & sisa piutang belum lunas', icon: Users, action: () => setView('pelanggan') },
      ],
    },
    {
      heading: 'KEUANGAN & DATA',
      items: [
        { title: 'Laporan Pengeluaran Operasional', subtitle: 'Rincian biaya per kategori & status fiskal deductible', icon: Wallet, action: () => setView('pengeluaran') },
        { title: 'Laporan Metode Pembayaran', subtitle: 'Porsi & rata-rata nota Cash, QRIS, Transfer, dll', icon: CreditCard, action: () => setView('metode') },
        { title: 'Export Semua Transaksi (.xlsx / .csv)', subtitle: 'Unduh seluruh rekap transaksi toko', icon: FileSpreadsheet, action: () => void handleExportExcelAll() },
      ],
    },
  ];

  return (
    <div className="flex min-h-dvh flex-col pb-12">
      <PageHeader title="Laporan & Analitik" />
      <main className="mx-auto w-full max-w-4xl space-y-5 p-4">
        {/* Live Snapshot Strip on Hub */}
        {bundle && (
          <div className={`grid grid-cols-2 gap-3 ${canProfit ? 'sm:grid-cols-4' : 'sm:grid-cols-2'}`}>
            <div className="kasmini-card p-3.5">
              <p className="text-[11px] font-bold text-gray-500">Omzet 30 Hari</p>
              <p className="mt-0.5 text-base font-black text-[#134E3E]">{formatRp(bundle.total_sales)}</p>
            </div>
            {canProfit && (
              <div className="kasmini-card p-3.5">
                <p className="text-[11px] font-bold text-gray-500">Laba Kotor</p>
                <p className="mt-0.5 text-base font-black text-[#1F7A5A]">{formatRp(pnlSummary.grossProfit)}</p>
              </div>
            )}
            <div className="kasmini-card p-3.5">
              <p className="text-[11px] font-bold text-gray-500">Pengeluaran</p>
              <p className="mt-0.5 text-base font-black text-[#E5484D]">{formatRp(pnlSummary.totalExpenses)}</p>
            </div>
            {canProfit && (
              <div className="kasmini-card p-3.5">
                <p className="text-[11px] font-bold text-gray-500">Laba Bersih</p>
                <p className="mt-0.5 text-base font-black text-gray-900">{formatRp(pnlSummary.netProfit)}</p>
              </div>
            )}
          </div>
        )}

        {groups.map((grp, gIdx) => (
          <section key={gIdx} className="space-y-2">
            {grp.heading && (
              <h2 className="px-1 text-xs font-extrabold uppercase tracking-wider text-gray-500">
                {grp.heading}
              </h2>
            )}
            <div className="space-y-2">
              {grp.items.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.title}
                    type="button"
                    onClick={item.action}
                    className="kasmini-card flex w-full items-center justify-between px-4 py-3.5 text-left transition hover:ring-2 hover:ring-[#134E3E]"
                  >
                    <div className="flex items-center gap-3.5">
                      <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-[#E6F4EF] text-[#134E3E]">
                        <Icon className="h-5 w-5" />
                      </div>
                      <div>
                        <div className="flex items-center gap-2">
                          <p className="text-sm font-bold text-gray-900">{item.title}</p>
                          {item.badge && (
                            <span className="rounded-full bg-[#134E3E] px-2 py-0.5 text-[9px] font-extrabold text-white">
                              {item.badge}
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-gray-500">{item.subtitle}</p>
                      </div>
                    </div>
                    <ChevronRight className="h-5 w-5 text-gray-400" />
                  </button>
                );
              })}
            </div>
          </section>
        ))}
      </main>
    </div>
  );
}
