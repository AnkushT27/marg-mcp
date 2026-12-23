import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { startMockMargCloudServer } from "../helpers/mock-marg-cloud.js";
import { createPharmaDbfFixture } from "../helpers/pharma-fixtures.js";

const SERVER_BIN = resolve(process.cwd(), "lib/index.js");

function parseToolJson(res: Awaited<ReturnType<Client["callTool"]>>) {
  const content = res.content as Array<{ type: string; text?: string }>;
  return JSON.parse(content[0]?.text ?? "{}");
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Number(sorted[idx].toFixed(2));
}

async function connectClient(env: Record<string, string>) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER_BIN],
    env: { ...Object.fromEntries(Object.entries(process.env).filter((kv): kv is [string, string] => typeof kv[1] === "string")), ...env },
  });
  const client = new Client({ name: "marg-stress-client", version: "0.1.0" });
  await client.connect(transport);
  return { client, transport };
}

test("STRESS Local DBF: 60 concurrent read tool calls succeed with 0 failures", async () => {
  const tmpRoot = await mkdtemp(join(tmpdir(), "marg-stress-local-"));
  await createPharmaDbfFixture(tmpRoot, "MEDLIFE_DIST");

  const { client, transport } = await connectClient({
    MARG_DATA_DIR: tmpRoot,
    MARG_ALLOW_WRITES: "false",
  });

  try {
    const toolCalls: Array<{ name: string; arguments: Record<string, unknown> }> = [
      { name: "get_company_status", arguments: {} },
      { name: "search_products", arguments: { query: "TAB" } },
      { name: "get_batch_stock", arguments: {} },
      { name: "get_expiry_report", arguments: { as_of_date: "2026-12-23", days_ahead: 90 } },
      { name: "get_low_stock_reorder", arguments: { threshold: 20 } },
      { name: "search_parties", arguments: {} },
      { name: "get_party_outstandings", arguments: { as_of_date: "2026-12-23" } },
      { name: "get_party_ledger", arguments: { party_code: "CH001" } },
      { name: "get_sales_summary", arguments: { type: "sale" } },
      { name: "get_gst_summary", arguments: { type: "sale" } },
    ];

    const N = 60;
    const t0 = performance.now();
    const timings: number[] = [];

    const results = await Promise.all(
      Array.from({ length: N }, async (_, i) => {
        const spec = toolCalls[i % toolCalls.length];
        const s = performance.now();
        const res = await client.callTool(spec);
        timings.push(performance.now() - s);
        assert.notEqual(res.isError, true, `Tool ${spec.name} errored`);
        const data = parseToolJson(res);
        assert.ok(data && typeof data === "object");
        return data;
      })
    );

    const totalMs = Number((performance.now() - t0).toFixed(2));
    timings.sort((a, b) => a - b);

    assert.equal(results.length, N);
    console.log(
      `[STRESS Local DBF] requests=${N} failures=0 totalMs=${totalMs} p50Ms=${percentile(timings, 50)} p95Ms=${percentile(timings, 95)} maxMs=${percentile(timings, 100)}`
    );
  } finally {
    await transport.close();
    await rm(tmpRoot, { recursive: true, force: true });
  }
});

test("STRESS Cloud API: 60 concurrent read tool calls respect bounded concurrency & coalescing with 0 failures", async () => {
  const mock = await startMockMargCloudServer({ latencyMs: 15 });
  const maxConc = 4;

  const { client, transport } = await connectClient({
    MARG_MODE: "cloud",
    MARG_API_URL: mock.url,
    MARG_COMPANY_CODE: mock.companyCode,
    MARG_ID: mock.margId,
    MARG_DECRYPTION_KEY: mock.key,
    MARG_MAX_CONCURRENCY: String(maxConc),
    MARG_CACHE_TTL_MS: "10000",
    MARG_ALLOW_WRITES: "false",
  });

  try {
    const toolCalls: Array<{ name: string; arguments: Record<string, unknown> }> = [
      { name: "get_company_status", arguments: {} },
      { name: "search_products", arguments: { query: "TAB" } },
      { name: "get_batch_stock", arguments: {} },
      { name: "get_expiry_report", arguments: { as_of_date: "2026-12-23", days_ahead: 90 } },
      { name: "get_party_outstandings", arguments: { as_of_date: "2026-12-23" } },
      { name: "get_party_ledger", arguments: { party_code: "CH001" } },
      { name: "get_sales_summary", arguments: { type: "sale" } },
      { name: "get_gst_summary", arguments: { type: "sale" } },
    ];

    const N = 60;
    const t0 = performance.now();
    const timings: number[] = [];

    const results = await Promise.all(
      Array.from({ length: N }, async (_, i) => {
        const spec = toolCalls[i % toolCalls.length];
        const s = performance.now();
        const res = await client.callTool(spec);
        timings.push(performance.now() - s);
        assert.notEqual(res.isError, true, `Cloud tool ${spec.name} errored`);
        const data = parseToolJson(res);
        assert.ok(data && typeof data === "object");
        return data;
      })
    );

    const totalMs = Number((performance.now() - t0).toFixed(2));
    timings.sort((a, b) => a - b);

    assert.equal(results.length, N);
    assert.ok(
      mock.metrics.maxActiveRequests <= maxConc,
      `Expected maxActiveRequests <= ${maxConc}, got ${mock.metrics.maxActiveRequests}`
    );
    // In-flight coalescing + cache should keep upstream calls tiny compared to 60 MCP tool calls
    assert.ok(
      mock.metrics.totalRequests <= 10,
      `Expected coalesced upstream calls <= 10, got ${mock.metrics.totalRequests}`
    );

    console.log(
      `[STRESS Cloud API] requests=${N} failures=0 upstreamHttpCalls=${mock.metrics.totalRequests} maxConcurrentUpstream=${mock.metrics.maxActiveRequests}/${maxConc} totalMs=${totalMs} p50Ms=${percentile(timings, 50)} p95Ms=${percentile(timings, 95)} maxMs=${percentile(timings, 100)}`
    );
  } finally {
    await transport.close();
    await mock.close();
  }
});

