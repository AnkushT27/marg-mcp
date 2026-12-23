---
name: daily-sales-and-mis
description: "Produce a daily or period Sales and Purchase MIS digest from Marg ERP covering total bills, net revenue, cash vs credit split, top-moving SKUs, and top chemists. Use when: The owner asks for today's sales, a weekly/monthly MIS report, or top-selling products and buyers."
license: MIT
metadata:
  server: marg-mcp
  mcp-prompt: daily_sales_and_mis
  title: "Daily sales and MIS"
---

# Daily sales and MIS

Build a clear management summary of sales, purchases, cash vs credit mix, top SKUs, and top buyers from Marg ERP bill records.

## When to use

The user asks for daily sales, monthly turnover, cash vs credit ratio, top products, or a quick business health check.

## Steps

1. Call `get_sales_summary` with `type: "sale"` and the requested `from_date` and `to_date`.
2. If the user wants a full business snapshot, also call `get_sales_summary` with `type: "purchase"` and `get_party_outstandings` for current receivables exposure.
3. Report headline metrics: total bills, net turnover, average bill value, cash vs credit percentage split, taxable value, and GST collected.
4. Highlight the top products (by net value and units sold, noting free scheme qty) and top chemists/parties.
5. Note any unusual spikes, zero-sale days, or high credit concentration.
