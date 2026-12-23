import { createServer, IncomingMessage, Server, ServerResponse } from "node:http";
import { encryptMargPayload } from "../../src/crypto/marg-cipher.js";

export interface MockMargCloudMetrics {
  totalRequests: number;
  byEndpoint: Record<string, number>;
  activeRequests: number;
  maxActiveRequests: number;
  insertedOrders: Array<Record<string, unknown>>;
}

export interface MockMargCloudHandle {
  url: string;
  key: string;
  companyCode: string;
  margId: string;
  metrics: MockMargCloudMetrics;
  setSimulatedError(endpoint: string | null, message?: string): void;
  close(): Promise<void>;
}

export async function startMockMargCloudServer(opts?: {
  latencyMs?: number;
  key?: string;
}): Promise<MockMargCloudHandle> {
  const key = opts?.key ?? "MARG128TESTKEY01";
  const companyCode = "MEDLIFECLOUD";
  const margId = "8835";
  const latencyMs = opts?.latencyMs ?? 0;

  let errorEndpoint: string | null = null;
  let errorMessage = "Full sync limit exceeded.";

  const metrics: MockMargCloudMetrics = {
    totalRequests: 0,
    byEndpoint: {},
    activeRequests: 0,
    maxActiveRequests: 0,
    insertedOrders: [],
  };

  function readBody(req: IncomingMessage): Promise<string> {
    return new Promise((resolve, reject) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(Buffer.from(c)));
      req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
      req.on("error", reject);
    });
  }

  const server: Server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    metrics.totalRequests++;
    metrics.activeRequests++;
    if (metrics.activeRequests > metrics.maxActiveRequests) {
      metrics.maxActiveRequests = metrics.activeRequests;
    }

    try {
      const endpoint = (req.url || "").replace(/^\/+/, "").split("?")[0];
      metrics.byEndpoint[endpoint] = (metrics.byEndpoint[endpoint] || 0) + 1;

      const rawBody = await readBody(req);
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(rawBody || "{}");
      } catch {
        // ignore
      }

      if (latencyMs > 0) {
        await new Promise((r) => setTimeout(r, latencyMs));
      }

      if (errorEndpoint && endpoint === errorEndpoint) {
        const errCipher = encryptMargPayload(
          { Status: "Failure", Message: errorMessage },
          key,
          { plainError: true }
        );
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(errCipher));
        return;
      }

      if (endpoint === "MargMST2017") {
        const idx = Number(body.index ?? 0);
        const since = String(body.Datetime ?? "").trim();

        if (since) {
          // Incremental sync returns No Record Found as plain DEFLATE
          const noRec = encryptMargPayload(
            { Status: "Failure", Message: "No Record Found", DateTime: "2026-12-23 18:30:00" },
            key,
            { plainError: true }
          );
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(noRec));
          return;
        }

        if (idx === 0) {
          const page0 = {
            Details: {
              Pro_N: [
                {
                  Rid: 1,
                  Code: "P1001",
                  Name: "AZITHRAL 500MG TAB 5S",
                  Company: "Cipla Ltd",
                  CatCode: "TAB",
                  Salt: "AZITHROMYCIN",
                  Gcode6: "30049099",
                  Unit: "STR",
                  Conversion: "1X5",
                  ENCODE: "8901234500011",
                  MRP: "132.50",
                  Rate: "98.00",
                  PRate: "84.50",
                  GST: "12",
                  Deal: "10",
                  Free: "1",
                  Stock: "100",
                  CurBatch: "AZ2601",
                  Exp: "15/01/2027",
                  Is_Deleted: "0",
                },
                {
                  Rid: 2,
                  Code: "P1002",
                  Name: "PAN 40MG TAB 15S",
                  Company: "Sun Pharma",
                  CatCode: "TAB",
                  Salt: "PANTOPRAZOLE",
                  Gcode6: "30049099",
                  Unit: "STR",
                  Conversion: "1X15",
                  ENCODE: "8901234500028",
                  MRP: "165.00",
                  Rate: "122.00",
                  PRate: "105.00",
                  GST: "12",
                  Deal: "10",
                  Free: "2",
                  Stock: "8",
                  CurBatch: "PN2512",
                  Exp: "10/12/2026",
                  Is_Deleted: "0",
                },
              ],
              DataStatus: "Pending",
              Index: 1,
              DateTime: "2026-12-23 18:00:5",
            },
          };
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(encryptMargPayload(page0, key)));
          return;
        }

        // Page 1: adds P1003 + stock-only update pro_S for P1001 + deleted item P9999
        const page1 = {
          Details: {
            pro_U: [
              {
                Rid: 3,
                Code: "P1003",
                Name: "DOLO 650MG TAB 15S",
                Company: "Cadila Healthcare",
                CatCode: "TAB",
                Salt: "PARACETAMOL",
                Gcode6: "30039011",
                Unit: "STR",
                Conversion: "1X15",
                ENCODE: "8901234500035",
                MRP: "34.00",
                Rate: "24.50",
                PRate: "20.00",
                GST: "5",
                Deal: "0",
                Free: "0",
                Stock: "0",
                CurBatch: "DL2602",
                Exp: "28/02/2027",
                Is_deleted: "0",
              },
              {
                Rid: 99,
                Code: "P9999",
                Name: "DELETED CLOUD ITEM",
                Company: "Cipla Ltd",
                MRP: "50.00",
                Stock: "10",
                Is_Deleted: "1",
              },
            ],
            pro_S: [{ Code: "P1001", Stock: "120" }],
            DataStatus: "Completed",
            Index: 1,
            DateTime: "2026-12-23 18:00:5",
          },
        };
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(encryptMargPayload(page1, key)));
        return;
      }

      if (endpoint === "MargEDE") {
        const edePayload = {
          Details: {
            ACGroup: [
              { ID: 1, AID: "C6", Name: "SUNDRY DEBTORS CHEMISTS", Under: "A" },
              { ID: 2, AID: "S4", Name: "SUNDRY CREDITORS SUPPLIERS", Under: "L" },
            ],
            Party: [
              {
                Code: "CH001",
                Name: "APOLLO WELLNESS MEDICALS",
                GCode: "C6",
                Area: "NOIDA SEC 18",
                Rout: "R-NORTH",
                Mobile: "9811001122",
                GSTIN: "09AAACA1234A1Z5",
                Opening: 10000,
                Balance: 34500,
                CrDays: 21,
                CrLimit: 50000,
              },
              {
                Code: "CH002",
                Name: "SHREE GANESH CHEMIST",
                GCode: "C6",
                Area: "INDIRAPURAM",
                Rout: "R-EAST",
                Mobile: "9811003344",
                GSTIN: "",
                Opening: 0,
                Balance: 18200,
                CrDays: 15,
                CrLimit: 15000,
              },
            ],
            Product: [
              { PID: "P1001", Code: "P1001", Name: "AZITHRAL 500MG TAB 5S", GCode6: "30049099", GST: 12 },
              { PID: "P1002", Code: "P1002", Name: "PAN 40MG TAB 15S", GCode6: "30049099", GST: 12 },
              { PID: "P1003", Code: "P1003", Name: "DOLO 650MG TAB 15S", GCode6: "30039011", GST: 5 },
            ],
            Stock: [
              { PID: "P1002", Batch: "PN2512", Expiry: "2026-12-10", BatDate: "2025-01-10", Stock: 8, BrkStock: 2, MRP: 165, PRate: 105, RateA: 122, SupCode: "S201" },
              { PID: "P1001", Batch: "AZ2601", Expiry: "2027-01-15", BatDate: "2025-02-01", Stock: 40, BrkStock: 0, MRP: 132.5, PRate: 84.5, RateA: 98, SupCode: "S201" },
              { PID: "P1001", Batch: "AZ2806", Expiry: "2028-06-30", BatDate: "2026-07-01", Stock: 80, BrkStock: 0, MRP: 132.5, PRate: 84.5, RateA: 98, SupCode: "S201" },
            ],
            Account: [
              { Voucher: 2940, Date: "/Date(1793836800000)/", Code: "CH001", Amount: 25000, Book: "S", Remark: "INV-2026-075" },
              { Voucher: 2960, Date: "/Date(1795132800000)/", Code: "CH001", Amount: -15000, Book: "R", Remark: "RCPT-041" },
              { Voucher: 3001, Date: "/Date(1797033600000)/", Code: "CH001", Amount: 14500, Book: "S", Remark: "INV-2026-101" },
            ],
            MDis: [
              { Voucher: 3001, Type: "S", VCN: "INV-2026-101", Date: "2026-12-12", CID: "CH001", Final: 14500, Cash: 2000, Area: "NOIDA SEC 18", Rout: "R-NORTH", MR: "MR01" },
              { Voucher: 3002, Type: "S", VCN: "INV-2026-102", Date: "2026-12-18", CID: "CH002", Final: 5145, Cash: 5145, Area: "INDIRAPURAM", Rout: "R-EAST", MR: "MR02" },
            ],
            Dis: [
              { Voucher: 3001, Type: "S", VCN: "INV-2026-101", Date: "2026-12-12", CID: "CH001", PID: "P1001", Batch: "AZ2601", Qty: 100, Free: 10, MRP: 132.5, Rate: 98, Discount: 0, Amount: 9800, GST: 12, GSTAmount: 1176 },
              { Voucher: 3002, Type: "S", VCN: "INV-2026-102", Date: "2026-12-18", CID: "CH002", PID: "P1003", Batch: "DL2602", Qty: 200, Free: 0, MRP: 34, Rate: 24.5, Discount: 0, Amount: 4900, GST: 5, GSTAmount: 245 },
            ],
            Outstanding: [
              { ID: 1, ORD: "CH001", VCN: "INV-2026-101", Date: "2026-12-12", Days: 21, Final: 14500, Balance: 14500, Group: "C6", Voucher: 3001 },
            ],
            DataStatus: "Completed",
            Index: "0",
          },
        };
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(encryptMargPayload(edePayload, key)));
        return;
      }

      if (endpoint === "OutStandingData") {
        const osPayload = {
          Details: {
            Outstanding_N: [
              { Rid: 101, Code: "CH001", Billno: "INV-2026-101", Date: "2026-12-12", Duedays: 21, Vouchar: 3001, Billval: 14500, Amount: 14500, Area: "NOIDA SEC 18", Is_Deleted: false },
              { Rid: 102, Code: "CH001", Billno: "INV-2026-075", Date: "2026-11-05", Duedays: 21, Vouchar: 2940, Billval: 25000, Amount: 20000, Area: "NOIDA SEC 18", Is_Deleted: false },
              { Rid: 103, Code: "CH002", Billno: "INV-2026-021", Date: "2026-09-10", Duedays: 15, Vouchar: 2810, Billval: 18200, Amount: 18200, Area: "INDIRAPURAM", Is_Deleted: false },
            ],
            Status: "Success",
            Message: "Success",
          },
        };
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(encryptMargPayload(osPayload, key)));
        return;
      }

      if (endpoint === "InsertOrderDetail") {
        metrics.insertedOrders.push(body);
        const ack = {
          Status: "Success",
          Message: "Order inserted successfully",
          MargOrderId: `MARG-ORD-${metrics.insertedOrders.length}`,
          OrderNo: body.OrderNo,
        };
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(encryptMargPayload(ack, key)));
        return;
      }

      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ Status: "Failure", Message: `Unknown endpoint: ${endpoint}` }));
    } finally {
      metrics.activeRequests--;
    }
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;

  return {
    url: `http://127.0.0.1:${port}`,
    key,
    companyCode,
    margId,
    metrics,
    setSimulatedError(endpoint: string | null, message?: string) {
      errorEndpoint = endpoint;
      if (message) errorMessage = message;
    },
    close() {
      return new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
    },
  };
}