test("STRESS Idempotency: 20 simultaneous duplicate writes execute strictly ONCE, 5 distinct keys execute 5 times, preview=0, writes-disabled=0", async () => {
  const mock = await startMockMargCloudServer({ latencyMs: 25 });

  // 1. Verify writes disabled blocks cleanly with 0 upstream executions
  {
    const { client, transport } = await connectClient({
      MARG_MODE: "cloud",
      MARG_API_URL: mock.url,
      MARG_COMPANY_CODE: mock.companyCode,
      MARG_ID: mock.margId,
      MARG_DECRYPTION_KEY: mock.key,
      MARG_ALLOW_WRITES: "false",
    });
    try {
      const blocked = await client.callTool({
        name: "create_order",
        arguments: {
          idempotency_key: "blocked-key-01",
          order_no: "ORD-BLK",
          party_code: "CH001",
          lines: [{ product_code: "P1001", quantity: 5 }],
        },
      });
      assert.equal(blocked.isError, true);
      assert.equal(mock.metrics.insertedOrders.length, 0);
    } finally {
      await transport.close();
    }
  }

  // 2. Verify concurrent duplicates, distinct keys, conflict rejection, and preview=true
  const { client, transport } = await connectClient({
    MARG_MODE: "cloud",
    MARG_API_URL: mock.url,
    MARG_COMPANY_CODE: mock.companyCode,
    MARG_ID: mock.margId,
    MARG_DECRYPTION_KEY: mock.key,
    MARG_ALLOW_WRITES: "true",
    MARG_CACHE_TTL_MS: "10000",
  });

  try {
    // 2a. 10 simultaneous preview=true calls -> 0 upstream InsertOrderDetail calls
    const previews = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        client.callTool({
          name: "create_order",
          arguments: {
            idempotency_key: `prev-key-${i}`,
            order_no: `ORD-PREV-${i}`,
            party_code: "CH001",
            lines: [{ product_code: "P1001", quantity: 5 }],
            preview: true,
          },
        })
      )
    );
    assert.ok(previews.every((r) => !r.isError && parseToolJson(r).status === "preview"));
    assert.equal(mock.metrics.insertedOrders.length, 0);

    // 2b. 20 simultaneous duplicate calls with the EXACT same idempotency_key -> strictly 1 upstream call
    const t0 = performance.now();
    const dupResponses = await Promise.all(
      Array.from({ length: 20 }, () =>
        client.callTool({
          name: "create_order",
          arguments: {
            idempotency_key: "stress-dup-key-001",
            order_no: "ORD-STRESS-001",
            party_code: "CH001",
            lines: [{ product_code: "P1001", quantity: 10, free_qty: 1 }],
          },
        })
      )
    );
    const dupMs = Number((performance.now() - t0).toFixed(2));

    assert.equal(mock.metrics.insertedOrders.length, 1, "Upstream InsertOrderDetail must execute strictly once!");
    const dupParsed = dupResponses.map((r) => {
      assert.notEqual(r.isError, true);
      return parseToolJson(r);
    });
    assert.equal(dupParsed.filter((d) => d.replayed === false).length, 1);
    assert.equal(dupParsed.filter((d) => d.replayed === true).length, 19);
    assert.ok(dupParsed.every((d) => d.orderNo === "ORD-STRESS-001" && d.estimatedAmount === 980));

    // 2c. Conflict check: reuse same key with different payload -> rejected, still 1 upstream call
    const conflict = await client.callTool({
      name: "create_order",
      arguments: {
        idempotency_key: "stress-dup-key-001",
        order_no: "ORD-STRESS-001",
        party_code: "CH001",
        lines: [{ product_code: "P1001", quantity: 99 }],
      },
    });
    assert.equal(conflict.isError, true);
    assert.match(parseToolJson(conflict).error, /Idempotency conflict/i);
    assert.equal(mock.metrics.insertedOrders.length, 1);

    // 2d. 5 concurrent distinct idempotency keys -> 5 independent upstream calls (total 6)
    const distinctResponses = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        client.callTool({
          name: "create_order",
          arguments: {
            idempotency_key: `stress-distinct-${i + 1}`,
            order_no: `ORD-DIST-${i + 1}`,
            party_code: "CH001",
            lines: [{ product_code: "P1001", quantity: i + 1 }],
          },
        })
      )
    );
    assert.ok(distinctResponses.every((r) => !r.isError && parseToolJson(r).replayed === false));
    assert.equal(mock.metrics.insertedOrders.length, 6);

    console.log(
      `[STRESS Idempotency] concurrentDuplicates=20 upstreamForDuplicates=1 dupTotalMs=${dupMs} distinctKeys=5 upstreamTotal=6 previewUpstream=0 conflictBlocked=true writesDisabledBlocked=true`
    );
  } finally {
    await transport.close();
    await mock.close();
  }
});
