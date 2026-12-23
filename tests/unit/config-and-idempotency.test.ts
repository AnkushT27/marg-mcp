import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parseConfig } from "../../src/config.js";
import { IdempotencyStore } from "../../src/idempotency.js";

test("parseConfig auto-selects local or cloud mode and defaults MARG_ALLOW_WRITES to false", () => {
  const localCfg = parseConfig([], { MARG_DATA_DIR: "/tmp/marg-data" });
  assert.notEqual(localCfg, "help");
  assert.notEqual(localCfg, "version");
  if (typeof localCfg === "object") {
    assert.equal(localCfg.mode, "local");
    assert.equal(localCfg.allowWrites, false);
  }

  const cloudCfg = parseConfig([], {
    MARG_COMPANY_CODE: "COMP1",
    MARG_ID: "1234",
    MARG_DECRYPTION_KEY: "SECRET123456",
    MARG_ALLOW_WRITES: "true",
  });
  if (typeof cloudCfg === "object") {
    assert.equal(cloudCfg.mode, "cloud");
    assert.equal(cloudCfg.allowWrites, true);
  }

  assert.throws(() => parseConfig([], {}), /No Marg ERP data source configured/i);
  assert.equal(parseConfig(["--help"], {}), "help");
  assert.equal(parseConfig(["--version"], {}), "version");
});

test("IdempotencyStore coalesces concurrent calls, blocks payload conflicts, and persists across restarts", async () => {
  const tmpDir = await mkdtemp(join(tmpdir(), "marg-idem-"));
  const storeFile = join(tmpDir, "idem.json");
  try {
    const store = new IdempotencyStore<{ orderId: string }>({ ttlMs: 60_000, filePath: storeFile });
    let executions = 0;

    const results = await Promise.all(
      Array.from({ length: 15 }, () =>
        store.execute("ord-key-1", { party: "CH001", qty: 10 }, async () => {
          executions++;
          await new Promise((r) => setTimeout(r, 25));
          return { orderId: "ORD-100" };
        })
      )
    );

    assert.equal(executions, 1);
    assert.equal(results.filter((r) => !r.replayed).length, 1);
    assert.equal(results.filter((r) => r.replayed).length, 14);
    assert.ok(results.every((r) => r.result.orderId === "ORD-100"));

    // Payload conflict check
    await assert.rejects(
      () => store.execute("ord-key-1", { party: "CH001", qty: 999 }, async () => ({ orderId: "BAD" })),
      /Idempotency conflict/i
    );

    // Reload from disk in a fresh store instance
    const store2 = new IdempotencyStore<{ orderId: string }>({ ttlMs: 60_000, filePath: storeFile });
    let executions2 = 0;
    const replayed = await store2.execute("ord-key-1", { party: "CH001", qty: 10 }, async () => {
      executions2++;
      return { orderId: "SHOULD-NOT-RUN" };
    });
    assert.equal(executions2, 0);
    assert.equal(replayed.replayed, true);
    assert.equal(replayed.result.orderId, "ORD-100");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});
