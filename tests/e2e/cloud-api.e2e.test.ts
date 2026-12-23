import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { startMockMargCloudServer } from "../helpers/mock-marg-cloud.js";

const SERVER_BIN = resolve(process.cwd(), "lib/index.js");

async function connectCloudClient(env: Record<string, string>) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER_BIN],
    env: { ...Object.fromEntries(Object.entries(process.env).filter((kv): kv is [string, string] => typeof kv[1] === "string")), ...env },
  });
  const client = new Client({ name: "marg-e2e-cloud", version: "0.1.0" });
  await client.connect(transport);
  return { client, transport };
}

function parseToolJson(res: Awaited<ReturnType<Client["callTool"]>>) {
  const content = res.content as Array<{ type: string; text?: string }>;
  return JSON.parse(content[0]?.text ?? "{}");
}

test("Cloud API E2E: multi-page AES/DEFLATE decryption, all read tools, error handling, and InsertOrderDetail", async () => {
  const mock = await startMockMargCloudServer();

  const { client, transport } = await connectCloudClient({
    MARG_MODE: "cloud",
    MARG_API_URL: mock.url,
    MARG_COMPANY_CODE: mock.companyCode,
    MARG_ID: mock.margId,
    MARG_DECRYPTION_KEY: mock.key,
    MARG_ALLOW_WRITES: "true",
    MARG_CACHE_TTL_MS: "2000",
  });

  try {
    // 1. get_company_status
    const status = parseToolJson(await client.callTool({ name: "get_company_status", arguments: {} }));
    assert.equal(status.mode, "cloud");
    assert.equal(status.companyCode, mock.companyCode);
    assert.equal(status.counts.products, 3); // P9999 deleted filtered out

    // 2. search_products verifies multi-page merge (Pro_N + pro_U + pro_S stock override 100 -> 120)
    const prod = parseToolJson(await client.callTool({ name: "search_products", arguments: { query: "P1001" } }));
    assert.equal(prod.totalMatched, 1);
    assert.equal(prod.items[0].currentStock, 120);

    // 3. get_batch_stock
    const batches = parseToolJson(await client.callTool({ name: "get_batch_stock", arguments: { product_code: "P1001" } }));
    assert.equal(batches.totalMatched, 2);

    // 4. get_expiry_report
    const expiry = parseToolJson(
      await client.callTool({ name: "get_expiry_report", arguments: { as_of_date: "2026-12-23", days_ahead: 90 } })
    );
    assert.equal(expiry.totalBatchesAtRisk, 2);
    assert.equal(expiry.buckets.expired.count, 1);
    assert.equal(expiry.buckets.days_0_30.count, 1);

    // 5. get_low_stock_reorder
    const reorder = parseToolJson(await client.callTool({ name: "get_low_stock_reorder", arguments: { threshold: 20 } }));
    assert.equal(reorder.totalFlagged, 2);

    // 6. search_parties
    const parties = parseToolJson(await client.callTool({ name: "search_parties", arguments: { query: "APOLLO" } }));
    assert.equal(parties.totalMatched, 1);

    // 7. get_party_outstandings (from OutStandingData endpoint)
    const os = parseToolJson(
      await client.callTool({ name: "get_party_outstandings", arguments: { as_of_date: "2026-12-23" } })
    );
    assert.equal(os.totalBills, 3);
    assert.equal(os.totalPendingAmount, 52700);

    // 8. get_party_ledger (parses /Date(ms)/ Microsoft JSON dates)
    const ledger = parseToolJson(await client.callTool({ name: "get_party_ledger", arguments: { party_code: "CH001" } }));
    assert.equal(ledger.entries.length, 3);
    assert.equal(ledger.ledgerClosingBalance, 34500);

    // 9. get_sales_summary
    const sales = parseToolJson(await client.callTool({ name: "get_sales_summary", arguments: { type: "sale" } }));
    assert.equal(sales.totals.totalBills, 2);

    // 10. get_gst_summary
    const gst = parseToolJson(await client.callTool({ name: "get_gst_summary", arguments: { type: "sale" } }));
    assert.equal(gst.byGstSlab.length, 2); // 5% and 12%

    // 11. get_vouchers
    const vouchers = parseToolJson(await client.callTool({ name: "get_vouchers", arguments: { party_code: "CH001" } }));
    assert.equal(vouchers.voucherCount, 3);

    // 12. create_order preview (never hits InsertOrderDetail)
    const preview = parseToolJson(
      await client.callTool({
        name: "create_order",
        arguments: {
          idempotency_key: "cloud-prev-01",
          order_no: "C-ORD-PREV",
          party_code: "CH001",
          lines: [{ product_code: "P1001", quantity: 5 }],
          preview: true,
        },
      })
    );
    assert.equal(preview.status, "preview");
    assert.equal(mock.metrics.insertedOrders.length, 0);

    // 13. create_order live submission to InsertOrderDetail
    const submitted = parseToolJson(
      await client.callTool({
        name: "create_order",
        arguments: {
          idempotency_key: "cloud-live-01",
          order_no: "C-ORD-101",
          party_code: "CH001",
          lines: [
            { product_code: "P1001", quantity: 10, free_qty: 1 },
            { product_code: "P1002", quantity: 2, free_qty: 0 },
          ],
        },
      })
    );
    assert.equal(submitted.status, "submitted");
    assert.equal(submitted.replayed, false);
    assert.equal(mock.metrics.insertedOrders.length, 1);
    assert.equal(mock.metrics.insertedOrders[0].ProductCode, "P1001,P1002");
    assert.equal(mock.metrics.insertedOrders[0].Quantity, "10,2");

    // 14. Plain-DEFLATE Marg Cloud API error response handling
    mock.setSimulatedError("InsertOrderDetail", "Invalid CompanyCode or sync limit exceeded.");
    const errRes = await client.callTool({
      name: "create_order",
      arguments: {
        idempotency_key: "cloud-err-01",
        order_no: "C-ORD-ERR",
        party_code: "CH001",
        lines: [{ product_code: "P1001", quantity: 1 }],
      },
    });
    assert.equal(errRes.isError, true);
    assert.match(parseToolJson(errRes).error, /Invalid CompanyCode/i);
  } finally {
    await transport.close();
    await mock.close();
  }
});
