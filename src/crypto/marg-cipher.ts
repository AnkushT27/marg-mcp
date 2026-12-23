import { createCipheriv, createDecipheriv } from "node:crypto";
import { deflateRawSync, inflateRawSync } from "node:zlib";

function toKey16(key: string): Buffer {
  const keyBytes = Buffer.alloc(16);
  Buffer.from(key, "utf8").copy(keyBytes, 0, 0, 16);
  return keyBytes;
}

function stripBom(text: string): string {
  return text.replace(/^\uFEFF/, "");
}

function tryInflatePlainJson(text: string): unknown {
  const raw = inflateRawSync(Buffer.from(text, "base64")).toString("utf8");
  return JSON.parse(stripBom(raw));
}

/**
 * Decodes a Marg ERP eOnline API payload.
 * Pipeline: base64 -> AES-128-CBC (key = IV = UTF-8 key zero-padded to 16 bytes, PKCS7)
 *           -> base64 text -> raw DEFLATE -> strip UTF-8 BOM -> JSON.
 * Marg error payloads skip AES and are plain base64 + raw DEFLATE.
 */
export function decryptMargPayload(cipherText: string, key: string): unknown {
  const trimmed = cipherText.trim();
  if (!trimmed) {
    throw new Error("Empty Marg Cloud API payload.");
  }

  // Marg returns error responses (e.g. "Full sync limit exceeded.") as plain base64 + raw DEFLATE.
  try {
    return tryInflatePlainJson(trimmed);
  } catch {
    // Proceed to AES-128-CBC decryption
  }

  const keyBytes = toKey16(key);
  const decipher = createDecipheriv("aes-128-cbc", keyBytes, keyBytes);
  const compressedB64 = Buffer.concat([
    decipher.update(Buffer.from(trimmed, "base64")),
    decipher.final(),
  ]).toString("utf8");

  const jsonStr = inflateRawSync(Buffer.from(compressedB64.trim(), "base64")).toString("utf8");
  return JSON.parse(stripBom(jsonStr));
}

/**
 * Encodes a JSON object into the exact Marg ERP Cloud API wire format.
 * Used for tests and local mock Marg Cloud server simulation.
 */
export function encryptMargPayload(
  payload: unknown,
  key: string,
  options: { plainError?: boolean; includeBom?: boolean } = {}
): string {
  const prefix = options.includeBom === false ? "" : "\uFEFF";
  const jsonBytes = Buffer.from(prefix + JSON.stringify(payload), "utf8");
  const compressedB64 = deflateRawSync(jsonBytes).toString("base64");

  if (options.plainError) {
    return compressedB64;
  }

  const keyBytes = toKey16(key);
  const cipher = createCipheriv("aes-128-cbc", keyBytes, keyBytes);
  const encrypted = Buffer.concat([cipher.update(compressedB64, "utf8"), cipher.final()]);
  return encrypted.toString("base64");
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

/** Case-insensitive property lookup supporting multiple candidate key names. */
export function getCI(obj: Record<string, unknown>, ...candidates: string[]): unknown {
  const keyMap = new Map<string, string>();
  for (const k of Object.keys(obj)) {
    keyMap.set(k.toLowerCase(), k);
  }
  for (const c of candidates) {
    const actual = keyMap.get(c.toLowerCase());
    if (actual !== undefined && obj[actual] !== undefined && obj[actual] !== null) {
      return obj[actual];
    }
  }
  return undefined;
}

export function strCI(obj: Record<string, unknown>, ...candidates: string[]): string {
  const v = getCI(obj, ...candidates);
  if (v == null) return "";
  return String(v).trim();
}

export function numCI(obj: Record<string, unknown>, ...candidates: string[]): number {
  const v = getCI(obj, ...candidates);
  if (v == null || v === "") return 0;
  const n = Number(String(v).trim());
  return Number.isFinite(n) ? n : 0;
}

/** Normalizes "2017-1-14 13:53:2" -> "2017-01-14 13:53:02" */
export function normalizeMargDatetime(v: unknown): string | null {
  if (v == null) return null;
  const s = String(v).trim();
  const m = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{1,2}):(\d{1,2})/);
  if (!m) return null;
  const p = (x: string) => x.padStart(2, "0");
  return `${m[1]}-${p(m[2])}-${p(m[3])} ${p(m[4])}:${p(m[5])}:${p(m[6])}`;
}

/**
 * Parses dates across Marg formats:
 * - ISO "YYYY-MM-DD" or "YYYY-MM-DD HH:mm:ss"
 * - Indian "DD/MM/YYYY" or "DD-MM-YYYY"
 * - Compact "YYYYMMDD"
 * - Expiry "MM/YYYY" or "MM-YY" (resolved to last day of month)
 * - Microsoft JSON "/Date(1491157800000)/"
 */
export function parseMargDate(v: unknown): string | null {
  if (v == null) return null;
  const s = String(v).trim();
  if (!s) return null;

  // Microsoft JSON date: /Date(1491157800000)/
  const msMatch = s.match(/\/Date\((-?\d+)\)\//);
  if (msMatch) {
    const dt = new Date(Number(msMatch[1]));
    if (!Number.isNaN(dt.getTime()) && dt.getUTCFullYear() > 1900) {
      return dt.toISOString().slice(0, 10);
    }
    return null;
  }

  // YYYY-MM-DD
  const isoMatch = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (isoMatch) {
    const y = Number(isoMatch[1]);
    if (y <= 1900) return null;
    return `${isoMatch[1]}-${isoMatch[2].padStart(2, "0")}-${isoMatch[3].padStart(2, "0")}`;
  }

  // DD/MM/YYYY or DD-MM-YYYY
  const dmyMatch = s.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/);
  if (dmyMatch) {
    const y = Number(dmyMatch[3]);
    if (y <= 1900) return null;
    return `${dmyMatch[3]}-${dmyMatch[2].padStart(2, "0")}-${dmyMatch[1].padStart(2, "0")}`;
  }

  // YYYYMMDD
  if (/^\d{8}$/.test(s)) {
    const y = Number(s.slice(0, 4));
    if (y <= 1900) return null;
    return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  }

  // MM/YYYY or MM-YY (common pharmacy expiry format)
  const myMatch = s.match(/^(\d{1,2})[\/-](\d{2,4})$/);
  if (myMatch) {
    const m = Number(myMatch[1]);
    let y = Number(myMatch[2]);
    if (y < 100) y += 2000;
    if (m >= 1 && m <= 12 && y > 1900) {
      const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
      return `${y}-${String(m).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`;
    }
  }

  return null;
}
