import { readFile } from "node:fs/promises";

export type DbfFieldType = "C" | "N" | "F" | "D" | "L" | "I" | "Y" | "B" | "T" | "M";

export interface DbfFieldDescriptor {
  name: string;
  type: DbfFieldType;
  length: number;
  decimalCount: number;
  offset: number;
}

export interface DbfTable {
  version: number;
  lastUpdated: string;
  recordCount: number;
  headerLength: number;
  recordLength: number;
  fields: DbfFieldDescriptor[];
  records: Record<string, string | number | boolean | null>[];
  deletedCount: number;
}

export interface ParseDbfOptions {
  includeDeleted?: boolean;
}

const VALID_DBF_VERSIONS = new Set([
  0x02, 0x03, 0x04, 0x05, 0x30, 0x31, 0x32, 0x43, 0x63, 0x83, 0x8b, 0xcb, 0xe5, 0xf5, 0xfb,
]);

function parseDbfDate(raw: string): string | null {
  const s = raw.trim();
  if (s.length !== 8 || !/^\d{8}$/.test(s)) return null;
  const y = Number(s.slice(0, 4));
  const m = Number(s.slice(4, 6));
  const d = Number(s.slice(6, 8));
  if (y < 1901 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
}

function julianDayToIsoDate(jdn: number): string | null {
  if (!Number.isFinite(jdn) || jdn < 1721426 || jdn > 5373484) return null;
  const a = jdn + 32044;
  const b = Math.floor((4 * a + 3) / 146097);
  const c = a - Math.floor((146097 * b) / 4);
  const d = Math.floor((4 * c + 3) / 1461);
  const e = c - Math.floor((1461 * d) / 4);
  const m = Math.floor((5 * e + 2) / 153);
  const day = e - Math.floor((153 * m + 2) / 5) + 1;
  const month = m + 3 - 12 * Math.floor(m / 10);
  const year = 100 * b + d - 4800 + Math.floor(m / 10);
  if (year < 1901) return null;
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/**
 * Pure Node.js Visual FoxPro / dBASE .DBF binary parser.
 * Reads from an in-memory Buffer without locking live Marg ERP files.
 */
export function parseDbfBuffer(buf: Buffer, options: ParseDbfOptions = {}): DbfTable {
  if (buf.length < 32) {
    throw new Error(`Invalid DBF file: buffer too small (${buf.length} bytes).`);
  }

  const version = buf[0];
  if (!VALID_DBF_VERSIONS.has(version)) {
    throw new Error(`Unsupported or corrupt DBF version byte: 0x${version.toString(16)}.`);
  }

  const yearRaw = buf[1];
  const year = yearRaw >= 70 ? 1900 + yearRaw : 2000 + yearRaw;
  const month = String(Math.max(1, Math.min(12, buf[2] || 1))).padStart(2, "0");
  const day = String(Math.max(1, Math.min(31, buf[3] || 1))).padStart(2, "0");
  const lastUpdated = `${year}-${month}-${day}`;

  const recordCount = buf.readUInt32LE(4);
  const headerLength = buf.readUInt16LE(8);
  const recordLength = buf.readUInt16LE(10);

  if (headerLength < 33 || headerLength > buf.length) {
    throw new Error(`Invalid DBF header length: ${headerLength} (file size ${buf.length}).`);
  }
  if (recordLength < 1) {
    throw new Error(`Invalid DBF record length: ${recordLength}.`);
  }

  const fields: DbfFieldDescriptor[] = [];
  let cursor = 32;
  let fieldOffset = 1; // byte 0 of each record is the deletion flag

  while (cursor + 32 <= headerLength) {
    if (buf[cursor] === 0x0d) break;
    const rawName = buf.subarray(cursor, cursor + 11);
    const nullIdx = rawName.indexOf(0x00);
    const name = rawName
      .subarray(0, nullIdx >= 0 ? nullIdx : 11)
      .toString("latin1")
      .trim()
      .toUpperCase();
    const type = String.fromCharCode(buf[cursor + 11]).toUpperCase() as DbfFieldType;
    const length = buf[cursor + 16];
    const decimalCount = buf[cursor + 17];

    if (name.length > 0 && length > 0) {
      fields.push({ name, type, length, decimalCount, offset: fieldOffset });
      fieldOffset += length;
    }
    cursor += 32;
  }

  const records: Record<string, string | number | boolean | null>[] = [];
  let deletedCount = 0;

  for (let i = 0; i < recordCount; i++) {
    const recStart = headerLength + i * recordLength;
    if (recStart >= buf.length) break;
    const flag = buf[recStart];
    if (flag === 0x1a) break; // EOF marker
    if (recStart + recordLength > buf.length) break;

    const isDeleted = flag === 0x2a;
    if (isDeleted) {
      deletedCount++;
      if (!options.includeDeleted) continue;
    }

    const row: Record<string, string | number | boolean | null> = {};
    for (const f of fields) {
      const start = recStart + f.offset;
      const end = start + f.length;
      if (end > buf.length) {
        row[f.name] = null;
        continue;
      }
      const slice = buf.subarray(start, end);

      switch (f.type) {
        case "C": {
          const val = slice.toString("latin1").replace(/\0+$/g, "").trim();
          row[f.name] = val;
          break;
        }
        case "N":
        case "F": {
          const raw = slice.toString("ascii").trim();
          if (!raw || raw === "." || raw === "-") {
            row[f.name] = 0;
          } else {
            const num = Number(raw);
            row[f.name] = Number.isFinite(num) ? num : null;
          }
          break;
        }
        case "I": {
          row[f.name] = f.length >= 4 ? slice.readInt32LE(0) : null;
          break;
        }
        case "Y": {
          if (f.length >= 8) {
            const big = slice.readBigInt64LE(0);
            row[f.name] = Number(big) / 10000;
          } else {
            row[f.name] = null;
          }
          break;
        }
        case "B": {
          row[f.name] = f.length >= 8 ? slice.readDoubleLE(0) : null;
          break;
        }
        case "D": {
          row[f.name] = parseDbfDate(slice.toString("ascii"));
          break;
        }
        case "T": {
          if (f.length >= 8) {
            const jdn = slice.readInt32LE(0);
            row[f.name] = julianDayToIsoDate(jdn);
          } else {
            row[f.name] = null;
          }
          break;
        }
        case "L": {
          const ch = slice.toString("ascii").trim().toUpperCase();
          if (ch === "T" || ch === "Y") row[f.name] = true;
          else if (ch === "F" || ch === "N") row[f.name] = false;
          else row[f.name] = null;
          break;
        }
        case "M": {
          row[f.name] = slice.toString("ascii").trim() || null;
          break;
        }
        default: {
          row[f.name] = slice.toString("latin1").trim();
          break;
        }
      }
    }
    records.push(row);
  }

  return {
    version,
    lastUpdated,
    recordCount,
    headerLength,
    recordLength,
    fields,
    records,
    deletedCount,
  };
}

export async function readDbfFile(filePath: string, options: ParseDbfOptions = {}): Promise<DbfTable> {
  const buf = await readFile(filePath);
  return parseDbfBuffer(buf, options);
}

export interface DbfFieldSpec {
  name: string;
  type: "C" | "N" | "F" | "D" | "L" | "I";
  length: number;
  decimalCount?: number;
}

/**
 * Builds a valid Visual FoxPro / dBASE III+ .DBF binary buffer.
 * Used for tests and synthetic Marg ERP fixture generation.
 */
export function buildDbfBuffer(
  fields: DbfFieldSpec[],
  rows: Array<{ deleted?: boolean; values: Record<string, string | number | boolean | null | undefined> }>
): Buffer {
  const headerLength = 32 + fields.length * 32 + 1;
  const recordLength = 1 + fields.reduce((acc, f) => acc + f.length, 0);
  const totalSize = headerLength + rows.length * recordLength + 1;
  const buf = Buffer.alloc(totalSize, 0x20);

  // Header
  buf[0] = 0x30; // Visual FoxPro
  const now = new Date();
  buf[1] = now.getFullYear() - 2000;
  buf[2] = now.getMonth() + 1;
  buf[3] = now.getDate();
  buf.writeUInt32LE(rows.length, 4);
  buf.writeUInt16LE(headerLength, 8);
  buf.writeUInt16LE(recordLength, 10);
  buf.fill(0x00, 12, 32);

  // Field descriptors
  let offset = 32;
  for (const f of fields) {
    buf.fill(0x00, offset, offset + 32);
    const nameBytes = Buffer.from(f.name.toUpperCase().slice(0, 10), "ascii");
    nameBytes.copy(buf, offset);
    buf[offset + 11] = f.type.charCodeAt(0);
    buf[offset + 16] = f.length;
    buf[offset + 17] = f.decimalCount ?? 0;
    offset += 32;
  }
  buf[offset] = 0x0d; // Header terminator

  // Records
  for (let i = 0; i < rows.length; i++) {
    const rec = rows[i];
    const recStart = headerLength + i * recordLength;
    buf[recStart] = rec.deleted ? 0x2a : 0x20;
    let fPos = recStart + 1;

    for (const f of fields) {
      const val = rec.values[f.name] ?? rec.values[f.name.toUpperCase()];
      if (f.type === "C") {
        const s = val == null ? "" : String(val);
        buf.fill(0x20, fPos, fPos + f.length);
        Buffer.from(s.slice(0, f.length), "latin1").copy(buf, fPos);
      } else if (f.type === "N" || f.type === "F") {
        const dec = f.decimalCount ?? 0;
        const s = val == null ? "" : Number(val).toFixed(dec);
        const padded = s.slice(0, f.length).padStart(f.length, " ");
        Buffer.from(padded, "ascii").copy(buf, fPos);
      } else if (f.type === "I") {
        buf.writeInt32LE(val == null ? 0 : Math.trunc(Number(val)), fPos);
      } else if (f.type === "D") {
        const clean = val == null ? "        " : String(val).replace(/-/g, "").slice(0, 8).padEnd(8, " ");
        Buffer.from(clean, "ascii").copy(buf, fPos);
      } else if (f.type === "L") {
        const ch = val === true ? "T" : val === false ? "F" : " ";
        buf[fPos] = ch.charCodeAt(0);
      }
      fPos += f.length;
    }
  }

  buf[totalSize - 1] = 0x1a; // EOF marker
  return buf;
}
