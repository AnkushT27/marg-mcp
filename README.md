# marg-mcp

Open-source Model Context Protocol (MCP) server for **Marg ERP 9+**. Connect Claude, Cursor, ChatGPT, and other MCP clients to your Marg ERP pharma, FMCG, or distribution data using either **Local DBF files** (offline, zero paid add-ons) or **Marg Cloud APIs** (`MargMST2017`, `MargEDE`, `OutStandingData`, `InsertOrderDetail`).

[![Watch the marg-mcp 30-second demo](https://marg-mcp.pages.dev/demo-preview.png)](https://marg-mcp.pages.dev/demo.html)

[Watch the 30-second demo video with audio](https://marg-mcp.pages.dev/demo.html)


## Features

- **Dual-mode architecture** behind one unified set of 12 MCP tools:
  - **Local DBF Mode (`MARG_MODE=local`):** Pure Node.js Visual FoxPro `.DBF` binary parser. Reads `PRO`, `PROBAT`, `ORDER`, `ACGROUP`, `GLEDGER`, `MDIS`, `DIS`, `PENDINGS`, `RATE`, and `SALETYPE` safely read-only without locking live Marg files or requiring Windows DLLs.
  - **Marg Cloud API Mode (`MARG_MODE=cloud`):** Pure Node.js HTTPS client with built-in AES-128-CBC + raw DEFLATE + UTF-8 BOM decryption, plain-DEFLATE error handling, case-insensitive field normalization, pagination, incremental `Datetime` cursor, and bounded concurrency.
- **Read-only by default (`MARG_ALLOW_WRITES=false`):** Opt-in `create_order` tool supports `preview: true` dry-run validation and enforces strict `idempotency_key` deduplication with in-flight request coalescing.
- **6 built-in Marg ERP workflow skills** exposed both as `skills/<slug>/SKILL.md` and as MCP prompts.

## Quick Start

### Local DBF Mode (Offline / Demo / Licensed Windows Host)

```json
{
  "mcpServers": {
    "marg-erp": {
      "command": "npx",
      "args": ["-y", "marg-mcp"],
      "env": {
        "MARG_DATA_DIR": "C:\\MargERP\\YourCompanyFolder"
      }
    }
  }
}
```

### Marg Cloud API Mode

```json
{
  "mcpServers": {
    "marg-erp": {
      "command": "npx",
      "args": ["-y", "marg-mcp"],
      "env": {
        "MARG_COMPANY_CODE": "YOUR_COMPANY_CODE",
        "MARG_ID": "YOUR_MARG_ID",
        "MARG_DECRYPTION_KEY": "YOUR_128_BIT_KEY"
      }
    }
  }
}
```

## MCP Tools

1. `get_company_status` - Active mode, company info, available tables/endpoints, write safety status, and record counts.
2. `search_products` - Search item master by name, code, manufacturer, salt, barcode, or HSN with MRP, rates, deal/free scheme, GST %, and stock.
3. `get_batch_stock` - Batch-wise stock with expiry dates, breakage qty, purchase rate, MRP, and PTR/PTS rates.
4. `get_expiry_report` - Expired and near-expiry batch audit grouped by urgency buckets with cost and MRP value at risk.
5. `get_low_stock_reorder` - Zero-stock and low-stock reorder report enriched with recent sales volume and manufacturer grouping.
6. `search_parties` - Search chemists, retailers, stockists, and suppliers by name, code, area, route, GSTIN, or mobile.
7. `get_party_outstandings` - Bill-wise receivables/payables aging (0-30, 31-60, 61-90, 90+ days) by party, area, and route.
8. `get_party_ledger` - Party account statement with opening balance, vouchers, running balance, and pending bills reconciliation.
9. `get_sales_summary` - Sales and purchase MIS summary with cash vs credit split, daily trend, top SKUs, and top parties.
10. `get_gst_summary` - GST slab-wise and HSN-wise tax summary with B2B/B2C counts and missing GSTIN/HSN flags.
11. `get_vouchers` - Filter accounting vouchers and inventory bills by date, party, or book/bill type.
12. `create_order` - Opt-in write tool (`MARG_ALLOW_WRITES=true`) with `preview: true` dry-run and strict `idempotency_key` deduplication.

## Workflow Skills (MCP Prompts)

- `near-expiry-batch-audit` (`near_expiry_batch_audit`)
- `chemist-receivables-followup` (`chemist_receivables_followup`)
- `stock-and-reorder-check` (`stock_and_reorder_check`)
- `daily-sales-and-mis` (`daily_sales_and_mis`)
- `gst-and-tax-summary` (`gst_and_tax_summary`)
- `reconcile-party-ledger` (`reconcile_party_ledger`)

## Development & Testing

```bash
npm install
npm run build
npm test
```

## License

MIT License. Copyright (c) 2026 Ankush Tiwari.
