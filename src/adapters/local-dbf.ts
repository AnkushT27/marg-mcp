import { mkdir, readdir, stat, writeFile as fsWriteFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { parseMargDate } from "../crypto/marg-cipher.js";
import { DbfTable, readDbfFile } from "../dbf/parser.js";
import {
  AccountGroup,
  BatchStock,
  BillHeader,
  BillLineItem,
  CompanyInfo,
  CreateOrderInput,
  CreateOrderResult,
  MargAdapter,
  OrderLineInput,
  OutstandingBill,
  PartyLedger,
  ProductItem,
  VoucherEntry,
} from "../types.js";

export interface LocalDbfAdapterOptions {
  dataDir: string;
  companySubdir?: string;
  cacheTtlMs?: number;
  writesEnabled: boolean;
}

interface CachedTable {
  mtimeMs: number;
  size: number;
  loadedAt: number;
  table: DbfTable;
}

function s(row: Record<string, unknown>, ...keys: string[]): string {
  for (const k of keys) {
    const v = row[k] ?? row[k.toUpperCase()];
    if (v !== undefined && v !== null && String(v).trim() !== "") {
      return String(v).trim();
    }
  }
  return "";
}

function n(row: Record<string, unknown>, ...keys: string[]): number {
  for (const k of keys) {
    const v = row[k] ?? row[k.toUpperCase()];
    if (v !== undefined && v !== null && v !== "") {
      const num = Number(v);
      if (Number.isFinite(num)) return num;
    }
  }
  return 0;
}

function mapBillType(raw: string): "sale" | "purchase" | "credit_note" | "debit_note" | "other" {
  const c = raw.trim().toUpperCase();
  if (c === "S" || c === "SB" || c === "SALE" || c === "G") return "sale";
  if (c === "P" || c === "PB" || c === "PURCHASE") return "purchase";
  if (c === "C" || c === "CN" || c === "SR" || c === "CR") return "credit_note";
  if (c === "D" || c === "DN" || c === "PR" || c === "DR") return "debit_note";
  return "other";
}

function diffDays(fromIso: string, toIso: string): number {
  const a = Date.parse(fromIso + "T00:00:00Z");
  const b = Date.parse(toIso + "T00:00:00Z");
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return Math.floor((b - a) / 86_400_000);
}

export class LocalDbfAdapter implements MargAdapter {
  readonly mode = "local" as const;
  private readonly rootDir: string;
  private readonly companySubdir?: string;
  private readonly cacheTtlMs: number;
  private readonly writesEnabled: boolean;

  private resolvedDir: string | null = null;
  private resolvePromise: Promise<string> | null = null;
  private readonly tableCache = new Map<string, CachedTable>();
  private readonly inFlightReads = new Map<string, Promise<DbfTable | null>>();

  constructor(opts: LocalDbfAdapterOptions) {
    this.rootDir = opts.dataDir;
    this.companySubdir = opts.companySubdir;
    this.cacheTtlMs = opts.cacheTtlMs ?? 5000;
    this.writesEnabled = opts.writesEnabled;
  }

  private async resolveCompanyDir(): Promise<string> {
    if (this.resolvedDir) return this.resolvedDir;
    if (!this.resolvePromise) {
      this.resolvePromise = (async () => {
        if (this.companySubdir) {
          const candidate = join(this.rootDir, this.companySubdir);
          const st = await stat(candidate);
          if (!st.isDirectory()) {
            throw new Error(`MARG_COMPANY_SUBDIR "${candidate}" is not a directory.`);
          }
          this.resolvedDir = candidate;
          return candidate;
        }

        const rootEntries = await readdir(this.rootDir, { withFileTypes: true });
        const hasDbfInRoot = rootEntries.some(
          (e) => e.isFile() && e.name.toLowerCase().endsWith(".dbf")
        );
        if (hasDbfInRoot) {
          this.resolvedDir = this.rootDir;
          return this.rootDir;
        }

        // Auto-discover first company subdirectory containing Marg DBF tables
        for (const entry of rootEntries) {
          if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
          const subPath = join(this.rootDir, entry.name);
          const subEntries = await readdir(subPath, { withFileTypes: true }).catch(() => []);
          const hasMargDbf = subEntries.some((e) => {
            const lower = e.name.toLowerCase();
            return e.isFile() && (lower === "pro.dbf" || lower === "order.dbf" || lower === "gledger.dbf");
          });
          if (hasMargDbf) {
            this.resolvedDir = subPath;
            return subPath;
          }
        }

        // Fallback to rootDir even if empty
        this.resolvedDir = this.rootDir;
        return this.rootDir;
      })();
    }
    return this.resolvePromise;
  }

  private async findTableFile(tableName: string): Promise<string | null> {
    const dir = await this.resolveCompanyDir();
    const entries = await readdir(dir, { withFileTypes: true });
    const want = `${tableName.toLowerCase()}.dbf`;
    for (const e of entries) {
      if (e.isFile() && e.name.toLowerCase() === want) {
        return join(dir, e.name);
      }
    }
    return null;
  }

  private async loadTable(tableName: string): Promise<DbfTable | null> {
    const key = tableName.toUpperCase();
    const existingRead = this.inFlightReads.get(key);
    if (existingRead) return existingRead;

    const readPromise = (async () => {
      const filePath = await this.findTableFile(key);
      if (!filePath) return null;

      const st = await stat(filePath);
      const cached = this.tableCache.get(key);
      const now = Date.now();
      if (
        cached &&
        cached.mtimeMs === st.mtimeMs &&
        cached.size === st.size &&
        now - cached.loadedAt < this.cacheTtlMs
      ) {
        return cached.table;
      }

      const table = await readDbfFile(filePath);
      this.tableCache.set(key, {
        mtimeMs: st.mtimeMs,
        size: st.size,
        loadedAt: now,
        table,
      });
      return table;
    })();

    this.inFlightReads.set(key, readPromise);
    try {
      return await readPromise;
    } finally {
      this.inFlightReads.delete(key);
    }
  }

  async getCompanyStatus(): Promise<CompanyInfo> {
    const dir = await this.resolveCompanyDir();
    const entries = await readdir(dir, { withFileTypes: true });
    const dbfTables = entries
      .filter((e) => e.isFile() && e.name.toLowerCase().endsWith(".dbf"))
      .map((e) => e.name.toUpperCase())
      .sort();

    const [products, batches, parties, outstandings, vouchers] = await Promise.all([
      this.getProducts(),
      this.getBatchStock(),
      this.getParties(),
      this.getOutstandings(),
      this.getVouchers(),
    ]);

    return {
      mode: "local",
      companyName: basename(dir),
      dataDir: dir,
      writesEnabled: this.writesEnabled,
      availableTables: dbfTables,
      counts: {
        products: products.length,
        batches: batches.length,
        parties: parties.length,
        outstandings: outstandings.length,
        vouchers: vouchers.length,
      },
    };
  }

  async getProducts(): Promise<ProductItem[]> {
    const [proTable, saletypeTable, rateTable] = await Promise.all([
      this.loadTable("PRO"),
      this.loadTable("SALETYPE"),
      this.loadTable("RATE"),
    ]);

    if (!proTable) return [];

    // Build lookup maps from SALETYPE (manufacturer companies, HSN/commodity codes)
    const companyNames = new Map<string, string>();
    const hsnMap = new Map<string, string>();
    if (saletypeTable) {
      for (const r of saletypeTable.records) {
        const scode = s(r, "SCODE", "CODE", "GCODE");
        const name = s(r, "NAME", "SNAME");
        const main = s(r, "MAIN", "TYPE").toUpperCase();
        if (scode && name) {
          if (main === "H" || main === "HSN" || main === "COMMODITY") {
            hsnMap.set(scode, name);
          } else {
            companyNames.set(scode, name);
          }
        }
      }
    }

    // Optional scheme/rate overrides from RATE.DBF
    const rateByCode = new Map<string, { rate: number; deal: number; free: number }>();
    if (rateTable) {
      for (const r of rateTable.records) {
        const code = s(r, "CODE", "PCODE");
        if (!code) continue;
        rateByCode.set(code, {
          rate: n(r, "RATE", "RATEA", "SRATE"),
          deal: n(r, "DEAL", "SCHM"),
          free: n(r, "FREE", "SFREE"),
        });
      }
    }

    return proTable.records
      .map((r) => {
        const code = s(r, "CODE", "PCODE", "PROCODE");
        if (!code) return null;
        const gcode = s(r, "GCODE", "COMP", "COMPCODE");
        const company = s(r, "COMPANY", "COMPNAME") || companyNames.get(gcode) || gcode;
        const hsnRef = s(r, "HSN", "HSNCODE", "GCODE6");
        const hsnCode = hsnMap.get(hsnRef) || hsnRef;
        const rateInfo = rateByCode.get(code);

        return {
          code,
          name: s(r, "NAME", "PNAME", "PRONAME"),
          company,
          categoryCode: s(r, "CATCODE", "CAT", "GCODE3"),
          salt: s(r, "SALT", "SALTCODE", "GCODE5"),
          hsnCode,
          unit: s(r, "UNIT", "UOM") || "PCS",
          packing: s(r, "PACK", "PACKING", "CONVERSION"),
          barcode: s(r, "ENCODE", "BARCODE"),
          mrp: n(r, "MRP"),
          saleRate: n(r, "RATE", "RATEA", "SRATE") || rateInfo?.rate || 0,
          purchaseRate: n(r, "PRATE", "LPRATE", "COSTRATE"),
          gstPercent: n(r, "GST", "TAX", "IGST", "GSTPER"),
          dealQty: n(r, "DEAL", "SCHEME") || rateInfo?.deal || 0,
          freeQty: n(r, "FREE", "SFREE") || rateInfo?.free || 0,
          currentStock: n(r, "STOCK", "CLSTOCK", "QTY"),
          currentBatch: s(r, "CURBATCH", "BATCH"),
          currentExpiry: parseMargDate(s(r, "EXP", "EXPIRY")),
          remark: s(r, "REMARK", "REMARKS"),
          deleted: false as boolean,
        } satisfies ProductItem;
      })
      .filter((x): x is ProductItem => x !== null);
  }

  async getBatchStock(productCode?: string): Promise<BatchStock[]> {
    const [probatTable, products] = await Promise.all([
      this.loadTable("PROBAT"),
      this.getProducts(),
    ]);
    if (!probatTable) return [];

    const proByCode = new Map<string, ProductItem>();
    for (const p of products) proByCode.set(p.code.toUpperCase(), p);

    const filterCode = productCode?.trim().toUpperCase();

    return probatTable.records
      .map((r) => {
        const code = s(r, "CODE", "PCODE", "PID");
        if (!code) return null;
        if (filterCode && code.toUpperCase() !== filterCode) return null;
        const pro = proByCode.get(code.toUpperCase());
        return {
          productCode: code,
          productName: pro?.name || s(r, "NAME", "PNAME") || code,
          company: pro?.company || s(r, "COMPANY", "GCODE"),
          batchNo: s(r, "BATCH", "BATCHNO", "BATDET") || "DEFAULT",
          expiryDate: parseMargDate(s(r, "EXPIRY", "EXP", "EXPDATE")),
          mfgDate: parseMargDate(s(r, "BATDATE", "MFGDATE", "DATE")),
          stockQty: n(r, "STOCK", "CLSTOCK", "QTY"),
          breakageQty: n(r, "BRKSTOCK", "BRK", "EXPDMG"),
          openingQty: n(r, "OPENING", "OPSTOCK"),
          mrp: n(r, "MRP") || pro?.mrp || 0,
          purchaseRate: n(r, "PRATE", "LPRATE") || pro?.purchaseRate || 0,
          saleRateA: n(r, "RATEA", "RATE", "SRATE") || pro?.saleRate || 0,
          saleRateB: n(r, "RATEB"),
          supplierCode: s(r, "SUPCODE", "PARTY"),
          supplierInvoice: s(r, "SUPINVO", "BILLNO"),
        } satisfies BatchStock;
      })
      .filter((x): x is BatchStock => x !== null);
  }

  async getAccountGroups(): Promise<AccountGroup[]> {
    const grpTable = await this.loadTable("ACGROUP");
    if (!grpTable) return [];
    return grpTable.records
      .map((r) => {
        const code = s(r, "AID", "CODE", "GCODE");
        if (!code) return null;
        return {
          code,
          name: s(r, "NAME", "GNAME"),
          parentCode: s(r, "UNDER", "PARENT"),
        } satisfies AccountGroup;
      })
      .filter((x): x is AccountGroup => x !== null);
  }

  async getParties(): Promise<PartyLedger[]> {
    const [orderTable, groups] = await Promise.all([
      this.loadTable("ORDER"),
      this.getAccountGroups(),
    ]);
    if (!orderTable) return [];

    const groupByCode = new Map<string, string>();
    for (const g of groups) groupByCode.set(g.code.toUpperCase(), g.name);

    return orderTable.records
      .map((r) => {
        const code = s(r, "CODE", "ACODE", "CID", "ORD");
        if (!code) return null;
        const groupCode = s(r, "GCODE", "GROUP", "AID");
        const groupName = groupByCode.get(groupCode.toUpperCase()) || s(r, "GROUPNAME") || groupCode;
        const upperGroup = groupName.toUpperCase();
        let partyType: "customer" | "supplier" | "other" = "other";
        if (upperGroup.includes("DEBTOR") || upperGroup.includes("CHEMIST") || upperGroup.includes("CUSTOMER") || groupCode.toUpperCase().startsWith("C")) {
          partyType = "customer";
        } else if (upperGroup.includes("CREDITOR") || upperGroup.includes("SUPPLIER") || upperGroup.includes("VENDOR") || groupCode.toUpperCase().startsWith("S")) {
          partyType = "supplier";
        }

        return {
          code,
          name: s(r, "NAME", "PNAME", "ACNAME"),
          groupCode,
          groupName,
          partyType,
          area: s(r, "AREA", "CITY"),
          route: s(r, "ROUT", "ROUTE"),
          mobile: s(r, "MOBILE", "PHONE", "TEL"),
          gstin: s(r, "GSTIN", "GSTNO", "TIN"),
          dlNo: s(r, "DLNO", "DLNO1", "LICNO"),
          address: [s(r, "ADD1", "ADDRESS"), s(r, "ADD2"), s(r, "CITY")].filter(Boolean).join(", "),
          openingBalance: n(r, "OPENING", "OPBAL"),
          currentBalance: n(r, "BALANCE", "CLBAL", "CURBAL"),
          creditDays: n(r, "CRDAYS", "DUEDAYS", "DAYS"),
          creditLimit: n(r, "CRLIMIT", "LIMIT"),
        } satisfies PartyLedger;
      })
      .filter((x): x is PartyLedger => x !== null);
  }

  async getOutstandings(): Promise<OutstandingBill[]> {
    const [pendingsTable, parties] = await Promise.all([
      this.loadTable("PENDINGS"),
      this.getParties(),
    ]);
    if (!pendingsTable) return [];

    const partyByCode = new Map<string, PartyLedger>();
    for (const p of parties) partyByCode.set(p.code.toUpperCase(), p);
    const todayIso = new Date().toISOString().slice(0, 10);

    return pendingsTable.records
      .map((r, idx) => {
        const partyCode = s(r, "ORD", "CODE", "CID", "ACODE");
        if (!partyCode) return null;
        const party = partyByCode.get(partyCode.toUpperCase());
        const date = parseMargDate(s(r, "DATE", "BILLDATE")) || todayIso;
        const dueDays = n(r, "DAYS", "DUEDAYS") || party?.creditDays || 0;
        const ageDays = Math.max(0, diffDays(date, todayIso));
        const overdueDays = Math.max(0, ageDays - dueDays);
        const billAmount = n(r, "FINAL", "BILLVAL", "AMOUNT");
        const pendingAmount = n(r, "BALANCE", "PENDING", "AMOUNT");
        const paidAmount = Math.max(0, Number((billAmount - pendingAmount).toFixed(2)));

        return {
          id: s(r, "ID", "RID") || `PEND-${idx + 1}`,
          partyCode,
          partyName: party?.name || s(r, "PNAME", "NAME") || partyCode,
          billNo: s(r, "VCN", "BILLNO", "INVNO"),
          voucherId: s(r, "VOUCHER", "VOUCHAR"),
          date,
          dueDays,
          overdueDays,
          billAmount,
          pendingAmount,
          paidAmount,
          area: s(r, "AREA") || party?.area || "",
          route: s(r, "ROUT", "ROUTE") || party?.route || "",
          groupCode: s(r, "GROUP", "GCODE") || party?.groupCode || "",
        } satisfies OutstandingBill;
      })
      .filter((x): x is OutstandingBill => x !== null && Math.abs(x.pendingAmount) > 0.001);
  }

  async getVouchers(opts?: {
    fromDate?: string;
    toDate?: string;
    partyCode?: string;
    type?: string;
  }): Promise<VoucherEntry[]> {
    const [gledgerTable, parties] = await Promise.all([
      this.loadTable("GLEDGER"),
      this.getParties(),
    ]);
    if (!gledgerTable) return [];

    const partyByCode = new Map<string, PartyLedger>();
    for (const p of parties) partyByCode.set(p.code.toUpperCase(), p);

    const pFilter = opts?.partyCode?.trim().toUpperCase();
    const tFilter = opts?.type?.trim().toUpperCase();

    return gledgerTable.records
      .map((r, idx) => {
        const partyCode = s(r, "CODE", "CID", "ORD");
        const date = parseMargDate(s(r, "DATE", "VDATE")) || "";
        if (opts?.fromDate && date && date < opts.fromDate) return null;
        if (opts?.toDate && date && date > opts.toDate) return null;
        if (pFilter && partyCode.toUpperCase() !== pFilter) return null;

        const bookType = s(r, "BOOK", "TYPE", "VTYPE").toUpperCase();
        if (tFilter && bookType !== tFilter) return null;

        const rawAmount = n(r, "AMOUNT", "AMT");
        const explicitDr = n(r, "DEBIT", "DR");
        const explicitCr = n(r, "CREDIT", "CR");
        const debit = explicitDr || (rawAmount > 0 ? rawAmount : 0);
        const credit = explicitCr || (rawAmount < 0 ? Math.abs(rawAmount) : 0);
        const party = partyByCode.get(partyCode.toUpperCase());

        return {
          voucherId: s(r, "VOUCHER", "ID") || `VCH-${idx + 1}`,
          billNo: s(r, "VCN", "BILLNO", "REMARK"),
          date,
          bookType,
          partyCode,
          partyName: party?.name || partyCode,
          amount: rawAmount || debit - credit,
          debit,
          credit,
          remark: s(r, "REMARK", "NARRATION"),
        } satisfies VoucherEntry;
      })
      .filter((x): x is VoucherEntry => x !== null)
      .sort((a, b) => a.date.localeCompare(b.date));
  }

  async getBills(opts?: {
    fromDate?: string;
    toDate?: string;
    partyCode?: string;
    type?: string;
  }): Promise<{ headers: BillHeader[]; lines: BillLineItem[] }> {
    const [mdisTable, disTable, parties, products] = await Promise.all([
      this.loadTable("MDIS"),
      this.loadTable("DIS"),
      this.getParties(),
      this.getProducts(),
    ]);

    const partyByCode = new Map<string, PartyLedger>();
    for (const p of parties) partyByCode.set(p.code.toUpperCase(), p);
    const proByCode = new Map<string, ProductItem>();
    for (const p of products) proByCode.set(p.code.toUpperCase(), p);

    const pFilter = opts?.partyCode?.trim().toUpperCase();
    const tFilter = opts?.type?.trim().toLowerCase();

    const headers: BillHeader[] = [];
    if (mdisTable) {
      for (const r of mdisTable.records) {
        const date = parseMargDate(s(r, "DATE", "BILLDATE")) || "";
        if (opts?.fromDate && date && date < opts.fromDate) continue;
        if (opts?.toDate && date && date > opts.toDate) continue;

        const partyCode = s(r, "CID", "CODE", "ORD");
        if (pFilter && partyCode.toUpperCase() !== pFilter) continue;

        const rawType = s(r, "TYPE", "BOOK");
        const mappedType = mapBillType(rawType);
        if (tFilter && mappedType !== tFilter && rawType.toLowerCase() !== tFilter) continue;

        const netAmount = n(r, "FINAL", "AMOUNT", "NETAMT");
        const cashAmount = n(r, "CASH");
        const party = partyByCode.get(partyCode.toUpperCase());

        headers.push({
          voucherId: s(r, "VOUCHER", "ID"),
          billNo: s(r, "VCN", "BILLNO"),
          date,
          type: mappedType,
          rawType,
          partyCode,
          partyName: party?.name || partyCode,
          netAmount,
          cashAmount,
          creditAmount: Math.max(0, Number((netAmount - cashAmount).toFixed(2))),
          area: s(r, "AREA") || party?.area || "",
          route: s(r, "ROUT", "ROUTE") || party?.route || "",
          salesmanCode: s(r, "MR", "SMAN"),
          orderRef: s(r, "ORN", "ORDERNO"),
        });
      }
    }

    const lines: BillLineItem[] = [];
    if (disTable) {
      for (const r of disTable.records) {
        const date = parseMargDate(s(r, "DATE", "BILLDATE")) || "";
        if (opts?.fromDate && date && date < opts.fromDate) continue;
        if (opts?.toDate && date && date > opts.toDate) continue;

        const partyCode = s(r, "CID", "CODE", "ORD");
        if (pFilter && partyCode.toUpperCase() !== pFilter) continue;

        const rawType = s(r, "TYPE", "BOOK");
        const mappedType = mapBillType(rawType);
        if (tFilter && mappedType !== tFilter && rawType.toLowerCase() !== tFilter) continue;

        const productCode = s(r, "PID", "PCODE", "PROCODE", "ICODE");
        const pro = proByCode.get(productCode.toUpperCase());
        const qty = n(r, "QTY", "QUANTITY");
        const rate = n(r, "RATE", "SRATE") || pro?.saleRate || 0;
        const discountPercent = n(r, "DISCOUNT", "DIS");
        const rawAmount = n(r, "AMOUNT", "TAXABLE");
        const taxableAmount = rawAmount || Number((qty * rate * (1 - discountPercent / 100)).toFixed(2));
        const gstPercent = n(r, "GST", "TAX", "GSTPER") || pro?.gstPercent || 0;
        const rawGstAmt = n(r, "GSTAMOUNT", "GSTAMT", "TAXAMT");
        const gstAmount = rawGstAmt || Number(((taxableAmount * gstPercent) / 100).toFixed(2));

        lines.push({
          voucherId: s(r, "VOUCHER", "ID"),
          billNo: s(r, "VCN", "BILLNO"),
          date,
          type: mappedType,
          partyCode,
          productCode,
          productName: pro?.name || s(r, "PNAME", "NAME") || productCode,
          hsnCode: pro?.hsnCode || s(r, "HSN", "GCODE6"),
          batchNo: s(r, "BATCH", "BATDET"),
          qty,
          freeQty: n(r, "FREE"),
          mrp: n(r, "MRP") || pro?.mrp || 0,
          rate,
          discountPercent,
          taxableAmount,
          gstPercent,
          gstAmount,
          lineTotal: Number((taxableAmount + gstAmount).toFixed(2)),
        });
      }
    }

    return { headers, lines };
  }

  async submitOrder(
    input: CreateOrderInput,
    validated: {
      party: PartyLedger | null;
      resolvedLines: Array<OrderLineInput & { product: ProductItem | null; estimatedLineAmount: number }>;
    }
  ): Promise<Omit<CreateOrderResult, "replayed">> {
    const dir = await this.resolveCompanyDir();
    const stagingDir = join(dir, "marg-mcp-orders");
    await mkdir(stagingDir, { recursive: true });

    const safeOrderNo = input.orderNo.replace(/[^A-Za-z0-9_-]/g, "_");
    const filePath = join(stagingDir, `order-${safeOrderNo}-${input.idempotencyKey.slice(0, 12)}.json`);

    const totalQuantity = validated.resolvedLines.reduce((acc, l) => acc + l.quantity, 0);
    const estimatedAmount = Number(
      validated.resolvedLines.reduce((acc, l) => acc + l.estimatedLineAmount, 0).toFixed(2)
    );

    const payload = {
      schema: "marg-mcp-staged-order/v1",
      createdAt: new Date().toISOString(),
      idempotencyKey: input.idempotencyKey,
      orderNo: input.orderNo,
      orderType: input.orderType || "S",
      partyCode: input.partyCode,
      partyName: validated.party?.name || input.partyName || input.partyCode,
      partyMobile: validated.party?.mobile || input.partyMobile || "",
      discountPercent: input.discountPercent ?? 0,
      paymentMode: input.paymentMode || "1",
      remarks: input.remarks || "",
      lines: validated.resolvedLines.map((l) => ({
        productCode: l.productCode,
        productName: l.product?.name || l.productCode,
        quantity: l.quantity,
        freeQty: l.freeQty ?? 0,
        rate: l.product?.saleRate ?? 0,
        estimatedAmount: l.estimatedLineAmount,
      })),
      totalQuantity,
      estimatedAmount,
    };

    await fsWriteFile(filePath, JSON.stringify(payload, null, 2), "utf8");

    return {
      status: "staged",
      mode: "local",
      idempotencyKey: input.idempotencyKey,
      orderNo: input.orderNo,
      partyCode: input.partyCode,
      partyName: payload.partyName,
      lineCount: validated.resolvedLines.length,
      totalQuantity,
      estimatedAmount,
      stagedFilePath: filePath,
      warnings: [
        "Local DBF mode writes a validated staged order file instead of mutating live Visual FoxPro .DBF files directly (protecting Marg .CDX indexes). Import the staged order into Marg ERP or switch to Cloud mode for direct InsertOrderDetail posting.",
      ],
    };
  }
}
