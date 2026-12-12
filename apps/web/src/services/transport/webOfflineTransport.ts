import type {
  BackendHealthReport,
  Category,
  Customer,
  DashboardSummary,
  Expense,
  FullReportsBundle,
  HealthCheckItem,
  PaymentMethod,
  Product,
  PublicUser,
  Shift,
  ShippingLabel,
  StockMovement,
  Store,
  SyncCycleReport,
  Transaction,
  TransactionStatus,
} from '../../types/pos';
import {
  canUser,
  csvCell,
  downloadTextFile,
  formatRp,
  isoToLocalDate,
  localDateIso,
  resolveWholesalePrice,
} from '../../utils/format';
import { logCenter } from '../diagnostics/logCenter';
import type { PosTransport } from './types';

interface StoredUser extends PublicUser {
  password: string;
  pin: string;
}

interface OutboxRecord {
  event_id: string;
  aggregate_type: string;
  aggregate_id: string;
  event_type: string;
  payload_json: string;
  hlc_ts: string;
  device_id: string;
  status: 'PENDING' | 'SYNCED';
  retry_count: number;
  last_error: string | null;
  created_at: string;
}

interface LocalDbSnapshot {
  device_id: string;
  sync_url: string;
  last_pull_seq: number;
  store: Store;
  users: StoredUser[];
  shifts: Shift[];
  categories: Category[];
  products: Product[];
  stock_movements: StockMovement[];
  customers: Customer[];
  payment_methods: PaymentMethod[];
  transactions: Transaction[];
  expenses: Expense[];
  shipping_labels: ShippingLabel[];
  outbox: OutboxRecord[];
  dead_letters: Array<Record<string, string>>;
}

const STORAGE_KEY = 'kasmini_pos_offline_v2_1';

function uid(prefix = '01J'): string {
  const ts = Date.now().toString(36).toUpperCase().padStart(9, '0');
  const rnd = Math.random().toString(36).slice(2, 12).toUpperCase().padEnd(10, '0');
  return `${prefix}${ts}${rnd}`;
}

function nowIso(): string {
  return new Date().toISOString();
}

