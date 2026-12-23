import {
  decryptMargPayload,
  getCI,
  isRecord,
  normalizeMargDatetime,
  numCI,
  parseMargDate,
  strCI,
} from "../crypto/marg-cipher.js";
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

export interface CloudApiAdapterOptions {
  baseUrl: string;
  companyCode: string;
  margId: string;
  decryptionKey: string;
  salesmanId?: string;
  userType?: string;
  maxConcurrency?: number;
  timeoutMs?: number;
  cacheTtlMs?: number;
  writesEnabled: boolean;
}

const MAX_PAGES = 50;
const PRODUCT_LISTS = ["pro_n", "pro_u", "pro_s", "pro_r"] as const;

class Semaphore {
  private active = 0;
  private readonly queue: Array<() => void> = [];

  constructor(private readonly max: number) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.max) {
      await new Promise<void>((resolve) => this.queue.push(resolve));
    }
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      const next = this.queue.shift();
      if (next) next();
    }
  }
}

interface EdeSnapshot {
  fetchedAt: number;
  products: ProductItem[];
  batches: BatchStock[];
  groups: AccountGroup[];
  parties: PartyLedger[];
  outstandings: OutstandingBill[];
  vouchers: VoucherEntry[];
  headers: BillHeader[];
  lines: BillLineItem[];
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

export class CloudApiAdapter implements MargAdapter {
  readonly mode = "cloud" as const;
  private readonly cfg: Required<CloudApiAdapterOptions>;
  private readonly semaphore: Semaphore;

  // Incremental cursor & short TTL caches with in-flight deduplication
  private lastMstDatetime: string | null = null;
  private cachedMstProducts: { fetchedAt: number; items: ProductItem[] } | null = null;
  private inFlightMst: Promise<ProductItem[]> | null = null;

  private cachedEde: EdeSnapshot | null = null;
  private inFlightEde: Promise<EdeSnapshot> | null = null;

  private cachedOutstandings: { fetchedAt: number; items: OutstandingBill[] } | null = null;
  private inFlightOutstandings: Promise<OutstandingBill[]> | null = null;

  constructor(opts: CloudApiAdapterOptions) {
    this.cfg = {
      baseUrl: opts.baseUrl.replace(/\/+$/, ""),
      companyCode: opts.companyCode,
      margId: opts.margId,
      decryptionKey: opts.decryptionKey,
      salesmanId: opts.salesmanId ?? "",
      userType: opts.userType ?? "S",
      maxConcurrency: opts.maxConcurrency ?? 4,
      timeoutMs: opts.timeoutMs ?? 30000,
      cacheTtlMs: opts.cacheTtlMs ?? 5000,
      writesEnabled: opts.writesEnabled,
    };
    this.semaphore = new Semaphore(this.cfg.maxConcurrency);
  }

