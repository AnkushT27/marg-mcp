import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { createPharmaDbfFixture } from "../helpers/pharma-fixtures.js";

const SERVER_BIN = resolve(process.cwd(), "lib/index.js");

async function connectClient(env: Record<string, string>) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER_BIN],
    env: { ...Object.fromEntries(Object.entries(process.env).filter((kv): kv is [string, string] => typeof kv[1] === "string")), ...env },
  });
  const client = new Client({ name: "marg-e2e-local", version: "0.1.0" });
  await client.connect(transport);
  return { client, transport };
}

function parseToolJson(res: Awaited<ReturnType<Client["callTool"]>>) {
  const content = res.content as Array<{ type: string; text?: string }>;
  const text = content[0]?.text ?? "";
  return JSON.parse(text);
}

test("Local DBF E2E: all 12 tools, 6 workflow prompts, and read-only write guard", async () => {
  const tmpRoot = await mkdtemp(join(tmpdir(), "marg-local-e2e-"));
  await createPharmaDbfFixture(tmpRoot, "MEDLIFE_DIST");

  // Point MARG_DATA_DIR at root to also test auto-discovery of MEDLIFE_DIST subfolder
  const { client, transport } = await connectClient({
    MARG_DATA_DIR: tmpRoot,
    MARG_ALLOW_WRITES: "false",
  });

  try {
    const tools = await client.listTools();
    assert.equal(tools.tools.length, 12);

    const prompts = await client.listPrompts();
    assert.equal(prompts.prompts.length, 6);
    const promptNames = prompts.prompts.map((p) => p.name).sort();
    assert.deepEqual(promptNames, [
      "chemist_receivables_followup",
      "daily_sales_and_mis",
      "gst_and_tax_summary",
      "near_expiry_batch_audit",
      "reconcile_party_ledger",
      "stock_and_reorder_check",
    ]);

    const promptBody = await client.getPrompt({
      name: "near_expiry_batch_audit",
      arguments: { context: "Focus on Cipla batches expiring in 60 days" },
    });
    assert.ok(promptBody.messages.length === 1);

    // 1. get_company_status
    const status = parseToolJson(await client.callTool({ name: "get_company_status", arguments: {} }));
    assert.equal(status.mode, "local");
    assert.equal(status.companyName, "MEDLIFE_DIST");
    assert.equal(status.writesEnabled, false);
    assert.equal(status.counts.products, 5); // deleted row P9999 skipped

    // 2. search_products
    const prods = parseToolJson(await client.callTool({ name: "search_products", arguments: { query: "AZITHRAL" } }));
    assert.equal(prods.totalMatched, 1);
    assert.equal(prods.items[0].company, "Cipla Ltd");
    assert.equal(prods.items[0].hsnCode, "30049099");

    // 3. get_batch_stock
    const batches = parseToolJson(await client.callTool({ name: "get_batch_stock", arguments: { product_code: "P1001" } }));
    assert.equal(batches.totalMatched, 2);
    assert.equal(batches.totalStockQty, 120);

    // 4. get_expiry_report
    const expiry = parseToolJson(
      await client.callTool({ name: "get_expiry_report", arguments: { as_of_date: "2026-12-23", days_ahead: 90 } })
    );
    assert.equal(expiry.totalBatchesAtRisk, 3);
    assert.equal(expiry.buckets.expired.count, 1);
    assert.equal(expiry.buckets.days_0_30.count, 1);
    assert.equal(expiry.buckets.days_61_plus.count, 1);

    // 5. get_low_stock_reorder
    const reorder = parseToolJson(await client.callTool({ name: "get_low_stock_reorder", arguments: { threshold: 20 } }));
    assert.equal(reorder.totalFlagged, 3); // P1003 (0), P1002 (8), P1005 (14)
    assert.equal(reorder.items[0].code, "P1003");

    // 6. search_parties
    const parties = parseToolJson(await client.callTool({ name: "search_parties", arguments: { party_type: "customer" } }));
    assert.equal(parties.totalMatched, 2);

    // 7. get_party_outstandings
    const os = parseToolJson(
      await client.callTool({ name: "get_party_outstandings", arguments: { as_of_date: "2026-12-23" } })
    );
    assert.equal(os.totalBills, 3);
    assert.equal(os.totalPendingAmount, 52700);
    assert.equal(os.agingBuckets.days_90_plus.count, 1);

    // 8. get_party_ledger
    const ledger = parseToolJson(await client.callTool({ name: "get_party_ledger", arguments: { party_code: "CH001" } }));
    assert.equal(ledger.openingBalance, 10000);
    assert.equal(ledger.ledgerClosingBalance, 34500);
    assert.equal(ledger.pendingBillsTotal, 34500);
    assert.equal(ledger.reconciliationDiff, 0);

    // 9. get_sales_summary
    const sales = parseToolJson(await client.callTool({ name: "get_sales_summary", arguments: { type: "sale" } }));
    assert.equal(sales.totals.totalBills, 2);
    assert.equal(sales.totals.totalNetAmount, 20340);

    // 10. get_gst_summary
    const gst = parseToolJson(await client.callTool({ name: "get_gst_summary", arguments: { type: "sale" } }));
    assert.equal(gst.byGstSlab.length, 3); // 5%, 12%, 18%
    assert.equal(gst.invoiceCounts.b2bWithGstin, 1);
    assert.equal(gst.invoiceCounts.b2cOrMissingGstin, 1);

    // 11. get_vouchers
    const vouchers = parseToolJson(await client.callTool({ name: "get_vouchers", arguments: { party_code: "CH001" } }));
    assert.equal(vouchers.voucherCount, 3);

    // 12a. create_order preview works even when MARG_ALLOW_WRITES=false
    const preview = parseToolJson(
      await client.callTool({
        name: "create_order",
        arguments: {
          idempotency_key: "local-preview-001",
          order_no: "ORD-PREV-1",
          party_code: "CH001",
          lines: [{ product_code: "P1001", quantity: 10 }],
          preview: true,
        },
      })
    );
    assert.equal(preview.status, "preview");
    assert.equal(preview.estimatedAmount, 980);

    // 12b. create_order without preview is blocked when MARG_ALLOW_WRITES=false
    const blocked = await client.callTool({
      name: "create_order",
      arguments: {
        idempotency_key: "local-blocked-001",
        order_no: "ORD-BLK-1",
        party_code: "CH001",
        lines: [{ product_code: "P1001", quantity: 10 }],
      },
    });
    assert.equal(blocked.isError, true);
    assert.match(parseToolJson(blocked).error, /Writes are disabled/i);
  } finally {
    await transport.close();
    await rm(tmpRoot, { recursive: true, force: true });
  }
});

