import { logCenter } from '../diagnostics/logCenter';
import type {
  AnomalyFlag,
  ApprovalRequest,
  AuditLogRecord,
  ChainVerificationReport,
  CostingEvaluation,
  CostingRule,
  CostingScope,
  PricingModel,
  PublicUser,
  ShiftReconciliation,
  StockOpnameLine,
  StockOpnameRecord,
  StockReasonCode,
} from '../../types/pos';
import { isTauriRuntime } from '../hardware/scanner';
import { posApi } from '../transport';

const ENT_STORAGE_KEY = 'kasmini_enterprise_antifraud_v2_2';
const GENESIS_HASH = '0000000000000000000000000000000000000000000000000000000000000000';
const MAX_CASHIER_DISCOUNT_BPS = 500; // 5.00% hard cap for Kasir
const CASH_SHORTAGE_TOLERANCE_RP = 5000;

interface EnterpriseLocalStore {
  costing_rules: CostingRule[];
  shifts: ShiftReconciliation[];
  approvals: ApprovalRequest[];
  audit_logs: AuditLogRecord[];
  anomalies: AnomalyFlag[];
  opname_records?: StockOpnameRecord[];
}

function uid(prefix: string): string {
  return `${prefix}${Date.now().toString(36).toUpperCase()}${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
}

async function sha256Hex(input: string): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
    return Array.from(new Uint8Array(buf))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  // Deterministic fallback for non-secure test contexts
  let h1 = 0xdeadbeef ^ input.length;
  let h2 = 0x41c6ce57 ^ input.length;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  const part = `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
  return part.repeat(4);
}

async function computeAuditHash(prevHash: string, rec: Omit<AuditLogRecord, 'seq_id' | 'prev_hash' | 'row_hash'>): Promise<string> {
  const canonical = [
    prevHash,
    rec.id,
    rec.timestamp,
    rec.user_id,
    rec.user_role,
    rec.module,
    rec.action,
    rec.entity_type,
    rec.entity_id,
    rec.reason_code ?? '',
    rec.old_value ?? '',
    rec.new_value ?? '',
    rec.ip_address,
    rec.device_id,
  ].join('|');
  return sha256Hex(canonical);
}

function scopeRank(scope: CostingScope): number {
  switch (scope) {
    case 'VARIANT':
      return 6;
    case 'PRODUCT':
      return 5;
    case 'CATEGORY_UNIT':
      return 4;
    case 'CATEGORY':
      return 3;
    case 'UNIT':
      return 2;
    default:
      return 1;
  }
}

function matchesRuleScope(
  r: CostingRule,
  productId: string | null,
  categoryId: string | null,
  uNorm: string,
  variantName: string | null,
): boolean {
  if (!r.is_active) return false;
  if (r.scope_type === 'VARIANT') {
    if (r.product_id && r.product_id !== productId) return false;
    const pat = (r.variant_name ?? '').trim().toLowerCase();
    const act = (variantName ?? '').trim().toLowerCase();
    return !!pat && !!act && act.includes(pat);
  }
  if (r.scope_type === 'PRODUCT') return !!productId && r.product_id === productId;
  if (r.scope_type === 'CATEGORY_UNIT')
    return !!categoryId && r.category_id === categoryId && (r.unit_name ?? '').trim().toLowerCase() === uNorm;
  if (r.scope_type === 'CATEGORY') return !!categoryId && r.category_id === categoryId;
  if (r.scope_type === 'UNIT') return (r.unit_name ?? '').trim().toLowerCase() === uNorm;
  return true;
}

export function evaluateCostingLocal(
  rules: CostingRule[],
  productId: string | null,
  categoryId: string | null,
  unit: string,
  costPrice: number,
  variantName: string | null = null,
  qty = 1,
): CostingEvaluation | null {
  const uNorm = unit.trim().toLowerCase();
  const effQty = Math.max(1, qty);
  const candidates = rules.filter(
    (r) =>
      Math.max(1, r.min_qty ?? 1) <= effQty &&
      matchesRuleScope(r, productId, categoryId, uNorm, variantName),
  );

  if (candidates.length === 0) return null;
  candidates.sort(
    (a, b) =>
      scopeRank(b.scope_type) - scopeRank(a.scope_type) ||
      Math.max(1, b.min_qty ?? 1) - Math.max(1, a.min_qty ?? 1) ||
      b.priority - a.priority,
  );
  const rule = candidates[0];
  const safeCost = Math.max(0, Math.round(costPrice));
  if (safeCost === 0) {
    return {
      min_qty: Math.max(1, rule.min_qty ?? 1),
      cost_price: 0,
      sell_price: 0,
      margin_rp: 0,
      margin_bps: 0,
      floor_enforced: false,
      applied_rule_id: rule.id,
      applied_rule_name: rule.name,
    };
  }

  let raw = safeCost;
  if (rule.pricing_model === 'PERCENTAGE_MARKUP') {
    raw = Math.ceil((safeCost * (10000 + rule.value_num)) / 10000);
  } else if (rule.pricing_model === 'FIXED_MARGIN_RP') {
    raw = safeCost + rule.value_num;
  } else {
    const denom = Math.max(500, 10000 - Math.min(9500, Math.max(0, rule.value_num)));
    raw = Math.ceil((safeCost * 10000) / denom);
  }

  const floorPrice = Math.ceil((safeCost * (10000 + Math.max(0, rule.min_margin_floor_bps))) / 10000);
  const floorEnforced = raw < floorPrice;
  const protectedPrice = Math.max(raw, floorPrice);
  const step = Math.max(1, rule.rounding_step_rp);
  const sellPrice = Math.ceil(protectedPrice / step) * step;
  const marginRp = sellPrice - safeCost;

  return {
    min_qty: Math.max(1, rule.min_qty ?? 1),
    cost_price: safeCost,
    sell_price: sellPrice,
    margin_rp: marginRp,
    margin_bps: sellPrice > 0 ? Math.round((marginRp * 10000) / sellPrice) : 0,
    floor_enforced: floorEnforced,
    applied_rule_id: rule.id,
    applied_rule_name: rule.name,
  };
}

