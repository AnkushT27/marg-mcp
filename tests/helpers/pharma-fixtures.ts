import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { buildDbfBuffer } from "../../src/dbf/parser.js";

/**
 * Generates a realistic Indian pharma/FMCG distributor Marg ERP 9+ company
 * directory with standards-compliant Visual FoxPro .DBF tables.
 */
export async function createPharmaDbfFixture(baseDir: string, subdir = "MEDLIFE_DIST"): Promise<string> {
  const dir = join(baseDir, subdir);
  await mkdir(dir, { recursive: true });

  const saletypeBuf = buildDbfBuffer(
    [
      { name: "SCODE", type: "C", length: 10 },
      { name: "NAME", type: "C", length: 30 },
      { name: "MAIN", type: "C", length: 4 },
    ],
    [
      { values: { SCODE: "CIP", NAME: "Cipla Ltd", MAIN: "C" } },
      { values: { SCODE: "SUN", NAME: "Sun Pharma", MAIN: "C" } },
      { values: { SCODE: "CAD", NAME: "Cadila Healthcare", MAIN: "C" } },
      { values: { SCODE: "MNK", NAME: "Mankind Pharma", MAIN: "C" } },
      { values: { SCODE: "H3004", NAME: "30049099", MAIN: "H" } },
      { values: { SCODE: "H3003", NAME: "30039011", MAIN: "H" } },
      { values: { SCODE: "H3304", NAME: "33049990", MAIN: "H" } },
    ]
  );

  const proBuf = buildDbfBuffer(
    [
      { name: "CODE", type: "C", length: 12 },
      { name: "NAME", type: "C", length: 40 },
      { name: "GCODE", type: "C", length: 10 },
      { name: "CATCODE", type: "C", length: 6 },
      { name: "SALT", type: "C", length: 16 },
      { name: "GCODE6", type: "C", length: 10 },
      { name: "UNIT", type: "C", length: 6 },
      { name: "PACK", type: "C", length: 10 },
      { name: "ENCODE", type: "C", length: 16 },
      { name: "MRP", type: "N", length: 10, decimalCount: 2 },
      { name: "RATE", type: "N", length: 10, decimalCount: 2 },
      { name: "PRATE", type: "N", length: 10, decimalCount: 2 },
      { name: "GST", type: "N", length: 6, decimalCount: 2 },
      { name: "DEAL", type: "N", length: 5, decimalCount: 0 },
      { name: "FREE", type: "N", length: 5, decimalCount: 0 },
      { name: "STOCK", type: "N", length: 10, decimalCount: 2 },
      { name: "CURBATCH", type: "C", length: 14 },
      { name: "EXP", type: "D", length: 8 },
    ],
    [
      {
        values: {
          CODE: "P1001",
          NAME: "AZITHRAL 500MG TAB 5S",
          GCODE: "CIP",
          CATCODE: "TAB",
          SALT: "AZITHROMYCIN",
          GCODE6: "H3004",
          UNIT: "STR",
          PACK: "1X5",
          ENCODE: "8901234500011",
          MRP: 132.5,
          RATE: 98.0,
          PRATE: 84.5,
          GST: 12,
          DEAL: 10,
          FREE: 1,
          STOCK: 120,
          CURBATCH: "AZ2601",
          EXP: "2027-01-15",
        },
      },
      {
        values: {
          CODE: "P1002",
          NAME: "PAN 40MG TAB 15S",
          GCODE: "SUN",
          CATCODE: "TAB",
          SALT: "PANTOPRAZOLE",
          GCODE6: "H3004",
          UNIT: "STR",
          PACK: "1X15",
          ENCODE: "8901234500028",
          MRP: 165.0,
          RATE: 122.0,
          PRATE: 105.0,
          GST: 12,
          DEAL: 10,
          FREE: 2,
          STOCK: 8,
          CURBATCH: "PN2512",
          EXP: "2026-12-10",
        },
      },
      {
        values: {
          CODE: "P1003",
          NAME: "DOLO 650MG TAB 15S",
          GCODE: "CAD",
          CATCODE: "TAB",
          SALT: "PARACETAMOL",
          GCODE6: "H3003",
          UNIT: "STR",
          PACK: "1X15",
          ENCODE: "8901234500035",
          MRP: 34.0,
          RATE: 24.5,
          PRATE: 20.0,
          GST: 5,
          DEAL: 0,
          FREE: 0,
          STOCK: 0,
          CURBATCH: "DL2602",
          EXP: "2027-02-28",
        },
      },
      {
        values: {
          CODE: "P1004",
          NAME: "MOXIKIND CV 625 TAB 10S",
          GCODE: "MNK",
          CATCODE: "TAB",
          SALT: "AMOXICILLIN",
          GCODE6: "H3004",
          UNIT: "STR",
          PACK: "1X10",
          ENCODE: "8901234500042",
          MRP: 210.0,
          RATE: 155.0,
          PRATE: 132.0,
          GST: 12,
          DEAL: 5,
          FREE: 1,
          STOCK: 45,
          CURBATCH: "MK2603",
          EXP: "2027-03-10",
        },
      },
      {
        values: {
          CODE: "P1005",
          NAME: "DERMADEW ALOE CREAM 50G",
          GCODE: "CAD",
          CATCODE: "CRM",
          SALT: "ALOEVERA",
          GCODE6: "H3304",
          UNIT: "TUB",
          PACK: "50GM",
          ENCODE: "8901234500059",
          MRP: 195.0,
          RATE: 145.0,
          PRATE: 120.0,
          GST: 18,
          DEAL: 0,
          FREE: 0,
          STOCK: 14,
          CURBATCH: "DM2709",
          EXP: "2027-09-30",
        },
      },
      {
        deleted: true,
        values: {
          CODE: "P9999",
          NAME: "DELETED LEGACY ITEM",
          GCODE: "CIP",
          CATCODE: "TAB",
          SALT: "NONE",
          GCODE6: "H3004",
          UNIT: "STR",
          PACK: "1X10",
          ENCODE: "0000000000000",
          MRP: 99.0,
          RATE: 70.0,
          PRATE: 60.0,
          GST: 12,
          DEAL: 0,
          FREE: 0,
          STOCK: 50,
          CURBATCH: "DEL01",
          EXP: "2027-01-01",
        },
      },
    ]
  );

  // Reference date for expiry tests: 2026-12-23
  const probatBuf = buildDbfBuffer(
    [
      { name: "CODE", type: "C", length: 12 },
      { name: "BATCH", type: "C", length: 14 },
      { name: "EXPIRY", type: "D", length: 8 },
      { name: "BATDATE", type: "D", length: 8 },
      { name: "STOCK", type: "N", length: 10, decimalCount: 2 },
      { name: "BRKSTOCK", type: "N", length: 10, decimalCount: 2 },
      { name: "OPENING", type: "N", length: 10, decimalCount: 2 },
      { name: "MRP", type: "N", length: 10, decimalCount: 2 },
      { name: "PRATE", type: "N", length: 10, decimalCount: 2 },
      { name: "RATEA", type: "N", length: 10, decimalCount: 2 },
      { name: "RATEB", type: "N", length: 10, decimalCount: 2 },
      { name: "SUPCODE", type: "C", length: 10 },
      { name: "SUPINVO", type: "C", length: 14 },
    ],
    [
      // Expired (2026-12-10 -> -13 days on 2026-12-23)
      {
        values: {
          CODE: "P1002",
          BATCH: "PN2512",
          EXPIRY: "2026-12-10",
          BATDATE: "2025-01-10",
          STOCK: 8,
          BRKSTOCK: 2,
          OPENING: 20,
          MRP: 165,
          PRATE: 105,
          RATEA: 122,
          RATEB: 126,
          SUPCODE: "S201",
          SUPINVO: "SUP-901",
        },
      },
      // 0-30 days (2027-01-15 -> 23 days)
      {
        values: {
          CODE: "P1001",
          BATCH: "AZ2601",
          EXPIRY: "2027-01-15",
          BATDATE: "2025-02-01",
          STOCK: 40,
          BRKSTOCK: 0,
          OPENING: 100,
          MRP: 132.5,
          PRATE: 84.5,
          RATEA: 98,
          RATEB: 101,
          SUPCODE: "S201",
          SUPINVO: "SUP-902",
        },
      },
      // Long dated batch for same product P1001
      {
        values: {
          CODE: "P1001",
          BATCH: "AZ2806",
          EXPIRY: "2028-06-30",
          BATDATE: "2026-07-01",
          STOCK: 80,
          BRKSTOCK: 0,
          OPENING: 80,
          MRP: 132.5,
          PRATE: 84.5,
          RATEA: 98,
          RATEB: 101,
          SUPCODE: "S201",
          SUPINVO: "SUP-988",
        },
      },
      // 61-90 days (2027-03-10 -> 77 days)
      {
        values: {
          CODE: "P1004",
          BATCH: "MK2603",
          EXPIRY: "2027-03-10",
          BATDATE: "2025-04-01",
          STOCK: 45,
          BRKSTOCK: 1,
          OPENING: 60,
          MRP: 210,
          PRATE: 132,
          RATEA: 155,
          RATEB: 160,
          SUPCODE: "S202",
          SUPINVO: "SUP-940",
        },
      },
      // Long dated (> 90 days)
      {
        values: {
          CODE: "P1005",
          BATCH: "DM2709",
          EXPIRY: "2027-09-30",
          BATDATE: "2026-01-10",
          STOCK: 14,
          BRKSTOCK: 0,
          OPENING: 30,
          MRP: 195,
          PRATE: 120,
          RATEA: 145,
          RATEB: 150,
          SUPCODE: "S202",
          SUPINVO: "SUP-950",
        },
      },
    ]
  );

  const acgroupBuf = buildDbfBuffer(
    [
      { name: "AID", type: "C", length: 6 },
      { name: "NAME", type: "C", length: 30 },
      { name: "UNDER", type: "C", length: 6 },
    ],
    [
      { values: { AID: "C6", NAME: "SUNDRY DEBTORS CHEMISTS", UNDER: "A" } },
      { values: { AID: "S4", NAME: "SUNDRY CREDITORS SUPPLIERS", UNDER: "L" } },
    ]
  );

  const orderBuf = buildDbfBuffer(
    [
      { name: "CODE", type: "C", length: 10 },
      { name: "NAME", type: "C", length: 35 },
      { name: "GCODE", type: "C", length: 6 },
      { name: "AREA", type: "C", length: 16 },
      { name: "ROUT", type: "C", length: 10 },
      { name: "MOBILE", type: "C", length: 15 },
      { name: "GSTIN", type: "C", length: 18 },
      { name: "DLNO", type: "C", length: 18 },
      { name: "ADD1", type: "C", length: 30 },
      { name: "OPENING", type: "N", length: 12, decimalCount: 2 },
      { name: "BALANCE", type: "N", length: 12, decimalCount: 2 },
      { name: "CRDAYS", type: "N", length: 4, decimalCount: 0 },
      { name: "CRLIMIT", type: "N", length: 12, decimalCount: 2 },
    ],
    [
      {
        values: {
          CODE: "CH001",
          NAME: "APOLLO WELLNESS MEDICALS",
          GCODE: "C6",
          AREA: "NOIDA SEC 18",
          ROUT: "R-NORTH",
          MOBILE: "9811001122",
          GSTIN: "09AAACA1234A1Z5",
          DLNO: "UP-16-20B-101",
          ADD1: "Shop 12 Atta Market",
          OPENING: 10000,
          BALANCE: 34500,
          CRDAYS: 21,
          CRLIMIT: 50000,
        },
      },
      {
        values: {
          CODE: "CH002",
          NAME: "SHREE GANESH CHEMIST",
          GCODE: "C6",
          AREA: "INDIRAPURAM",
          ROUT: "R-EAST",
          MOBILE: "9811003344",
          GSTIN: "",
          DLNO: "UP-14-20B-209",
          ADD1: "Habitat Centre",
          OPENING: 0,
          BALANCE: 18200,
          CRDAYS: 15,
          CRLIMIT: 15000,
        },
      },
      {
        values: {
          CODE: "S201",
          NAME: "BHARAT PHARMA STOCKISTS",
          GCODE: "S4",
          AREA: "BHAGIRATH PALACE",
          ROUT: "DELHI",
          MOBILE: "9811998877",
          GSTIN: "07AAACB5678B1Z2",
          DLNO: "DL-01-20B-888",
          ADD1: "Chandni Chowk Delhi",
          OPENING: -25000,
          BALANCE: -42000,
          CRDAYS: 30,
          CRLIMIT: 200000,
        },
      },
    ]
  );

  const pendingsBuf = buildDbfBuffer(
    [
      { name: "ID", type: "C", length: 10 },
      { name: "ORD", type: "C", length: 10 },
      { name: "VCN", type: "C", length: 12 },
      { name: "VOUCHER", type: "C", length: 10 },
      { name: "DATE", type: "D", length: 8 },
      { name: "DAYS", type: "N", length: 4, decimalCount: 0 },
      { name: "FINAL", type: "N", length: 12, decimalCount: 2 },
      { name: "BALANCE", type: "N", length: 12, decimalCount: 2 },
      { name: "AREA", type: "C", length: 16 },
      { name: "GROUP", type: "C", length: 6 },
    ],
    [
      // 0-30 days (not overdue yet)
      {
        values: {
          ID: "1",
          ORD: "CH001",
          VCN: "INV-2026-101",
          VOUCHER: "3001",
          DATE: "2026-12-12",
          DAYS: 21,
          FINAL: 14500,
          BALANCE: 14500,
          AREA: "NOIDA SEC 18",
          GROUP: "C6",
        },
      },
      // 31-60 days (overdue)
      {
        values: {
          ID: "2",
          ORD: "CH001",
          VCN: "INV-2026-075",
          VOUCHER: "2940",
          DATE: "2026-11-05",
          DAYS: 21,
          FINAL: 25000,
          BALANCE: 20000,
          AREA: "NOIDA SEC 18",
          GROUP: "C6",
        },
      },
      // 90+ days (heavily overdue)
      {
        values: {
          ID: "3",
          ORD: "CH002",
          VCN: "INV-2026-021",
          VOUCHER: "2810",
          DATE: "2026-09-10",
          DAYS: 15,
          FINAL: 18200,
          BALANCE: 18200,
          AREA: "INDIRAPURAM",
          GROUP: "C6",
        },
      },
    ]
  );

  const gledgerBuf = buildDbfBuffer(
    [
      { name: "VOUCHER", type: "C", length: 10 },
      { name: "VCN", type: "C", length: 14 },
      { name: "DATE", type: "D", length: 8 },
      { name: "BOOK", type: "C", length: 4 },
      { name: "CODE", type: "C", length: 10 },
      { name: "AMOUNT", type: "N", length: 12, decimalCount: 2 },
      { name: "REMARK", type: "C", length: 30 },
    ],
    [
      { values: { VOUCHER: "2940", VCN: "INV-2026-075", DATE: "2026-11-05", BOOK: "S", CODE: "CH001", AMOUNT: 25000, REMARK: "Sale bill 075" } },
      { values: { VOUCHER: "2960", VCN: "RCPT-041", DATE: "2026-11-20", BOOK: "R", CODE: "CH001", AMOUNT: -15000, REMARK: "NEFT receipt" } },
      { values: { VOUCHER: "3001", VCN: "INV-2026-101", DATE: "2026-12-12", BOOK: "S", CODE: "CH001", AMOUNT: 14500, REMARK: "Sale bill 101" } },
      { values: { VOUCHER: "2810", VCN: "INV-2026-021", DATE: "2026-09-10", BOOK: "S", CODE: "CH002", AMOUNT: 18200, REMARK: "Sale bill 021" } },
    ]
  );

  const mdisBuf = buildDbfBuffer(
    [
      { name: "VOUCHER", type: "C", length: 10 },
      { name: "TYPE", type: "C", length: 4 },
      { name: "VCN", type: "C", length: 14 },
      { name: "DATE", type: "D", length: 8 },
      { name: "CID", type: "C", length: 10 },
      { name: "FINAL", type: "N", length: 12, decimalCount: 2 },
      { name: "CASH", type: "N", length: 12, decimalCount: 2 },
      { name: "AREA", type: "C", length: 16 },
      { name: "ROUT", type: "C", length: 10 },
      { name: "MR", type: "C", length: 8 },
    ],
    [
      { values: { VOUCHER: "3001", TYPE: "S", VCN: "INV-2026-101", DATE: "2026-12-12", CID: "CH001", FINAL: 14500, CASH: 2000, AREA: "NOIDA SEC 18", ROUT: "R-NORTH", MR: "MR01" } },
      { values: { VOUCHER: "3002", TYPE: "S", VCN: "INV-2026-102", DATE: "2026-12-18", CID: "CH002", FINAL: 5840, CASH: 5840, AREA: "INDIRAPURAM", ROUT: "R-EAST", MR: "MR02" } },
      { values: { VOUCHER: "3003", TYPE: "P", VCN: "PUR-2026-050", DATE: "2026-12-15", CID: "S201", FINAL: 17000, CASH: 0, AREA: "BHAGIRATH PALACE", ROUT: "DELHI", MR: "" } },
    ]
  );

  const disBuf = buildDbfBuffer(
    [
      { name: "VOUCHER", type: "C", length: 10 },
      { name: "TYPE", type: "C", length: 4 },
      { name: "VCN", type: "C", length: 14 },
      { name: "DATE", type: "D", length: 8 },
      { name: "CID", type: "C", length: 10 },
      { name: "PID", type: "C", length: 12 },
      { name: "BATCH", type: "C", length: 14 },
      { name: "QTY", type: "N", length: 8, decimalCount: 2 },
      { name: "FREE", type: "N", length: 8, decimalCount: 2 },
      { name: "MRP", type: "N", length: 10, decimalCount: 2 },
      { name: "RATE", type: "N", length: 10, decimalCount: 2 },
      { name: "DISCOUNT", type: "N", length: 6, decimalCount: 2 },
      { name: "AMOUNT", type: "N", length: 12, decimalCount: 2 },
      { name: "GST", type: "N", length: 6, decimalCount: 2 },
      { name: "GSTAMOUNT", type: "N", length: 12, decimalCount: 2 },
    ],
    [
      { values: { VOUCHER: "3001", TYPE: "S", VCN: "INV-2026-101", DATE: "2026-12-12", CID: "CH001", PID: "P1001", BATCH: "AZ2601", QTY: 100, FREE: 10, MRP: 132.5, RATE: 98, DISCOUNT: 0, AMOUNT: 9800, GST: 12, GSTAMOUNT: 1176 } },
      { values: { VOUCHER: "3001", TYPE: "S", VCN: "INV-2026-101", DATE: "2026-12-12", CID: "CH001", PID: "P1005", BATCH: "DM2709", QTY: 20, FREE: 0, MRP: 195, RATE: 145, DISCOUNT: 0, AMOUNT: 2900, GST: 18, GSTAMOUNT: 522 } },
      { values: { VOUCHER: "3002", TYPE: "S", VCN: "INV-2026-102", DATE: "2026-12-18", CID: "CH002", PID: "P1003", BATCH: "DL2602", QTY: 200, FREE: 0, MRP: 34, RATE: 24.5, DISCOUNT: 0, AMOUNT: 4900, GST: 5, GSTAMOUNT: 245 } },
      { values: { VOUCHER: "3003", TYPE: "P", VCN: "PUR-2026-050", DATE: "2026-12-15", CID: "S201", PID: "P1001", BATCH: "AZ2806", QTY: 180, FREE: 0, MRP: 132.5, RATE: 84.5, DISCOUNT: 0, AMOUNT: 15210, GST: 12, GSTAMOUNT: 1825.2 } },
    ]
  );

  await Promise.all([
    writeFile(join(dir, "SALETYPE.DBF"), saletypeBuf),
    writeFile(join(dir, "PRO.DBF"), proBuf),
    writeFile(join(dir, "PROBAT.DBF"), probatBuf),
    writeFile(join(dir, "ACGROUP.DBF"), acgroupBuf),
    writeFile(join(dir, "ORDER.DBF"), orderBuf),
    writeFile(join(dir, "PENDINGS.DBF"), pendingsBuf),
    writeFile(join(dir, "GLEDGER.DBF"), gledgerBuf),
    writeFile(join(dir, "MDIS.DBF"), mdisBuf),
    writeFile(join(dir, "DIS.DBF"), disBuf),
  ]);

  return dir;
}
