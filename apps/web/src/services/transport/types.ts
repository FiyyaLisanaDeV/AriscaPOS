import type {
  BackendHealthReport,
  Category,
  CheckoutRequest,
  Customer,
  DashboardSummary,
  DiagnosticLogInput,
  DiagnosticLogQuery,
  DiagnosticLogRecord,
  DiagnosticSummary,
  Expense,
  ExpenseCategory,
  FullReportsBundle,
  PaymentMethod,
  Product,
  ProductQuery,
  PublicUser,
  Role,
  Shift,
  ShippingLabel,
  StockMovement,
  StockMovementType,
  Store,
  SyncCycleReport,
  Transaction,
  TransactionStatusCounts,
  UpsertProductInput,
  WholesaleTier,
} from '../../types/pos';

export interface PosTransport {
  readonly mode: 'tauri-native' | 'web-offline';

  // Auth & Shifts
  loginPassword(username: string, password: string): Promise<PublicUser>;
  loginPin(pin: string): Promise<PublicUser>;
  logout(): Promise<void>;
  verifyOwnerPin(pin: string): Promise<boolean>;
  isDefaultOwnerCredentials?(): Promise<boolean>;
  changePassword(oldPassword: string, newPassword: string): Promise<void>;
  listUsers(): Promise<PublicUser[]>;
  createUser(input: {
    username: string;
    full_name: string;
    role: Role;
    password: string;
    pin?: string;
  }): Promise<PublicUser>;
  updateUser?(
    userId: string,
    patch: { full_name?: string; role?: Role; is_active?: boolean; pin?: string },
  ): Promise<PublicUser>;
  openShift(openingCash: number, notes: string): Promise<Shift>;
  closeShift(shiftId: string, closingCash: number, notes: string): Promise<Shift>;

  // Dashboard & Store
  getDashboardSummary(): Promise<DashboardSummary>;
  updateStore(input: {
    name: string;
    address: string;
    phone: string;
    receipt_header: string;
    receipt_footer: string;
    tax_rate_bps: number;
    allow_neg_stock: boolean;
  }): Promise<Store>;

  // Catalog, Wholesale & Stock
  listCategories(search?: string): Promise<Category[]>;
  createCategory(name: string): Promise<Category>;
  renameCategory?(categoryId: string, name: string): Promise<Category>;
  deleteCategory(categoryId: string): Promise<void>;
  listProducts(query: ProductQuery): Promise<Product[]>;
  findProductByBarcode(barcode: string): Promise<Product | null>;
  upsertProduct(input: UpsertProductInput): Promise<Product>;
  duplicateProduct(productId: string): Promise<Product>;
  toggleFavorite(productId: string, isFavorite: boolean): Promise<void>;
  deleteProduct(productId: string): Promise<void>;
  setWholesaleTiers(
    productId: string,
    variantId: string | null,
    tiers: Array<{ min_qty: number; wholesale_price: number }>,
  ): Promise<WholesaleTier[]>;
  adjustStock(input: {
    product_id: string;
    variant_id?: string | null;
    movement_type: StockMovementType;
    quantity: number;
    note: string;
  }): Promise<StockMovement>;
  listStockMovements(params: {
    product_id?: string | null;
    movement_type?: string | null;
    date_from?: string | null;
    date_to?: string | null;
  }): Promise<StockMovement[]>;
  generateBarcode(): Promise<string>;
  generateAwb(courier: string): Promise<string>;

  // Transactions
  createTransaction(req: CheckoutRequest): Promise<Transaction>;
  addPartialPayment(
    transactionId: string,
    paymentMethodId: string,
    amount: number,
    referenceNo: string,
  ): Promise<Transaction>;
  getTransactionCounts(): Promise<TransactionStatusCounts>;
  listTransactions(query: {
    status?: string | null;
    search?: string;
    sort_asc?: boolean;
    limit?: number;
    date_from?: string | null;
    date_to?: string | null;
  }): Promise<Transaction[]>;
  getTransaction(transactionId: string): Promise<Transaction>;
  cancelTransaction(
    transactionId: string,
    reason: string,
    ownerPinOverride?: string,
  ): Promise<Transaction>;
  deleteTransaction(transactionId: string): Promise<void>;
  getReceiptPayload(
    transactionId: string,
    paperWidth: number,
  ): Promise<{ text: string; escpos_bytes: number[]; queue_escpos_bytes: number[] }>;

  // Customers, Expenses, Payment Methods, Shipping Labels
  listCustomers(search?: string): Promise<Customer[]>;
  upsertCustomer(input: {
    id?: string | null;
    customer_code?: string;
    name: string;
    phone: string;
    address?: string;
  }): Promise<Customer>;
  deleteCustomer(customerId: string): Promise<void>;
  listExpenses(search?: string): Promise<Expense[]>;
  upsertExpense(input: {
    id?: string | null;
    name: string;
    category?: ExpenseCategory;
    is_tax_deductible?: boolean;
    amount: number;
    expense_date: string;
    note?: string;
  }): Promise<Expense>;
  deleteExpense(expenseId: string): Promise<void>;
  listPaymentMethods(): Promise<PaymentMethod[]>;
  upsertPaymentMethod(input: {
    id?: string | null;
    name: string;
    kind: PaymentMethod['kind'];
    is_active: boolean;
  }): Promise<PaymentMethod>;
  createShippingLabel(input: {
    transaction_id?: string | null;
    courier_name: string;
    awb_number: string;
    recipient_name: string;
    notes?: string;
  }): Promise<{ label: ShippingLabel; escpos_bytes: number[] }>;
  listShippingLabels(): Promise<ShippingLabel[]>;

  // Reports, Export, Backup & Sync
  getReportsBundle(dateFrom: string, dateTo: string): Promise<FullReportsBundle>;
  exportTransactionsExcel(): Promise<{ rows: number; pathOrFilename: string }>;
  exportStockExcel(productId?: string | null): Promise<{ rows: number; pathOrFilename: string }>;
  backupDatabase(): Promise<string>;
  restoreDatabase(jsonOrPathOrBase64: string): Promise<void>;
  resetDemoData?(ownerPassword: string): Promise<void>;
  triggerSync(): Promise<SyncCycleReport>;
  getSyncUrl?(): Promise<string>;
  configureSyncUrl(url: string, apiToken?: string): Promise<void>;
  listDeadLetters(): Promise<Array<Record<string, string>>>;

  // Diagnostics (DEV)
  appendDiagnosticLogs(entries: DiagnosticLogInput[]): Promise<number>;
  listDiagnosticLogs(query?: DiagnosticLogQuery): Promise<DiagnosticLogRecord[]>;
  getDiagnosticSummary(): Promise<DiagnosticSummary>;
  clearDiagnosticLogs(): Promise<number>;
  runBackendHealthCheck(): Promise<BackendHealthReport>;
}