export function evaluateMultiQtyTiersLocal(
  rules: CostingRule[],
  productId: string | null,
  categoryId: string | null,
  unit: string,
  costPrice: number,
  variantName: string | null = null,
): CostingEvaluation[] {
  const uNorm = unit.trim().toLowerCase();
  const distinctQtys = Array.from(
    new Set(
      rules
        .filter((r) => (r.min_qty ?? 1) > 1 && matchesRuleScope(r, productId, categoryId, uNorm, variantName))
        .map((r) => Number(r.min_qty ?? 1)),
    ),
  ).sort((a, b) => a - b);

  const out: CostingEvaluation[] = [];
  for (const q of distinctQtys) {
    const ev = evaluateCostingLocal(rules, productId, categoryId, unit, costPrice, variantName, q);
    if (ev && ev.sell_price > 0) {
      out.push({ ...ev, min_qty: q });
    }
  }
  return out;
}

function defaultEnterpriseStore(): EnterpriseLocalStore {
  const now = new Date().toISOString();
  const storeId = '01JPOSSTOREARISCAPLASTIK01';
  return {
    costing_rules: [
      {
        id: '01JCOSTINGGLOBAL0000000001',
        store_id: storeId,
        name: 'Default Global Markup 15%',
        scope_type: 'GLOBAL',
        category_id: null,
        unit_name: null,
        product_id: null,
        pricing_model: 'PERCENTAGE_MARKUP',
        value_num: 1500,
        min_margin_floor_bps: 500,
        rounding_step_rp: 100,
        priority: 10,
        is_active: true,
        created_by: '01JPOSUSEROWNER00000000001',
        created_at: now,
        updated_at: now,
      },
      {
        id: '01JCOSTINGUNITBKS000000002',
        store_id: storeId,
        name: 'Margin Tetap Satuan Bks (+Rp 2,000)',
        scope_type: 'UNIT',
        category_id: null,
        unit_name: 'bks',
        product_id: null,
        pricing_model: 'FIXED_MARGIN_RP',
        value_num: 2000,
        min_margin_floor_bps: 500,
        rounding_step_rp: 100,
        priority: 50,
        is_active: true,
        created_by: '01JPOSUSEROWNER00000000001',
        created_at: now,
        updated_at: now,
      },
      {
        id: '01JCOSTINGUNITKRG000000003',
        store_id: storeId,
        name: 'Grosir Karung (Target Gross Margin 9%)',
        scope_type: 'UNIT',
        category_id: null,
        unit_name: 'krg',
        product_id: null,
        pricing_model: 'TARGET_GROSS_MARGIN_PCT',
        value_num: 900,
        min_margin_floor_bps: 500,
        rounding_step_rp: 500,
        priority: 60,
        is_active: true,
        created_by: '01JPOSUSEROWNER00000000001',
        created_at: now,
        updated_at: now,
      },
    ],
    shifts: [],
    approvals: [],
    audit_logs: [],
    anomalies: [],
  };
}

class EnterpriseClient {
  private hydrated = false;

  resetHydration(): void {
    this.hydrated = false;
  }

