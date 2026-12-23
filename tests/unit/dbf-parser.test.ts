import assert from "node:assert/strict";
import test from "node:test";
import { buildDbfBuffer, parseDbfBuffer } from "../../src/dbf/parser.js";

test("DBF parser decodes C, N, F, D, L, I fields and skips deleted 0x2A rows by default", () => {
  const buf = buildDbfBuffer(
    [
      { name: "CODE", type: "C", length: 10 },
      { name: "QTY", type: "N", length: 8, decimalCount: 2 },
      { name: "RATE", type: "F", length: 8, decimalCount: 2 },
      { name: "EXPIRY", type: "D", length: 8 },
      { name: "ACTIVE", type: "L", length: 1 },
      { name: "RID", type: "I", length: 4 },
    ],
    [
      { values: { CODE: "P1001", QTY: 25.5, RATE: 98.25, EXPIRY: "2027-01-15", ACTIVE: true, RID: 101 } },
      { deleted: true, values: { CODE: "P9999", QTY: 10, RATE: 12, EXPIRY: "2026-05-01", ACTIVE: false, RID: 102 } },
      { values: { CODE: "P1002", QTY: 0, RATE: 122.0, EXPIRY: null, ACTIVE: false, RID: 103 } },
    ]
  );

  const parsed = parseDbfBuffer(buf);
  assert.equal(parsed.recordCount, 3);
  assert.equal(parsed.deletedCount, 1);
  assert.equal(parsed.records.length, 2);
  assert.equal(parsed.records[0].CODE, "P1001");
  assert.equal(parsed.records[0].QTY, 25.5);
  assert.equal(parsed.records[0].RATE, 98.25);
  assert.equal(parsed.records[0].EXPIRY, "2027-01-15");
  assert.equal(parsed.records[0].ACTIVE, true);
  assert.equal(parsed.records[0].RID, 101);
  assert.equal(parsed.records[1].EXPIRY, null);
  assert.equal(parsed.records[1].ACTIVE, false);

  const withDeleted = parseDbfBuffer(buf, { includeDeleted: true });
  assert.equal(withDeleted.records.length, 3);
  assert.equal(withDeleted.records[1].CODE, "P9999");
});

test("DBF parser handles empty table cleanly", () => {
  const buf = buildDbfBuffer([{ name: "CODE", type: "C", length: 8 }], []);
  const parsed = parseDbfBuffer(buf);
  assert.equal(parsed.recordCount, 0);
  assert.equal(parsed.records.length, 0);
});

test("DBF parser rejects truncated or corrupt files", () => {
  assert.throws(() => parseDbfBuffer(Buffer.from([0x01, 0x02])), /too small/i);
  const badVer = Buffer.alloc(64, 0);
  badVer[0] = 0x99;
  assert.throws(() => parseDbfBuffer(badVer), /unsupported or corrupt/i);
});
