import assert from "node:assert/strict";
import test from "node:test";
import {
  decryptMargPayload,
  encryptMargPayload,
  getCI,
  normalizeMargDatetime,
  numCI,
  parseMargDate,
  strCI,
} from "../../src/crypto/marg-cipher.js";

test("Marg cipher round-trips AES-128-CBC + raw DEFLATE + UTF-8 BOM payload", () => {
  const key = "SHORTKEY"; // tests zero-padding to 16 bytes
  const payload = { Details: { Pro_N: [{ Code: "P1001", Name: "AZITHRAL 500", Stock: 42 }] } };
  const encrypted = encryptMargPayload(payload, key, { includeBom: true });
  const decrypted = decryptMargPayload(encrypted, key);
  assert.deepEqual(decrypted, payload);
});

test("Marg cipher decodes plain base64 + raw DEFLATE error responses without AES", () => {
  const errObj = { Status: "Failure", Message: "Full sync limit exceeded." };
  const plainEncoded = encryptMargPayload(errObj, "ANYKEY", { plainError: true });
  const decoded = decryptMargPayload(plainEncoded, "WRONGKEY_DOES_NOT_MATTER");
  assert.deepEqual(decoded, errObj);
});

test("Marg cipher fails cleanly on wrong AES decryption key", () => {
  const encrypted = encryptMargPayload({ ok: true }, "KEY_ALPHA_123456");
  assert.throws(() => decryptMargPayload(encrypted, "KEY_BETA_6543210"));
});

test("Case-insensitive helpers and date parsers handle Marg inconsistencies", () => {
  const row = { pro_N: "Item", Is_deleted: "1", MRP: "132.50" };
  assert.equal(getCI(row, "Pro_N"), "Item");
  assert.equal(strCI(row, "is_deleted"), "1");
  assert.equal(numCI(row, "mrp"), 132.5);

  assert.equal(normalizeMargDatetime("2026-1-4 9:5:2"), "2026-01-04 09:05:02");
  assert.equal(parseMargDate("15/01/2027"), "2027-01-15");
  assert.equal(parseMargDate("20261223"), "2026-12-23");
  assert.equal(parseMargDate("02/2027"), "2027-02-28");
  assert.equal(parseMargDate("/Date(1797033600000)/"), "2026-12-12");
  assert.equal(parseMargDate("1900-01-01"), null);
});
