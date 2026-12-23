export type MargMode = "local" | "cloud";

export interface CompanyInfo {
  mode: MargMode;
  companyName: string;
  companyCode?: string;
  dataDir?: string;
  apiBaseUrl?: string;
  writesEnabled: boolean;
  availableTables?: string[];
  availableEndpoints?: string[];
  counts: {
    products: number;
    batches: number;
    parties: number;
    outstandings: number;
    vouchers: number;
  };
}

export interface ProductItem {
  code: string;
  name: string;
  company: string;
  categoryCode: string;
  salt: string;
  hsnCode: string;
  unit: string;
  packing: string;
  barcode: string;
  mrp: number;
  saleRate: number;
  purchaseRate: number;
  gstPercent: number;
  dealQty: number;
  freeQty: number;
  currentStock: number;
  currentBatch: string;
  currentExpiry: string | null;
  remark: string;
  deleted: boolean;
}

export interface BatchStock {
  productCode: string;
  productName: string;
  company: string;
  batchNo: string;
  expiryDate: string | null;
  mfgDate: string | null;
  stockQty: number;
  breakageQty: number;
  openingQty: number;
  mrp: number;
  purchaseRate: number;
  saleRateA: number;
  saleRateB: number;
  supplierCode: string;
  supplierInvoice: string;
}

export interface PartyLedger {
  code: string;
  name: string;
  groupCode: string;
  groupName: string;
  partyType: "customer" | "supplier" | "other";
  area: string;
  route: string;
  mobile: string;
  gstin: string;
  dlNo: string;
  address: string;
  openingBalance: number;
  currentBalance: number;
  creditDays: number;
  creditLimit: number;
}

export interface AccountGroup {
  code: string;
  name: string;
  parentCode: string;
}

export interface VoucherEntry {
  voucherId: string;
  billNo: string;
  date: string;
  bookType: string;
  partyCode: string;
  partyName: string;
  amount: number;
  debit: number;
  credit: number;
  remark: string;
}

export interface BillHeader {
  voucherId: string;
  billNo: string;
  date: string;
  type: "sale" | "purchase" | "credit_note" | "debit_note" | "other";
  rawType: string;
  partyCode: string;
  partyName: string;
  netAmount: number;
  cashAmount: number;
  creditAmount: number;
  area: string;
  route: string;
  salesmanCode: string;
  orderRef: string;
}

export interface BillLineItem {
  voucherId: string;
  billNo: string;
  date: string;
  type: "sale" | "purchase" | "credit_note" | "debit_note" | "other";
  partyCode: string;
  productCode: string;
  productName: string;
  hsnCode: string;
  batchNo: string;
  qty: number;
  freeQty: number;
  mrp: number;
  rate: number;
  discountPercent: number;
  taxableAmount: number;
  gstPercent: number;
  gstAmount: number;
  lineTotal: number;
}

export interface OutstandingBill {
  id: string;
  partyCode: string;
  partyName: string;
  billNo: string;
  voucherId: string;
  date: string;
  dueDays: number;
  overdueDays: number;
  billAmount: number;
  pendingAmount: number;
  paidAmount: number;
  area: string;
  route: string;
  groupCode: string;
}

export interface OrderLineInput {
  productCode: string;
  quantity: number;
  freeQty?: number;
}

export interface CreateOrderInput {
  idempotencyKey: string;
  orderNo: string;
  partyCode: string;
  partyName?: string;
  partyMobile?: string;
  orderType?: "S" | "P";
  lines: OrderLineInput[];
  discountPercent?: number;
  paymentMode?: string;
  remarks?: string;
  preview?: boolean;
}

export interface CreateOrderResult {
  status: "preview" | "submitted" | "staged";
  mode: MargMode;
  idempotencyKey: string;
  replayed: boolean;
  orderNo: string;
  partyCode: string;
  partyName: string;
  lineCount: number;
  totalQuantity: number;
  estimatedAmount: number;
  margResponse?: unknown;
  stagedFilePath?: string;
  warnings: string[];
}

export interface MargAdapter {
  readonly mode: MargMode;
  getCompanyStatus(): Promise<CompanyInfo>;
  getProducts(): Promise<ProductItem[]>;
  getBatchStock(productCode?: string): Promise<BatchStock[]>;
  getParties(): Promise<PartyLedger[]>;
  getAccountGroups(): Promise<AccountGroup[]>;
  getOutstandings(): Promise<OutstandingBill[]>;
  getVouchers(opts?: { fromDate?: string; toDate?: string; partyCode?: string; type?: string }): Promise<VoucherEntry[]>;
  getBills(opts?: { fromDate?: string; toDate?: string; partyCode?: string; type?: string }): Promise<{ headers: BillHeader[]; lines: BillLineItem[] }>;
  submitOrder(input: CreateOrderInput, validated: { party: PartyLedger | null; resolvedLines: Array<OrderLineInput & { product: ProductItem | null; estimatedLineAmount: number }> }): Promise<Omit<CreateOrderResult, "replayed">>;
}
