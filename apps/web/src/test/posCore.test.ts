import { beforeEach, describe, expect, it } from 'vitest';
import { logCenter, redactPayload } from '../services/diagnostics/logCenter';
import {
  enterpriseApi,
  evaluateCostingLocal,
  evaluateMultiQtyTiersLocal,
} from '../services/enterprise/enterpriseApi';
import { computePmk131Vat, computeTaxWorksheet } from '../services/tax/taxEngine';
import { webOfflineTransport } from '../services/transport/webOfflineTransport';
import { usePosStore } from '../stores/usePosStore';
import type { TaxProfile, Transaction } from '../types/pos';
import {
  canUser,
  csvCell,
  escapeHtml,
  formatRoleLabel,
  formatRp,
  formatRpInput,
  formatShiftStatusLabel,
  formatTxStatusLabel,
  parseRpInput,
  resolveWholesalePrice,
} from '../utils/format';

describe('KASMINI STOK POS Core & Offline Transport', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('formats Rupiah integers cleanly without floating-point errors', () => {
    expect(formatRp(2895000, true)).toBe('Rp. 2,895,000,-');
    expect(formatRp(28000)).toBe('Rp. 28,000');
    expect(formatRp(-15000)).toBe('-Rp. 15,000');
  });

  it('resolves highest qualifying wholesale price tier', () => {
    const tiers = [
      { id: '1', product_id: 'p1', variant_id: null, min_qty: 20, wholesale_price: 8800 },
      { id: '2', product_id: 'p1', variant_id: null, min_qty: 50, wholesale_price: 8200 },
    ];
    expect(resolveWholesalePrice(9500, 10, tiers)).toEqual({ unitPrice: 9500, isWholesale: false });
    expect(resolveWholesalePrice(9500, 25, tiers)).toEqual({ unitPrice: 8800, isWholesale: true });
    expect(resolveWholesalePrice(9500, 50, tiers)).toEqual({ unitPrice: 8200, isWholesale: true });
  });

  it('enforces RBAC ceiling for KASIR even with malformed overrides', () => {
    expect(canUser('OWNER', undefined, 'view_profit')).toBe(true);
    expect(canUser('KASIR', { view_profit: true, delete_transaction: true }, 'view_profit')).toBe(false);
    expect(canUser('KASIR', { delete_transaction: true }, 'delete_transaction')).toBe(false);
    expect(canUser('KASIR', undefined, 'checkout')).toBe(true);
  });

  it('executes offline Kasir checkout with wholesale tier, strips profit, and restores stock on void with Owner PIN', async () => {
    await webOfflineTransport.loginPassword('kasir', 'kasir123');
    const dash = await webOfflineTransport.getDashboardSummary();
    expect(dash.today_profit).toBeNull();

    const tx = await webOfflineTransport.createTransaction({
      items: [{ product_id: 'prod-8', qty: 20 }],
      payment_method_id: 'pm-cash',
      paid_amount: 200000,
    });

    expect(tx.total_amount).toBe(176000); // 20 x Rp 8,800 wholesale
    expect(tx.change_amount).toBe(24000);
    expect(tx.profit).toBeNull(); // RBAC stripped for Kasir
    expect(tx.items[0].is_wholesale).toBe(true);

    // Reject void without Owner PIN
    await expect(webOfflineTransport.cancelTransaction(tx.id, 'Salah')).rejects.toThrow();

    // Succeed void with Owner PIN override (123456)
    const cancelled = await webOfflineTransport.cancelTransaction(tx.id, 'Salah input', '123456');
    expect(cancelled.status).toBe('CANCELLED');
  });

  it('enforces strict 4-role RBAC isolation (KASIR, ADMIN_STOK, ADMIN_KEUANGAN, OWNER)', () => {
    // KASIR: only sales operations, zero stock/costing/reports/audit
    expect(canUser('KASIR', undefined, 'checkout')).toBe(true);
    expect(canUser('KASIR', undefined, 'manage_stock')).toBe(false);
    expect(canUser('KASIR', undefined, 'manage_products')).toBe(false);
    expect(canUser('KASIR', undefined, 'view_reports')).toBe(false);
    expect(canUser('KASIR', undefined, 'manage_costing')).toBe(false);

    // ADMIN_STOK: stock & products only, zero checkout/profit/reports/costing
    expect(canUser('ADMIN_STOK', undefined, 'manage_products')).toBe(true);
    expect(canUser('ADMIN_STOK', undefined, 'manage_stock')).toBe(true);
    expect(canUser('ADMIN_STOK', undefined, 'checkout')).toBe(false);
    expect(canUser('ADMIN_STOK', undefined, 'view_profit')).toBe(false);
    expect(canUser('ADMIN_STOK', undefined, 'view_reports')).toBe(false);
    expect(canUser('ADMIN_STOK', undefined, 'manage_costing')).toBe(false);

    // ADMIN_KEUANGAN: strict read-only financial visibility
    expect(canUser('ADMIN_KEUANGAN', undefined, 'finance_readonly')).toBe(true);
    expect(canUser('ADMIN_KEUANGAN', undefined, 'view_reports')).toBe(true);
    expect(canUser('ADMIN_KEUANGAN', undefined, 'view_profit')).toBe(true);
    expect(canUser('ADMIN_KEUANGAN', undefined, 'checkout')).toBe(false);
    expect(canUser('ADMIN_KEUANGAN', undefined, 'manage_stock')).toBe(false);
    expect(canUser('ADMIN_KEUANGAN', undefined, 'manage_expenses')).toBe(false);
    expect(canUser('ADMIN_KEUANGAN', undefined, 'manage_costing')).toBe(false);

    // OWNER: full exclusive superuser access
    expect(canUser('OWNER', undefined, 'manage_costing')).toBe(true);
    expect(canUser('OWNER', undefined, 'view_audit_fraud')).toBe(true);
  });

  it('calculates Dynamic Costing Engine rules with scope precedence and margin floor', async () => {
    const rules = await enterpriseApi.listCostingRules();
    // Global 15% markup on Rp 10,000 -> Rp 11,500
    const pcsEval = evaluateCostingLocal(rules, null, null, 'pcs', 10000);
    expect(pcsEval?.sell_price).toBe(11500);
    expect(pcsEval?.floor_enforced).toBe(false);

    // Unit 'bks' Fixed Margin +Rp 2,000 overrides Global: Rp 10,000 -> Rp 12,000
    const bksEval = evaluateCostingLocal(rules, null, null, 'bks', 10000);
    expect(bksEval?.sell_price).toBe(12000);
    expect(bksEval?.applied_rule_name).toContain('Bks');

    // Unit 'bks' on high cost Rp 100,000 triggers 5% Margin Floor (Rp 105,000 > Rp 102,000)
    const floorEval = evaluateCostingLocal(rules, null, null, 'bks', 100000);
    expect(floorEval?.floor_enforced).toBe(true);
    expect(floorEval?.sell_price).toBe(105000);

    // Unit 'krg' Target Gross Margin 9% on Rp 100,000 -> ceil(100000 / 0.91) = 109891 -> rounded up to 500 = 110,000
    const krgEval = evaluateCostingLocal(rules, null, null, 'krg', 100000);
    expect(krgEval?.sell_price).toBe(110000);
  });

  it('intercepts >5% Kasir discount, detects Blind Shift shortage, and detects SHA-256 audit tampering', async () => {
    const kasir = await webOfflineTransport.loginPassword('kasir', 'kasir123');

    // 1. Open Shift & Blind Close with shortage
    const shift = await enterpriseApi.openShift(kasir, 500000);
    expect(shift.discrepancy_status).toBe('OPEN');

    // 2. Discount 4% passes, 12% is intercepted
    const okDiscount = await enterpriseApi.checkDiscountInterception(kasir, 100000, 4000, { test: true }, 'Diskon reguler');
    expect(okDiscount.held).toBe(false);

    const heldDiscount = await enterpriseApi.checkDiscountInterception(kasir, 100000, 12000, { test: true }, 'Promo besar');
    expect(heldDiscount.held).toBe(true);
    if (!heldDiscount.held) throw new Error('Expected held');
    expect(heldDiscount.approval.status).toBe('PENDING');

    // Reject wrong PIN, accept Owner PIN 123456
    await expect(enterpriseApi.approveWithOwnerPin(kasir, heldDiscount.approval.id, '000000')).rejects.toThrow();
    const approved = await enterpriseApi.approveWithOwnerPin(kasir, heldDiscount.approval.id, '123456');
    expect(approved.status).toBe('APPROVED');

    // 3. Blind Shift Closing with Rp 20,000 shortage triggers SHORTAGE & anomaly
    const closed = await enterpriseApi.blindCloseShift(kasir, shift.id, 480000, 'Selisih kas uji');
    expect(closed.discrepancy_status).toBe('SHORTAGE');
    expect(closed.discrepancy_amount).toBe(-20000);

    const owner = await webOfflineTransport.loginPassword('owner', 'owner123');
    const anomalies = await enterpriseApi.runAnomalyScan(owner);
    expect(anomalies.some((a) => a.rule_code === 'CASH_DRAWER_SHORTAGE')).toBe(true);

    // 4. SHA-256 Hash Chain verifies cleanly, then catches direct localStorage tampering
    const validReport = await enterpriseApi.verifyAuditChain();
    expect(validReport.is_valid).toBe(true);
    expect(validReport.total_records).toBeGreaterThanOrEqual(4);

    // Simulate direct tamper on seq_id #1
    const raw = JSON.parse(localStorage.getItem('kasmini_enterprise_antifraud_v2_2')!);
    raw.audit_logs[0].action = 'TAMPERED_ACTION';
    localStorage.setItem('kasmini_enterprise_antifraud_v2_2', JSON.stringify(raw));

    const tamperedReport = await enterpriseApi.verifyAuditChain();
    expect(tamperedReport.is_valid).toBe(false);
    expect(tamperedReport.broken_at_seq_id).toBe(1);
  });

  it('calculates Store Tax Assistant: PP 55/2022 OP Rp 500M threshold, Badan 0.5%, and PMK 131/2024 PPN', () => {
    const mkTx = (month: number, total: number): Transaction => ({
      id: `tx-${month}`,
      store_id: 's1',
      receipt_no: `R-${month}`,
      queue_number: 1,
      device_id: 'd1',
      shift_id: null,
      cashier_id: 'u1',
      cashier_name: 'Owner',
      customer_id: null,
      customer_name: null,
      status: 'COMPLETED',
      total_items: 1,
      subtotal: total,
      discount_amount: 0,
      tax_amount: 0,
      total_amount: total,
      total_cost: 0,
      profit: total,
      paid_amount: total,
      change_amount: 0,
      primary_payment: 'Cash',
      cancel_reason: null,
      transacted_at: `2026-${String(month).padStart(2, '0')}-10T10:00:00.000Z`,
      items: [],
      payments: [],
    });

    const baseProfile: TaxProfile = {
      store_id: 's1',
      tax_scheme: 'UMKM_OP',
      npwp: '7471010101880001',
      nitku: '',
      taxpayer_name: 'ARISCA PLASTIK',
      is_pkp: false,
      umkm_start_year: 2024,
      use_pmk131_dpp: true,
      updated_at: '2026-01-01T00:00:00Z',
    };

    const txs = [mkTx(1, 300_000_000), mkTx(2, 250_000_000), mkTx(3, 100_000_000)];
    // UMKM OP: Month 1 (300M) = 0; Month 2 crosses 500M -> 200M exempt, 50M taxable -> Rp 250,000; Month 3 (100M) -> Rp 500,000
    const opSheet = computeTaxWorksheet(2026, baseProfile, txs, [], []);
    expect(opSheet.rows[0].pph_final_due).toBe(0);
    expect(opSheet.rows[1].exempt_portion).toBe(200_000_000);
    expect(opSheet.rows[1].taxable_turnover).toBe(50_000_000);
    expect(opSheet.rows[1].pph_final_due).toBe(250_000);
    expect(opSheet.rows[2].pph_final_due).toBe(500_000);
    expect(opSheet.annual_pph_final_due).toBe(750_000);

    // UMKM Badan: 0.5% from Rupiah 1
    const badanSheet = computeTaxWorksheet(2026, { ...baseProfile, tax_scheme: 'UMKM_BADAN' }, [mkTx(1, 100_000_000)], [], []);
    expect(badanSheet.rows[0].pph_final_due).toBe(500_000);

    // PMK 131/2024 non-luxury VAT: DPP Nilai Lain = 11/12 * 120,000 = 110,000; VAT = 12% * 110,000 = 13,200 (code 04)
    const vat = computePmk131Vat(120_000, true);
    expect(vat.dpp_nilai_lain).toBe(110_000);
    expect(vat.vat_amount).toBe(13_200);
    expect(vat.coretax_code).toBe('04');
  });

  it('enforces Admin Gudang zero-pricing RBAC, prevents price-wiping on edit, and supports Stock Opname + Variant/Qty Costing', async () => {
    // 1. ADMIN_STOK has NO wholesale or pricing permissions
    expect(canUser('ADMIN_STOK', undefined, 'manage_wholesale')).toBe(false);
    expect(canUser('ADMIN_STOK', undefined, 'manage_pricing')).toBe(false);
    expect(canUser('ADMIN_STOK', undefined, 'manage_costing')).toBe(false);

    // 2. Anti Price-Wiping: ADMIN_STOK editing existing prod-1 keeps Owner's Rp 23,000 / Rp 28,000 intact!
    const stok = await webOfflineTransport.loginPassword('stok', 'stok123');
    await webOfflineTransport.upsertProduct({
      id: 'prod-1',
      category_id: 'cat-kantong',
      name: 'Asera Bening 14 Updated',
      barcode: '2000000010011',
      unit: 'bks',
      has_variants: false,
      track_stock: false,
      stock_qty: 0,
      cost_price: 0,
      sell_price: 0,
    });
    const owner = await webOfflineTransport.loginPassword('owner', 'owner123');
    const prods = await webOfflineTransport.listProducts({});
    const p1 = prods.find((p) => p.id === 'prod-1')!;
    expect(p1.name).toBe('Asera Bening 14 Updated');
    expect(p1.cost_price).toBe(23000);
    expect(p1.sell_price).toBe(28000);

    // 3. Multi-dimensional Costing (Variant + Qty Tier)
    await enterpriseApi.upsertCostingRule(owner, {
      name: 'Varian 16 Oz +25%',
      scope_type: 'VARIANT',
      category_id: null,
      unit_name: null,
      product_id: null,
      variant_name: '16 Oz',
      min_qty: 1,
      pricing_model: 'PERCENTAGE_MARKUP',
      value_num: 2500,
      min_margin_floor_bps: 500,
      rounding_step_rp: 100,
      priority: 100,
      is_active: true,
    });
    await enterpriseApi.upsertCostingRule(owner, {
      name: 'Partai Min 20 Bks (+10%)',
      scope_type: 'UNIT',
      category_id: null,
      unit_name: 'bks',
      product_id: null,
      min_qty: 20,
      pricing_model: 'PERCENTAGE_MARKUP',
      value_num: 1000,
      min_margin_floor_bps: 500,
      rounding_step_rp: 100,
      priority: 100,
      is_active: true,
    });
    const rules = await enterpriseApi.listCostingRules();
    const varEval = evaluateCostingLocal(rules, 'prod-x', null, 'bks', 10000, 'Cup 16 Oz', 1);
    expect(varEval?.sell_price).toBe(12500);
    const qtyTiers = evaluateMultiQtyTiersLocal(rules, 'prod-x', null, 'bks', 10000, null);
    expect(qtyTiers.some((t) => t.min_qty === 20 && t.sell_price === 11000)).toBe(true);

    // 4. Stock Opname Batch Finalization
    await webOfflineTransport.loginPassword('stok', 'stok123');
    const opRes = await enterpriseApi.finalizeStockOpname(
      stok,
      [
        {
          key: 'prod-8',
          product_id: 'prod-8',
          variant_id: null,
          product_name: 'Gelas 18 Slim Atlas (8gram)',
          category_name: 'gelas plastik',
          unit: 'Bks',
          system_qty: 640,
          physical_qty: 635,
          note: '5 bks sobek',
        },
      ],
      'Opname Uji',
    );
    expect(opRes.adjusted_count).toBe(1);
    expect(opRes.missing_count).toBe(1);
  });

  it('formats and parses live CurrencyInput strings as Rp. 1,000,000 accurately', () => {
    expect(formatRpInput(1000000)).toBe('Rp. 1,000,000');
    expect(formatRpInput('250000')).toBe('Rp. 250,000');
    expect(formatRpInput(0)).toBe('Rp. 0');
    expect(formatRpInput(0, true)).toBe('');
    expect(parseRpInput('Rp. 1,445,000')).toBe(1445000);
    expect(parseRpInput('Rp. 0')).toBe(0);
    expect(parseRpInput('')).toBe(0);
    expect(formatRoleLabel('OWNER')).toBe('Pemilik Toko');
    expect(formatTxStatusLabel('PARTIAL')).toBe('Cicilan / DP');
    expect(formatShiftStatusLabel('BALANCED')).toBe('Uang Pas');
  });

  it('maintains deterministic sidebar navigation history stack without duplicate pushes', () => {
    const store = usePosStore.getState();
    store.resetNavHistory('/');
    store.recordRoute('/login'); // ignored
    store.recordRoute('/'); // duplicate ignored
    store.recordRoute('/reports');
    store.recordRoute('/reports'); // clicking active sidebar link twice ignored
    store.recordRoute('/stock');
    store.recordRoute('/costing');

    expect(usePosStore.getState().navHistory).toEqual(['/', '/reports', '/stock', '/costing']);
    expect(store.popPreviousRoute('/costing', '/')).toBe('/stock');
    expect(store.popPreviousRoute('/stock', '/')).toBe('/reports');
    expect(store.popPreviousRoute('/reports', '/')).toBe('/');
    expect(store.popPreviousRoute('/', '/')).toBe('/');
  });

  it('resolves products by item code (sku_code BRG-001) and creates new stock items with custom code', async () => {
    await webOfflineTransport.loginPassword('owner', 'owner123');
    const byCode = await webOfflineTransport.findProductByBarcode('brg-001');
    expect(byCode).not.toBeNull();
    expect(byCode?.sku_code).toBe('BRG-001');

    const created = await webOfflineTransport.upsertProduct({
      sku_code: 'krs-99',
      name: 'Kresek Hitam Jumbo',
      category_id: 'cat-kantong',
      unit: 'ikat',
      has_variants: false,
      track_stock: true,
      stock_qty: 40,
      min_stock_alert: 10,
      cost_price: 20000,
      sell_price: 25000,
    });
    expect(created.sku_code).toBe('KRS-99');

    const searched = await webOfflineTransport.listProducts({ search: 'KRS-99' });
    expect(searched.length).toBe(1);
    expect(searched[0].name).toBe('Kresek Hitam Jumbo');
  });

  it('neutralizes CSV formula injection, escapes HTML, clamps line discounts, and isolates logout session', async () => {
    expect(csvCell('=SUM(A1:A5)')).toBe('"\'=SUM(A1:A5)"');
    expect(csvCell('He said "Hi"')).toBe('"He said ""Hi"""');
    expect(escapeHtml('<script>alert("x")</script>')).toBe('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');

    const store = usePosStore.getState();
    store.setUser({
      id: 'u1',
      store_id: 's1',
      username: 'owner',
      full_name: 'Owner',
      role: 'OWNER',
      permissions: {},
      is_active: true,
      created_at: '',
    });
    store.addToCart(
      {
        id: 'p-clamp',
        store_id: 's1',
        category_id: null,
        category_name: null,
        sku_code: 'BRG-999',
        name: 'Plastik Uji',
        barcode: null,
        barcode_type: 'CODE128',
        photo_path: null,
        unit: 'bks',
        has_variants: false,
        track_stock: true,
        stock_qty: 10,
        min_stock_alert: 2,
        cost_price: 8000,
        sell_price: 10000,
        is_favorite: false,
        updated_hlc: '',
        variants: [],
        wholesale_tiers: [],
      },
      null,
      1,
    );
    // Attempt discount higher than line gross (10,000) -> must clamp to 10,000
    usePosStore.getState().updateLineDiscount('p-clamp', 50000);
    expect(usePosStore.getState().cart[0].line_discount).toBe(10000);

    // Full session cleanup on logout
    usePosStore.getState().resetSession();
    expect(usePosStore.getState().user).toBeNull();
    expect(usePosStore.getState().cart.length).toBe(0);
    expect(usePosStore.getState().dashboard).toBeNull();
  });

  it('enforces DEV-only view_diagnostics RBAC, hides dev from OWNER listUsers, and runs 8 health checks', async () => {
    expect(canUser('DEV', undefined, 'view_diagnostics')).toBe(true);
    expect(canUser('OWNER', undefined, 'view_diagnostics')).toBe(false);
    expect(canUser('MANAGER', undefined, 'view_diagnostics')).toBe(false);
    expect(canUser('KASIR', undefined, 'view_diagnostics')).toBe(false);
    expect(canUser('ADMIN_STOK', undefined, 'view_diagnostics')).toBe(false);
    expect(canUser('ADMIN_KEUANGAN', undefined, 'view_diagnostics')).toBe(false);

    // OWNER must not see DEV account in listUsers and must be denied diagnostics
    await webOfflineTransport.loginPassword('owner', 'owner123');
    const ownerUsers = await webOfflineTransport.listUsers();
    expect(ownerUsers.some((u) => u.role === 'DEV')).toBe(false);
    await expect(webOfflineTransport.listDiagnosticLogs()).rejects.toThrow('Akses ditolak');

    // DEV logs in cleanly, sees DEV in listUsers, and can run 8 health checks
    const devUser = await webOfflineTransport.loginPassword('dev', 'dev12345');
    expect(devUser.role).toBe('DEV');
    expect(devUser.id).toBe('01JPOSUSERDEV0000000000005');
    const devUsers = await webOfflineTransport.listUsers();
    expect(devUsers.some((u) => u.role === 'DEV')).toBe(true);

    const report = await webOfflineTransport.runBackendHealthCheck();
    expect(report.checks.length).toBe(8);
    expect(['PASS', 'WARN', 'FAIL']).toContain(report.overall_status);
  });

  it('redacts sensitive payload keys and truncates large base64 payloads', () => {
    const bigBase64 = `data:image/png;base64,${'A'.repeat(600)}`;
    const redacted = redactPayload({
      username: 'dev',
      password: 'secret-value',
      nested: {
        owner_pin: '123456',
        apiToken: 'tok-xyz',
        clientSecret: 'sec-abc',
        photo: bigBase64,
      },
    }) as Record<string, unknown>;

    expect(redacted.username).toBe('dev');
    expect(redacted.password).toBe('[REDACTED]');
    const nested = redacted.nested as Record<string, unknown>;
    expect(nested.owner_pin).toBe('[REDACTED]');
    expect(nested.apiToken).toBe('[REDACTED]');
    expect(nested.clientSecret).toBe('[REDACTED]');
    expect(String(nested.photo)).toMatch(/^\[LARGE_PAYLOAD /);
  });

  it('correlates a UI success toast after a backend error/fallback into a VISUAL_BACKEND_MISMATCH record', async () => {
    logCenter.clear();
    const instrumented = logCenter.createInstrumentedTransport({
      ...webOfflineTransport,
      upsertProduct: async () => {
        throw new Error('Simulated SQLite constraint failure');
      },
    });

    await expect(
      instrumented.upsertProduct({
        name: 'Produk Uji',
        unit: 'pcs',
        has_variants: false,
        track_stock: true,
        stock_qty: 5,
        cost_price: 1000,
        sell_price: 2000,
      }),
    ).rejects.toThrow('Simulated SQLite constraint failure');

    // UI mistakenly shows a success toast right after backend failure
    usePosStore.getState().showToast('Produk berhasil disimpan', 'success');

    const mismatches = logCenter.getRecords({ level: 'MISMATCH' });
    expect(mismatches.length).toBe(1);
    expect(mismatches[0].status_code).toBe('VISUAL_BACKEND_MISMATCH');
    expect(mismatches[0].visual_expected).toContain('Produk berhasil disimpan');
    expect(mismatches[0].backend_actual).toContain('BACKEND_ERROR');
  });
});