function createInitialSeed(): LocalDbSnapshot {
  const now = nowIso();
  const today = now.slice(0, 10);
  const storeId = '01JPOSSTOREARISCAPLASTIK01';
  const hlc = `${Date.now()}-0000-WEB1`;

  return {
    device_id: 'WEB-DEV-01',
    sync_url: 'http://127.0.0.1:8787',
    last_pull_seq: 0,
    store: {
      id: storeId,
      name: 'ARISCA PLASTIK',
      address: 'Jl. Bunggasi, Anduonohu Kendari',
      phone: '0812-4567-8900',
      logo_path: null,
      receipt_header: 'Grosir & Eceran Kemasan Plastik',
      receipt_footer: 'Terima kasih telah berbelanja di ARISCA PLASTIK!',
      tax_rate_bps: 0,
      allow_neg_stock: true,
      updated_hlc: hlc,
      created_at: now,
      updated_at: now,
    },
    users: [
      {
        id: '01JPOSUSEROWNER00000000001',
        store_id: storeId,
        username: 'owner',
        full_name: 'Owner',
        role: 'OWNER',
        permissions: {},
        is_active: true,
        created_at: now,
        password: 'owner123',
        pin: '123456',
      },
      {
        id: '01JPOSUSERKASIR00000000002',
        store_id: storeId,
        username: 'kasir',
        full_name: 'Kasir 1 (Anduonohu)',
        role: 'KASIR',
        permissions: {},
        is_active: true,
        created_at: now,
        password: 'kasir123',
        pin: '111111',
      },
      {
        id: '01JPOSUSERSTOK000000000003',
        store_id: storeId,
        username: 'stok',
        full_name: 'Admin Gudang & Stok',
        role: 'ADMIN_STOK',
        permissions: {},
        is_active: true,
        created_at: now,
        password: 'stok123',
        pin: '222222',
      },
      {
        id: '01JPOSUSERFINANCE000000004',
        store_id: storeId,
        username: 'keuangan',
        full_name: 'Admin Keuangan (RO)',
        role: 'ADMIN_KEUANGAN',
        permissions: {},
        is_active: true,
        created_at: now,
        password: 'keuangan123',
        pin: '333333',
      },
      {
        id: '01JPOSUSERDEV0000000000005',
        store_id: storeId,
        username: 'dev',
        full_name: 'System Developer',
        role: 'DEV',
        permissions: {},
        is_active: true,
        created_at: now,
        password: 'dev12345',
        pin: '999999',
      },
    ],
    shifts: [],
    categories: [
      { id: 'cat-benang', store_id: storeId, name: 'benang', initial_code: 'BE', product_count: 1, updated_hlc: hlc },
      { id: 'cat-dos', store_id: storeId, name: 'Dos Snack', initial_code: 'DO', product_count: 1, updated_hlc: hlc },
      { id: 'cat-gabus', store_id: storeId, name: 'Gabus nasi', initial_code: 'GA', product_count: 0, updated_hlc: hlc },
      { id: 'cat-gelas', store_id: storeId, name: 'gelas plastik', initial_code: 'GE', product_count: 3, updated_hlc: hlc },
      { id: 'cat-kantong', store_id: storeId, name: 'kantong plastik', initial_code: 'KA', product_count: 6, updated_hlc: hlc },
      { id: 'cat-kertas', store_id: storeId, name: 'kertas', initial_code: 'KE', product_count: 0, updated_hlc: hlc },
      { id: 'cat-tissu', store_id: storeId, name: 'Tissu & Kemasan', initial_code: 'TI', product_count: 1, updated_hlc: hlc },
    ],
    products: [
      {
        id: 'prod-1', store_id: storeId, category_id: 'cat-kantong', category_name: 'kantong plastik',
        name: 'Asera Bening 14', barcode: '2000000010011', barcode_type: 'EAN13', photo_path: null,
        unit: 'bks', has_variants: false, track_stock: false, stock_qty: 0, min_stock_alert: 5,
        cost_price: 23000, sell_price: 28000, is_favorite: true, variants: [], wholesale_tiers: [], updated_hlc: hlc,
      },
      {
        id: 'prod-2', store_id: storeId, category_id: 'cat-kantong', category_name: 'kantong plastik',
        name: 'Atlas 55 ungu B ikat', barcode: '2000000010028', barcode_type: 'EAN13', photo_path: null,
        unit: 'ikat', has_variants: false, track_stock: false, stock_qty: 0, min_stock_alert: 5,
        cost_price: 165000, sell_price: 185000, is_favorite: true, variants: [], wholesale_tiers: [], updated_hlc: hlc,
      },
      {
        id: 'prod-3', store_id: storeId, category_id: 'cat-benang', category_name: 'benang',
        name: 'Benang karung Warna', barcode: '2000000010035', barcode_type: 'EAN13', photo_path: null,
        unit: 'roll', has_variants: false, track_stock: false, stock_qty: 0, min_stock_alert: 5,
        cost_price: 12000, sell_price: 15000, is_favorite: false, variants: [], wholesale_tiers: [], updated_hlc: hlc,
      },
      {
        id: 'prod-4', store_id: storeId, category_id: 'cat-kantong', category_name: 'kantong plastik',
        name: 'Bika Bulat 18', barcode: '2000000010042', barcode_type: 'EAN13', photo_path: null,
        unit: 'ikat', has_variants: false, track_stock: false, stock_qty: 0, min_stock_alert: 5,
        cost_price: 74000, sell_price: 85000, is_favorite: false, variants: [], wholesale_tiers: [], updated_hlc: hlc,
      },
      {
        id: 'prod-5', store_id: storeId, category_id: 'cat-kantong', category_name: 'kantong plastik',
        name: 'Bola Dunia No 7', barcode: '2000000010059', barcode_type: 'EAN13', photo_path: null,
        unit: 'bks', has_variants: false, track_stock: false, stock_qty: 0, min_stock_alert: 5,
        cost_price: 11500, sell_price: 14000, is_favorite: false, variants: [], wholesale_tiers: [], updated_hlc: hlc,
      },
      {
        id: 'prod-6', store_id: storeId, category_id: 'cat-kantong', category_name: 'kantong plastik',
        name: 'Bola Dunia Roll No 10', barcode: '2000000010066', barcode_type: 'EAN13', photo_path: null,
        unit: 'roll', has_variants: false, track_stock: false, stock_qty: 0, min_stock_alert: 5,
        cost_price: 12500, sell_price: 15000, is_favorite: false, variants: [], wholesale_tiers: [], updated_hlc: hlc,
      },
      {
        id: 'prod-7', store_id: storeId, category_id: 'cat-dos', category_name: 'Dos Snack',
        name: 'Dos R8 Putih Ivory Depaper (10 bks)', barcode: '2000000010073', barcode_type: 'EAN13', photo_path: null,
        unit: 'Krg', has_variants: false, track_stock: true, stock_qty: 1, min_stock_alert: 5,
        cost_price: 640000, sell_price: 700000, is_favorite: true, variants: [], wholesale_tiers: [], updated_hlc: hlc,
      },
      {
        id: 'prod-8', store_id: storeId, category_id: 'cat-gelas', category_name: 'gelas plastik',
        name: 'Gelas 18 Slim Atlas (8gram)', barcode: '2000000010080', barcode_type: 'EAN13', photo_path: null,
        unit: 'Bks', has_variants: false, track_stock: true, stock_qty: 640, min_stock_alert: 50,
        cost_price: 7500, sell_price: 9500, is_favorite: true, variants: [],
        wholesale_tiers: [
          { id: 'wt-1', product_id: 'prod-8', variant_id: null, min_qty: 20, wholesale_price: 8800 },
          { id: 'wt-2', product_id: 'prod-8', variant_id: null, min_qty: 50, wholesale_price: 8200 },
        ],
        updated_hlc: hlc,
      },
      {
        id: 'prod-9', store_id: storeId, category_id: 'cat-gelas', category_name: 'gelas plastik',
        name: 'Gelas 55 Lima Lima Uk 12', barcode: '2000000010097', barcode_type: 'EAN13', photo_path: null,
        unit: 'Dos', has_variants: false, track_stock: true, stock_qty: 23, min_stock_alert: 5,
        cost_price: 295000, sell_price: 325000, is_favorite: false, variants: [], wholesale_tiers: [], updated_hlc: hlc,
      },
      {
        id: 'prod-10', store_id: storeId, category_id: 'cat-gelas', category_name: 'gelas plastik',
        name: 'Gelas 57 Maju 12, 14, 16 OZ (40bks)', barcode: '2000000010103', barcode_type: 'EAN13', photo_path: null,
        unit: 'Dos', has_variants: true, track_stock: true, stock_qty: 51, min_stock_alert: 5,
        cost_price: 310000, sell_price: 350000, is_favorite: false,
        variants: [
          { id: 'var-10a', product_id: 'prod-10', variant_name: '12 OZ', barcode: '2000000010104', unit: 'Dos', stock_qty: 20, cost_price: 300000, sell_price: 340000 },
          { id: 'var-10b', product_id: 'prod-10', variant_name: '14 OZ', barcode: '2000000010105', unit: 'Dos', stock_qty: 16, cost_price: 310000, sell_price: 350000 },
          { id: 'var-10c', product_id: 'prod-10', variant_name: '16 OZ', barcode: '2000000010106', unit: 'Dos', stock_qty: 15, cost_price: 325000, sell_price: 365000 },
        ],
        wholesale_tiers: [], updated_hlc: hlc,
      },
      {
        id: 'prod-11', store_id: storeId, category_id: 'cat-kantong', category_name: 'kantong plastik',
        name: 'kantong atom 15 bening (krg)', barcode: '2000000010110', barcode_type: 'EAN13', photo_path: null,
        unit: 'krg', has_variants: false, track_stock: true, stock_qty: 12, min_stock_alert: 3,
        cost_price: 1010000, sell_price: 1100000, is_favorite: true, variants: [], wholesale_tiers: [], updated_hlc: hlc,
      },
      {
        id: 'prod-12', store_id: storeId, category_id: 'cat-tissu', category_name: 'Tissu & Kemasan',
        name: 'tissu see u roll (dos)', barcode: '2000000010127', barcode_type: 'EAN13', photo_path: null,
        unit: 'dos', has_variants: false, track_stock: true, stock_qty: 30, min_stock_alert: 5,
        cost_price: 95000, sell_price: 115000, is_favorite: true, variants: [],
        wholesale_tiers: [
          { id: 'wt-3', product_id: 'prod-12', variant_id: null, min_qty: 5, wholesale_price: 108000 },
        ],
        updated_hlc: hlc,
      },
    ],
    stock_movements: [],
    customers: [
      { id: 'cust-1', store_id: storeId, customer_code: '01', name: 'Kios Lutfi', phone: '0895413141683', address: 'Kendari', photo_path: null, total_transactions: 1, total_spent: 400000 },
      { id: 'cust-2', store_id: storeId, customer_code: '02', name: 'DahLan', phone: '+6285240211152', address: 'Kendari', photo_path: null, total_transactions: 0, total_spent: 0 },
      { id: 'cust-4', store_id: storeId, customer_code: '04', name: 'Arwin Toko 2 Putra', phone: '085340933359', address: 'Kendari', photo_path: null, total_transactions: 0, total_spent: 0 },
      { id: 'cust-5', store_id: storeId, customer_code: '05', name: 'Bapak Edhas', phone: '082156039898', address: 'Kendari', photo_path: null, total_transactions: 0, total_spent: 0 },
      { id: 'cust-6', store_id: storeId, customer_code: '06', name: 'Dapur YR', phone: '081288844101', address: 'Anduonohu', photo_path: null, total_transactions: 1, total_spent: 1450000 },
      { id: 'cust-7', store_id: storeId, customer_code: '07', name: 'Catering Maharani', phone: '081242071183', address: 'Kendari', photo_path: null, total_transactions: 0, total_spent: 0 },
    ],
    payment_methods: [
      { id: 'pm-cash', store_id: storeId, name: 'Cash', kind: 'CASH', is_active: true, sort_order: 1 },
      { id: 'pm-qris', store_id: storeId, name: 'QRIS', kind: 'QRIS', is_active: true, sort_order: 2 },
      { id: 'pm-transfer', store_id: storeId, name: 'Transfer Bank', kind: 'TRANSFER', is_active: true, sort_order: 3 },
      { id: 'pm-ewallet', store_id: storeId, name: 'E-Wallet', kind: 'EWALLET', is_active: true, sort_order: 4 },
    ],
    transactions: [
      {
        id: 'tx-2187', store_id: storeId, receipt_no: '#2187', queue_number: 4, device_id: 'WEB-DEV-01',
        shift_id: null, cashier_id: '01JPOSUSEROWNER00000000001', cashier_name: 'Owner',
        customer_id: null, customer_name: null, status: 'COMPLETED', total_items: 4,
        subtotal: 1445000, discount_amount: 0, tax_amount: 0, total_amount: 1445000,
        total_cost: 1295000, profit: 150000, paid_amount: 1445000, change_amount: 0,
        primary_payment: 'Cash', cancel_reason: null, transacted_at: now,
        items: [
          {
            id: 'txi-1', transaction_id: 'tx-2187', product_id: 'prod-11', variant_id: null,
            product_name: 'kantong atom 15 bening (krg)', unit: 'krg', qty: 1,
            cost_price: 1010000, unit_price: 1100000, is_wholesale: false, discount_amount: 0, subtotal: 1100000,
          },
          {
            id: 'txi-2', transaction_id: 'tx-2187', product_id: 'prod-12', variant_id: null,
            product_name: 'tissu see u roll (dos)', unit: 'dos', qty: 3,
            cost_price: 95000, unit_price: 115000, is_wholesale: false, discount_amount: 0, subtotal: 345000,
          },
        ],
        payments: [
          { id: 'txp-1', transaction_id: 'tx-2187', payment_method_id: 'pm-cash', payment_method_name: 'Cash', amount: 1445000, reference_no: '', paid_at: now },
        ],
      },
      {
        id: 'tx-2186', store_id: storeId, receipt_no: '#2186', queue_number: 3, device_id: 'WEB-DEV-01',
        shift_id: null, cashier_id: '01JPOSUSEROWNER00000000001', cashier_name: 'Owner',
        customer_id: 'cust-6', customer_name: 'Dapur YR', status: 'COMPLETED', total_items: 2,
        subtotal: 1450000, discount_amount: 0, tax_amount: 0, total_amount: 1450000,
        total_cost: 1390000, profit: 60000, paid_amount: 1450000, change_amount: 0,
        primary_payment: 'Cash', cancel_reason: null, transacted_at: now,
        items: [
          {
            id: 'txi-3', transaction_id: 'tx-2186', product_id: 'prod-7', variant_id: null,
            product_name: 'Dos R8 Putih Ivory Depaper (10 bks)', unit: 'Krg', qty: 2,
            cost_price: 640000, unit_price: 700000, is_wholesale: false, discount_amount: 0, subtotal: 1400000,
          },
          {
            id: 'txi-4', transaction_id: 'tx-2186', product_id: 'prod-1', variant_id: null,
            product_name: 'Asera Bening 14', unit: 'bks', qty: 2,
            cost_price: 23000, unit_price: 25000, is_wholesale: false, discount_amount: 0, subtotal: 50000,
          },
        ],
        payments: [
          { id: 'txp-2', transaction_id: 'tx-2186', payment_method_id: 'pm-cash', payment_method_name: 'Cash', amount: 1450000, reference_no: '', paid_at: now },
        ],
      },
    ],
    expenses: [
      {
        id: 'exp-1', store_id: storeId, user_id: '01JPOSUSEROWNER00000000001', user_name: 'Owner',
        name: 'ekspedisi lintas abadi', amount: 2304000, expense_date: today, note: 'barang', created_at: now,
      },
    ],
    shipping_labels: [],
    outbox: [],
    dead_letters: [],
  };
}

class WebOfflineDatabase {
  private data: LocalDbSnapshot;
  private activeUser: StoredUser | null = null;

  constructor() {
    this.data = this.load();
  }

