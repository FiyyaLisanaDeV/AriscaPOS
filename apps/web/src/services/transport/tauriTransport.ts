import { invoke } from '@tauri-apps/api/core';
import { getAndroidNativeBridge } from '../hardware/printer';
import type { PosTransport } from './types';

function unwrapError(err: unknown): never {
  if (typeof err === 'object' && err !== null && 'message' in err) {
    throw new Error(String((err as { message: unknown }).message));
  }
  throw new Error(String(err));
}

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(cmd, args);
  } catch (err) {
    unwrapError(err);
  }
}

export const tauriTransport: PosTransport = {
  mode: 'tauri-native',

  loginPassword: (username, password) => call('login_password', { username, password }),
  loginPin: (pin) => call('login_pin', { pin }),
  logout: () => call('logout'),
  verifyOwnerPin: (pin) => call('verify_owner_pin', { pin }),
  isDefaultOwnerCredentials: () => call('is_default_owner_credentials'),
  changePassword: (old_password, new_password) =>
    call('change_password', { oldPassword: old_password, newPassword: new_password }),
  listUsers: () => call('list_users'),
  createUser: (input) => call('create_user', { input }),
  updateUser: (userId, patch) => call('update_user', { userId, patch }),
  openShift: (openingCash, notes) => call('open_shift', { openingCash, notes }),
  closeShift: (shiftId, closingCash, notes) =>
    call('close_shift', { shiftId, closingCash, notes }),

  getDashboardSummary: () => call('get_dashboard_summary'),
  updateStore: (input) => call('update_store', { input }),

  listCategories: (search) => call('list_categories', { search: search ?? null }),
  createCategory: (name) => call('create_category', { name }),
  renameCategory: (categoryId, name) => call('rename_category', { categoryId, name }),
  deleteCategory: (categoryId) => call('delete_category', { categoryId }),
  listProducts: (query) => call('list_products', { query }),
  findProductByBarcode: (barcode) => call('find_product_by_barcode', { barcode }),
  upsertProduct: (input) => call('upsert_product', { input }),
  duplicateProduct: (productId) => call('duplicate_product', { productId }),
  toggleFavorite: (productId, isFavorite) => call('toggle_favorite', { productId, isFavorite }),
  deleteProduct: (productId) => call('delete_product', { productId }),
  setWholesaleTiers: (productId, variantId, tiers) =>
    call('set_wholesale_tiers', { productId, variantId, tiers }),
  adjustStock: (input) => call('adjust_stock', { input }),
  listStockMovements: (params) =>
    call('list_stock_movements', {
      productId: params.product_id ?? null,
      movementType: params.movement_type ?? null,
      dateFrom: params.date_from ?? null,
      dateTo: params.date_to ?? null,
    }),
  generateBarcode: () => call('generate_barcode'),
  generateAwb: (courier) => call('generate_awb', { courier }),

  createTransaction: (request) => call('create_transaction', { request }),
  addPartialPayment: (transactionId, paymentMethodId, amount, referenceNo) =>
    call('add_partial_payment', { transactionId, paymentMethodId, amount, referenceNo }),
  getTransactionCounts: () => call('get_transaction_counts'),
  listTransactions: (query) => call('list_transactions', { query }),
  getTransaction: (transactionId) => call('get_transaction', { transactionId }),
  cancelTransaction: (transactionId, reason, ownerPinOverride) =>
    call('cancel_transaction', {
      transactionId,
      reason,
      ownerPinOverride: ownerPinOverride ?? null,
    }),
  deleteTransaction: (transactionId) => call('delete_transaction', { transactionId }),
  getReceiptPayload: (transactionId, paperWidth) =>
    call('get_receipt_payload', { transactionId, paperWidth }),

  listCustomers: (search) => call('list_customers', { search: search ?? null }),
  upsertCustomer: (input) => call('upsert_customer', { input }),
  deleteCustomer: (customerId) => call('delete_customer', { customerId }),
  listExpenses: (search) => call('list_expenses', { search: search ?? null }),
  upsertExpense: (input) => call('upsert_expense', { input }),
  deleteExpense: (expenseId) => call('delete_expense', { expenseId }),
  listPaymentMethods: () => call('list_payment_methods'),
  upsertPaymentMethod: (input) =>
    call('upsert_payment_method', {
      id: input.id ?? null,
      name: input.name,
      kind: input.kind,
      isActive: input.is_active,
    }),
  createShippingLabel: (input) => call('create_shipping_label', { input }),
  listShippingLabels: () => call('list_shipping_labels'),

  getReportsBundle: (dateFrom, dateTo) => call('get_reports_bundle', { dateFrom, dateTo }),
  async exportTransactionsExcel() {
    const { save } = await import('@tauri-apps/plugin-dialog');
    const destPath = await save({
      defaultPath: `rekap-transaksi-${new Date().toISOString().slice(0, 10)}.xlsx`,
      filters: [{ name: 'Excel Workbook', extensions: ['xlsx'] }],
    });
    if (!destPath) throw new Error('Ekspor dibatalkan');
    const rows = await call<number>('export_transactions_xlsx', { destPath });
    return { rows, pathOrFilename: destPath };
  },
  async exportStockExcel(productId) {
    const { save } = await import('@tauri-apps/plugin-dialog');
    const destPath = await save({
      defaultPath: `riwayat-stok-${new Date().toISOString().slice(0, 10)}.xlsx`,
      filters: [{ name: 'Excel Workbook', extensions: ['xlsx'] }],
    });
    if (!destPath) throw new Error('Ekspor dibatalkan');
    const rows = await call<number>('export_stock_movements_xlsx', {
      productId: productId ?? null,
      destPath,
    });
    return { rows, pathOrFilename: destPath };
  },
  async backupDatabase() {
    const native = getAndroidNativeBridge();
    if (native && typeof native.saveAndShareBinaryFile === 'function') {
      const res = await call<{ filename: string; base64: string; path: string }>(
        'backup_database_base64',
      );
      native.saveAndShareBinaryFile(res.filename, res.base64, 'application/x-sqlite3');
      return res.filename;
    }
    const { save } = await import('@tauri-apps/plugin-dialog');
    const destPath = await save({
      defaultPath: `Arisca-POS-Backup-${new Date().toISOString().slice(0, 10)}.db`,
      filters: [{ name: 'SQLite Database', extensions: ['db'] }],
    });
    if (!destPath) throw new Error('Backup dibatalkan');
    await call('backup_database', { destPath });
    return destPath;
  },
  async restoreDatabase(base64OrPath) {
    if (base64OrPath.startsWith('BASE64_DB:')) {
      const b64 = base64OrPath.slice('BASE64_DB:'.length);
      await call('restore_database_base64', { base64Db: b64 });
      return;
    }
    await call('restore_database', { srcPath: base64OrPath });
  },
  resetDemoData: (ownerPassword) => call('reset_demo_data', { ownerPassword }),
  triggerSync: () => call('trigger_sync'),
  getSyncUrl: () => call('get_sync_url'),
  configureSyncUrl: (url, apiToken) =>
    call('configure_sync_url', { url, apiToken: apiToken ?? null }),
  listDeadLetters: () => call('list_dead_letters'),

  // Diagnostics (DEV)
  appendDiagnosticLogs: (entries) => call('append_diagnostic_logs', { entries }),
  listDiagnosticLogs: (query) => call('list_diagnostic_logs', { query: query ?? null }),
  getDiagnosticSummary: () => call('get_diagnostic_summary'),
  clearDiagnosticLogs: () => call('clear_diagnostic_logs'),
  runBackendHealthCheck: () => call('run_backend_health_check'),
};