  /**
   * Synchronizes enterprise state (costing rules, stock opname, audit logs, approvals)
   * with SQLite `app_kv_state` on Tauri native so 100% of records are backed up inside `.db`.
   */
  async hydrateFromSqlite(): Promise<void> {
    if (!isTauriRuntime() || this.hydrated) return;
    try {
      const remoteJson = await logCenter.tracedInvoke<string | null>(
        'get_app_kv',
        { key: ENT_STORAGE_KEY },
        { layer: 'IPC_ENTERPRISE', fallbackOnError: true },
      );
      if (remoteJson) {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem(ENT_STORAGE_KEY, remoteJson);
        }
      } else {
        const local = this.load();
        await logCenter.tracedInvoke(
          'set_app_kv',
          {
            key: ENT_STORAGE_KEY,
            valueJson: JSON.stringify(local),
          },
          { layer: 'IPC_ENTERPRISE', fallbackOnError: true },
        );
      }
      this.hydrated = true;
    } catch {
      // Safe no-op if unauthenticated
    }
  }

  private load(): EnterpriseLocalStore {
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(ENT_STORAGE_KEY) : null;
      if (raw) return JSON.parse(raw) as EnterpriseLocalStore;
    } catch {
      // ignore
    }
    const seeded = defaultEnterpriseStore();
    this.save(seeded);
    return seeded;
  }

  private save(st: EnterpriseLocalStore) {
    try {
      const serialized = JSON.stringify(st);
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(ENT_STORAGE_KEY, serialized);
      }
      if (isTauriRuntime()) {
        void logCenter
          .tracedInvoke(
            'set_app_kv',
            {
              key: ENT_STORAGE_KEY,
              valueJson: serialized,
            },
            { layer: 'IPC_ENTERPRISE', fallbackOnError: true },
          )
          .catch(() => {});
      }
    } catch {
      // ignore
    }
  }

  async appendAudit(
    user: PublicUser,
    module: string,
    action: string,
    entityType: string,
    entityId: string,
    reasonCode: string | null,
    oldValue: unknown,
    newValue: unknown,
  ): Promise<AuditLogRecord> {
    const st = this.load();
    const prevHash = st.audit_logs.length > 0 ? st.audit_logs[st.audit_logs.length - 1].row_hash : GENESIS_HASH;
    const base = {
      id: uid('01JAUD'),
      store_id: user.store_id,
      user_id: user.id,
      user_role: user.role,
      module,
      action,
      entity_type: entityType,
      entity_id: entityId,
      reason_code: reasonCode,
      old_value: oldValue !== undefined && oldValue !== null ? JSON.stringify(oldValue) : null,
      new_value: newValue !== undefined && newValue !== null ? JSON.stringify(newValue) : null,
      ip_address: '127.0.0.1',
      device_id: isTauriRuntime() ? 'TAURI-DEV' : 'WEB-DEV-01',
      timestamp: new Date().toISOString(),
    };
    const rowHash = await computeAuditHash(prevHash, base);
    const rec: AuditLogRecord = {
      ...base,
      seq_id: st.audit_logs.length + 1,
      prev_hash: prevHash,
      row_hash: rowHash,
    };
    st.audit_logs.push(rec);
    this.save(st);
    return rec;
  }

  // ── SHIFTS (BLIND SHIFT CLOSING) ──────────────────────────────────────────
  async getOpenShift(user: PublicUser): Promise<ShiftReconciliation | null> {
    if (isTauriRuntime()) {
      try {
        return await logCenter.tracedInvoke<ShiftReconciliation | null>(
          'sales_get_open_shift',
          undefined,
          { layer: 'IPC_ENTERPRISE', fallbackOnError: true },
        );
      } catch {
        // fall through to local
      }
    }
    return this.load().shifts.find((s) => s.cashier_id === user.id && s.discrepancy_status === 'OPEN') ?? null;
  }

  async openShift(user: PublicUser, openingCash: number): Promise<ShiftReconciliation> {
    if (isTauriRuntime()) {
      try {
        return await logCenter.tracedInvoke<ShiftReconciliation>(
          'sales_open_shift',
          { openingCash },
          { layer: 'IPC_ENTERPRISE', fallbackOnError: true },
        );
      } catch {
        // fallback
      }
    }
    const st = this.load();
    const existing = st.shifts.find((s) => s.cashier_id === user.id && s.discrepancy_status === 'OPEN');
    if (existing) return existing;
    const shift: ShiftReconciliation = {
      id: uid('01JSHF'),
      store_id: user.store_id,
      cashier_id: user.id,
      cashier_name: user.full_name,
      device_id: 'WEB-DEV-01',
      opened_at: new Date().toISOString(),
      closed_at: null,
      opening_cash: openingCash,
      actual_physical_cash: null,
      expected_system_cash: null,
      discrepancy_amount: null,
      discrepancy_status: 'OPEN',
      void_count: 0,
      discount_total: 0,
      no_sale_drawer_opens: 0,
      closing_notes: '',
    };
    st.shifts.unshift(shift);
    this.save(st);
    await this.appendAudit(user, 'SALES', 'SHIFT_OPENED', 'SHIFT', shift.id, null, null, { opening_cash: openingCash });
    return shift;
  }

  async blindCloseShift(
    user: PublicUser,
    shiftId: string,
    actualPhysicalCash: number,
    notes: string,
  ): Promise<ShiftReconciliation> {
    if (isTauriRuntime()) {
      try {
        return await logCenter.tracedInvoke<ShiftReconciliation>(
          'sales_blind_close_shift',
          {
            shiftId,
            actualPhysicalCash,
            notes,
          },
          { layer: 'IPC_ENTERPRISE', fallbackOnError: true },
        );
      } catch {
        // fallback
      }
    }
    const st = this.load();
    const shift = st.shifts.find((s) => s.id === shiftId);
    if (!shift) throw new Error('Shift aktif tidak ditemukan');

    const txs = await posApi.listTransactions({ limit: 500 });
    const shiftTxs = txs.filter((t) => t.cashier_id === user.id && t.transacted_at >= shift.opened_at);
    // Accurate Cash Drawer Math: sum actual Cash legs in t.payments (including Split & Partial payments!) net of cash change returned
    const cashSales = shiftTxs
      .filter((t) => t.status !== 'CANCELLED')
      .reduce((sum, t) => {
        if (t.payments && t.payments.length > 0) {
          const cashPaid = t.payments
            .filter((p) => p.payment_method_name.toLowerCase().includes('cash') || p.payment_method_name.toLowerCase().includes('tunai'))
            .reduce((s, p) => s + p.amount, 0);
          const netCash = cashPaid > 0 ? Math.max(0, cashPaid - t.change_amount) : 0;
          return sum + netCash;
        }
        return t.primary_payment === 'Cash' ? sum + Math.max(0, t.paid_amount - t.change_amount) : sum;
      }, 0);
    const voidCount = shiftTxs.filter((t) => t.status === 'CANCELLED').length;
    const discountTotal = shiftTxs
      .filter((t) => t.status !== 'CANCELLED')
      .reduce((sum, t) => sum + t.discount_amount, 0);

    const expected = shift.opening_cash + cashSales;
    const diff = actualPhysicalCash - expected;
    const status: ShiftReconciliation['discrepancy_status'] =
      diff < 0 ? 'SHORTAGE' : diff > 0 ? 'OVERAGE' : 'BALANCED';

    shift.closed_at = new Date().toISOString();
    shift.actual_physical_cash = actualPhysicalCash;
    shift.expected_system_cash = expected;
    shift.discrepancy_amount = diff;
    shift.discrepancy_status = status;
    shift.void_count = voidCount;
    shift.discount_total = discountTotal;
    shift.closing_notes = notes;

    if (diff < -CASH_SHORTAGE_TOLERANCE_RP) {
      st.anomalies.unshift({
        id: uid('01JANM'),
        store_id: user.store_id,
        rule_code: 'CASH_DRAWER_SHORTAGE',
        severity: 'CRITICAL',
        suspect_user_id: user.id,
        suspect_name: user.full_name,
        reference_id: shift.id,
        summary: `Blind Shift Close SHORTAGE Rp ${Math.abs(diff).toLocaleString('en-US')} oleh ${user.full_name}`,
        evidence_json: JSON.stringify({ opening: shift.opening_cash, actual: actualPhysicalCash, expected, diff }),
        status: 'OPEN',
        detected_at: new Date().toISOString(),
        resolved_by: null,
        resolved_at: null,
      });
    }

    this.save(st);
    await this.appendAudit(user, 'SALES', 'BLIND_SHIFT_CLOSED', 'SHIFT', shift.id, status, null, {
      actual_physical_cash: actualPhysicalCash,
      expected_system_cash: expected,
      discrepancy_amount: diff,
    });
    return { ...shift };
  }

  async listShiftReconciliations(): Promise<ShiftReconciliation[]> {
    if (isTauriRuntime()) {
      try {
        return await logCenter.tracedInvoke<ShiftReconciliation[]>(
          'finance_list_reconciliations',
          { limit: 50 },
          { layer: 'IPC_ENTERPRISE', fallbackOnError: true },
        );
      } catch {
        // fallback
      }
    }
    return this.load().shifts;
  }

  // ── ANTI-FRAUD INTERCEPTION & APPROVALS ───────────────────────────────────
  async checkDiscountInterception(
    user: PublicUser,
    subtotal: number,
    manualDiscountAmount: number,
    payload: unknown,
    reasonNote = 'Diskon manual melebihi batas Kasir 5%',
  ): Promise<
    | { held: false; discountBps: number }
    | { held: true; approval: ApprovalRequest; message: string }
  > {
    const discountBps = subtotal > 0 && manualDiscountAmount > 0
      ? Math.round((manualDiscountAmount * 10000) / subtotal)
      : 0;

    if (user.role !== 'KASIR' || discountBps <= MAX_CASHIER_DISCOUNT_BPS) {
      return { held: false, discountBps };
    }

    const st = this.load();
    const now = new Date();
    let approval: ApprovalRequest | null = null;
    if (isTauriRuntime()) {
      try {
        const res = await logCenter.tracedInvoke<{ status: string; approval_request?: ApprovalRequest }>(
          'sales_check_interception',
          {
            input: {
              subtotal,
              manual_discount_amount: manualDiscountAmount,
              payload_json: JSON.stringify(payload),
            },
          },
          { layer: 'IPC_ENTERPRISE', fallbackOnError: true },
        );
        if (res?.approval_request) {
          approval = res.approval_request;
        }
      } catch {
        // Fallback to local approval record if enterprise session unavailable
      }
    }
    if (!approval) {
      approval = {
        id: uid('01JAPR'),
        store_id: user.store_id,
        requester_id: user.id,
        requester_name: user.full_name,
        module: 'SALES',
        action_type: 'DISCOUNT_OVERRIDE',
        reference_id: uid('01JHLD'),
        requested_payload: JSON.stringify(payload),
        reason_code: 'MANUAL_DISCOUNT_EXCEEDS_5_PCT',
        reason_note: reasonNote,
        status: 'PENDING',
        approval_channel: null,
        approver_id: null,
        decision_note: null,
        requested_at: now.toISOString(),
        resolved_at: null,
        expires_at: new Date(now.getTime() + 30 * 60_000).toISOString(),
      };
    }
    st.approvals = [approval, ...st.approvals.filter((a) => a.id !== approval!.id)];
    this.save(st);

    await this.appendAudit(
      user,
      'SALES',
      'CHECKOUT_HELD_DISCOUNT_LIMIT',
      'APPROVAL_REQUEST',
      approval.id,
      'MANUAL_DISCOUNT_EXCEEDS_5_PCT',
      null,
      { subtotal, manual_discount: manualDiscountAmount, discount_bps: discountBps, limit_bps: MAX_CASHIER_DISCOUNT_BPS },
    );

    return {
      held: true,
      approval,
      message: `Diskon ${(discountBps / 100).toFixed(1)}% melebihi batas maksimal Kasir (5.0%). Transaksi ditahan — masukkan PIN Owner atau kirim ke Inbox Approval Owner.`,
    };
  }

  async createVoidApprovalRequest(
    user: PublicUser,
    txId: string,
    reasonCode: string,
    reasonNote: string,
  ): Promise<ApprovalRequest> {
    const st = this.load();
    const now = new Date();
    const approval: ApprovalRequest = {
      id: uid('01JAPR'),
      store_id: user.store_id,
      requester_id: user.id,
      requester_name: user.full_name,
      module: 'SALES',
      action_type: 'VOID_TRANSACTION',
      reference_id: txId,
      requested_payload: JSON.stringify({ transaction_id: txId, reason_code: reasonCode, reason_note: reasonNote }),
      reason_code: reasonCode,
      reason_note: reasonNote,
      status: 'PENDING',
      approval_channel: null,
      approver_id: null,
      decision_note: null,
      requested_at: now.toISOString(),
      resolved_at: null,
      expires_at: new Date(now.getTime() + 30 * 60_000).toISOString(),
    };
    st.approvals.unshift(approval);
    this.save(st);
    await this.appendAudit(user, 'SALES', 'VOID_APPROVAL_REQUESTED', 'TRANSACTION', txId, reasonCode, null, {
      approval_id: approval.id,
      note: reasonNote,
    });
    return approval;
  }

  async approveWithOwnerPin(
    actorUser: PublicUser,
    approvalId: string,
    ownerPin: string,
    decisionNote = 'Disetujui langsung via PIN Owner',
  ): Promise<ApprovalRequest> {
    const valid = await posApi.verifyOwnerPin(ownerPin.trim());
    if (!valid) {
      throw new Error('PIN Pemilik Toko (Owner) tidak valid!');
    }
    const st = this.load();
    const req = st.approvals.find((a) => a.id === approvalId);
    if (!req) throw new Error('Permintaan approval tidak ditemukan');
    req.status = 'APPROVED';
    req.approval_channel = 'LOCAL_PIN';
    req.approver_id = '01JPOSUSEROWNER00000000001';
    req.decision_note = decisionNote;
    req.resolved_at = new Date().toISOString();
    this.save(st);

    await this.appendAudit(actorUser, 'OWNER', 'APPROVAL_GRANTED_LOCAL_PIN', 'APPROVAL_REQUEST', approvalId, req.action_type, { status: 'PENDING' }, { status: 'APPROVED', channel: 'LOCAL_PIN' });
    return { ...req };
  }

  async markApprovalConsumed(approvalId: string): Promise<void> {
    const st = this.load();
    const req = st.approvals.find((a) => a.id === approvalId);
    if (req && req.status === 'APPROVED') {
      req.status = 'EXPIRED';
      req.decision_note = `${req.decision_note ?? ''} [TERPAKAI]`.trim();
      this.save(st);
    }
  }

  async listApprovals(): Promise<ApprovalRequest[]> {
    const local = this.load().approvals;
    if (isTauriRuntime()) {
      try {
        const remote = await logCenter.tracedInvoke<ApprovalRequest[]>(
          'owner_list_approvals',
          { status: null },
          { layer: 'IPC_ENTERPRISE', fallbackOnError: true },
        );
        const byId = new Map<string, ApprovalRequest>();
        for (const r of remote) byId.set(r.id, r);
        for (const l of local) {
          if (!byId.has(l.id)) byId.set(l.id, l);
        }
        return Array.from(byId.values()).sort((a, b) => b.requested_at.localeCompare(a.requested_at));
      } catch {
        // Non-owner or fallback
      }
    }
    return local;
  }

  async resolveApprovalRemote(
    ownerUser: PublicUser,
    approvalId: string,
    approved: boolean,
    decisionNote: string,
  ): Promise<ApprovalRequest> {
    if (isTauriRuntime()) {
      try {
        await logCenter.tracedInvoke<ApprovalRequest>(
          'owner_resolve_approval_remote',
          {
            approvalId,
            approved,
            decisionNote,
          },
          { layer: 'IPC_ENTERPRISE', fallbackOnError: true },
        );
      } catch {
        // Fallback if approval was only in local KV
      }
    }
    const st = this.load();
    const req = st.approvals.find((a) => a.id === approvalId);
    if (!req) throw new Error('Approval request tidak ditemukan');
    req.status = approved ? 'APPROVED' : 'REJECTED';
    req.approval_channel = 'REMOTE_OWNER';
    req.approver_id = ownerUser.id;
    req.decision_note = decisionNote;
    req.resolved_at = new Date().toISOString();
    this.save(st);

    // Execute underlying VOID_TRANSACTION automatically when Owner approves remotely!
    if (approved && req.action_type === 'VOID_TRANSACTION' && req.reference_id) {
      await posApi.cancelTransaction(
        req.reference_id,
        `[${req.reason_code}] ${req.reason_note} (Approved by Owner)`,
      );
    }

    await this.appendAudit(
      ownerUser,
      'OWNER',
      approved ? 'APPROVAL_GRANTED_REMOTE' : 'APPROVAL_REJECTED_REMOTE',
      'APPROVAL_REQUEST',
      approvalId,
      req.action_type,
      { status: 'PENDING' },
      { status: req.status, decision_note: decisionNote, reference_id: req.reference_id },
    );
    return { ...req };
  }

  // ── STOCK MANDATORY REASON AUDIT ──────────────────────────────────────────
  async logStockAdjustmentAudit(
    user: PublicUser,
    productId: string,
    movementType: string,
    oldStock: number,
    newStock: number,
    reasonCode: StockReasonCode,
    note: string,
  ): Promise<AuditLogRecord> {
    return this.appendAudit(
      user,
      'STOCK',
      `STOCK_ADJUST_${movementType}`,
      'PRODUCT_STOCK',
      productId,
      reasonCode,
      { stock_qty: oldStock },
      { stock_qty: newStock, note },
    );
  }

  // ── DYNAMIC COSTING ENGINE (OWNER EXCLUSIVE) ──────────────────────────────
  async listCostingRules(): Promise<CostingRule[]> {
    return this.load().costing_rules;
  }

  async upsertCostingRule(
    owner: PublicUser,
    input: {
      id?: string | null;
      name: string;
      scope_type: CostingScope;
      category_id: string | null;
      unit_name: string | null;
      product_id: string | null;
      variant_name?: string | null;
      min_qty?: number;
      pricing_model: PricingModel;
      value_num: number;
      min_margin_floor_bps: number;
      rounding_step_rp: number;
      priority: number;
      is_active: boolean;
    },
  ): Promise<CostingRule> {
    const st = this.load();
    const now = new Date().toISOString();
    const rule: CostingRule = {
      id: input.id || uid('01JCST'),
      store_id: owner.store_id,
      name: input.name.trim(),
      scope_type: input.scope_type,
      category_id: input.category_id,
      unit_name: input.unit_name,
      product_id: input.product_id,
      variant_name: input.variant_name ?? null,
      min_qty: Math.max(1, Number(input.min_qty) || 1),
      pricing_model: input.pricing_model,
      value_num: input.value_num,
      min_margin_floor_bps: Math.max(0, input.min_margin_floor_bps),
      rounding_step_rp: Math.max(1, input.rounding_step_rp),
      priority: input.priority,
      is_active: input.is_active,
      created_by: owner.id,
      created_at: now,
      updated_at: now,
    };
    const idx = st.costing_rules.findIndex((r) => r.id === rule.id);
    if (idx >= 0) st.costing_rules[idx] = rule;
    else st.costing_rules.unshift(rule);
    this.save(st);

    await this.appendAudit(owner, 'OWNER', 'COSTING_RULE_UPSERTED', 'COSTING_RULE', rule.id, rule.pricing_model, null, rule);
    return rule;
  }

  async deleteCostingRule(owner: PublicUser, ruleId: string): Promise<void> {
    const st = this.load();
    st.costing_rules = st.costing_rules.filter((r) => r.id !== ruleId);
    this.save(st);
    await this.appendAudit(owner, 'OWNER', 'COSTING_RULE_DELETED', 'COSTING_RULE', ruleId, null, null, null);
  }

  async bulkRepriceAllProducts(owner: PublicUser): Promise<{
    repriced_count: number;
    floor_enforced_count: number;
    wholesale_updated_count: number;
  }> {
    const rules = this.load().costing_rules;
    const products = await posApi.listProducts({});
    let repriced = 0;
    let floorHits = 0;
    let wholesaleUpdated = 0;

    for (const p of products) {
      const baseCost = p.cost_price ?? 0;
      const evalRes =
        baseCost > 0 ? evaluateCostingLocal(rules, p.id, p.category_id, p.unit, baseCost, null, 1) : null;
      if (evalRes?.floor_enforced) floorHits++;

      let variantChanged = false;
      const updatedVariants = p.variants.map((v) => {
        const vCost = (v.cost_price && v.cost_price > 0 ? v.cost_price : baseCost) || 0;
        if (vCost <= 0) return { ...v, cost_price: v.cost_price ?? 0 };
        const vEval = evaluateCostingLocal(rules, p.id, p.category_id, v.unit, vCost, v.variant_name, 1);
        if (vEval) {
          if (vEval.floor_enforced) floorHits++;
          if (vEval.sell_price !== v.sell_price) variantChanged = true;
          return { ...v, cost_price: vCost, sell_price: vEval.sell_price };
        }
        return { ...v, cost_price: vCost };
      });

      const nextSell = evalRes ? evalRes.sell_price : p.sell_price;
      if ((evalRes && nextSell !== p.sell_price) || variantChanged) {
        await posApi.upsertProduct({
          id: p.id,
          category_id: p.category_id,
          name: p.name,
          barcode: p.barcode,
          photo_path: p.photo_path,
          unit: p.unit,
          has_variants: p.has_variants,
          track_stock: p.track_stock,
          stock_qty: p.stock_qty,
          min_stock_alert: p.min_stock_alert,
          cost_price: baseCost,
          sell_price: nextSell,
          is_favorite: p.is_favorite,
          variants: updatedVariants,
        });
        repriced++;
      }

      // Auto-generate wholesale tiers from min_qty > 1 rules!
      if (baseCost > 0) {
        const qtyTiers = evaluateMultiQtyTiersLocal(rules, p.id, p.category_id, p.unit, baseCost, null);
        if (qtyTiers.length > 0) {
          await posApi.setWholesaleTiers(
            p.id,
            null,
            qtyTiers.map((t) => ({ min_qty: t.min_qty ?? 2, wholesale_price: t.sell_price })),
          );
          wholesaleUpdated++;
        }
      }
    }

    await this.appendAudit(owner, 'OWNER', 'COSTING_BULK_REPRICE', 'CATALOG', owner.store_id, null, null, {
      repriced_count: repriced,
      floor_enforced_count: floorHits,
      wholesale_updated_count: wholesaleUpdated,
    });
    return {
      repriced_count: repriced,
      floor_enforced_count: floorHits,
      wholesale_updated_count: wholesaleUpdated,
    };
  }

  // ── STOCK OPNAME BATCH ENGINE ─────────────────────────────────────────────
  listOpnameRecords(): StockOpnameRecord[] {
    return this.load().opname_records ?? [];
  }

  async finalizeStockOpname(
    user: PublicUser,
    lines: StockOpnameLine[],
    opnameNotes: string,
  ): Promise<StockOpnameRecord> {
    const changed = lines.filter(
      (l) => l.physical_qty !== null && !Number.isNaN(l.physical_qty) && l.physical_qty !== l.system_qty,
    );
    const opnameCode = `OPN-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
    let surplus = 0;
    let missing = 0;

    for (const line of changed) {
      const phys = Math.max(0, Number(line.physical_qty));
      const diff = phys - line.system_qty;
      const reason: StockReasonCode = diff > 0 ? 'OPNAME_SURPLUS' : 'OPNAME_MISSING';
      if (diff > 0) surplus++;
      else missing++;

      const noteStr = `[${reason}] [${opnameCode}] ${line.note?.trim() || opnameNotes.trim() || 'Stock Opname Fisik'}`;
      const mov = await posApi.adjustStock({
        product_id: line.product_id,
        variant_id: line.variant_id,
        movement_type: 'REVISION',
        quantity: phys,
        note: noteStr,
      });
      await this.logStockAdjustmentAudit(
        user,
        line.product_id,
        'OPNAME',
        line.system_qty,
        mov.stock_after,
        reason,
        `${opnameCode}: ${line.product_name} (${line.system_qty} -> ${phys})`,
      );
    }

    const st = this.load();
    const rec: StockOpnameRecord = {
      id: uid('01JOPN'),
      opname_code: opnameCode,
      performed_by: user.full_name,
      notes: opnameNotes.trim() || 'Stock Opname Rutin',
      adjusted_count: changed.length,
      surplus_count: surplus,
      missing_count: missing,
      created_at: new Date().toISOString(),
    };
    st.opname_records = [rec, ...(st.opname_records ?? [])];
    this.save(st);
    return rec;
  }

  // ── IMMUTABLE AUDIT TRAIL & ANOMALY ENGINE ────────────────────────────────
  async listAuditLogs(moduleFilter?: string): Promise<AuditLogRecord[]> {
    const logs = this.load().audit_logs;
    const filtered = moduleFilter && moduleFilter !== 'ALL' ? logs.filter((l) => l.module === moduleFilter) : logs;
    return [...filtered].reverse();
  }

  async verifyAuditChain(): Promise<ChainVerificationReport> {
    const logs = this.load().audit_logs;
    let expectedPrev = GENESIS_HASH;
    for (const rec of logs) {
      if (rec.prev_hash !== expectedPrev) {
        return {
          is_valid: false,
          total_records: logs.length,
          broken_at_seq_id: rec.seq_id,
          message: `TAMPER DETECTED pada seq_id #${rec.seq_id}: prev_hash terputus!`,
        };
      }
      const recomputed = await computeAuditHash(rec.prev_hash, {
        id: rec.id,
        store_id: rec.store_id,
        user_id: rec.user_id,
        user_role: rec.user_role,
        module: rec.module,
        action: rec.action,
        entity_type: rec.entity_type,
        entity_id: rec.entity_id,
        reason_code: rec.reason_code,
        old_value: rec.old_value,
        new_value: rec.new_value,
        ip_address: rec.ip_address,
        device_id: rec.device_id,
        timestamp: rec.timestamp,
      });
      if (recomputed !== rec.row_hash) {
        return {
          is_valid: false,
          total_records: logs.length,
          broken_at_seq_id: rec.seq_id,
          message: `TAMPER DETECTED pada seq_id #${rec.seq_id}: row_hash tidak cocok dengan isi log!`,
        };
      }
      expectedPrev = rec.row_hash;
    }
    return {
      is_valid: true,
      total_records: logs.length,
      broken_at_seq_id: null,
      message: `Integritas SHA-256 Hash Chain valid 100% (${logs.length} log terverifikasi tanpa manipulasi).`,
    };
  }

  async listAnomalies(): Promise<AnomalyFlag[]> {
    const local = this.load().anomalies;
    if (isTauriRuntime()) {
      try {
        const remote = await logCenter.tracedInvoke<AnomalyFlag[]>(
          'owner_list_anomalies',
          { status: null },
          { layer: 'IPC_ENTERPRISE', fallbackOnError: true },
        );
        const byId = new Map<string, AnomalyFlag>();
        for (const r of remote) byId.set(r.id, r);
        for (const l of local) {
          if (!byId.has(l.id)) byId.set(l.id, l);
        }
        return Array.from(byId.values()).sort((a, b) => b.detected_at.localeCompare(a.detected_at));
      } catch {
        // Fallback
      }
    }
    return local;
  }

  async runAnomalyScan(owner: PublicUser): Promise<AnomalyFlag[]> {
    if (isTauriRuntime()) {
      try {
        const remoteFlags = await logCenter.tracedInvoke<AnomalyFlag[]>(
          'owner_run_anomaly_scan',
          undefined,
          { layer: 'IPC_ENTERPRISE', fallbackOnError: true },
        );
        if (remoteFlags.length > 0) {
          return this.listAnomalies();
        }
      } catch {
        // Fallback to local scan below
      }
    }
    const st = this.load();
    const now = new Date().toISOString();
    const addIfNew = (flag: Omit<AnomalyFlag, 'id' | 'detected_at' | 'resolved_by' | 'resolved_at'>) => {
      const exists = st.anomalies.some(
        (a) => a.rule_code === flag.rule_code && a.reference_id === flag.reference_id && a.status === 'OPEN',
      );
      if (!exists) {
        st.anomalies.unshift({
          ...flag,
          id: uid('01JANM'),
          detected_at: now,
          resolved_by: null,
          resolved_at: null,
        });
      }
    };

    for (const s of st.shifts) {
      if (s.discrepancy_amount !== null && s.discrepancy_amount < -CASH_SHORTAGE_TOLERANCE_RP) {
        addIfNew({
          store_id: owner.store_id,
          rule_code: 'CASH_DRAWER_SHORTAGE',
          severity: 'CRITICAL',
          suspect_user_id: s.cashier_id,
          suspect_name: s.cashier_name,
          reference_id: s.id,
          summary: `Selisih kas kurang Rp ${Math.abs(s.discrepancy_amount).toLocaleString('en-US')} pada shift ${s.cashier_name}`,
          evidence_json: JSON.stringify({ actual: s.actual_physical_cash, expected: s.expected_system_cash }),
          status: 'OPEN',
        });
      }
      if (s.void_count >= 2) {
        addIfNew({
          store_id: owner.store_id,
          rule_code: 'LATE_SHIFT_VOID_SPIKE',
          severity: 'HIGH',
          suspect_user_id: s.cashier_id,
          suspect_name: s.cashier_name,
          reference_id: s.id,
          summary: `Kasir ${s.cashier_name} melakukan ${s.void_count}x void dalam satu shift`,
          evidence_json: JSON.stringify({ void_count: s.void_count }),
          status: 'OPEN',
        });
      }
    }

    for (const log of st.audit_logs) {
      if (log.action === 'CHECKOUT_HELD_DISCOUNT_LIMIT' && log.new_value) {
        try {
          const parsed = JSON.parse(log.new_value) as { discount_bps?: number };
          if ((parsed.discount_bps ?? 0) >= 1000) {
            addIfNew({
              store_id: owner.store_id,
              rule_code: 'OFF_PEAK_DISCOUNT_ABUSE',
              severity: 'HIGH',
              suspect_user_id: log.user_id,
              suspect_name: log.user_role,
              reference_id: log.entity_id,
              summary: `Percobaan diskon tinggi ${((parsed.discount_bps ?? 0) / 100).toFixed(1)}% terdeteksi pada audit #${log.seq_id}`,
              evidence_json: log.new_value,
              status: 'OPEN',
            });
          }
        } catch {
          // ignore
        }
      }
    }

    this.save(st);
    return st.anomalies;
  }

  async resolveAnomaly(owner: PublicUser, id: string, status: AnomalyFlag['status']): Promise<void> {
    const st = this.load();
    const target = st.anomalies.find((a) => a.id === id);
    if (target) {
      target.status = status;
      target.resolved_by = owner.id;
      target.resolved_at = new Date().toISOString();
      this.save(st);
    }
  }
}

export const enterpriseApi = new EnterpriseClient();