  private load(): LocalDbSnapshot {
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null;
      if (raw) {
        const parsed = JSON.parse(raw) as LocalDbSnapshot;
        // Seamless v2.2.0+ migration: ensure seeded 4-role accounts & item codes (sku_code) exist
        const seededUsers = createInitialSeed().users;
        let migrated = false;
        for (const su of seededUsers) {
          if (!parsed.users.some((u) => u.username.toLowerCase() === su.username.toLowerCase())) {
            parsed.users.push(su);
            migrated = true;
          }
        }
        parsed.products.forEach((prod, idx) => {
          if (!prod.sku_code) {
            prod.sku_code = `BRG-${String(idx + 1).padStart(3, '0')}`;
            migrated = true;
          }
        });
        if (migrated) this.save(parsed);
        return parsed;
      }
    } catch {
      // Fallback to fresh seed
    }
      const seeded = createInitialSeed();
      seeded.products.forEach((prod, idx) => {
        if (!prod.sku_code) prod.sku_code = `BRG-${String(idx + 1).padStart(3, '0')}`;
      });
      this.save(seeded);
      return seeded;
  }

  private save(next: LocalDbSnapshot = this.data) {
    this.data = next;
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(this.data));
      }
    } catch {
      // Ignore quota errors in restricted sandboxes
    }
  }

  private requireUser(): StoredUser {
    if (!this.activeUser) throw new Error('Silakan login terlebih dahulu');
    return this.activeUser;
  }

  private enqueue(aggregateType: string, aggregateId: string, eventType: string, payload: unknown) {
    this.data.outbox.push({
      event_id: uid('01JEV'),
      aggregate_type: aggregateType,
      aggregate_id: aggregateId,
      event_type: eventType,
      payload_json: JSON.stringify(payload),
      hlc_ts: `${Date.now()}-0000-${this.data.device_id}`,
      device_id: this.data.device_id,
      status: 'PENDING',
      retry_count: 0,
      last_error: null,
      created_at: nowIso(),
    });
  }

  private toPublicUser(u: StoredUser): PublicUser {
    const { password: _p, pin: _pin, ...pub } = u;
    return pub;
  }

  private sanitizeProduct(p: Product, user: StoredUser): Product {
    const canCost = canUser(user.role, user.permissions, 'view_cost_price');
    return {
      ...p,
      cost_price: canCost ? p.cost_price : null,
      variants: p.variants.map((v) => ({ ...v, cost_price: canCost ? v.cost_price : null })),
    };
  }

  private sanitizeTx(tx: Transaction, user: StoredUser): Transaction {
    const canProfit = canUser(user.role, user.permissions, 'view_profit');
    return {
      ...tx,
      total_cost: canProfit ? tx.total_cost : null,
      profit: canProfit ? tx.profit : null,
      items: tx.items.map((i) => ({ ...i, cost_price: canProfit ? i.cost_price : null })),
    };
  }

  asTransport(): PosTransport {
    return {
      mode: 'web-offline',

      loginPassword: async (username, password) => {
        const u = this.data.users.find(
          (x) => x.username.toLowerCase() === username.trim().toLowerCase() && x.password === password,
        );
        if (!u || !u.is_active) throw new Error('Username atau password salah');
        this.activeUser = u;
        return this.toPublicUser(u);
      },

      loginPin: async (pin) => {
        const u = this.data.users.find((x) => x.pin === pin.trim() && x.is_active);
        if (!u) throw new Error('PIN tidak valid');
        this.activeUser = u;
        return this.toPublicUser(u);
      },

      logout: async () => {
        this.activeUser = null;
      },

      verifyOwnerPin: async (pin) => {
        const clean = pin.trim();
        return this.data.users.some(
          (x) => x.role === 'OWNER' && x.is_active && x.pin === clean,
        );
      },

      isDefaultOwnerCredentials: async () => {
        const u = this.activeUser;
        if (!u || u.role !== 'OWNER') return false;
        return u.password === 'owner123' || u.pin === '123456';
      },

      changePassword: async (oldPassword, newPassword) => {
        const u = this.requireUser();
        if (u.password !== oldPassword) throw new Error('Password lama tidak cocok');
        if (newPassword.length < 4) throw new Error('Password baru minimal 4 karakter');
        u.password = newPassword;
        this.save();
      },

      listUsers: async () => {
        const u = this.requireUser();
        if (!canUser(u.role, u.permissions, 'manage_users')) throw new Error('Akses ditolak');
        const visibleUsers =
          u.role === 'DEV' ? this.data.users : this.data.users.filter((x) => x.role !== 'DEV');
        return visibleUsers.map((x) => this.toPublicUser(x));
      },

      createUser: async (input) => {
        const u = this.requireUser();
        if (!canUser(u.role, u.permissions, 'manage_users')) throw new Error('Akses ditolak');
        const created: StoredUser = {
          id: uid('01JUSR'),
          store_id: this.data.store.id,
          username: input.username.trim().toLowerCase(),
          full_name: input.full_name.trim(),
          role: input.role,
          permissions: {},
          is_active: true,
          created_at: nowIso(),
          password: input.password,
          pin: input.pin ?? '000000',
        };
        this.data.users.push(created);
        this.enqueue('USER', created.id, 'USER_CREATED', this.toPublicUser(created));
        this.save();
        return this.toPublicUser(created);
      },

      updateUser: async (userId, patch) => {
        const u = this.requireUser();
        if (!canUser(u.role, u.permissions, 'manage_users')) throw new Error('Akses ditolak');
        const target = this.data.users.find((x) => x.id === userId);
        if (!target) throw new Error('Akun tidak ditemukan');
        if (patch.full_name !== undefined && patch.full_name.trim()) target.full_name = patch.full_name.trim();
        if (patch.role !== undefined) target.role = patch.role;
        if (patch.is_active !== undefined) target.is_active = patch.is_active;
        if (patch.pin !== undefined && patch.pin.trim()) target.pin = patch.pin.trim();
        this.save();
        return this.toPublicUser(target);
      },

      openShift: async (openingCash, notes) => {
        const u = this.requireUser();
        const shift: Shift = {
          id: uid('01JSHF'),
          store_id: this.data.store.id,
          user_id: u.id,
          user_name: u.full_name,
          device_id: this.data.device_id,
          opened_at: nowIso(),
          closed_at: null,
          opening_cash: openingCash,
          closing_cash: null,
          expected_cash: null,
          notes,
          status: 'OPEN',
        };
        this.data.shifts.unshift(shift);
        this.save();
        return shift;
      },

      closeShift: async (shiftId, closingCash, notes) => {
        const shift = this.data.shifts.find((s) => s.id === shiftId);
        if (!shift) throw new Error('Shift tidak ditemukan');
        const cashSales = this.data.transactions
          .filter((t) => t.shift_id === shiftId && t.status === 'COMPLETED' && t.primary_payment === 'Cash')
          .reduce((acc, t) => acc + t.total_amount, 0);
        shift.closed_at = nowIso();
        shift.closing_cash = closingCash;
        shift.expected_cash = shift.opening_cash + cashSales;
        shift.notes = notes;
        shift.status = 'CLOSED';
        this.save();
        return shift;
      },

      getDashboardSummary: async (): Promise<DashboardSummary> => {
        const u = this.requireUser();
        const today = localDateIso();
        const canProfit = canUser(u.role, u.permissions, 'view_profit');
        const canAll = canUser(u.role, u.permissions, 'view_dashboard_all');

        const todayTxs = this.data.transactions.filter(
          (t) =>
            t.status !== 'CANCELLED' &&
            isoToLocalDate(t.transacted_at) === today &&
            (canAll || t.cashier_id === u.id),
        );

        const todaySales = todayTxs.reduce((s, t) => s + t.total_amount, 0);
        const todayProfit = todayTxs.reduce((s, t) => s + (t.profit ?? 0), 0);
        const negAlerts = this.data.products.filter((p) => p.track_stock && p.stock_qty < 0).length;
        const activeShift = this.data.shifts.find((s) => s.user_id === u.id && s.status === 'OPEN') ?? null;

        return {
          store: this.data.store,
          today_sales: todaySales,
          today_profit: canProfit ? todayProfit : null,
          today_transactions: todayTxs.length,
          pending_sync_count: this.data.outbox.filter((e) => e.status === 'PENDING').length,
          negative_stock_alerts: negAlerts,
          active_shift: activeShift,
        };
      },

      updateStore: async (input) => {
        const u = this.requireUser();
        if (!canUser(u.role, u.permissions, 'manage_settings')) throw new Error('Akses ditolak');
        this.data.store = {
          ...this.data.store,
          ...input,
          updated_at: nowIso(),
          updated_hlc: `${Date.now()}-0000-${this.data.device_id}`,
        };
        this.save();
        return this.data.store;
      },

      listCategories: async (search) => {
        const q = (search ?? '').trim().toLowerCase();
        return this.data.categories
          .filter((c) => !q || c.name.toLowerCase().includes(q))
          .map((c) => ({
            ...c,
            product_count: this.data.products.filter((p) => p.category_id === c.id).length,
          }))
          .sort((a, b) => a.name.localeCompare(b.name));
      },

      createCategory: async (name) => {
        const u = this.requireUser();
        if (!canUser(u.role, u.permissions, 'manage_products')) throw new Error('Akses ditolak');
        const trimmed = name.trim();
        if (!trimmed) throw new Error('Nama kategori wajib diisi');
        const cat: Category = {
          id: uid('01JCAT'),
          store_id: this.data.store.id,
          name: trimmed,
          initial_code: trimmed.replace(/[^a-zA-Z0-9]/g, '').slice(0, 2).toUpperCase() || 'KT',
          product_count: 0,
          updated_hlc: `${Date.now()}-0000-${this.data.device_id}`,
        };
        this.data.categories.push(cat);
        this.enqueue('CATEGORY', cat.id, 'CATEGORY_CREATED', cat);
        this.save();
        return cat;
      },

      renameCategory: async (categoryId, name) => {
        const u = this.requireUser();
        if (!canUser(u.role, u.permissions, 'manage_products')) throw new Error('Akses ditolak');
        const trimmed = name.trim();
        if (!trimmed) throw new Error('Nama kategori wajib diisi');
        const cat = this.data.categories.find((c) => c.id === categoryId);
        if (!cat) throw new Error('Kategori tidak ditemukan');
        cat.name = trimmed;
        cat.initial_code = trimmed.replace(/[^a-zA-Z0-9]/g, '').slice(0, 2).toUpperCase() || 'KT';
        for (const p of this.data.products) {
          if (p.category_id === categoryId) p.category_name = trimmed;
        }
        this.save();
        return { ...cat, product_count: this.data.products.filter((p) => p.category_id === categoryId).length };
      },

      deleteCategory: async (categoryId) => {
        const u = this.requireUser();
        if (!canUser(u.role, u.permissions, 'delete_products')) throw new Error('Akses ditolak');
        this.data.categories = this.data.categories.filter((c) => c.id !== categoryId);
        this.save();
      },

      listProducts: async (query) => {
        const u = this.requireUser();
        const q = (query.search ?? '').trim().toLowerCase();
        let list = this.data.products.filter((p) => {
          if (q) {
            const matchName = p.name.toLowerCase().includes(q);
            const matchSku = (p.sku_code ?? '').toLowerCase().includes(q);
            const matchBarcode = (p.barcode ?? '').toLowerCase().includes(q);
            const matchVar = p.variants.some(
              (v) =>
                v.variant_name.toLowerCase().includes(q) ||
                (v.barcode ?? '').toLowerCase().includes(q),
            );
            if (!matchName && !matchSku && !matchBarcode && !matchVar) return false;
          }
          if (query.category_id && p.category_id !== query.category_id) return false;
          if (query.favorites_only && !p.is_favorite) return false;
          if (query.tracked_stock_only && !p.track_stock) return false;
          if (query.wholesale_filter === 'has_tiers' && p.wholesale_tiers.length === 0) return false;
          if (query.wholesale_filter === 'no_tiers' && p.wholesale_tiers.length > 0) return false;
          return true;
        });

        list = [...list].sort((a, b) => {
          switch (query.sort_by) {
            case 'name_desc':
              return b.name.localeCompare(a.name);
            case 'stock_asc':
              return a.stock_qty - b.stock_qty;
            case 'stock_desc':
              return b.stock_qty - a.stock_qty;
            default:
              return a.name.localeCompare(b.name);
          }
        });
        return list.map((p) => this.sanitizeProduct(p, u));
      },

      findProductByBarcode: async (barcode) => {
        const u = this.requireUser();
        const code = barcode.trim();
        const lower = code.toLowerCase();
        const found = this.data.products.find(
          (p) =>
            p.barcode === code ||
            (p.sku_code ?? '').toLowerCase() === lower ||
            p.variants.some((v) => v.barcode === code),
        );
        return found ? this.sanitizeProduct(found, u) : null;
      },

      upsertProduct: async (input) => {
        const u = this.requireUser();
        if (!canUser(u.role, u.permissions, 'manage_products')) throw new Error('Akses ditolak');
        const canPrice =
          canUser(u.role, u.permissions, 'manage_costing') ||
          canUser(u.role, u.permissions, 'manage_pricing');
        const id = input.id || uid('01JPRD');
        const cat = this.data.categories.find((c) => c.id === input.category_id);
        const existing = this.data.products.find((p) => p.id === id);

        const mappedVariants = (input.variants ?? existing?.variants ?? []).map((v) => {
          const origVar = existing?.variants.find((ev) => ev.id === v.id);
          return {
            id: v.id || uid('01JVAR'),
            product_id: id,
            variant_name: v.variant_name,
            barcode: v.barcode ?? null,
            unit: v.unit || input.unit || 'pcs',
            stock_qty: v.stock_qty,
            cost_price: canPrice ? v.cost_price : (origVar?.cost_price ?? 0),
            sell_price: canPrice ? v.sell_price : (origVar?.sell_price ?? 0),
          };
        });

        const totalVariantStock =
          input.has_variants && mappedVariants.length > 0
            ? mappedVariants.reduce((s, v) => s + v.stock_qty, 0)
            : input.stock_qty;

        const nextSkuNumber = this.data.products.length + 1;
        const resolvedSku =
          input.sku_code?.trim().toUpperCase() ||
          existing?.sku_code ||
          `BRG-${String(nextSkuNumber).padStart(3, '0')}`;

        const prod: Product = {
          id,
          store_id: this.data.store.id,
          category_id: input.category_id ?? null,
          category_name: cat?.name ?? null,
          sku_code: resolvedSku,
          name: input.name.trim(),
          barcode: input.barcode?.trim() || null,
          barcode_type: input.barcode_type || 'EAN13',
          photo_path: input.photo_path !== undefined ? input.photo_path : (existing?.photo_path ?? null),
          unit: input.unit.trim() || 'pcs',
          has_variants: input.has_variants,
          track_stock: input.track_stock,
          stock_qty: totalVariantStock,
          min_stock_alert: input.min_stock_alert ?? existing?.min_stock_alert ?? 5,
          // Anti Price-Wiping Guard: Non-Owner (ADMIN_STOK) NEVER overwrites existing cost_price or sell_price!
          cost_price: canPrice ? input.cost_price : (existing?.cost_price ?? 0),
          sell_price: canPrice ? input.sell_price : (existing?.sell_price ?? 0),
          is_favorite: input.is_favorite ?? existing?.is_favorite ?? false,
          variants: mappedVariants,
          wholesale_tiers: existing?.wholesale_tiers ?? [],
          updated_hlc: `${Date.now()}-0000-${this.data.device_id}`,
        };

        const idx = this.data.products.findIndex((p) => p.id === id);
        if (idx >= 0) this.data.products[idx] = prod;
        else this.data.products.push(prod);

        this.enqueue('PRODUCT', id, 'PRODUCT_UPSERTED', prod);
        this.save();
        return this.sanitizeProduct(prod, u);
      },

      duplicateProduct: async (productId) => {
        const u = this.requireUser();
        if (!canUser(u.role, u.permissions, 'manage_products')) throw new Error('Akses ditolak');
        const orig = this.data.products.find((p) => p.id === productId);
        if (!orig) throw new Error('Produk tidak ditemukan');
        const clone: Product = {
          ...orig,
          id: uid('01JPRD'),
          name: `${orig.name} (Salinan)`,
          barcode: null,
          updated_hlc: `${Date.now()}-0000-${this.data.device_id}`,
        };
        this.data.products.push(clone);
        this.enqueue('PRODUCT', clone.id, 'PRODUCT_UPSERTED', clone);
        this.save();
        return this.sanitizeProduct(clone, u);
      },

      toggleFavorite: async (productId, isFavorite) => {
        const prod = this.data.products.find((p) => p.id === productId);
        if (prod) {
          prod.is_favorite = isFavorite;
          this.save();
        }
      },

      deleteProduct: async (productId) => {
        const u = this.requireUser();
        if (!canUser(u.role, u.permissions, 'delete_products')) throw new Error('Akses ditolak');
        this.data.products = this.data.products.filter((p) => p.id !== productId);
        this.enqueue('PRODUCT', productId, 'PRODUCT_DELETED', { id: productId });
        this.save();
      },

      setWholesaleTiers: async (productId, variantId, tiers) => {
        const u = this.requireUser();
        if (!canUser(u.role, u.permissions, 'manage_wholesale')) throw new Error('Akses ditolak');
        const prod = this.data.products.find((p) => p.id === productId);
        if (!prod) throw new Error('Produk tidak ditemukan');
        prod.wholesale_tiers = tiers.map((t) => ({
          id: uid('01JWT'),
          product_id: productId,
          variant_id: variantId,
          min_qty: t.min_qty,
          wholesale_price: t.wholesale_price,
        }));
        this.enqueue('WHOLESALE', productId, 'WHOLESALE_UPDATED', prod.wholesale_tiers);
        this.save();
        return prod.wholesale_tiers;
      },

      adjustStock: async (input) => {
        const u = this.requireUser();
        if (!canUser(u.role, u.permissions, 'manage_stock')) throw new Error('Akses ditolak');
        const prod = this.data.products.find((p) => p.id === input.product_id);
        if (!prod) throw new Error('Produk tidak ditemukan');
        prod.track_stock = true;

        const targetVar = input.variant_id
          ? prod.variants.find((v) => v.id === input.variant_id) ?? null
          : prod.has_variants && prod.variants.length > 0
            ? prod.variants[0]
            : null;

        const cur = targetVar ? targetVar.stock_qty : prod.stock_qty;
        let delta = 0;
        let next = cur;
        if (input.movement_type === 'RESTOCK') {
          delta = Math.abs(input.quantity);
          next = cur + delta;
        } else if (input.movement_type === 'WASTE') {
          delta = -Math.abs(input.quantity);
          next = cur + delta;
        } else {
          next = Math.max(0, input.quantity);
          delta = next - cur;
        }

        if (targetVar) {
          targetVar.stock_qty = next;
          prod.stock_qty = prod.variants.reduce((s, v) => s + v.stock_qty, 0);
        } else {
          prod.stock_qty = next;
        }

        const mov: StockMovement = {
          id: uid('01JMOV'),
          store_id: this.data.store.id,
          product_id: prod.id,
          product_name: targetVar ? `${prod.name} (${targetVar.variant_name})` : prod.name,
          variant_id: targetVar?.id ?? input.variant_id ?? null,
          user_id: u.id,
          user_name: u.full_name,
          movement_type: input.movement_type,
          qty_delta: delta,
          stock_after: next,
          reference_id: null,
          note: input.note,
          created_at: nowIso(),
        };
        this.data.stock_movements.unshift(mov);
        this.enqueue('STOCK_MOVEMENT', mov.id, 'STOCK_ADJUSTED', mov);
        this.save();
        return mov;
      },

      listStockMovements: async (params) => {
        return this.data.stock_movements.filter((m) => {
          if (params.product_id && m.product_id !== params.product_id) return false;
          if (params.movement_type && m.movement_type !== params.movement_type) return false;
          const d = isoToLocalDate(m.created_at);
          if (params.date_from && d < params.date_from) return false;
          if (params.date_to && d > params.date_to) return false;
          return true;
        });
      },

      generateBarcode: async () => {
        const body = `200${String(Date.now()).slice(-9)}`;
        const digits = body.split('').map(Number);
        const sum = digits.reduce((acc, d, i) => acc + (i % 2 === 0 ? d : d * 3), 0);
        const check = (10 - (sum % 10)) % 10;
        return `${body}${check}`;
      },

      generateAwb: async (courier) => {
        const pref = courier.replace(/[^a-zA-Z0-9]/g, '').slice(0, 3).toUpperCase() || 'RES';
        return `${pref}-${Date.now().toString(36).toUpperCase()}`;
      },

      createTransaction: async (req) => {
        const u = this.requireUser();
        if (!req.items.length) throw new Error('Keranjang masih kosong');
        const now = nowIso();
        const today = now.slice(0, 10);
        const txId = uid('01JTX');
        const pm = this.data.payment_methods.find((m) => m.id === req.payment_method_id);
        const cust = this.data.customers.find((c) => c.id === req.customer_id);

        let subtotal = 0;
        let totalCost = 0;
        let totalItems = 0;
        const items: Transaction['items'] = [];

        for (const item of req.items) {
          const prod = this.data.products.find((p) => p.id === item.product_id);
          if (!prod) throw new Error('Produk tidak ditemukan');
          const variant = item.variant_id
            ? prod.variants.find((v) => v.id === item.variant_id)
            : null;
          const baseSell = variant ? variant.sell_price : prod.sell_price;
          const baseCost = (variant ? variant.cost_price : prod.cost_price) ?? 0;
          const { unitPrice, isWholesale } = resolveWholesalePrice(
            baseSell,
            item.qty,
            prod.wholesale_tiers,
            variant?.id ?? null,
          );
          const lineGross = Math.round(unitPrice * item.qty);
          const lineDisc = Math.min(Math.max(0, item.line_discount ?? 0), lineGross);
          const lineSub = lineGross - lineDisc;
          subtotal += lineSub;
          totalCost += Math.round(baseCost * item.qty);
          totalItems += Math.ceil(item.qty);

          items.push({
            id: uid('01JTXI'),
            transaction_id: txId,
            product_id: prod.id,
            variant_id: variant?.id ?? null,
            product_name: variant ? `${prod.name} - ${variant.variant_name}` : prod.name,
            unit: variant?.unit ?? prod.unit,
            qty: item.qty,
            cost_price: baseCost,
            unit_price: unitPrice,
            is_wholesale: isWholesale,
            discount_amount: lineDisc,
            subtotal: lineSub,
          });

          if (prod.track_stock) {
            if (variant) variant.stock_qty -= item.qty;
            prod.stock_qty -= item.qty;
            const mov: StockMovement = {
              id: uid('01JMOV'),
              store_id: this.data.store.id,
              product_id: prod.id,
              product_name: prod.name,
              variant_id: variant?.id ?? null,
              user_id: u.id,
              user_name: u.full_name,
              movement_type: 'USAGE',
              qty_delta: -item.qty,
              stock_after: prod.stock_qty,
              reference_id: txId,
              note: 'Penjualan Kasir',
              created_at: now,
            };
            this.data.stock_movements.unshift(mov);
            this.enqueue('STOCK_MOVEMENT', mov.id, 'STOCK_ADJUSTED', mov);
          }
        }

        const orderDisc = Math.min(Math.max(0, req.order_discount ?? 0), subtotal);
        const taxable = subtotal - orderDisc;
        const taxAmount =
          this.data.store.tax_rate_bps > 0
            ? Math.round((taxable * this.data.store.tax_rate_bps) / 10000)
            : 0;
        const totalAmount = taxable + taxAmount;

        // Support atomic multi-leg split payments or single payment
        const paymentLegs =
          req.payments && req.payments.length > 0
            ? req.payments.filter((l) => l.amount > 0)
            : req.paid_amount > 0
              ? [
                  {
                    payment_method_id: req.payment_method_id,
                    amount: Math.max(0, req.paid_amount),
                    reference_no: req.payment_reference ?? '',
                  },
                ]
              : [];
        const paid = paymentLegs.reduce((sum, l) => sum + Math.max(0, l.amount), 0);
        const primaryPm =
          this.data.payment_methods.find(
            (m) => m.id === (paymentLegs[0]?.payment_method_id ?? req.payment_method_id),
          ) ?? pm;

        let status: TransactionStatus = 'COMPLETED';
        let change = 0;
        if (paid <= 0 && totalAmount > 0) status = 'UNPAID';
        else if (paid < totalAmount) status = 'PARTIAL';
        else change = paid - totalAmount;

        const todayLocal = localDateIso();
        const todayQueue =
          this.data.transactions
            .filter((t) => isoToLocalDate(t.transacted_at) === todayLocal)
            .reduce((max, t) => Math.max(max, t.queue_number), 0) + 1;

        const tx: Transaction = {
          id: txId,
          store_id: this.data.store.id,
          receipt_no: `#W1-${2188 + this.data.transactions.length}`,
          queue_number: todayQueue,
          device_id: this.data.device_id,
          shift_id: req.shift_id ?? null,
          cashier_id: u.id,
          cashier_name: u.full_name,
          customer_id: cust?.id ?? null,
          customer_name: cust?.name ?? null,
          status,
          total_items: totalItems,
          subtotal,
          discount_amount: orderDisc,
          tax_amount: taxAmount,
          total_amount: totalAmount,
          total_cost: totalCost,
          profit: taxable - totalCost,
          paid_amount: paid,
          change_amount: change,
          primary_payment: primaryPm?.name ?? 'Cash',
          cancel_reason: null,
          transacted_at: now,
          items,
          payments: paymentLegs.map((leg) => {
            const legPm = this.data.payment_methods.find((m) => m.id === leg.payment_method_id);
            return {
              id: uid('01JTXP'),
              transaction_id: txId,
              payment_method_id: leg.payment_method_id,
              payment_method_name: legPm?.name ?? 'Cash',
              amount: leg.amount,
              reference_no: leg.reference_no ?? '',
              paid_at: now,
            };
          }),
        };

        this.data.transactions.unshift(tx);
        this.enqueue('TRANSACTION', tx.id, 'TX_CREATED', tx);
        this.save();
        return this.sanitizeTx(tx, u);
      },

      addPartialPayment: async (txId, paymentMethodId, amount, referenceNo) => {
        const u = this.requireUser();
        if (!canUser(u.role, u.permissions, 'checkout')) throw new Error('Akses ditolak');
        if (!Number.isFinite(amount) || amount <= 0) {
          throw new Error('Nominal pembayaran harus lebih dari 0');
        }
        const tx = this.data.transactions.find((t) => t.id === txId);
        if (!tx) throw new Error('Transaksi tidak ditemukan');
        if (tx.status === 'CANCELLED') {
          throw new Error('Transaksi yang sudah dibatalkan tidak dapat menerima pembayaran');
        }
        if (tx.status === 'COMPLETED') {
          throw new Error('Transaksi ini sudah lunas');
        }
        const pm = this.data.payment_methods.find((m) => m.id === paymentMethodId);
        tx.paid_amount += amount;
        if (tx.paid_amount >= tx.total_amount) {
          tx.status = 'COMPLETED';
          tx.change_amount = tx.paid_amount - tx.total_amount;
        } else {
          tx.status = 'PARTIAL';
        }
        tx.payments.push({
          id: uid('01JTXP'),
          transaction_id: tx.id,
          payment_method_id: paymentMethodId,
          payment_method_name: pm?.name ?? 'Cash',
          amount,
          reference_no: referenceNo,
          paid_at: nowIso(),
        });
        this.enqueue('TRANSACTION', tx.id, 'TX_PAYMENT_ADDED', tx);
        this.save();
        return this.sanitizeTx(tx, u);
      },

      getTransactionCounts: async () => ({
        completed: this.data.transactions.filter((t) => t.status === 'COMPLETED').length,
        partial: this.data.transactions.filter((t) => t.status === 'PARTIAL').length,
        unpaid: this.data.transactions.filter((t) => t.status === 'UNPAID').length,
        cancelled: this.data.transactions.filter((t) => t.status === 'CANCELLED').length,
      }),

      listTransactions: async (query) => {
        const u = this.requireUser();
        const q = (query.search ?? '').trim().toLowerCase();
        let list = this.data.transactions.filter((t) => {
          if (query.status && t.status !== query.status) return false;
          const localDate = isoToLocalDate(t.transacted_at);
          if (query.date_from && localDate < query.date_from) return false;
          if (query.date_to && localDate > query.date_to) return false;
          if (
            q &&
            !t.receipt_no.toLowerCase().includes(q) &&
            !(t.customer_name ?? '').toLowerCase().includes(q) &&
            !t.primary_payment.toLowerCase().includes(q)
          ) {
            return false;
          }
          return true;
        });
        if (query.sort_asc) list = [...list].reverse();
        return list.slice(0, query.limit ?? 100).map((t) => this.sanitizeTx(t, u));
      },

      getTransaction: async (txId) => {
        const u = this.requireUser();
        const tx = this.data.transactions.find((t) => t.id === txId);
        if (!tx) throw new Error('Transaksi tidak ditemukan');
        return this.sanitizeTx(tx, u);
      },

      cancelTransaction: async (txId, reason, ownerPinOverride) => {
        const u = this.requireUser();
        const ownerPinOk =
          !!ownerPinOverride &&
          this.data.users.some((x) => x.role === 'OWNER' && x.pin === ownerPinOverride);
        if (!canUser(u.role, u.permissions, 'void_transaction') && !ownerPinOk) {
          throw new Error('Diperlukan izin Void atau PIN Override Owner (default: 123456)');
        }
        const tx = this.data.transactions.find((t) => t.id === txId);
        if (!tx) throw new Error('Transaksi tidak ditemukan');
        if (tx.status === 'CANCELLED') throw new Error('Transaksi sudah dibatalkan');

        tx.status = 'CANCELLED';
        tx.cancel_reason = reason;
        for (const item of tx.items) {
          const prod = this.data.products.find((p) => p.id === item.product_id);
          if (prod && prod.track_stock) {
            const targetVar = item.variant_id
              ? prod.variants.find((v) => v.id === item.variant_id) ?? null
              : null;
            if (targetVar) {
              targetVar.stock_qty += item.qty;
              prod.stock_qty = prod.variants.reduce((s, v) => s + v.stock_qty, 0);
            } else {
              prod.stock_qty += item.qty;
            }
            this.data.stock_movements.unshift({
              id: uid('01JMOV'),
              store_id: this.data.store.id,
              product_id: prod.id,
              product_name: targetVar ? `${prod.name} (${targetVar.variant_name})` : prod.name,
              variant_id: item.variant_id,
              user_id: u.id,
              user_name: u.full_name,
              movement_type: 'VOID_RETURN',
              qty_delta: item.qty,
              stock_after: targetVar ? targetVar.stock_qty : prod.stock_qty,
              reference_id: tx.id,
              note: `Batal ${tx.receipt_no}: ${reason}`,
              created_at: nowIso(),
            });
          }
        }
        this.enqueue('TRANSACTION', tx.id, 'TX_CANCELLED', tx);
        this.save();
        return this.sanitizeTx(tx, u);
      },

      deleteTransaction: async (txId) => {
        const u = this.requireUser();
        if (!canUser(u.role, u.permissions, 'delete_transaction')) {
          throw new Error('Hanya Owner yang dapat menghapus transaksi permanen');
        }
        this.data.transactions = this.data.transactions.filter((t) => t.id !== txId);
        this.enqueue('TRANSACTION', txId, 'TX_DELETED', { id: txId });
        this.save();
      },

      getReceiptPayload: async (txId) => {
        const tx = this.data.transactions.find((t) => t.id === txId);
        if (!tx) throw new Error('Transaksi tidak ditemukan');
        const s = this.data.store;
        const lines = [
          s.name.toUpperCase(),
          s.address,
          '--------------------------------',
          `ID: ${tx.receipt_no}   ANTRIAN #${tx.queue_number}`,
          `Kasir: ${tx.cashier_name}`,
          ...(tx.customer_name ? [`Pelanggan: ${tx.customer_name}`] : []),
          '--------------------------------',
          ...tx.items.flatMap((i) => [
            i.product_name,
            `  ${i.qty} ${i.unit} x ${formatRp(i.unit_price)} = ${formatRp(i.subtotal)}`,
          ]),
          '--------------------------------',
          `TOTAL    : ${formatRp(tx.total_amount)}`,
          ...(tx.payments.length > 1
            ? tx.payments.map((p) => `  ${p.payment_method_name}: ${formatRp(p.amount)}`)
            : [`BAYAR    : ${formatRp(tx.paid_amount)} (${tx.primary_payment})`]),
          `KEMBALIAN: ${formatRp(tx.change_amount)}`,
          '--------------------------------',
          s.receipt_footer,
        ];
        return { text: lines.join('\n'), escpos_bytes: [], queue_escpos_bytes: [] };
      },

      listCustomers: async (search) => {
        const q = (search ?? '').trim().toLowerCase();
        return this.data.customers
          .filter(
            (c) =>
              !q ||
              c.name.toLowerCase().includes(q) ||
              c.phone.toLowerCase().includes(q) ||
              c.customer_code.toLowerCase().includes(q),
          )
          .map((c) => {
            const custTxs = this.data.transactions.filter(
              (t) => t.customer_id === c.id && t.status !== 'CANCELLED',
            );
            return {
              ...c,
              total_transactions: custTxs.length,
              total_spent: custTxs.reduce((s, t) => s + t.total_amount, 0),
            };
          });
      },

      upsertCustomer: async (input) => {
        const u = this.requireUser();
        if (!canUser(u.role, u.permissions, 'manage_customers')) throw new Error('Akses ditolak');
        const id = input.id || uid('01JCST');
        const cust: Customer = {
          id,
          store_id: this.data.store.id,
          customer_code:
            input.customer_code?.trim() ||
            String(this.data.customers.length + 1).padStart(2, '0'),
          name: input.name.trim(),
          phone: input.phone.trim(),
          address: input.address ?? '',
          photo_path: null,
          total_transactions: 0,
          total_spent: 0,
        };
        const idx = this.data.customers.findIndex((c) => c.id === id);
        if (idx >= 0) this.data.customers[idx] = cust;
        else this.data.customers.push(cust);
        this.enqueue('CUSTOMER', id, 'CUSTOMER_UPSERTED', cust);
        this.save();
        return cust;
      },

      deleteCustomer: async (customerId) => {
        const u = this.requireUser();
        if (!canUser(u.role, u.permissions, 'delete_customers')) throw new Error('Akses ditolak');
        this.data.customers = this.data.customers.filter((c) => c.id !== customerId);
        this.save();
      },

      listExpenses: async (search) => {
        const q = (search ?? '').trim().toLowerCase();
        return this.data.expenses.filter(
          (e) => !q || e.name.toLowerCase().includes(q) || e.note.toLowerCase().includes(q),
        );
      },

      upsertExpense: async (input) => {
        const u = this.requireUser();
        if (!canUser(u.role, u.permissions, 'manage_expenses')) throw new Error('Akses ditolak');
        const id = input.id || uid('01JEXP');
        const existing = this.data.expenses.find((e) => e.id === id);
        const exp: Expense = {
          id,
          store_id: this.data.store.id,
          user_id: existing?.user_id ?? u.id,
          user_name: existing?.user_name ?? u.full_name,
          name: input.name.trim(),
          category: input.category ?? existing?.category ?? 'Operasional Toko',
          is_tax_deductible: input.is_tax_deductible ?? existing?.is_tax_deductible ?? true,
          amount: input.amount,
          expense_date: input.expense_date,
          note: input.note ?? '',
          created_at: existing?.created_at ?? nowIso(),
        };
        const idx = this.data.expenses.findIndex((e) => e.id === id);
        if (idx >= 0) this.data.expenses[idx] = exp;
        else this.data.expenses.unshift(exp);
        this.enqueue('EXPENSE', id, 'EXPENSE_UPSERTED', exp);
        this.save();
        return exp;
      },

      deleteExpense: async (expenseId) => {
        const u = this.requireUser();
        if (!canUser(u.role, u.permissions, 'manage_expenses')) throw new Error('Akses ditolak');
        this.data.expenses = this.data.expenses.filter((e) => e.id !== expenseId);
        this.save();
      },

      listPaymentMethods: async () => this.data.payment_methods,

      upsertPaymentMethod: async (input) => {
        const u = this.requireUser();
        if (!canUser(u.role, u.permissions, 'manage_settings')) throw new Error('Akses ditolak');
        const id = input.id || uid('01JPM');
        const pm: PaymentMethod = {
          id,
          store_id: this.data.store.id,
          name: input.name.trim(),
          kind: input.kind,
          is_active: input.is_active,
          sort_order: this.data.payment_methods.length + 1,
        };
        const idx = this.data.payment_methods.findIndex((m) => m.id === id);
        if (idx >= 0) this.data.payment_methods[idx] = pm;
        else this.data.payment_methods.push(pm);
        this.save();
        return pm;
      },

      createShippingLabel: async (input) => {
        const u = this.requireUser();
        const label: ShippingLabel = {
          id: uid('01JSHP'),
          store_id: this.data.store.id,
          transaction_id: input.transaction_id ?? null,
          courier_name: input.courier_name,
          awb_number: input.awb_number,
          recipient_name: input.recipient_name,
          notes: input.notes ?? '',
          printed_by: u.id,
          created_at: nowIso(),
        };
        this.data.shipping_labels.unshift(label);
        this.save();
        return { label, escpos_bytes: [] };
      },

      listShippingLabels: async () => this.data.shipping_labels,

      getReportsBundle: async (dateFrom, dateTo): Promise<FullReportsBundle> => {
        const u = this.requireUser();
        if (!canUser(u.role, u.permissions, 'view_reports')) throw new Error('Akses ditolak');
        const canProfit = canUser(u.role, u.permissions, 'view_profit');

        const txs = this.data.transactions.filter((t) => {
          const d = isoToLocalDate(t.transacted_at);
          return t.status !== 'CANCELLED' && d >= dateFrom && d <= dateTo;
        });

        const dailyMap = new Map<string, { sales: number; profit: number; transactions: number }>();
        const topMap = new Map<string, { name: string; unit: string; qty: number; rev: number; profit: number }>();
        const pmMap = new Map<string, { count: number; total: number }>();

        for (const t of txs) {
          const d = isoToLocalDate(t.transacted_at);
          const cur = dailyMap.get(d) ?? { sales: 0, profit: 0, transactions: 0 };
          cur.sales += t.total_amount;
          cur.profit += t.profit ?? 0;
          cur.transactions += 1;
          dailyMap.set(d, cur);

          const pmCur = pmMap.get(t.primary_payment) ?? { count: 0, total: 0 };
          pmCur.count += 1;
          pmCur.total += t.total_amount;
          pmMap.set(t.primary_payment, pmCur);

          for (const item of t.items) {
            const p = topMap.get(item.product_id) ?? {
              name: item.product_name,
              unit: item.unit,
              qty: 0,
              rev: 0,
              profit: 0,
            };
            p.qty += item.qty;
            p.rev += item.subtotal;
            p.profit += item.subtotal - Math.round((item.cost_price ?? 0) * item.qty);
            topMap.set(item.product_id, p);
          }
        }

        const totalSales = txs.reduce((s, t) => s + t.total_amount, 0);
        const totalProfit = txs.reduce((s, t) => s + (t.profit ?? 0), 0);
        const totalExpenses = this.data.expenses
          .filter((e) => e.expense_date >= dateFrom && e.expense_date <= dateTo)
          .reduce((s, e) => s + e.amount, 0);
        const calcProductStockValue = (p: Product): number => {
          if (!p.track_stock) return 0;
          if (p.has_variants && p.variants.length > 0) {
            return p.variants.reduce(
              (vs, v) => vs + Math.round(v.stock_qty * (v.cost_price ?? p.cost_price ?? 0)),
              0,
            );
          }
          return Math.round(p.stock_qty * (p.cost_price ?? 0));
        };
        const stockVal = this.data.products.reduce((s, p) => s + calcProductStockValue(p), 0);

        return {
          daily_series: Array.from(dailyMap.entries())
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([date, v]) => ({
              date,
              sales: v.sales,
              profit: canProfit ? v.profit : null,
              transactions: v.transactions,
            })),
          top_products: Array.from(topMap.entries())
            .sort(([, a], [, b]) => b.rev - a.rev)
            .map(([product_id, v]) => ({
              product_id,
              product_name: v.name,
              unit: v.unit,
              total_qty: v.qty,
              total_revenue: v.rev,
              total_profit: canProfit ? v.profit : null,
            })),
          cashier_performance: this.data.users.map((usr) => {
            const uTxs = txs.filter((t) => t.cashier_id === usr.id);
            return {
              user_id: usr.id,
              full_name: usr.full_name,
              role: usr.role,
              shift_count: this.data.shifts.filter((s) => s.user_id === usr.id).length,
              tx_count: uTxs.length,
              total_sales: uTxs.reduce((s, t) => s + t.total_amount, 0),
            };
          }),
          payment_methods: Array.from(pmMap.entries()).map(([method_name, v]) => ({
            method_name,
            tx_count: v.count,
            total_amount: v.total,
          })),
          category_distribution: this.data.categories.map((c) => {
            const catProds = this.data.products.filter((p) => p.category_id === c.id);
            const val = catProds.reduce((s, p) => s + calcProductStockValue(p), 0);
            return {
              category_name: c.name,
              product_count: catProds.length,
              total_stock_value: canProfit ? val : null,
            };
          }),
          total_sales: totalSales,
          total_expenses: totalExpenses,
          total_profit: canProfit ? totalProfit : null,
          net_income: canProfit ? totalProfit - totalExpenses : null,
          total_stock_valuation: canProfit ? stockVal : null,
          total_transactions: txs.length,
        };
      },

      exportTransactionsExcel: async () => {
        const u = this.requireUser();
        if (!canUser(u.role, u.permissions, 'export_excel')) throw new Error('Akses ditolak');
        const canProfit = canUser(u.role, u.permissions, 'view_profit');
        const header = canProfit
          ? 'No Nota,Antrian,Tanggal,Kasir,Pelanggan,Status,Metode Bayar,Items,Total,Profit'
          : 'No Nota,Antrian,Tanggal,Kasir,Pelanggan,Status,Metode Bayar,Items,Total';
        const rows = this.data.transactions.map((t) => {
          const base = [
            csvCell(t.receipt_no),
            t.queue_number,
            csvCell(t.transacted_at),
            csvCell(t.cashier_name),
            csvCell(t.customer_name ?? '-'),
            csvCell(t.status),
            csvCell(t.primary_payment),
            t.total_items,
            t.total_amount,
          ];
          if (canProfit) base.push(t.profit ?? 0);
          return base.join(',');
        });
        const filename = `rekap-transaksi-${localDateIso()}.csv`;
        downloadTextFile(filename, [header, ...rows].join('\n'));
        return { rows: rows.length, pathOrFilename: filename };
      },

      exportStockExcel: async (productId) => {
        const u = this.requireUser();
        if (!canUser(u.role, u.permissions, 'manage_stock') && !canUser(u.role, u.permissions, 'view_reports')) {
          throw new Error('Akses ditolak');
        }
        const movs = this.data.stock_movements.filter((m) => !productId || m.product_id === productId);
        const header = 'Tanggal,Produk,Jenis,Perubahan,Stok Akhir,Petugas,Catatan';
        const rows = movs.map((m) =>
          [
            csvCell(m.created_at),
            csvCell(m.product_name ?? m.product_id),
            csvCell(m.movement_type),
            m.qty_delta,
            m.stock_after,
            csvCell(m.user_name ?? '-'),
            csvCell(m.note),
          ].join(','),
        );
        const filename = `riwayat-stok-${localDateIso()}.csv`;
        downloadTextFile(filename, [header, ...rows].join('\n'));
        return { rows: rows.length, pathOrFilename: filename };
      },

      backupDatabase: async () => {
        const u = this.requireUser();
        if (!canUser(u.role, u.permissions, 'backup_restore')) throw new Error('Akses ditolak');
        const filename = `Arisca-POS-Backup-${localDateIso()}.json`;
        const sanitizedUsers = this.data.users.map(({ password: _p, pin: _pin, ...rest }) => rest);
        const bundle = {
          version: '2.5.0',
          exported_at: nowIso(),
          pos: { ...this.data, users: sanitizedUsers },
          enterprise:
            typeof localStorage !== 'undefined'
              ? JSON.parse(localStorage.getItem('kasmini_enterprise_antifraud_v2_2') || 'null')
              : null,
          tax:
            typeof localStorage !== 'undefined'
              ? JSON.parse(localStorage.getItem('kasmini_tax_assistant_v1') || 'null')
              : null,
        };
        downloadTextFile(filename, JSON.stringify(bundle, null, 2), 'application/json');
        return filename;
      },

      restoreDatabase: async (jsonStr) => {
        const u = this.requireUser();
        if (!canUser(u.role, u.permissions, 'backup_restore')) throw new Error('Akses ditolak');
        const parsed = JSON.parse(jsonStr) as
          | LocalDbSnapshot
          | { pos?: LocalDbSnapshot; enterprise?: unknown; tax?: unknown };
        const posData = 'pos' in parsed && parsed.pos ? parsed.pos : (parsed as LocalDbSnapshot);
        if (!posData.store || !Array.isArray(posData.products)) {
          throw new Error('Format file backup tidak valid');
        }
        // Preserve existing user passwords/PINs when restoring sanitized user records
        const mergedUsers = (posData.users ?? this.data.users).map((incoming) => {
          const existing = this.data.users.find((x) => x.id === incoming.id || x.username === incoming.username);
          return {
            ...incoming,
            password: (incoming as StoredUser).password ?? existing?.password ?? 'owner123',
            pin: (incoming as StoredUser).pin ?? existing?.pin ?? null,
          };
        });
        this.save({ ...posData, users: mergedUsers });
        if ('enterprise' in parsed && parsed.enterprise && typeof localStorage !== 'undefined') {
          localStorage.setItem('kasmini_enterprise_antifraud_v2_2', JSON.stringify(parsed.enterprise));
        }
        if ('tax' in parsed && parsed.tax && typeof localStorage !== 'undefined') {
          localStorage.setItem('kasmini_tax_assistant_v1', JSON.stringify(parsed.tax));
        }
      },

      resetDemoData: async (ownerPassword) => {
        const u = this.requireUser();
        if (u.role !== 'OWNER' || u.password !== ownerPassword) {
          throw new Error('Password Pemilik Toko salah — pembersihan dibatalkan');
        }
        this.data.products = [];
        this.data.transactions = [];
        this.data.stock_movements = [];
        this.data.customers = [];
        this.data.expenses = [];
        this.data.shipping_labels = [];
        this.data.shifts = [];
        this.data.outbox = [];
        this.data.dead_letters = [];
        this.save();
        if (typeof localStorage !== 'undefined') {
          localStorage.removeItem('kasmini_enterprise_antifraud_v2_2');
          localStorage.removeItem('kasmini_tax_assistant_v1');
        }
      },

      triggerSync: async (): Promise<SyncCycleReport> => {
        const pending = this.data.outbox.filter((e) => e.status === 'PENDING');
        try {
          const base = this.data.sync_url.replace(/\/$/, '');
          let pushed = 0;
          let rejected = 0;
          let warnings: string[] = [];

          if (pending.length > 0) {
            const resp = await fetch(`${base}/api/v1/sync/push`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                device_id: this.data.device_id,
                store_id: this.data.store.id,
                events: pending,
              }),
            });
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
            const res = (await resp.json()) as {
              acked_event_ids: string[];
              rejected_events: Array<{ event_id: string; error_code: string; error_message: string }>;
              negative_stock_warnings: string[];
            };
            pushed = res.acked_event_ids.length;
            rejected = res.rejected_events.length;
            warnings = res.negative_stock_warnings;
            const ackSet = new Set(res.acked_event_ids);
            for (const ev of this.data.outbox) {
              if (ackSet.has(ev.event_id)) ev.status = 'SYNCED';
            }
          }

          const pullResp = await fetch(
            `${base}/api/v1/sync/pull?store_id=${this.data.store.id}&since_seq=${this.data.last_pull_seq}`,
          );
          let pulled = 0;
          if (pullResp.ok) {
            const pull = (await pullResp.json()) as { latest_seq: number; deltas: unknown[] };
            this.data.last_pull_seq = pull.latest_seq;
            pulled = pull.deltas.length;
          }
          this.save();
          return {
            online: true,
            pushed_count: pushed,
            rejected_count: rejected,
            pulled_count: pulled,
            pending_remaining: this.data.outbox.filter((e) => e.status === 'PENDING').length,
            negative_stock_warnings: warnings,
            error: null,
          };
        } catch (err) {
          return {
            online: false,
            pushed_count: 0,
            rejected_count: 0,
            pulled_count: 0,
            pending_remaining: pending.length,
            negative_stock_warnings: [],
            error: err instanceof Error ? `Offline (${err.message})` : 'Mode Offline',
          };
        }
      },

      getSyncUrl: async () => this.data.sync_url,

      configureSyncUrl: async (url) => {
        const u = this.requireUser();
        if (!canUser(u.role, u.permissions, 'manage_settings')) throw new Error('Akses ditolak');
        const trimmed = url.trim();
        if (!(trimmed.startsWith('http://') || trimmed.startsWith('https://'))) {
          throw new Error('URL Sync Server harus diawali http:// atau https://');
        }
        this.data.sync_url = trimmed;
        this.save();
      },

      listDeadLetters: async () => this.data.dead_letters,

      appendDiagnosticLogs: async (entries) => {
        for (const entry of entries) {
          logCenter.record(entry);
        }
        return entries.length;
      },

      listDiagnosticLogs: async (query) => {
        const u = this.requireUser();
        if (!canUser(u.role, u.permissions, 'view_diagnostics')) throw new Error('Akses ditolak');
        return logCenter.getRecords(query);
      },

      getDiagnosticSummary: async () => {
        const u = this.requireUser();
        if (!canUser(u.role, u.permissions, 'view_diagnostics')) throw new Error('Akses ditolak');
        const pendingCount = this.data.outbox.filter((o) => o.status === 'PENDING').length;
        return logCenter.getSummary(pendingCount, this.data.dead_letters.length);
      },

      clearDiagnosticLogs: async () => {
        const u = this.requireUser();
        if (!canUser(u.role, u.permissions, 'view_diagnostics')) throw new Error('Akses ditolak');
        return logCenter.clear();
      },

      runBackendHealthCheck: async (): Promise<BackendHealthReport> => {
        const u = this.requireUser();
        if (!canUser(u.role, u.permissions, 'view_diagnostics')) throw new Error('Akses ditolak');

        const checks: HealthCheckItem[] = [];
        const measure = (name: string, fn: () => Omit<HealthCheckItem, 'name' | 'duration_ms'>) => {
          const t0 = performance.now();
          const res = fn();
          checks.push({
            name,
            duration_ms: Math.max(0, Math.round(performance.now() - t0)),
            ...res,
          });
        };

        measure('Store & User Seed', () => ({
          status: this.data.store?.id && this.data.users.length > 0 ? 'PASS' : 'FAIL',
          detail: `Store ${this.data.store?.name ?? '-'}, ${this.data.users.length} user aktif`,
        }));

        measure('Product-Variant Stock Parity', () => {
          const mismatches = this.data.products.filter((p) => {
            if (!p.has_variants || !p.track_stock || p.variants.length === 0) return false;
            const sum = p.variants.reduce((acc, v) => acc + Number(v.stock_qty ?? 0), 0);
            return Math.abs(Number(p.stock_qty) - sum) > 1e-6;
          });
          return {
            status: mismatches.length === 0 ? 'PASS' : 'FAIL',
            detail:
              mismatches.length === 0
                ? `${this.data.products.length} produk konsisten dengan varian`
                : `${mismatches.length} produk memiliki stok tidak sinkron dengan jumlah varian`,
          };
        });

        measure('Negative Stock Guard', () => {
          const neg = this.data.products.filter(
            (p) => p.track_stock && !this.data.store.allow_neg_stock && p.stock_qty < 0,
          );
          return {
            status: neg.length === 0 ? 'PASS' : 'WARN',
            detail:
              neg.length === 0
                ? 'Tidak ada stok negatif'
                : `${neg.length} produk berstok negatif`,
          };
        });

        measure('Transaction Integrity', () => {
          const invalid = this.data.transactions.filter(
            (t) => !t.id || !Array.isArray(t.items) || t.total_amount < 0,
          );
          return {
            status: invalid.length === 0 ? 'PASS' : 'FAIL',
            detail:
              invalid.length === 0
                ? `${this.data.transactions.length} transaksi valid`
                : `${invalid.length} transaksi korup/tidak valid`,
          };
        });

        measure('Shift Reconciliation', () => {
          const openShifts = this.data.shifts.filter((s) => !s.closed_at);
          return {
            status: openShifts.length <= 1 ? 'PASS' : 'WARN',
            detail: `${openShifts.length} shift terbuka dari total ${this.data.shifts.length} shift`,
          };
        });

        measure('Outbox & Dead Letter Queue', () => {
          const pendingCount = this.data.outbox.filter((o) => o.status === 'PENDING').length;
          return {
            status: this.data.dead_letters.length > 0 ? 'WARN' : 'PASS',
            detail: `Outbox pending: ${pendingCount}, DLQ: ${this.data.dead_letters.length}`,
          };
        });

        measure('Diagnostic Ring Buffer', () => {
          const pendingCount = this.data.outbox.filter((o) => o.status === 'PENDING').length;
          const summary = logCenter.getSummary(
            pendingCount,
            this.data.dead_letters.length,
          );
          return {
            status:
              summary.mismatch_count > 0
                ? 'FAIL'
                : summary.error_count > 0
                  ? 'WARN'
                  : 'PASS',
            detail: `${summary.total_count} log (${summary.mismatch_count} mismatch, ${summary.error_count} error)`,
          };
        });

        measure('LocalStorage Persistence', () => {
          const hasStorage = typeof localStorage !== 'undefined';
          return {
            status: hasStorage ? 'PASS' : 'WARN',
            detail: hasStorage ? 'localStorage aktif' : 'localStorage tidak tersedia (test/SSR)',
          };
        });

        const hasFail = checks.some((c) => c.status === 'FAIL');
        const hasWarn = checks.some((c) => c.status === 'WARN');
        return {
          overall_status: hasFail ? 'FAIL' : hasWarn ? 'WARN' : 'PASS',
          checked_at: nowIso(),
          checks,
        };
      },
    };
  }
}

export const webOfflineTransport: PosTransport = new WebOfflineDatabase().asTransport();
