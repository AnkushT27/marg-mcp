import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { IdempotencyStore } from "./idempotency.js";
import { loadSkills, SkillDefinition } from "./skills.js";
import { CreateOrderResult, MargAdapter } from "./types.js";
import { VERSION } from "./version.js";

export interface CreateMargServerOptions {
  adapter: MargAdapter;
  allowWrites: boolean;
  idempotencyStore?: IdempotencyStore<Omit<CreateOrderResult, "replayed">>;
  skillsDir?: string;
}

function jsonResult(data: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(data, null, 2),
      },
    ],
  };
}

function errorResult(message: string) {
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: JSON.stringify({ error: message }, null, 2),
      },
    ],
  };
}

function daysBetween(fromIso: string, toIso: string): number {
  const a = Date.parse(fromIso + "T00:00:00Z");
  const b = Date.parse(toIso + "T00:00:00Z");
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return Math.floor((b - a) / 86_400_000);
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

export async function createMargServer(opts: CreateMargServerOptions): Promise<{
  server: McpServer;
  idempotencyStore: IdempotencyStore<Omit<CreateOrderResult, "replayed">>;
  skills: SkillDefinition[];
}> {
  const { adapter, allowWrites } = opts;
  const idempotencyStore =
    opts.idempotencyStore ?? new IdempotencyStore<Omit<CreateOrderResult, "replayed">>();

  const server = new McpServer({
    name: "marg-mcp",
    version: VERSION,
  });

  // 1. get_company_status
  server.tool(
    "get_company_status",
    "Get active Marg ERP connection mode (local DBF or cloud API), company info, write safety status, available tables/endpoints, and record counts.",
    {},
    async () => {
      try {
        const info = await adapter.getCompanyStatus();
        return jsonResult({
          ...info,
          idempotencyStats: idempotencyStore.getStats(),
        });
      } catch (e: unknown) {
        return errorResult(e instanceof Error ? e.message : String(e));
      }
    }
  );

  // 2. search_products
  server.tool(
    "search_products",
    "Search Marg ERP item master (PRO / MargMST2017) by name, code, manufacturer company, salt, category, barcode, or HSN. Returns MRP, sale rate, purchase rate, deal/free scheme, GST %, and current stock.",
    {
      query: z.string().optional().describe("Substring match against product name, code, salt, barcode, or company"),
      company: z.string().optional().describe("Filter by manufacturer/company name or code"),
      salt: z.string().optional().describe("Filter by salt/composition code"),
      hsn: z.string().optional().describe("Filter by HSN code"),
      in_stock_only: z.boolean().optional().describe("If true, only return items with currentStock > 0"),
      limit: z.number().int().min(1).max(200).optional().describe("Maximum rows to return (default 50)"),
    },
    async ({ query, company, salt, hsn, in_stock_only, limit }) => {
      try {
        const all = await adapter.getProducts();
        const q = query?.trim().toLowerCase();
        const comp = company?.trim().toLowerCase();
        const slt = salt?.trim().toLowerCase();
        const hsnF = hsn?.trim().toLowerCase();

        const filtered = all.filter((p) => {
          if (in_stock_only && p.currentStock <= 0) return false;
          if (comp && !p.company.toLowerCase().includes(comp)) return false;
          if (slt && !p.salt.toLowerCase().includes(slt)) return false;
          if (hsnF && !p.hsnCode.toLowerCase().includes(hsnF)) return false;
          if (q) {
            const hay = `${p.code} ${p.name} ${p.company} ${p.salt} ${p.barcode} ${p.hsnCode}`.toLowerCase();
            if (!hay.includes(q)) return false;
          }
          return true;
        });

        const maxRows = limit ?? 50;
        return jsonResult({
          totalMatched: filtered.length,
          returned: Math.min(filtered.length, maxRows),
          items: filtered.slice(0, maxRows),
        });
      } catch (e: unknown) {
        return errorResult(e instanceof Error ? e.message : String(e));
      }
    }
  );

  // 3. get_batch_stock
  server.tool(
    "get_batch_stock",
    "Get batch-wise stock (PROBAT / MargEDE Stock) including batch number, expiry date, available stock, breakage/expiry stock, MRP, purchase rate, and PTR/PTS sale rates.",
    {
      product_code: z.string().optional().describe("Exact product code to filter batches"),
      query: z.string().optional().describe("Substring match against product name, batch number, or company"),
      only_positive_stock: z.boolean().optional().describe("Default true; set false to include zero-stock batches"),
      limit: z.number().int().min(1).max(300).optional().describe("Max rows (default 100)"),
    },
    async ({ product_code, query, only_positive_stock, limit }) => {
      try {
        const batches = await adapter.getBatchStock(product_code);
        const onlyPos = only_positive_stock ?? true;
        const q = query?.trim().toLowerCase();

        const filtered = batches.filter((b) => {
          if (onlyPos && b.stockQty <= 0 && b.breakageQty <= 0) return false;
          if (q) {
            const hay = `${b.productCode} ${b.productName} ${b.batchNo} ${b.company}`.toLowerCase();
            if (!hay.includes(q)) return false;
          }
          return true;
        });

        filtered.sort((a, b) => (a.expiryDate || "9999-12-31").localeCompare(b.expiryDate || "9999-12-31"));
        const maxRows = limit ?? 100;
        const totalStockQty = round2(filtered.reduce((acc, b) => acc + b.stockQty, 0));
        const totalCostValue = round2(filtered.reduce((acc, b) => acc + b.stockQty * b.purchaseRate, 0));

        return jsonResult({
          totalMatched: filtered.length,
          returned: Math.min(filtered.length, maxRows),
          totalStockQty,
          totalCostValue,
          batches: filtered.slice(0, maxRows),
        });
      } catch (e: unknown) {
        return errorResult(e instanceof Error ? e.message : String(e));
      }
    }
  );

  // 4. get_expiry_report
  server.tool(
    "get_expiry_report",
    "Audit expired and near-expiry batches across Marg ERP stock. Groups items into Expired, 0-30 days, 31-60 days, and 61-90+ days buckets with cost and MRP value at risk.",
    {
      days_ahead: z.number().int().min(1).max(365).optional().describe("Lookahead window in days (default 90)"),
      as_of_date: z.string().optional().describe("Reference date YYYY-MM-DD (default today)"),
      include_expired: z.boolean().optional().describe("Include already expired batches (default true)"),
      company: z.string().optional().describe("Filter by manufacturer/company name"),
      limit: z.number().int().min(1).max(300).optional().describe("Max rows to return (default 100)"),
    },
    async ({ days_ahead, as_of_date, include_expired, company, limit }) => {
      try {
        const refDate = as_of_date?.trim() || new Date().toISOString().slice(0, 10);
        const windowDays = days_ahead ?? 90;
        const incExp = include_expired ?? true;
        const compF = company?.trim().toLowerCase();

        const batches = await adapter.getBatchStock();
        const buckets = {
          expired: { count: 0, stockQty: 0, costValue: 0, mrpValue: 0 },
          days_0_30: { count: 0, stockQty: 0, costValue: 0, mrpValue: 0 },
          days_31_60: { count: 0, stockQty: 0, costValue: 0, mrpValue: 0 },
          days_61_plus: { count: 0, stockQty: 0, costValue: 0, mrpValue: 0 },
        };

        const rows: Array<{
          productCode: string;
          productName: string;
          company: string;
          batchNo: string;
          expiryDate: string;
          daysToExpiry: number;
          bucket: string;
          stockQty: number;
          breakageQty: number;
          purchaseRate: number;
          mrp: number;
          costValueAtRisk: number;
          mrpValueAtRisk: number;
          supplierCode: string;
        }> = [];

        for (const b of batches) {
          if (b.stockQty <= 0 && b.breakageQty <= 0) continue;
          if (!b.expiryDate) continue;
          if (compF && !b.company.toLowerCase().includes(compF)) continue;

          const daysToExpiry = daysBetween(refDate, b.expiryDate);
          if (daysToExpiry > windowDays) continue;
          if (daysToExpiry < 0 && !incExp) continue;

          const qtyAtRisk = b.stockQty;
          const costVal = round2(qtyAtRisk * b.purchaseRate);
          const mrpVal = round2(qtyAtRisk * b.mrp);

          let bucketName: keyof typeof buckets;
          if (daysToExpiry < 0) bucketName = "expired";
          else if (daysToExpiry <= 30) bucketName = "days_0_30";
          else if (daysToExpiry <= 60) bucketName = "days_31_60";
          else bucketName = "days_61_plus";

          const bkt = buckets[bucketName];
          bkt.count++;
          bkt.stockQty = round2(bkt.stockQty + qtyAtRisk);
          bkt.costValue = round2(bkt.costValue + costVal);
          bkt.mrpValue = round2(bkt.mrpValue + mrpVal);

          rows.push({
            productCode: b.productCode,
            productName: b.productName,
            company: b.company,
            batchNo: b.batchNo,
            expiryDate: b.expiryDate,
            daysToExpiry,
            bucket: bucketName,
            stockQty: b.stockQty,
            breakageQty: b.breakageQty,
            purchaseRate: b.purchaseRate,
            mrp: b.mrp,
            costValueAtRisk: costVal,
            mrpValueAtRisk: mrpVal,
            supplierCode: b.supplierCode,
          });
        }

        rows.sort((a, b) => a.daysToExpiry - b.daysToExpiry);
        const maxRows = limit ?? 100;
        const totalCostValueAtRisk = round2(rows.reduce((s, r) => s + r.costValueAtRisk, 0));
        const totalMrpValueAtRisk = round2(rows.reduce((s, r) => s + r.mrpValueAtRisk, 0));

        return jsonResult({
          asOfDate: refDate,
          daysAhead: windowDays,
          totalBatchesAtRisk: rows.length,
          totalCostValueAtRisk,
          totalMrpValueAtRisk,
          buckets,
          batches: rows.slice(0, maxRows),
        });
      } catch (e: unknown) {
        return errorResult(e instanceof Error ? e.message : String(e));
      }
    }
  );

  // 5. get_low_stock_reorder
  server.tool(
    "get_low_stock_reorder",
    "Find zero-stock and low-stock items for distributor/chemist replenishment, enriched with recent sales volume and manufacturer grouping.",
    {
      threshold: z.number().min(0).optional().describe("Maximum stock quantity to flag as low stock (default 20)"),
      include_zero_stock: z.boolean().optional().describe("Include zero-stock items (default true)"),
      company: z.string().optional().describe("Filter by manufacturer/company name"),
      limit: z.number().int().min(1).max(200).optional().describe("Max rows (default 50)"),
    },
    async ({ threshold, include_zero_stock, company, limit }) => {
      try {
        const thresh = threshold ?? 20;
        const incZero = include_zero_stock ?? true;
        const compF = company?.trim().toLowerCase();

        const [products, bills] = await Promise.all([
          adapter.getProducts(),
          adapter.getBills({ type: "sale" }),
        ]);

        const soldQtyByCode = new Map<string, number>();
        for (const line of bills.lines) {
          const k = line.productCode.toUpperCase();
          soldQtyByCode.set(k, (soldQtyByCode.get(k) || 0) + line.qty);
        }

        const flagged = products
          .filter((p) => {
            if (p.currentStock > thresh) return false;
            if (!incZero && p.currentStock <= 0) return false;
            if (compF && !p.company.toLowerCase().includes(compF)) return false;
            return true;
          })
          .map((p) => {
            const recentSoldQty = round2(soldQtyByCode.get(p.code.toUpperCase()) || 0);
            const targetStock = Math.max(thresh * 2, Math.ceil(recentSoldQty * 1.5));
            const suggestedReorderQty = Math.max(0, Math.ceil(targetStock - p.currentStock));
            return {
              code: p.code,
              name: p.name,
              company: p.company,
              currentStock: p.currentStock,
              recentSoldQty,
              suggestedReorderQty,
              purchaseRate: p.purchaseRate,
              estimatedReorderCost: round2(suggestedReorderQty * p.purchaseRate),
              dealScheme: p.dealQty > 0 ? `${p.dealQty}+${p.freeQty}` : "None",
            };
          })
          .sort((a, b) => a.currentStock - b.currentStock || b.recentSoldQty - a.recentSoldQty);

        const byCompany: Record<string, { items: number; estimatedCost: number }> = {};
        for (const item of flagged) {
          const c = item.company || "UNASSIGNED";
          if (!byCompany[c]) byCompany[c] = { items: 0, estimatedCost: 0 };
          byCompany[c].items++;
          byCompany[c].estimatedCost = round2(byCompany[c].estimatedCost + item.estimatedReorderCost);
        }

        const maxRows = limit ?? 50;
        return jsonResult({
          threshold: thresh,
          totalFlagged: flagged.length,
          totalEstimatedReorderCost: round2(flagged.reduce((s, x) => s + x.estimatedReorderCost, 0)),
          byCompany,
          items: flagged.slice(0, maxRows),
        });
      } catch (e: unknown) {
        return errorResult(e instanceof Error ? e.message : String(e));
      }
    }
  );

  // 6. search_parties
  server.tool(
    "search_parties",
    "Search Marg ERP party ledgers (chemists, retailers, stockists, suppliers) by name, code, area, route, GSTIN, mobile, or party type.",
    {
      query: z.string().optional().describe("Substring match on name, code, GSTIN, mobile, or area"),
      party_type: z.enum(["customer", "supplier", "other"]).optional().describe("Filter by customer/supplier/other"),
      area: z.string().optional().describe("Filter by area/city"),
      route: z.string().optional().describe("Filter by delivery route"),
      limit: z.number().int().min(1).max(200).optional().describe("Max rows (default 50)"),
    },
    async ({ query, party_type, area, route, limit }) => {
      try {
        const parties = await adapter.getParties();
        const q = query?.trim().toLowerCase();
        const aF = area?.trim().toLowerCase();
        const rF = route?.trim().toLowerCase();

        const filtered = parties.filter((p) => {
          if (party_type && p.partyType !== party_type) return false;
          if (aF && !p.area.toLowerCase().includes(aF)) return false;
          if (rF && !p.route.toLowerCase().includes(rF)) return false;
          if (q) {
            const hay = `${p.code} ${p.name} ${p.gstin} ${p.mobile} ${p.area} ${p.route}`.toLowerCase();
            if (!hay.includes(q)) return false;
          }
          return true;
        });

        const maxRows = limit ?? 50;
        return jsonResult({
          totalMatched: filtered.length,
          returned: Math.min(filtered.length, maxRows),
          parties: filtered.slice(0, maxRows),
        });
      } catch (e: unknown) {
        return errorResult(e instanceof Error ? e.message : String(e));
      }
    }
  );

  // 7. get_party_outstandings
  server.tool(
    "get_party_outstandings",
    "Get bill-wise party outstandings (PENDINGS / OutStandingData) with aging buckets (0-30, 31-60, 61-90, 90+ days), overdue filters, and party/area/route summaries.",
    {
      party_code: z.string().optional().describe("Filter by exact party code"),
      area: z.string().optional().describe("Filter by area"),
      route: z.string().optional().describe("Filter by route"),
      min_overdue_days: z.number().int().min(0).optional().describe("Only include bills overdue by at least N days"),
      as_of_date: z.string().optional().describe("Reference date YYYY-MM-DD for aging calculation (default today)"),
      limit: z.number().int().min(1).max(300).optional().describe("Max bills to return (default 100)"),
    },
    async ({ party_code, area, route, min_overdue_days, as_of_date, limit }) => {
      try {
        const refDate = as_of_date?.trim() || new Date().toISOString().slice(0, 10);
        const all = await adapter.getOutstandings();
        const pF = party_code?.trim().toUpperCase();
        const aF = area?.trim().toLowerCase();
        const rF = route?.trim().toLowerCase();
        const minOverdue = min_overdue_days ?? 0;

        const agingBuckets = {
          days_0_30: { count: 0, amount: 0 },
          days_31_60: { count: 0, amount: 0 },
          days_61_90: { count: 0, amount: 0 },
          days_90_plus: { count: 0, amount: 0 },
        };

        const partyTotals = new Map<string, { partyCode: string; partyName: string; area: string; route: string; billCount: number; pendingAmount: number; maxOverdueDays: number }>();

        const enriched = all
          .map((b) => {
            const ageDays = Math.max(0, daysBetween(b.date, refDate));
            const overdueDays = Math.max(0, ageDays - b.dueDays);
            return { ...b, ageDays, overdueDays };
          })
          .filter((b) => {
            if (pF && b.partyCode.toUpperCase() !== pF) return false;
            if (aF && !b.area.toLowerCase().includes(aF)) return false;
            if (rF && !b.route.toLowerCase().includes(rF)) return false;
            if (b.overdueDays < minOverdue) return false;
            return true;
          })
          .sort((a, b) => b.overdueDays - a.overdueDays || b.pendingAmount - a.pendingAmount);

        for (const b of enriched) {
          if (b.ageDays <= 30) {
            agingBuckets.days_0_30.count++;
            agingBuckets.days_0_30.amount = round2(agingBuckets.days_0_30.amount + b.pendingAmount);
          } else if (b.ageDays <= 60) {
            agingBuckets.days_31_60.count++;
            agingBuckets.days_31_60.amount = round2(agingBuckets.days_31_60.amount + b.pendingAmount);
          } else if (b.ageDays <= 90) {
            agingBuckets.days_61_90.count++;
            agingBuckets.days_61_90.amount = round2(agingBuckets.days_61_90.amount + b.pendingAmount);
          } else {
            agingBuckets.days_90_plus.count++;
            agingBuckets.days_90_plus.amount = round2(agingBuckets.days_90_plus.amount + b.pendingAmount);
          }

          const pk = b.partyCode.toUpperCase();
          const pt = partyTotals.get(pk) ?? {
            partyCode: b.partyCode,
            partyName: b.partyName,
            area: b.area,
            route: b.route,
            billCount: 0,
            pendingAmount: 0,
            maxOverdueDays: 0,
          };
          pt.billCount++;
          pt.pendingAmount = round2(pt.pendingAmount + b.pendingAmount);
          pt.maxOverdueDays = Math.max(pt.maxOverdueDays, b.overdueDays);
          partyTotals.set(pk, pt);
        }

        const totalPendingAmount = round2(enriched.reduce((s, b) => s + b.pendingAmount, 0));
        const maxRows = limit ?? 100;

        return jsonResult({
          asOfDate: refDate,
          totalBills: enriched.length,
          totalPendingAmount,
          agingBuckets,
          partySummary: Array.from(partyTotals.values()).sort((a, b) => b.pendingAmount - a.pendingAmount),
          bills: enriched.slice(0, maxRows),
        });
      } catch (e: unknown) {
        return errorResult(e instanceof Error ? e.message : String(e));
      }
    }
  );

  // 8. get_party_ledger
  server.tool(
    "get_party_ledger",
    "Get a detailed party account statement (GLEDGER / MargEDE Account) with opening balance, voucher entries, running balance, and pending bills cross-check for ledger reconciliation.",
    {
      party_code: z.string().describe("Party code (e.g. #368 or CH001)"),
      from_date: z.string().optional().describe("Start date YYYY-MM-DD"),
      to_date: z.string().optional().describe("End date YYYY-MM-DD"),
    },
    async ({ party_code, from_date, to_date }) => {
      try {
        const [parties, vouchers, outstandings] = await Promise.all([
          adapter.getParties(),
          adapter.getVouchers({ partyCode: party_code, fromDate: from_date, toDate: to_date }),
          adapter.getOutstandings(),
        ]);

        const party = parties.find((p) => p.code.toUpperCase() === party_code.trim().toUpperCase()) ?? null;
        const partyOutstandings = outstandings.filter(
          (o) => o.partyCode.toUpperCase() === party_code.trim().toUpperCase()
        );

        let running = party?.openingBalance ?? 0;
        const entries = vouchers.map((v) => {
          running = round2(running + v.debit - v.credit);
          return { ...v, runningBalance: running };
        });

        const totalDebit = round2(vouchers.reduce((s, v) => s + v.debit, 0));
        const totalCredit = round2(vouchers.reduce((s, v) => s + v.credit, 0));
        const pendingBillsTotal = round2(partyOutstandings.reduce((s, o) => s + o.pendingAmount, 0));
        const ledgerClosingBalance = running;
        const reconciliationDiff = round2(ledgerClosingBalance - pendingBillsTotal);

        return jsonResult({
          partyCode: party_code,
          party,
          openingBalance: party?.openingBalance ?? 0,
          totalDebit,
          totalCredit,
          ledgerClosingBalance,
          pendingBillsCount: partyOutstandings.length,
          pendingBillsTotal,
          reconciliationDiff,
          entries,
          pendingBills: partyOutstandings,
        });
      } catch (e: unknown) {
        return errorResult(e instanceof Error ? e.message : String(e));
      }
    }
  );

  // 9. get_sales_summary
  server.tool(
    "get_sales_summary",
    "Get daily or period Sales and Purchase MIS summary (MDIS + DIS / MargEDE): total bills, net value, cash vs credit split, top products, top chemists/parties, and daily trend.",
    {
      from_date: z.string().optional().describe("Start date YYYY-MM-DD"),
      to_date: z.string().optional().describe("End date YYYY-MM-DD"),
      type: z.enum(["sale", "purchase", "all"]).optional().describe("Bill type (default sale)"),
      top_n: z.number().int().min(1).max(50).optional().describe("Number of top products and parties (default 10)"),
    },
    async ({ from_date, to_date, type, top_n }) => {
      try {
        const billType = type === "all" ? undefined : (type ?? "sale");
        const { headers, lines } = await adapter.getBills({
          fromDate: from_date,
          toDate: to_date,
          type: billType,
        });

        const totalBills = headers.length;
        const totalNetAmount = round2(headers.reduce((s, h) => s + h.netAmount, 0));
        const totalCashAmount = round2(headers.reduce((s, h) => s + h.cashAmount, 0));
        const totalCreditAmount = round2(headers.reduce((s, h) => s + h.creditAmount, 0));
        const totalTaxable = round2(lines.reduce((s, l) => s + l.taxableAmount, 0));
        const totalGst = round2(lines.reduce((s, l) => s + l.gstAmount, 0));

        const dailyMap = new Map<string, { date: string; bills: number; netAmount: number; cashAmount: number; creditAmount: number }>();
        const partyMap = new Map<string, { partyCode: string; partyName: string; bills: number; netAmount: number }>();
        for (const h of headers) {
          const d = h.date || "UNKNOWN";
          const dm = dailyMap.get(d) ?? { date: d, bills: 0, netAmount: 0, cashAmount: 0, creditAmount: 0 };
          dm.bills++;
          dm.netAmount = round2(dm.netAmount + h.netAmount);
          dm.cashAmount = round2(dm.cashAmount + h.cashAmount);
          dm.creditAmount = round2(dm.creditAmount + h.creditAmount);
          dailyMap.set(d, dm);

          const pk = h.partyCode.toUpperCase();
          const pm = partyMap.get(pk) ?? { partyCode: h.partyCode, partyName: h.partyName, bills: 0, netAmount: 0 };
          pm.bills++;
          pm.netAmount = round2(pm.netAmount + h.netAmount);
          partyMap.set(pk, pm);
        }

        const productMap = new Map<string, { productCode: string; productName: string; qty: number; freeQty: number; taxableAmount: number; lineTotal: number }>();
        for (const l of lines) {
          const pk = l.productCode.toUpperCase();
          const pm = productMap.get(pk) ?? {
            productCode: l.productCode,
            productName: l.productName,
            qty: 0,
            freeQty: 0,
            taxableAmount: 0,
            lineTotal: 0,
          };
          pm.qty = round2(pm.qty + l.qty);
          pm.freeQty = round2(pm.freeQty + l.freeQty);
          pm.taxableAmount = round2(pm.taxableAmount + l.taxableAmount);
          pm.lineTotal = round2(pm.lineTotal + l.lineTotal);
          productMap.set(pk, pm);
        }

        const nTop = top_n ?? 10;
        return jsonResult({
          period: { fromDate: from_date ?? null, toDate: to_date ?? null, type: billType ?? "all" },
          totals: {
            totalBills,
            totalNetAmount,
            totalCashAmount,
            totalCreditAmount,
            totalTaxable,
            totalGst,
            averageBillValue: totalBills > 0 ? round2(totalNetAmount / totalBills) : 0,
          },
          dailyBreakdown: Array.from(dailyMap.values()).sort((a, b) => a.date.localeCompare(b.date)),
          topProducts: Array.from(productMap.values())
            .sort((a, b) => b.lineTotal - a.lineTotal)
            .slice(0, nTop),
          topParties: Array.from(partyMap.values())
            .sort((a, b) => b.netAmount - a.netAmount)
            .slice(0, nTop),
        });
      } catch (e: unknown) {
        return errorResult(e instanceof Error ? e.message : String(e));
      }
    }
  );

  // 10. get_gst_summary
  server.tool(
    "get_gst_summary",
    "Compute GST tax summary by GST rate slab (0%, 5%, 12%, 18%, 28%) and HSN code from Marg ERP bill items, with CGST/SGST split for GSTR-1 / GSTR-3B checks.",
    {
      from_date: z.string().optional().describe("Start date YYYY-MM-DD"),
      to_date: z.string().optional().describe("End date YYYY-MM-DD"),
      type: z.enum(["sale", "purchase"]).optional().describe("sale (GSTR-1) or purchase (ITC), default sale"),
    },
    async ({ from_date, to_date, type }) => {
      try {
        const billType = type ?? "sale";
        const [{ headers, lines }, parties] = await Promise.all([
          adapter.getBills({ fromDate: from_date, toDate: to_date, type: billType }),
          adapter.getParties(),
        ]);

        const partyMap = new Map(parties.map((p) => [p.code.toUpperCase(), p]));
        const slabMap = new Map<number, { gstPercent: number; lineCount: number; taxableAmount: number; cgst: number; sgst: number; totalGst: number; grossAmount: number }>();
        const hsnMap = new Map<string, { hsnCode: string; gstPercent: number; qty: number; taxableAmount: number; totalGst: number }>();

        for (const l of lines) {
          const slab = slabMap.get(l.gstPercent) ?? {
            gstPercent: l.gstPercent,
            lineCount: 0,
            taxableAmount: 0,
            cgst: 0,
            sgst: 0,
            totalGst: 0,
            grossAmount: 0,
          };
          slab.lineCount++;
          slab.taxableAmount = round2(slab.taxableAmount + l.taxableAmount);
          slab.totalGst = round2(slab.totalGst + l.gstAmount);
          slab.cgst = round2(slab.totalGst / 2);
          slab.sgst = round2(slab.totalGst - slab.cgst);
          slab.grossAmount = round2(slab.grossAmount + l.lineTotal);
          slabMap.set(l.gstPercent, slab);

          const hsnKey = `${l.hsnCode || "MISSING_HSN"}|${l.gstPercent}`;
          const hsn = hsnMap.get(hsnKey) ?? {
            hsnCode: l.hsnCode || "MISSING_HSN",
            gstPercent: l.gstPercent,
            qty: 0,
            taxableAmount: 0,
            totalGst: 0,
          };
          hsn.qty = round2(hsn.qty + l.qty);
          hsn.taxableAmount = round2(hsn.taxableAmount + l.taxableAmount);
          hsn.totalGst = round2(hsn.totalGst + l.gstAmount);
          hsnMap.set(hsnKey, hsn);
        }

        // B2B vs B2C check based on party GSTIN
        let b2bBills = 0;
        let b2cBills = 0;
        const missingGstinParties = new Set<string>();
        for (const h of headers) {
          const p = partyMap.get(h.partyCode.toUpperCase());
          if (p?.gstin && p.gstin.length >= 15) {
            b2bBills++;
          } else {
            b2cBills++;
            missingGstinParties.add(`${h.partyCode} (${h.partyName})`);
          }
        }

        const totalTaxable = round2(lines.reduce((s, l) => s + l.taxableAmount, 0));
        const totalGst = round2(lines.reduce((s, l) => s + l.gstAmount, 0));

        return jsonResult({
          period: { fromDate: from_date ?? null, toDate: to_date ?? null, type: billType },
          invoiceCounts: { total: headers.length, b2bWithGstin: b2bBills, b2cOrMissingGstin: b2cBills },
          totals: {
            taxableAmount: totalTaxable,
            cgst: round2(totalGst / 2),
            sgst: round2(totalGst - round2(totalGst / 2)),
            totalGst,
            grossAmount: round2(totalTaxable + totalGst),
          },
          byGstSlab: Array.from(slabMap.values()).sort((a, b) => a.gstPercent - b.gstPercent),
          byHsn: Array.from(hsnMap.values()).sort((a, b) => b.taxableAmount - a.taxableAmount),
          partiesWithoutGstin: Array.from(missingGstinParties).slice(0, 25),
        });
      } catch (e: unknown) {
        return errorResult(e instanceof Error ? e.message : String(e));
      }
    }
  );

  // 11. get_vouchers
  server.tool(
    "get_vouchers",
    "List accounting vouchers (GLEDGER) and inventory bills (MDIS) filtered by date range, party code, or voucher/book type.",
    {
      from_date: z.string().optional().describe("Start date YYYY-MM-DD"),
      to_date: z.string().optional().describe("End date YYYY-MM-DD"),
      party_code: z.string().optional().describe("Filter by party code"),
      type: z.string().optional().describe("Book or bill type (e.g. S, P, R, C, sale, purchase)"),
      limit: z.number().int().min(1).max(300).optional().describe("Max rows (default 100)"),
    },
    async ({ from_date, to_date, party_code, type, limit }) => {
      try {
        const [vouchers, bills] = await Promise.all([
          adapter.getVouchers({ fromDate: from_date, toDate: to_date, partyCode: party_code, type }),
          adapter.getBills({ fromDate: from_date, toDate: to_date, partyCode: party_code, type }),
        ]);

        const maxRows = limit ?? 100;
        return jsonResult({
          voucherCount: vouchers.length,
          billHeaderCount: bills.headers.length,
          vouchers: vouchers.slice(0, maxRows),
          bills: bills.headers.slice(0, maxRows),
        });
      } catch (e: unknown) {
        return errorResult(e instanceof Error ? e.message : String(e));
      }
    }
  );

  // 12. create_order (Opt-in write tool with preview + idempotency)
  server.tool(
    "create_order",
    "Create a sales or purchase order in Marg ERP (InsertOrderDetail in Cloud mode, or validated staged order file in Local DBF mode). Blocked unless MARG_ALLOW_WRITES=true. Supports preview=true dry-run and requires idempotency_key to prevent duplicate submissions.",
    {
      idempotency_key: z.string().min(4).max(128).describe("Unique key for idempotent deduplication across retries and concurrent calls"),
      order_no: z.string().min(1).max(64).describe("Order reference number"),
      party_code: z.string().min(1).describe("Customer/chemist or supplier party code"),
      party_name: z.string().optional().describe("Optional party name override"),
      party_mobile: z.string().optional().describe("Optional party mobile"),
      order_type: z.enum(["S", "P"]).optional().describe("S = Sales order (default), P = Purchase order"),
      lines: z
        .array(
          z.object({
            product_code: z.string().min(1),
            quantity: z.number().positive(),
            free_qty: z.number().min(0).optional(),
          })
        )
        .min(1)
        .describe("Order line items"),
      discount_percent: z.number().min(0).max(100).optional().describe("Header discount percentage"),
      payment_mode: z.string().optional().describe("Marg payment mode code (default 1)"),
      remarks: z.string().optional().describe("Order remarks"),
      preview: z.boolean().optional().describe("If true, validate and estimate totals without submitting or writing anything"),
    },
    async (args) => {
      try {
        if (!args.preview && !allowWrites) {
          return errorResult(
            "Writes are disabled (MARG_ALLOW_WRITES=false). Re-run with preview=true to validate, or set MARG_ALLOW_WRITES=true to enable order submission."
          );
        }

        const [parties, products] = await Promise.all([
          adapter.getParties(),
          adapter.getProducts(),
        ]);

        const party =
          parties.find((p) => p.code.toUpperCase() === args.party_code.trim().toUpperCase()) ?? null;
        const proMap = new Map(products.map((p) => [p.code.toUpperCase(), p]));

        const warnings: string[] = [];
        if (!party) {
          warnings.push(`Party code "${args.party_code}" was not found in party master.`);
        }

        const discFactor = 1 - (args.discount_percent ?? 0) / 100;
        const resolvedLines = args.lines.map((l) => {
          const product = proMap.get(l.product_code.trim().toUpperCase()) ?? null;
          if (!product) {
            warnings.push(`Product code "${l.product_code}" was not found in product master.`);
          } else if (product.currentStock < l.quantity) {
            warnings.push(
              `Low stock for ${product.code} (${product.name}): requested ${l.quantity}, available ${product.currentStock}.`
            );
          }
          const rate = product?.saleRate ?? 0;
          const estimatedLineAmount = round2(l.quantity * rate * discFactor);
          return {
            productCode: l.product_code,
            quantity: l.quantity,
            freeQty: l.free_qty ?? 0,
            product,
            estimatedLineAmount,
          };
        });

        const totalQuantity = round2(resolvedLines.reduce((s, l) => s + l.quantity, 0));
        const estimatedAmount = round2(resolvedLines.reduce((s, l) => s + l.estimatedLineAmount, 0));

        if (args.preview) {
          const previewResult: CreateOrderResult = {
            status: "preview",
            mode: adapter.mode,
            idempotencyKey: args.idempotency_key,
            replayed: false,
            orderNo: args.order_no,
            partyCode: args.party_code,
            partyName: party?.name || args.party_name || args.party_code,
            lineCount: resolvedLines.length,
            totalQuantity,
            estimatedAmount,
            warnings,
          };
          return jsonResult(previewResult);
        }

        const orderInput = {
          idempotencyKey: args.idempotency_key,
          orderNo: args.order_no,
          partyCode: args.party_code,
          partyName: args.party_name,
          partyMobile: args.party_mobile,
          orderType: args.order_type ?? ("S" as const),
          lines: args.lines.map((l) => ({
            productCode: l.product_code,
            quantity: l.quantity,
            freeQty: l.free_qty ?? 0,
          })),
          discountPercent: args.discount_percent ?? 0,
          paymentMode: args.payment_mode ?? "1",
          remarks: args.remarks ?? "",
          preview: false,
        };

        const fingerprintPayload = {
          orderNo: orderInput.orderNo,
          partyCode: orderInput.partyCode.toUpperCase(),
          orderType: orderInput.orderType,
          lines: orderInput.lines,
          discountPercent: orderInput.discountPercent,
          paymentMode: orderInput.paymentMode,
          remarks: orderInput.remarks,
        };

        const { result, replayed } = await idempotencyStore.execute(
          args.idempotency_key,
          fingerprintPayload,
          async () => {
            const submitted = await adapter.submitOrder(orderInput, { party, resolvedLines });
            return {
              ...submitted,
              warnings: [...warnings, ...submitted.warnings],
            };
          }
        );

        const finalResult: CreateOrderResult = {
          ...result,
          replayed,
        };
        return jsonResult(finalResult);
      } catch (e: unknown) {
        return errorResult(e instanceof Error ? e.message : String(e));
      }
    }
  );

  // Load and register skillified Marg ERP workflows as MCP Prompts
  const skills = await loadSkills(opts.skillsDir);
  for (const skill of skills) {
    server.prompt(
      skill.promptName,
      skill.description,
      {
        context: z.string().optional().describe("Optional focus such as party code, date range, manufacturer, or days ahead"),
      },
      async ({ context }) => {
        const extra = context?.trim() ? `\n\nUser focus: ${context.trim()}` : "";
        return {
          messages: [
            {
              role: "user" as const,
              content: {
                type: "text" as const,
                text: `${skill.body}${extra}`,
              },
            },
          ],
        };
      }
    );
  }

  return { server, idempotencyStore, skills };
}