test("Local DBF E2E: MARG_ALLOW_WRITES=true writes staged order file and enforces idempotency", async () => {
  const tmpRoot = await mkdtemp(join(tmpdir(), "marg-local-write-"));
  await createPharmaDbfFixture(tmpRoot, "MEDLIFE_DIST");

  const { client, transport } = await connectClient({
    MARG_DATA_DIR: tmpRoot,
    MARG_ALLOW_WRITES: "true",
  });

  try {
    const first = parseToolJson(
      await client.callTool({
        name: "create_order",
        arguments: {
          idempotency_key: "local-ord-key-01",
          order_no: "ORD-2026-501",
          party_code: "CH001",
          lines: [{ product_code: "P1001", quantity: 10, free_qty: 1 }],
        },
      })
    );
    assert.equal(first.status, "staged");
    assert.equal(first.replayed, false);
    assert.ok(first.stagedFilePath);

    const stagedContents = JSON.parse(await readFile(first.stagedFilePath, "utf8"));
    assert.equal(stagedContents.orderNo, "ORD-2026-501");
    assert.equal(stagedContents.estimatedAmount, 980);

    const replay = parseToolJson(
      await client.callTool({
        name: "create_order",
        arguments: {
          idempotency_key: "local-ord-key-01",
          order_no: "ORD-2026-501",
          party_code: "CH001",
          lines: [{ product_code: "P1001", quantity: 10, free_qty: 1 }],
        },
      })
    );
    assert.equal(replay.replayed, true);
    assert.equal(replay.stagedFilePath, first.stagedFilePath);
  } finally {
    await transport.close();
    await rm(tmpRoot, { recursive: true, force: true });
  }
});