  private async postEndpoint(endpoint: string, body: Record<string, unknown>): Promise<unknown> {
    return this.semaphore.run(async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.cfg.timeoutMs);
      try {
        const res = await fetch(`${this.cfg.baseUrl}/${endpoint}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
        if (!res.ok) {
          throw new Error(`Marg Cloud API ${endpoint} returned HTTP ${res.status}.`);
        }

        const raw = (await res.text()).trim();
        if (!raw) throw new Error(`Marg Cloud API ${endpoint} returned an empty response.`);

        let parsed: unknown = raw;
        try {
          parsed = JSON.parse(raw);
        } catch {
          // Bare encrypted base64 string
        }

        if (typeof parsed === "string") {
          return decryptMargPayload(parsed, this.cfg.decryptionKey);
        }
        if (isRecord(parsed)) {
          // Check if envelope wraps encrypted string
          if (!getCI(parsed, "Details", "Status", "pro_n", "Outstanding_N", "OtherTrans")) {
            const cipher = Object.values(parsed).find(
              (v): v is string => typeof v === "string" && v.length > 48
            );
            if (cipher) {
              return decryptMargPayload(cipher, this.cfg.decryptionKey);
            }
          }
          return parsed;
        }
        return parsed;
      } finally {
        clearTimeout(timer);
      }
    });
  }

  private checkFailure(payload: unknown): { noRecord: boolean } {
    if (!isRecord(payload)) return { noRecord: false };
    const details = getCI(payload, "Details");
    const block = isRecord(details) ? details : payload;
    const status = strCI(block, "Status") || strCI(payload, "Status");
    const message = strCI(block, "Message", "MessageCode") || strCI(payload, "Message", "MessageCode");
    if (status.toLowerCase() === "failure") {
      if (message.toLowerCase().includes("no record")) {
        return { noRecord: true };
      }
      throw new Error(`Marg Cloud API error: ${message || "Failure"}`);
    }
    return { noRecord: false };
  }

  private async fetchMstProducts(): Promise<ProductItem[]> {
    const now = Date.now();
    if (this.cachedMstProducts && now - this.cachedMstProducts.fetchedAt < this.cfg.cacheTtlMs) {
      return this.cachedMstProducts.items;
    }
    if (this.inFlightMst) return this.inFlightMst;

    this.inFlightMst = (async () => {
      const byCode = new Map<string, ProductItem>();
      if (this.cachedMstProducts) {
        for (const item of this.cachedMstProducts.items) {
          byCode.set(item.code.toUpperCase(), item);
        }
      }

      let index = 0;
      let latestDt = this.lastMstDatetime;

      for (let page = 0; page < MAX_PAGES; page++) {
        const payload = await this.postEndpoint("MargMST2017", {
          CompanyCode: this.cfg.companyCode,
          MargID: this.cfg.margId,
          Datetime: this.lastMstDatetime ?? "",
          index: String(index),
        });

        const { noRecord } = this.checkFailure(payload);
        if (noRecord) break;
        if (!isRecord(payload)) break;

        const details = getCI(payload, "Details");
        const block = isRecord(details) ? details : payload;

        const dt = normalizeMargDatetime(getCI(block, "DateTime", "Datetime") ?? getCI(payload, "DateTime", "Datetime"));
        if (dt) latestDt = dt;

        for (const listKey of PRODUCT_LISTS) {
          const rows = getCI(block, listKey);
          if (!Array.isArray(rows)) continue;
          for (const rawRow of rows) {
            if (!isRecord(rawRow)) continue;
            const code = strCI(rawRow, "Code", "ProductCode");
            if (!code) continue;
            const upper = code.toUpperCase();
            const prev = byCode.get(upper);
            const delFlag = strCI(rawRow, "Is_Deleted").toLowerCase();
            const deleted = delFlag === "1" || delFlag === "true";

            const merged: ProductItem = {
              code,
              name: strCI(rawRow, "Name") || prev?.name || code,
              company: strCI(rawRow, "Company", "GCode") || prev?.company || "",
              categoryCode: strCI(rawRow, "CatCode") || prev?.categoryCode || "",
              salt: strCI(rawRow, "Salt") || prev?.salt || "",
              hsnCode: strCI(rawRow, "Gcode6", "HSN") || prev?.hsnCode || "",
              unit: strCI(rawRow, "Unit") || prev?.unit || "PCS",
              packing: strCI(rawRow, "Conversion", "Pack") || prev?.packing || "",
              barcode: strCI(rawRow, "ENCODE", "Barcode") || prev?.barcode || "",
              mrp: getCI(rawRow, "MRP") !== undefined ? numCI(rawRow, "MRP") : (prev?.mrp ?? 0),
              saleRate: getCI(rawRow, "Rate") !== undefined ? numCI(rawRow, "Rate") : (prev?.saleRate ?? 0),
              purchaseRate: getCI(rawRow, "PRate") !== undefined ? numCI(rawRow, "PRate") : (prev?.purchaseRate ?? 0),
              gstPercent: getCI(rawRow, "GST") !== undefined ? numCI(rawRow, "GST") : (prev?.gstPercent ?? 0),
              dealQty: getCI(rawRow, "Deal") !== undefined ? numCI(rawRow, "Deal") : (prev?.dealQty ?? 0),
              freeQty: getCI(rawRow, "Free") !== undefined ? numCI(rawRow, "Free") : (prev?.freeQty ?? 0),
              currentStock: getCI(rawRow, "Stock") !== undefined ? numCI(rawRow, "Stock") : (prev?.currentStock ?? 0),
              currentBatch: strCI(rawRow, "CurBatch", "Batch") || prev?.currentBatch || "",
              currentExpiry: parseMargDate(getCI(rawRow, "Exp", "Expiry")) ?? prev?.currentExpiry ?? null,
              remark: strCI(rawRow, "Remark", "Remarks") || prev?.remark || "",
              deleted: deleted || (prev?.deleted ?? false),
            };
            byCode.set(upper, merged);
          }
        }

        const dataStatus = strCI(block, "DataStatus") || strCI(payload, "DataStatus");
        const nextIndex = numCI(block, "Index") || numCI(payload, "Index");
        const isComplete = dataStatus ? dataStatus.toLowerCase().includes("complete") : nextIndex <= index;
        if (isComplete || nextIndex <= index) break;
        index = nextIndex;
      }

      this.lastMstDatetime = latestDt;
      const items = Array.from(byCode.values()).filter((p) => !p.deleted);
      this.cachedMstProducts = { fetchedAt: Date.now(), items };
      return items;
    })();

    try {
      return await this.inFlightMst;
    } finally {
      this.inFlightMst = null;
    }
  }

  private async fetchEdeSnapshot(): Promise<EdeSnapshot> {
    const now = Date.now();
    if (this.cachedEde && now - this.cachedEde.fetchedAt < this.cfg.cacheTtlMs) {
      return this.cachedEde;
    }
    if (this.inFlightEde) return this.inFlightEde;

    this.inFlightEde = (async () => {
      const rawProducts: Record<string, unknown>[] = [];
      const rawStocks: Record<string, unknown>[] = [];
      const rawGroups: Record<string, unknown>[] = [];
      const rawAccounts: Record<string, unknown>[] = [];
      const rawDis: Record<string, unknown>[] = [];
      const rawMDis: Record<string, unknown>[] = [];
      const rawOutstandings: Record<string, unknown>[] = [];
      const rawPBal: Record<string, unknown>[] = [];
      const rawParties: Record<string, unknown>[] = [];

      let index = 0;
      for (let page = 0; page < MAX_PAGES; page++) {
        const payload = await this.postEndpoint("MargEDE", {
          CompanyCode: this.cfg.companyCode,
          MargID: this.cfg.margId,
          Datetime: "",
          Index: String(index),
        });

        const { noRecord } = this.checkFailure(payload);
        if (noRecord || !isRecord(payload)) break;

        const details = getCI(payload, "Details");
        const block = isRecord(details) ? details : payload;

        const pushArr = (target: Record<string, unknown>[], ...keys: string[]) => {
          for (const k of keys) {
            const arr = getCI(block, k);
            if (Array.isArray(arr)) {
              for (const row of arr) if (isRecord(row)) target.push(row);
              break;
            }
          }
        };

        pushArr(rawProducts, "Product");
        pushArr(rawStocks, "Stock");
        pushArr(rawGroups, "ACGroup");
        pushArr(rawAccounts, "Account");
        pushArr(rawDis, "Dis");
        pushArr(rawMDis, "MDis");
        pushArr(rawOutstandings, "Outstanding");
        pushArr(rawPBal, "PBal");
        pushArr(rawParties, "Party", "Ledger", "Order");

        const dataStatus = strCI(block, "DataStatus") || strCI(payload, "DataStatus");
        const nextIndex = numCI(block, "Index") || numCI(payload, "Index");
        const isComplete = dataStatus ? dataStatus.toLowerCase().includes("complete") : nextIndex <= index;
        if (isComplete || nextIndex <= index) break;
        index = nextIndex;
      }

      // Normalize groups
      const groups: AccountGroup[] = rawGroups
        .map((r) => ({
          code: strCI(r, "AID", "Code"),
          name: strCI(r, "Name"),
          parentCode: strCI(r, "Under"),
        }))
        .filter((g) => g.code.length > 0);
      const groupMap = new Map(groups.map((g) => [g.code.toUpperCase(), g.name]));

      // Normalize products from EDE (supplemented by MargMST2017)
      const mstProducts = await this.fetchMstProducts().catch(() => [] as ProductItem[]);
      const proByCode = new Map<string, ProductItem>();
      for (const p of mstProducts) proByCode.set(p.code.toUpperCase(), p);
      const proByPid = new Map<string, ProductItem>();

      for (const r of rawProducts) {
        const code = strCI(r, "Code", "PID");
        if (!code) continue;
        const pid = strCI(r, "PID") || code;
        const existing = proByCode.get(code.toUpperCase());
        const item: ProductItem = {
          code,
          name: existing?.name || strCI(r, "Name") || code,
          company: existing?.company || strCI(r, "Company", "GCode"),
          categoryCode: existing?.categoryCode || strCI(r, "GCode3", "CatCode"),
          salt: existing?.salt || strCI(r, "GCode5", "Salt"),
          hsnCode: existing?.hsnCode || strCI(r, "GCode6", "HSN"),
          unit: existing?.unit || strCI(r, "Unit") || "PCS",
          packing: existing?.packing || strCI(r, "Pack"),
          barcode: existing?.barcode || strCI(r, "ENCODE"),
          mrp: existing?.mrp || numCI(r, "MRP"),
          saleRate: existing?.saleRate || numCI(r, "Rate", "RateA"),
          purchaseRate: existing?.purchaseRate || numCI(r, "PRate"),
          gstPercent: existing?.gstPercent || numCI(r, "GST"),
          dealQty: existing?.dealQty || numCI(r, "Deal"),
          freeQty: existing?.freeQty || numCI(r, "Free"),
          currentStock: existing?.currentStock || numCI(r, "Stock"),
          currentBatch: existing?.currentBatch || "",
          currentExpiry: existing?.currentExpiry ?? null,
          remark: existing?.remark || "",
          deleted: false,
        };
        proByCode.set(code.toUpperCase(), item);
        proByPid.set(pid.toUpperCase(), item);
      }

      // Normalize batches
      const batches: BatchStock[] = rawStocks
        .map((r) => {
          const pid = strCI(r, "PID", "Code");
          if (!pid) return null;
          const pro = proByPid.get(pid.toUpperCase()) || proByCode.get(pid.toUpperCase());
          return {
            productCode: pro?.code || pid,
            productName: pro?.name || pid,
            company: pro?.company || strCI(r, "GCode"),
            batchNo: strCI(r, "Batch", "BatDet") || "DEFAULT",
            expiryDate: parseMargDate(getCI(r, "Expiry", "Exp")),
            mfgDate: parseMargDate(getCI(r, "BatDate")),
            stockQty: numCI(r, "Stock"),
            breakageQty: numCI(r, "BrkStock"),
            openingQty: numCI(r, "Opening"),
            mrp: numCI(r, "MRP") || pro?.mrp || 0,
            purchaseRate: numCI(r, "PRate", "LPRate") || pro?.purchaseRate || 0,
            saleRateA: numCI(r, "RateA", "Rate") || pro?.saleRate || 0,
            saleRateB: numCI(r, "RateB"),
            supplierCode: strCI(r, "SupCode"),
            supplierInvoice: strCI(r, "SupInvo"),
          } satisfies BatchStock;
        })
        .filter((b): b is BatchStock => b !== null);

      // Normalize parties from Party + PBal + Outstanding/MDis references
      const partyMap = new Map<string, PartyLedger>();
      for (const r of rawParties) {
        const code = strCI(r, "Code", "CID", "ORD");
        if (!code) continue;
        const gcode = strCI(r, "GCode", "Group", "AID");
        const gname = groupMap.get(gcode.toUpperCase()) || strCI(r, "GroupName") || gcode;
        const upperG = gname.toUpperCase();
        const partyType: "customer" | "supplier" | "other" =
          upperG.includes("DEBTOR") || upperG.includes("CHEMIST") || gcode.toUpperCase().startsWith("C")
            ? "customer"
            : upperG.includes("CREDITOR") || upperG.includes("SUPPLIER") || gcode.toUpperCase().startsWith("S")
            ? "supplier"
            : "other";

        partyMap.set(code.toUpperCase(), {
          code,
          name: strCI(r, "Name") || code,
          groupCode: gcode,
          groupName: gname,
          partyType,
          area: strCI(r, "Area"),
          route: strCI(r, "Rout", "Route"),
          mobile: strCI(r, "Mobile", "Phone"),
          gstin: strCI(r, "GSTIN", "GSTNo"),
          dlNo: strCI(r, "DLNo"),
          address: strCI(r, "Address", "Add1"),
          openingBalance: numCI(r, "Opening"),
          currentBalance: numCI(r, "Balance"),
          creditDays: numCI(r, "CrDays", "DueDays"),
          creditLimit: numCI(r, "CrLimit"),
        });
      }

      for (const r of rawPBal) {
        const cid = strCI(r, "CID", "Code");
        if (!cid) continue;
        const existing = partyMap.get(cid.toUpperCase());
        if (existing) {
          existing.openingBalance = numCI(r, "Opening");
          existing.currentBalance = numCI(r, "Balance");
        } else {
          partyMap.set(cid.toUpperCase(), {
            code: cid,
            name: strCI(r, "Name") || cid,
            groupCode: "",
            groupName: "",
            partyType: "other",
            area: "",
            route: "",
            mobile: "",
            gstin: "",
            dlNo: "",
            address: "",
            openingBalance: numCI(r, "Opening"),
            currentBalance: numCI(r, "Balance"),
            creditDays: 0,
            creditLimit: 0,
          });
        }
      }

      const todayIso = new Date().toISOString().slice(0, 10);

      // Normalize outstandings
      const outstandings: OutstandingBill[] = rawOutstandings
        .map((r, idx) => {
          const partyCode = strCI(r, "ORD", "Code", "CID");
          if (!partyCode) return null;
          const party = partyMap.get(partyCode.toUpperCase());
          const date = parseMargDate(getCI(r, "Date")) || todayIso;
          const dueDays = numCI(r, "Days", "DueDays") || party?.creditDays || 0;
          const ageDays = Math.max(0, diffDays(date, todayIso));
          const billAmount = numCI(r, "Final", "Billval", "Amount");
          const pendingAmount = numCI(r, "Balance", "Amount");
          return {
            id: strCI(r, "ID", "Rid") || `EDE-OS-${idx + 1}`,
            partyCode,
            partyName: party?.name || partyCode,
            billNo: strCI(r, "VCN", "Billno"),
            voucherId: strCI(r, "Voucher", "Vouchar"),
            date,
            dueDays,
            overdueDays: Math.max(0, ageDays - dueDays),
            billAmount,
            pendingAmount,
            paidAmount: Math.max(0, Number((billAmount - pendingAmount).toFixed(2))),
            area: strCI(r, "Area") || party?.area || "",
            route: strCI(r, "Rout", "Route") || party?.route || "",
            groupCode: strCI(r, "Group") || party?.groupCode || "",
          } satisfies OutstandingBill;
        })
        .filter((x): x is OutstandingBill => x !== null && Math.abs(x.pendingAmount) > 0.001);

      // Normalize vouchers (Account)
      const vouchers: VoucherEntry[] = rawAccounts
        .map((r, idx) => {
          const partyCode = strCI(r, "Code", "CID");
          const amount = numCI(r, "Amount");
          const party = partyMap.get(partyCode.toUpperCase());
          return {
            voucherId: strCI(r, "Voucher", "ID") || `EDE-VCH-${idx + 1}`,
            billNo: strCI(r, "VCN", "Remark"),
            date: parseMargDate(getCI(r, "Date")) || "",
            bookType: strCI(r, "Book", "Type").toUpperCase(),
            partyCode,
            partyName: party?.name || partyCode,
            amount,
            debit: amount > 0 ? amount : 0,
            credit: amount < 0 ? Math.abs(amount) : 0,
            remark: strCI(r, "Remark"),
          } satisfies VoucherEntry;
        })
        .sort((a, b) => a.date.localeCompare(b.date));

      // Normalize bill headers (MDis)
      const headers: BillHeader[] = rawMDis.map((r) => {
        const partyCode = strCI(r, "CID", "Code");
        const party = partyMap.get(partyCode.toUpperCase());
        const rawType = strCI(r, "Type");
        const netAmount = numCI(r, "Final", "Amount");
        const cashAmount = numCI(r, "Cash");
        return {
          voucherId: strCI(r, "Voucher", "ID"),
          billNo: strCI(r, "VCN", "Billno"),
          date: parseMargDate(getCI(r, "Date")) || "",
          type: mapBillType(rawType),
          rawType,
          partyCode,
          partyName: party?.name || partyCode,
          netAmount,
          cashAmount,
          creditAmount: Math.max(0, Number((netAmount - cashAmount).toFixed(2))),
          area: strCI(r, "Area") || party?.area || "",
          route: strCI(r, "Rout", "Route") || party?.route || "",
          salesmanCode: strCI(r, "MR"),
          orderRef: strCI(r, "ORN"),
        };
      });

      // Normalize bill lines (Dis)
      const lines: BillLineItem[] = rawDis.map((r) => {
        const pid = strCI(r, "PID", "Code");
        const pro = proByPid.get(pid.toUpperCase()) || proByCode.get(pid.toUpperCase());
        const qty = numCI(r, "Qty");
        const rate = numCI(r, "Rate") || pro?.saleRate || 0;
        const discountPercent = numCI(r, "Discount");
        const rawAmount = numCI(r, "Amount");
        const taxableAmount = rawAmount || Number((qty * rate * (1 - discountPercent / 100)).toFixed(2));
        const gstPercent = numCI(r, "GST") || pro?.gstPercent || 0;
        const gstAmount = numCI(r, "GSTAmount") || Number(((taxableAmount * gstPercent) / 100).toFixed(2));
        return {
          voucherId: strCI(r, "Voucher", "ID"),
          billNo: strCI(r, "VCN", "Billno"),
          date: parseMargDate(getCI(r, "Date")) || "",
          type: mapBillType(strCI(r, "Type")),
          partyCode: strCI(r, "CID", "Code"),
          productCode: pro?.code || pid,
          productName: pro?.name || pid,
          hsnCode: pro?.hsnCode || strCI(r, "GCode6", "HSN"),
          batchNo: strCI(r, "Batch", "BatDet"),
          qty,
          freeQty: numCI(r, "Free"),
          mrp: numCI(r, "MRP") || pro?.mrp || 0,
          rate,
          discountPercent,
          taxableAmount,
          gstPercent,
          gstAmount,
          lineTotal: Number((taxableAmount + gstAmount).toFixed(2)),
        };
      });

      const snapshot: EdeSnapshot = {
        fetchedAt: Date.now(),
        products: Array.from(proByCode.values()),
        batches,
        groups,
        parties: Array.from(partyMap.values()),
        outstandings,
        vouchers,
        headers,
        lines,
      };
      this.cachedEde = snapshot;
      return snapshot;
    })();

    try {
      return await this.inFlightEde;
    } finally {
      this.inFlightEde = null;
    }
  }

  async getCompanyStatus(): Promise<CompanyInfo> {
    const ede = await this.fetchEdeSnapshot();
    const outstandings = await this.getOutstandings();
    return {
      mode: "cloud",
      companyName: this.cfg.companyCode,
      companyCode: this.cfg.companyCode,
      apiBaseUrl: this.cfg.baseUrl,
      writesEnabled: this.cfg.writesEnabled,
      availableEndpoints: [
        "MargMST2017",
        "MargEDE",
        "OutStandingData",
        "InventoryVoucherGet2017",
        "InsertOrderDetail",
      ],
      counts: {
        products: ede.products.length,
        batches: ede.batches.length,
        parties: ede.parties.length,
        outstandings: outstandings.length,
        vouchers: ede.vouchers.length,
      },
    };
  }

  async getProducts(): Promise<ProductItem[]> {
    const mst = await this.fetchMstProducts();
    if (mst.length > 0) return mst;
    const ede = await this.fetchEdeSnapshot();
    return ede.products;
  }

  async getBatchStock(productCode?: string): Promise<BatchStock[]> {
    const ede = await this.fetchEdeSnapshot();
    if (!productCode) return ede.batches;
    const want = productCode.trim().toUpperCase();
    return ede.batches.filter((b) => b.productCode.toUpperCase() === want);
  }

  async getAccountGroups(): Promise<AccountGroup[]> {
    const ede = await this.fetchEdeSnapshot();
    return ede.groups;
  }

  async getParties(): Promise<PartyLedger[]> {
    const ede = await this.fetchEdeSnapshot();
    return ede.parties;
  }

  async getOutstandings(): Promise<OutstandingBill[]> {
    const now = Date.now();
    if (this.cachedOutstandings && now - this.cachedOutstandings.fetchedAt < this.cfg.cacheTtlMs) {
      return this.cachedOutstandings.items;
    }
    if (this.inFlightOutstandings) return this.inFlightOutstandings;

    this.inFlightOutstandings = (async () => {
      const ede = await this.fetchEdeSnapshot();
      const partyMap = new Map(ede.parties.map((p) => [p.code.toUpperCase(), p]));
      const todayIso = new Date().toISOString().slice(0, 10);

      try {
        const payload = await this.postEndpoint("OutStandingData", {
          CompanyCode: this.cfg.companyCode,
          DateTime: "",
          SalemanID: this.cfg.salesmanId,
          UserType: this.cfg.userType,
          MargID: this.cfg.margId,
        });
        const { noRecord } = this.checkFailure(payload);
        if (!noRecord && isRecord(payload)) {
          const details = getCI(payload, "Details");
          const block = isRecord(details) ? details : payload;
          const rows = getCI(block, "Outstanding_N", "Outstanding_B");
          if (Array.isArray(rows) && rows.length > 0) {
            const items: OutstandingBill[] = [];
            for (const rawRow of rows) {
              if (!isRecord(rawRow)) continue;
              const del = strCI(rawRow, "Is_Deleted").toLowerCase();
              if (del === "1" || del === "true") continue;
              const partyCode = strCI(rawRow, "Code", "ORD");
              if (!partyCode) continue;
              const party = partyMap.get(partyCode.toUpperCase());
              const date = parseMargDate(getCI(rawRow, "Date")) || todayIso;
              const dueDays = numCI(rawRow, "Duedays", "Days") || party?.creditDays || 0;
              const ageDays = Math.max(0, diffDays(date, todayIso));
              const billAmount = numCI(rawRow, "Billval", "Final", "Amount");
              const pendingAmount = numCI(rawRow, "Amount", "Balance");
              if (Math.abs(pendingAmount) <= 0.001) continue;
              items.push({
                id: strCI(rawRow, "Rid", "ID") || `OS-${items.length + 1}`,
                partyCode,
                partyName: party?.name || partyCode,
                billNo: strCI(rawRow, "Billno", "VCN"),
                voucherId: strCI(rawRow, "Vouchar", "Voucher"),
                date,
                dueDays,
                overdueDays: Math.max(0, ageDays - dueDays),
                billAmount,
                pendingAmount,
                paidAmount: Math.max(0, Number((billAmount - pendingAmount).toFixed(2))),
                area: strCI(rawRow, "Area") || party?.area || "",
                route: party?.route || "",
                groupCode: party?.groupCode || "",
              });
            }
            this.cachedOutstandings = { fetchedAt: Date.now(), items };
            return items;
          }
        }
      } catch {
        // Fallback to MargEDE Outstanding snapshot
      }

      this.cachedOutstandings = { fetchedAt: Date.now(), items: ede.outstandings };
      return ede.outstandings;
    })();

    try {
      return await this.inFlightOutstandings;
    } finally {
      this.inFlightOutstandings = null;
    }
  }

  async getVouchers(opts?: {
    fromDate?: string;
    toDate?: string;
    partyCode?: string;
    type?: string;
  }): Promise<VoucherEntry[]> {
    const ede = await this.fetchEdeSnapshot();
    const pFilter = opts?.partyCode?.trim().toUpperCase();
    const tFilter = opts?.type?.trim().toUpperCase();

    return ede.vouchers.filter((v) => {
      if (opts?.fromDate && v.date && v.date < opts.fromDate) return false;
      if (opts?.toDate && v.date && v.date > opts.toDate) return false;
      if (pFilter && v.partyCode.toUpperCase() !== pFilter) return false;
      if (tFilter && v.bookType.toUpperCase() !== tFilter) return false;
      return true;
    });
  }

  async getBills(opts?: {
    fromDate?: string;
    toDate?: string;
    partyCode?: string;
    type?: string;
  }): Promise<{ headers: BillHeader[]; lines: BillLineItem[] }> {
    const ede = await this.fetchEdeSnapshot();
    const pFilter = opts?.partyCode?.trim().toUpperCase();
    const tFilter = opts?.type?.trim().toLowerCase();

    const headers = ede.headers.filter((h) => {
      if (opts?.fromDate && h.date && h.date < opts.fromDate) return false;
      if (opts?.toDate && h.date && h.date > opts.toDate) return false;
      if (pFilter && h.partyCode.toUpperCase() !== pFilter) return false;
      if (tFilter && h.type !== tFilter && h.rawType.toLowerCase() !== tFilter) return false;
      return true;
    });

    const lines = ede.lines.filter((l) => {
      if (opts?.fromDate && l.date && l.date < opts.fromDate) return false;
      if (opts?.toDate && l.date && l.date > opts.toDate) return false;
      if (pFilter && l.partyCode.toUpperCase() !== pFilter) return false;
      if (tFilter && l.type !== tFilter) return false;
      return true;
    });

    return { headers, lines };
  }

  async submitOrder(
    input: CreateOrderInput,
    validated: {
      party: PartyLedger | null;
      resolvedLines: Array<OrderLineInput & { product: ProductItem | null; estimatedLineAmount: number }>;
    }
  ): Promise<Omit<CreateOrderResult, "replayed">> {
    const productCodes = validated.resolvedLines.map((l) => l.productCode).join(",");
    const quantities = validated.resolvedLines.map((l) => String(l.quantity)).join(",");
    const frees = validated.resolvedLines.map((l) => String(l.freeQty ?? 0)).join(",");

    const requestBody = {
      OrderID: "",
      OrderNo: input.orderNo,
      CustomerID: input.partyCode,
      MargID: this.cfg.margId,
      Type: input.orderType || "S",
      Sid: this.cfg.salesmanId || "0",
      ProductCode: productCodes,
      Quantity: quantities,
      Free: frees,
      Lat: "",
      Lng: "",
      Address: validated.party?.address || "",
      GpsID: "0",
      UserType: "1",
      Points: "0.00",
      Discounts: String(input.discountPercent ?? 0),
      Transport: "",
      Delivery: "",
      Bankname: "",
      BankAdd1: "",
      BankAdd2: "",
      shipname: "",
      shipAdd1: "",
      shipAdd2: "",
      shipAdd3: "",
      paymentmode: input.paymentMode || "1",
      paymentmodeAmount: "0",
      payment_remarks: "",
      order_remarks: input.remarks || "",
      CustName: validated.party?.name || input.partyName || input.partyCode,
      CustMobile: validated.party?.mobile || input.partyMobile || "",
      CompanyCode: this.cfg.companyCode,
      OrderFrom: this.cfg.companyCode,
      IdempotencyKey: input.idempotencyKey,
    };

    const margResponse = await this.postEndpoint("InsertOrderDetail", requestBody);
    this.checkFailure(margResponse);

    const totalQuantity = validated.resolvedLines.reduce((acc, l) => acc + l.quantity, 0);
    const estimatedAmount = Number(
      validated.resolvedLines.reduce((acc, l) => acc + l.estimatedLineAmount, 0).toFixed(2)
    );

    return {
      status: "submitted",
      mode: "cloud",
      idempotencyKey: input.idempotencyKey,
      orderNo: input.orderNo,
      partyCode: input.partyCode,
      partyName: requestBody.CustName,
      lineCount: validated.resolvedLines.length,
      totalQuantity,
      estimatedAmount,
      margResponse,
      warnings: [],
    };
  }
}
